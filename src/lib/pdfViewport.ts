import type { PdfNormalizedRect, PdfPageDimension, RenderedPdfPage } from "./ipc";

const POINTS_TO_CSS_PX = 96 / 72;
export const PDF_MIN_ZOOM = 25;
export const PDF_MAX_ZOOM = 400;
const MAX_OPENING_ZOOM = 100;
const PAGE_GAP_PX = 16;
const VIEWPORT_PADDING_Y = 24;
const VIEWPORT_PADDING_X = 48;
const DEFAULT_VIEWPORT_HEIGHT = 800;
const MAX_RENDERED_PAGE_CACHE = 8;
const MIN_RENDERED_PAGE_CACHE = 3;
export const MAX_RENDERED_PAGE_DECODED_BYTES = 96 * 1024 * 1024;
const MIN_RENDER_WIDTH_PX = 64;
const MAX_RENDER_WIDTH_PX = 2240;

export interface PdfPageLayout {
  pageIndex: number;
  top: number;
  width: number;
  height: number;
}

export interface PdfDocumentLayout {
  totalHeight: number;
  maxPageWidth: number;
  layouts: PdfPageLayout[];
}

export function clampPdfZoom(zoomPercent: number): number {
  return Math.min(PDF_MAX_ZOOM, Math.max(PDF_MIN_ZOOM, Math.round(zoomPercent)));
}

/** Fits the first page to the width, but never larger than its real size. */
export function computeOpeningZoom(
  pages: PdfPageDimension[],
  viewportWidth: number,
): number {
  if (pages.length === 0 || viewportWidth <= VIEWPORT_PADDING_X) {
    return MAX_OPENING_ZOOM;
  }
  const baseWidthPx = pages[0].widthPt * POINTS_TO_CSS_PX;
  if (baseWidthPx <= 0) return MAX_OPENING_ZOOM;
  const availableWidth = viewportWidth - VIEWPORT_PADDING_X;
  return Math.min(MAX_OPENING_ZOOM, clampPdfZoom((availableWidth / baseWidthPx) * 100));
}

export function computeStageWidth(
  maxPageWidth: number,
  viewportWidth: number,
): number {
  return Math.max(maxPageWidth + VIEWPORT_PADDING_X, viewportWidth);
}

export function computePageLayout(
  pages: PdfPageDimension[],
  zoomPercent: number,
): PdfDocumentLayout {
  const scale = (zoomPercent / 100) * POINTS_TO_CSS_PX;
  const layouts: PdfPageLayout[] = new Array(pages.length);
  let y = VIEWPORT_PADDING_Y;
  let maxPageWidth = 0;

  for (let i = 0; i < pages.length; i += 1) {
    const page = pages[i];
    const width = Math.max(1, Math.round(page.widthPt * scale));
    const height = Math.max(1, Math.round(page.heightPt * scale));
    layouts[i] = {
      pageIndex: page.pageIndex,
      top: y,
      width,
      height,
    };
    if (width > maxPageWidth) {
      maxPageWidth = width;
    }
    y += height + PAGE_GAP_PX;
  }

  const totalHeight =
    pages.length === 0 ? 0 : y - PAGE_GAP_PX + VIEWPORT_PADDING_Y;

  return { totalHeight, maxPageWidth, layouts };
}

export function computeVisiblePageRange(
  layouts: PdfPageLayout[],
  scrollTop: number,
  viewportHeight: number,
  overscan = 2,
): { startIndex: number; endIndex: number } {
  const count = layouts.length;
  if (count === 0) {
    return { startIndex: 0, endIndex: -1 };
  }

  const effectiveHeight =
    viewportHeight > 0 ? viewportHeight : DEFAULT_VIEWPORT_HEIGHT;
  const viewTop = Math.max(0, scrollTop);
  const viewBottom = viewTop + effectiveHeight;

  // Binary search for the first page whose bottom >= viewTop
  let lo = 0;
  let hi = count - 1;
  let firstVisible = count - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const item = layouts[mid];
    if (item.top + item.height >= viewTop) {
      firstVisible = mid;
      hi = mid - 1;
    } else {
      lo = mid + 1;
    }
  }

  // Advance until page top > viewBottom
  let lastVisible = firstVisible;
  while (lastVisible + 1 < count && layouts[lastVisible + 1].top <= viewBottom) {
    lastVisible += 1;
  }

  return {
    startIndex: Math.max(0, firstVisible - overscan),
    endIndex: Math.min(count - 1, lastVisible + overscan),
  };
}

function findAnchorPageIndex(layouts: PdfPageLayout[], docY: number): number {
  let lo = 0;
  let hi = layouts.length - 1;
  let candidate = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (layouts[mid].top <= docY) {
      candidate = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return candidate;
}

/**
 * Computes scrollLeft/scrollTop after zoom so the exact page coordinate under
 * `(cursorX, cursorY)` remains stationary despite fixed page gaps and centered pages.
 */
export function computeCursorCenteredScroll(params: {
  prevLayout: PdfDocumentLayout;
  nextLayout: PdfDocumentLayout;
  viewportWidth: number;
  scrollLeft: number;
  scrollTop: number;
  cursorX: number;
  cursorY: number;
}): { scrollLeft: number; scrollTop: number } {
  const { prevLayout, nextLayout, viewportWidth, scrollLeft, scrollTop, cursorX, cursorY } =
    params;
  if (prevLayout.layouts.length === 0 || nextLayout.layouts.length === 0) {
    return { scrollLeft: 0, scrollTop: 0 };
  }

  const docY = scrollTop + cursorY;
  const pageIdx = findAnchorPageIndex(prevLayout.layouts, docY);
  const prevPage = prevLayout.layouts[pageIdx];
  const nextPage = nextLayout.layouts[pageIdx];

  // Vertical anchor relative to the page box (preserves fixed gap offsets on multi-page docs)
  const relY = (docY - prevPage.top) / prevPage.height;
  const newDocY = nextPage.top + relY * nextPage.height;
  const nextScrollTop = Math.max(0, Math.round(newDocY - cursorY));

  // Horizontal anchor relative to the centered page left edge
  const prevStageWidth = computeStageWidth(prevLayout.maxPageWidth, viewportWidth);
  const nextStageWidth = computeStageWidth(nextLayout.maxPageWidth, viewportWidth);
  const prevPageLeft = (prevStageWidth - prevPage.width) / 2;
  const nextPageLeft = (nextStageWidth - nextPage.width) / 2;
  const docX = scrollLeft + cursorX;
  const relX = (docX - prevPageLeft) / prevPage.width;
  const newDocX = nextPageLeft + relX * nextPage.width;
  const nextScrollLeft = Math.max(0, Math.round(newDocX - cursorX));

  return {
    scrollLeft: nextScrollLeft,
    scrollTop: nextScrollTop,
  };
}

function devicePixels(cssWidth: number, devicePixelRatio: number): number {
  const dpr = Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1;
  return Math.round(cssWidth * dpr);
}

/** One pixel of the picture for each pixel of the screen, so that nothing has to be resized. */
export function exactPixelWidth(cssWidth: number, devicePixelRatio: number): number {
  const width = devicePixels(cssWidth, devicePixelRatio);
  return Math.max(MIN_RENDER_WIDTH_PX, Math.min(MAX_RENDER_WIDTH_PX, width));
}

export function computeHiDpiPixelWidth(
  cssWidth: number,
  devicePixelRatio: number,
): number {
  const raw = devicePixels(cssWidth, devicePixelRatio);
  const step = raw > 1024 ? 64 : 16;
  const quantized = Math.ceil(raw / step) * step;
  return Math.max(MIN_RENDER_WIDTH_PX, Math.min(MAX_RENDER_WIDTH_PX, quantized));
}

export function orderLayoutsFromViewportCenter(
  layouts: readonly PdfPageLayout[],
  scrollTop: number,
  viewportHeight: number,
): PdfPageLayout[] {
  if (layouts.length <= 1) return [...layouts];
  const effectiveHeight =
    viewportHeight > 0 ? viewportHeight : DEFAULT_VIEWPORT_HEIGHT;
  const viewportCenter = Math.max(0, scrollTop) + effectiveHeight / 2;
  return [...layouts].sort((a, b) => {
    const distA = Math.abs(a.top + a.height / 2 - viewportCenter);
    const distB = Math.abs(b.top + b.height / 2 - viewportCenter);
    return distA - distB || a.pageIndex - b.pageIndex;
  });
}

/**
 * Whether the backend skipped a request because newer ones had arrived. The page may still be
 * visible, in which case it has to be asked for again.
 */
export function isSupersededError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return message.includes("superseded");
}

export function releaseObjectUrl(url: string): void {
  if (
    typeof url === "string" &&
    url.startsWith("blob:") &&
    typeof URL !== "undefined" &&
    typeof URL.revokeObjectURL === "function"
  ) {
    try {
      URL.revokeObjectURL(url);
    } catch {
      // Ignore already-revoked blob URLs.
    }
  }
}

export function releaseRenderedPage(page: RenderedPdfPage): void {
  if (page.dataUrl) {
    releaseObjectUrl(page.dataUrl);
  }
}

function scheduleReleaseRenderedPage(page: RenderedPdfPage): void {
  if (!page.dataUrl.startsWith("blob:")) return;
  if (typeof setTimeout === "function") {
    setTimeout(() => releaseRenderedPage(page), 60);
  } else {
    releaseRenderedPage(page);
  }
}

export function estimateDecodedBitmapBytes(page: Pick<RenderedPdfPage, "width" | "height">): number {
  return Math.max(1, page.width) * Math.max(1, page.height) * 4;
}

export function bookmarkDestinationToScrollTop(
  layouts: PdfPageLayout[],
  pages: PdfPageDimension[],
  pageIndex: number | null,
  yPt: number | null,
): number | null {
  if (pageIndex === null) return null;
  const pageLayout = layouts[pageIndex];
  const pageDim = pages[pageIndex];
  if (!pageLayout || !pageDim) return null;

  let offsetPx = 0;
  if (yPt !== null && Number.isFinite(yPt) && pageDim.heightPt > 0) {
    const fractionFromTop = Math.max(
      0,
      Math.min(1, (pageDim.heightPt - yPt) / pageDim.heightPt),
    );
    offsetPx = fractionFromTop * pageLayout.height;
  }

  return Math.max(0, Math.round(pageLayout.top + offsetPx));
}

export function scrollTopToBookmarkLocation(
  layouts: PdfPageLayout[],
  pages: PdfPageDimension[],
  scrollTop: number,
): { pageIndex: number; yPt: number | null } | null {
  if (pages.length === 0 || layouts.length === 0) return null;
  const probeY = scrollTop + 24;
  let targetPageIndex = 0;
  for (let i = 0; i < layouts.length; i += 1) {
    const layout = layouts[i];
    if (layout.top + layout.height >= probeY) {
      targetPageIndex = i;
      break;
    }
    targetPageIndex = i;
  }

  const pageLayout = layouts[targetPageIndex];
  const pageDim = pages[targetPageIndex];
  let yPt: number | null = null;
  if (pageLayout && pageDim && pageLayout.height > 0) {
    const offsetInPagePx = Math.max(
      0,
      Math.min(pageLayout.height, scrollTop - pageLayout.top),
    );
    const rawY = pageDim.heightPt * (1 - offsetInPagePx / pageLayout.height);
    yPt = Math.round(rawY * 10) / 10;
  }

  return { pageIndex: targetPageIndex, yPt };
}

export interface BoundedPageCacheOptions {
  maxEntries?: number;
  minEntries?: number;
  maxDecodedBytes?: number;
  onReleasePage?: (page: RenderedPdfPage) => void;
}

export class BoundedPageCache {
  private maxEntries: number;
  private minEntries: number;
  private readonly configuredMaxEntries: number;
  private readonly configuredMinEntries: number;
  private readonly maxDecodedBytes: number;
  private readonly onReleasePage: (page: RenderedPdfPage) => void;
  private readonly entries = new Map<string, RenderedPdfPage>();
  private readonly latestByPage = new Map<number, RenderedPdfPage>();
  private decodedBytesTotal = 0;

  constructor(options: number | BoundedPageCacheOptions = {}) {
    const resolved: BoundedPageCacheOptions =
      typeof options === "number" ? { maxEntries: options } : options;
    this.maxEntries = Math.max(1, resolved.maxEntries ?? MAX_RENDERED_PAGE_CACHE);
    this.minEntries = Math.max(
      1,
      Math.min(this.maxEntries, resolved.minEntries ?? MIN_RENDERED_PAGE_CACHE),
    );
    this.configuredMaxEntries = this.maxEntries;
    this.configuredMinEntries = this.minEntries;
    this.maxDecodedBytes = Math.max(
      1,
      resolved.maxDecodedBytes ?? MAX_RENDERED_PAGE_DECODED_BYTES,
    );
    this.onReleasePage = resolved.onReleasePage ?? releaseRenderedPage;
  }

  get size(): number {
    return this.entries.size;
  }

  get totalDecodedBytes(): number {
    return this.decodedBytesTotal;
  }

  /**
   * Makes room for the pages the viewer shows right now. They must all stay, however many fit on
   * the screen, or some of them would be blank.
   */
  reserve(visiblePages: number): void {
    this.maxEntries = Math.max(this.configuredMaxEntries, visiblePages);
    this.minEntries = Math.max(this.configuredMinEntries, visiblePages);
  }

  private key(pageIndex: number, pixelWidth: number): string {
    return `${pageIndex}@${pixelWidth}`;
  }

  hasAny(pageIndex: number): boolean {
    return this.latestByPage.has(pageIndex);
  }

  getExact(pageIndex: number, pixelWidth: number): RenderedPdfPage | undefined {
    const k = this.key(pageIndex, pixelWidth);
    const hit = this.entries.get(k);
    if (hit) {
      // Refresh LRU recency
      this.entries.delete(k);
      this.entries.set(k, hit);
    }
    return hit;
  }

  getBestForPage(pageIndex: number, targetPixelWidth: number): RenderedPdfPage | undefined {
    return this.getExact(pageIndex, targetPixelWidth) ?? this.latestByPage.get(pageIndex);
  }

  set(pageIndex: number, pixelWidth: number, rendered: RenderedPdfPage): void {
    // Supersede any previous zoom resolution for this same pageIndex so zooming
    // never accumulates multiple stale multi-megapixel bitmaps of the same page.
    for (const [existingKey, existingEntry] of [...this.entries.entries()]) {
      if (existingEntry.pageIndex === pageIndex) {
        this.entries.delete(existingKey);
        this.decodedBytesTotal = Math.max(
          0,
          this.decodedBytesTotal - estimateDecodedBitmapBytes(existingEntry),
        );
        if (existingEntry !== rendered) {
          if (this.onReleasePage === releaseRenderedPage) {
            scheduleReleaseRenderedPage(existingEntry);
          } else {
            this.onReleasePage(existingEntry);
          }
        }
      }
    }

    const k = this.key(pageIndex, pixelWidth);
    this.entries.set(k, rendered);
    this.latestByPage.set(pageIndex, rendered);
    this.decodedBytesTotal += estimateDecodedBitmapBytes(rendered);

    while (
      this.entries.size > this.maxEntries ||
      (this.entries.size > this.minEntries &&
        this.decodedBytesTotal > this.maxDecodedBytes)
    ) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) break;
      const evicted = this.entries.get(oldestKey);
      this.entries.delete(oldestKey);
      if (evicted) {
        this.decodedBytesTotal = Math.max(
          0,
          this.decodedBytesTotal - estimateDecodedBitmapBytes(evicted),
        );
        if (this.latestByPage.get(evicted.pageIndex) === evicted) {
          this.latestByPage.delete(evicted.pageIndex);
        }
        if (evicted !== rendered) {
          this.onReleasePage(evicted);
        }
      }
    }
  }

  clear(): void {
    for (const entry of this.entries.values()) {
      this.onReleasePage(entry);
    }
    this.entries.clear();
    this.latestByPage.clear();
    this.decodedBytesTotal = 0;
  }
}

/** How much one turn of the wheel changes the zoom, at least one percent. */
export function wheelZoomDelta(deltaY: number): number {
  return Math.round(-deltaY * 0.12) || (deltaY < 0 ? 1 : -1);
}

/**
 * Where to scroll so that a part of a page can be seen. The horizontal position only changes when
 * the part is outside the visible width.
 */
export function computeRevealScroll(params: {
  layout: PdfDocumentLayout;
  pageIndex: number;
  rect: PdfNormalizedRect | undefined;
  viewportWidth: number;
  scrollLeft: number;
}): { scrollTop: number; scrollLeft: number } | null {
  const { layout, pageIndex, rect, viewportWidth, scrollLeft } = params;
  const page = layout.layouts[pageIndex];
  if (!page) return null;
  const scrollTop = Math.max(0, Math.round(page.top + (rect?.top ?? 0) * page.height - 120));
  if (!rect || viewportWidth <= 0) return { scrollTop, scrollLeft };

  const pageLeft = (computeStageWidth(layout.maxPageWidth, viewportWidth) - page.width) / 2;
  const left = pageLeft + rect.left * page.width;
  const right = left + rect.width * page.width;
  const isVisible = left >= scrollLeft && right <= scrollLeft + viewportWidth;
  return {
    scrollTop,
    scrollLeft: isVisible ? scrollLeft : Math.max(0, Math.round(left - viewportWidth / 3)),
  };
}

const MAX_CACHED_CONTENT_PAGES = 32;

/** Keeps the content of one page, and forgets the page stored longest ago when there are many. */
export function setBoundedPageEntry<T>(
  entries: Map<number, T>,
  pageIndex: number,
  value: T,
  maxPages = MAX_CACHED_CONTENT_PAGES,
): void {
  entries.delete(pageIndex);
  entries.set(pageIndex, value);
  while (entries.size > maxPages) {
    const oldest = entries.keys().next().value;
    if (oldest === undefined) break;
    entries.delete(oldest);
  }
}

/** The items of each page that has any, in their original order. */
export function groupByPage<T extends { pageIndex: number }>(items: T[]): Map<number, T[]> {
  const byPage = new Map<number, T[]>();
  for (const item of items) {
    const onPage = byPage.get(item.pageIndex);
    if (onPage) onPage.push(item);
    else byPage.set(item.pageIndex, [item]);
  }
  return byPage;
}
