import { flushSync, onDestroy, tick, untrack } from "svelte";
import type { PdfNormalizedRect, PdfTextSpan } from "./ipc";
import { extractSelectionFromPdfPages, type PdfTextSelectionResult } from "./pdfAnnotations";
import type { PdfViewerHost } from "./pdfViewerHost";
import {
  BoundedPageCache,
  clampPdfZoom,
  computeCursorCenteredScroll,
  computeHiDpiPixelWidth,
  computeOpeningZoom,
  computePageLayout,
  computeRevealScroll,
  computeStageWidth,
  computeVisiblePageRange,
  isSupersededError,
  orderLayoutsFromViewportCenter,
  releaseRenderedPage,
  scrollTopToBookmarkLocation,
  setBoundedPageEntry,
  wheelZoomDelta,
  type PdfPageLayout,
} from "./pdfViewport";

const ZOOM_RENDER_DEBOUNCE_MS = 90;
const SCROLL_RENDER_SETTLE_MS = 85;

/** Asks for something else that a feature shows on these pages. */
export type PdfPageRequest = (docId: string, layouts: PdfPageLayout[]) => void;

function devicePixelRatio(): number {
  return typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
}

/**
 * Zoom, scroll position and visible pages of the PDF viewer, with their pictures and selectable
 * text. Create it while the viewer component initializes.
 */
export class PdfPageView {
  private readonly host: PdfViewerHost;
  private readonly pageRequest: () => PdfPageRequest | null;
  private readonly inset: () => number;

  scrollContainer = $state<HTMLDivElement | null>(null);
  zoom = $state(100);
  private scrollTop = $state(0);
  private viewportHeight = $state(0);
  private viewportWidth = $state(0);
  private renderRevision = $state(0);
  private textRevision = $state(0);

  private readonly pageCache = new BoundedPageCache();
  private readonly inFlightRenders = new Set<string>();
  private readonly pageTextCache = new Map<number, PdfTextSpan[]>();
  private readonly inFlightText = new Set<string>();
  private initialViewportDispatched = false;
  /** Reading Mode shows the pages instead of this view. */
  private isLent = $state(false);
  private renderDebounceTimer: ReturnType<typeof setTimeout> | null = null;

  readonly layout = $derived.by(() => computePageLayout(this.host.session.pages, this.zoom));
  readonly currentPageNumber = $derived.by(() => {
    const { pages } = this.host.session;
    if (pages.length === 0) return 0;
    const location = scrollTopToBookmarkLocation(this.layout.layouts, pages, this.scrollTop);
    return (location?.pageIndex ?? 0) + 1;
  });
  readonly stageWidth = $derived.by(() =>
    computeStageWidth(this.layout.maxPageWidth, this.viewportWidth),
  );
  private readonly visibleRange = $derived.by(() =>
    computeVisiblePageRange(
      this.layout.layouts,
      this.scrollTop,
      this.viewportHeight,
      this.zoom >= 175 ? 1 : 2,
    ),
  );
  readonly visibleLayouts = $derived.by<PdfPageLayout[]>(() =>
    this.visibleRange.endIndex >= this.visibleRange.startIndex
      ? this.layout.layouts.slice(this.visibleRange.startIndex, this.visibleRange.endIndex + 1)
      : [],
  );
  readonly visiblePages = $derived.by(() => {
    void this.renderRevision;
    const dpr = devicePixelRatio();
    return this.visibleLayouts.map((layout) => ({
      layout,
      rendered: this.pageCache.getBestForPage(
        layout.pageIndex,
        computeHiDpiPixelWidth(layout.width, dpr),
      ),
    }));
  });

  /**
   * `pageRequest` returns what else to ask for once the visible pages settle, if anything.
   * `inset` returns the height of what lies over the top of the page area.
   */
  constructor(
    host: PdfViewerHost,
    pageRequest: () => PdfPageRequest | null,
    inset: () => number = () => 0,
  ) {
    this.inset = inset;
    this.host = host;
    this.pageRequest = pageRequest;
    $effect(() => this.preparePageArea());
    $effect(() => this.requestVisiblePages());
    onDestroy(() => {
      if (this.renderDebounceTimer) clearTimeout(this.renderDebounceTimer);
      this.pageCache.clear();
    });
  }

  /** Shows another PDF Document at the page the user was on, at its opening zoom. */
  reset(): void {
    this.clearPages();
    this.renderRevision = 0;
    this.textRevision = 0;
    this.scrollTop = 0;
    const container = this.scrollContainer;
    if (container) {
      container.scrollTop = 0;
      container.scrollLeft = 0;
      this.viewportHeight = container.clientHeight;
      this.viewportWidth = container.clientWidth;
    }
    this.zoom = computeOpeningZoom(this.host.session.pages, container?.clientWidth ?? 0);
    const pageNumber = untrack(() => this.host.session.pageNumber);
    if (pageNumber <= 1) return;
    untrack(() => this.goToPage(pageNumber));
    // The page area stops short of the page as long as it has the height of the PDF Document or
    // the zoom from before.
    void tick().then(() => this.scrollTo(this.scrollTop));
  }

  /** Loads the pages again after their content changed. */
  invalidate(): void {
    this.clearPages();
    this.renderRevision += 1;
    this.textRevision += 1;
  }

  private clearPages(): void {
    this.pageCache.clear();
    this.inFlightRenders.clear();
    this.pageTextCache.clear();
    this.inFlightText.clear();
    this.initialViewportDispatched = false;
  }

  /** The page the user is on in this view, from 1. Null while Reading Mode shows the pages. */
  get shownPageNumber(): number | null {
    return this.isLent || this.currentPageNumber === 0 ? null : this.currentPageNumber;
  }

  /** Lets Reading Mode show the pages. This view then keeps no pictures. */
  lend(): void {
    this.pageCache.clear();
    this.isLent = true;
  }

  /** Shows the pages here again, from where the user was or from another page. */
  takeBack(position: { scrollTop: number } | { pageIndex: number }): void {
    this.isLent = false;
    this.initialViewportDispatched = false;
    if ("scrollTop" in position) this.scrollTo(position.scrollTop);
    else this.goToPage(position.pageIndex + 1);
  }

  /** Where the user is now, to come back to after Reading Mode. */
  place(): { pageIndex: number; scrollTop: number } {
    return untrack(() => ({
      pageIndex: Math.max(0, this.currentPageNumber - 1),
      scrollTop: this.scrollTop,
    }));
  }

  /** The text of a page, once it is loaded. */
  textOf(pageIndex: number): PdfTextSpan[] {
    void this.textRevision;
    return this.pageTextCache.get(pageIndex) ?? [];
  }

  /** Room above the first page. Scroll positions count from below it, so targets stay in view. */
  get topInset(): number {
    return this.inset();
  }

  zoomBy(delta: number): void {
    this.setZoom(this.zoom + delta);
  }

  /** Goes back to the opening zoom, for the width that the window has now. */
  resetZoom(): void {
    const width = this.scrollContainer?.clientWidth ?? this.viewportWidth;
    this.setZoom(computeOpeningZoom(this.host.session.pages, width));
  }

  /** Zooms around the anchor, or around the middle of the visible area. */
  setZoom(nextZoomRaw: number, anchor?: { cursorX: number; cursorY: number }): void {
    if (this.host.session.locked) return;
    const prevZoom = this.zoom;
    const nextZoom = clampPdfZoom(nextZoomRaw);
    const prevLayout = this.layout;
    const container = this.scrollContainer;
    if (!container) {
      // Manage Pages is open. The user comes back to the same page, at the new zoom.
      if (nextZoom === prevZoom) return;
      const pageNumber = this.currentPageNumber;
      this.zoom = nextZoom;
      this.goToPage(pageNumber);
      return;
    }
    const currentViewportWidth = container.clientWidth;
    const currentScrollLeft = container.scrollLeft;
    const currentScrollTop = container.scrollTop;

    const effectiveAnchor = anchor ?? {
      cursorX: currentViewportWidth / 2,
      cursorY: (container.clientHeight || this.viewportHeight) / 2,
    };

    // Flush the resized inner stage DOM synchronously before updating scroll offsets
    // so WebView2 does not clamp scrollLeft/scrollTop against pre-zoom dimensions.
    flushSync(() => {
      this.zoom = nextZoom;
    });

    if (nextZoom !== prevZoom) {
      const nextScroll = computeCursorCenteredScroll({
        prevLayout,
        nextLayout: computePageLayout(this.host.session.pages, nextZoom),
        viewportWidth: currentViewportWidth,
        scrollLeft: currentScrollLeft,
        scrollTop: currentScrollTop,
        cursorX: effectiveAnchor.cursorX,
        cursorY: effectiveAnchor.cursorY - this.topInset,
      });
      container.scrollLeft = nextScroll.scrollLeft;
      container.scrollTop = nextScroll.scrollTop;
      this.scrollTop = nextScroll.scrollTop;
    }
  }

  handleWheel = (event: WheelEvent): void => {
    if (this.host.session.locked || (!event.ctrlKey && !event.metaKey)) return;
    event.preventDefault();
    if (event.deltaY === 0) return;
    const nextZoom = this.zoom + wheelZoomDelta(event.deltaY);
    const rect = this.scrollContainer?.getBoundingClientRect();
    this.setZoom(
      nextZoom,
      rect && { cursorX: event.clientX - rect.left, cursorY: event.clientY - rect.top },
    );
  };

  handleScroll = (): void => {
    if (!this.scrollContainer) return;
    this.scrollTop = this.scrollContainer.scrollTop;
    this.measure(this.scrollContainer);
  };

  /**
   * Scrolls to a position from the top of the document. Does nothing without one. While there is
   * no page area, the next one starts there.
   */
  scrollTo(top: number | null): void {
    if (top === null) return;
    if (this.scrollContainer) this.scrollContainer.scrollTop = top;
    this.scrollTop = top;
  }

  goToPage(pageNumber: number): void {
    const { pages } = this.host.session;
    if (pages.length === 0) return;
    const targetIndex = Math.max(0, Math.min(pages.length - 1, pageNumber - 1));
    const layout = this.layout.layouts[targetIndex];
    if (layout) this.scrollTo(Math.max(0, Math.round(layout.top - 16)));
  }

  /** Scrolls until a part of a page can be seen, or to the top of the page without one. */
  reveal(pageIndex: number, rect: PdfNormalizedRect | undefined): void {
    const container = this.scrollContainer;
    if (!container) return;
    const target = computeRevealScroll({
      layout: this.layout,
      pageIndex,
      rect,
      viewportWidth: container.clientWidth || this.viewportWidth,
      scrollLeft: container.scrollLeft,
    });
    if (!target) return;
    this.scrollTo(target.scrollTop);
    if (target.scrollLeft !== container.scrollLeft) container.scrollLeft = target.scrollLeft;
  }

  /** Where in the document the user is now. */
  location(): { pageIndex: number; yPt: number | null } | null {
    return scrollTopToBookmarkLocation(
      this.layout.layouts,
      this.host.session.pages,
      this.scrollContainer?.scrollTop ?? this.scrollTop,
    );
  }

  /** The page the user is looking at. */
  pageInView(): number {
    return this.location()?.pageIndex ?? this.visibleLayouts[0]?.pageIndex ?? 0;
  }

  /** The page text that the user has selected. */
  selectedText(): PdfTextSelectionResult | null {
    return extractSelectionFromPdfPages(
      typeof window !== "undefined" ? window.getSelection() : null,
      this.scrollContainer,
      this.pageTextCache,
    );
  }

  /** CSS pixels per point on this page. */
  scale(layout: PdfPageLayout): number {
    return layout.width / (this.host.session.pages[layout.pageIndex]?.widthPt || 612);
  }

  private measure(container: HTMLElement): void {
    this.viewportHeight = container.clientHeight;
    this.viewportWidth = container.clientWidth;
  }

  /** Brings a new page area, such as the one after Manage Pages, to where the user was. */
  private preparePageArea(): (() => void) | undefined {
    const el = this.scrollContainer;
    if (!el) return;
    el.scrollTop = untrack(() => this.scrollTop);
    this.measure(el);
    const observer = new ResizeObserver(() => this.measure(el));
    observer.observe(el);
    return () => observer.disconnect();
  }

  /** Renders the visible pages, center first. Waits while the user scrolls or zooms quickly. */
  private requestVisiblePages(): void {
    const { docId, locked, pageManagerOpen, pagesVersion } = this.host.session;
    const layouts = this.visibleLayouts;
    const pageRequest = this.pageRequest();
    void this.zoom;
    void pagesVersion;

    if (this.isLent || locked || pageManagerOpen || !docId || layouts.length === 0) return;

    const prioritizedLayouts = orderLayoutsFromViewportCenter(
      layouts,
      this.scrollTop,
      this.viewportHeight,
    );

    if (this.renderDebounceTimer) {
      clearTimeout(this.renderDebounceTimer);
      this.renderDebounceTimer = null;
    }

    const dispatchViewportWork = () => {
      this.requestRenders(docId, prioritizedLayouts);
      this.requestTextSpans(docId, prioritizedLayouts);
      pageRequest?.(docId, prioritizedLayouts);
    };

    if (!this.initialViewportDispatched) {
      this.initialViewportDispatched = true;
      dispatchViewportWork();
      return;
    }

    const hasUnrenderedPage = prioritizedLayouts.some((p) => !this.pageCache.hasAny(p.pageIndex));
    this.renderDebounceTimer = setTimeout(
      () => {
        this.renderDebounceTimer = null;
        dispatchViewportWork();
      },
      hasUnrenderedPage ? SCROLL_RENDER_SETTLE_MS : ZOOM_RENDER_DEBOUNCE_MS,
    );
  }

  /** Asks again for a page that was skipped, unless the user has scrolled past it by now. */
  private retryIfSuperseded(
    err: unknown,
    requestedDocId: string,
    pageIndex: number,
    request: PdfPageRequest,
  ): void {
    const { docId, locked, pageManagerOpen } = this.host.session;
    if (!isSupersededError(err) || docId !== requestedDocId || locked || pageManagerOpen) return;
    const layout = this.visibleLayouts.find((l) => l.pageIndex === pageIndex);
    if (layout) request(requestedDocId, [layout]);
  }

  private requestRenders: PdfPageRequest = (docId, layouts) => {
    this.pageCache.reserve(this.visibleLayouts.length);
    const dpr = devicePixelRatio();
    for (const { pageIndex, width } of layouts) {
      const targetPixelWidth = computeHiDpiPixelWidth(width, dpr);
      if (this.pageCache.getExact(pageIndex, targetPixelWidth)) continue;
      const flightKey = `${docId}:${pageIndex}@${targetPixelWidth}`;
      if (this.inFlightRenders.has(flightKey)) continue;
      this.inFlightRenders.add(flightKey);
      void this.host.ipc
        .renderPdfPage(docId, pageIndex, targetPixelWidth)
        .then((rendered) => {
          if (this.host.session.docId !== docId) {
            releaseRenderedPage(rendered);
            return;
          }
          this.pageCache.set(pageIndex, targetPixelWidth, rendered);
          this.renderRevision += 1;
        })
        .finally(() => {
          this.inFlightRenders.delete(flightKey);
        })
        .catch((err) => {
          // Document may have been closed while render was in flight
          this.retryIfSuperseded(err, docId, pageIndex, this.requestRenders);
        });
    }
  };

  private requestTextSpans: PdfPageRequest = (docId, layouts) => {
    for (const { pageIndex } of layouts) {
      if (this.pageTextCache.has(pageIndex)) continue;
      const flightKey = `${docId}:${pageIndex}`;
      if (this.inFlightText.has(flightKey)) continue;
      this.inFlightText.add(flightKey);
      void this.host.ipc
        .getPdfPageText(docId, pageIndex)
        .then((spans) => {
          if (this.host.session.docId !== docId) return;
          setBoundedPageEntry(this.pageTextCache, pageIndex, spans);
          this.textRevision += 1;
        })
        .finally(() => {
          this.inFlightText.delete(flightKey);
        })
        .catch((err) => {
          // Document may have been closed while text extraction was in flight
          this.retryIfSuperseded(err, docId, pageIndex, this.requestTextSpans);
        });
    }
  };
}
