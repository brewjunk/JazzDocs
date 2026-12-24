import type { PdfPageDimension, RenderedPdfPage } from "./ipc";

export const POINTS_TO_CSS_PX = 96 / 72;
export const PDF_MIN_ZOOM = 25;
export const PDF_MAX_ZOOM = 400;
export const PAGE_GAP_PX = 16;
export const VIEWPORT_PADDING_Y = 24;
export const VIEWPORT_PADDING_X = 48;
export const DEFAULT_VIEWPORT_HEIGHT = 800;
export const MAX_RENDERED_PAGE_CACHE = 24;
export const MIN_RENDER_WIDTH_PX = 64;
export const MAX_RENDER_WIDTH_PX = 4096;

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

export function computeFitWidthZoom(
  pages: PdfPageDimension[],
  viewportWidth: number,
): number {
  if (pages.length === 0 || viewportWidth <= VIEWPORT_PADDING_X) {
    return 100;
  }
  const baseWidthPx = pages[0].widthPt * POINTS_TO_CSS_PX;
  if (baseWidthPx <= 0) return 100;
  const availableWidth = viewportWidth - VIEWPORT_PADDING_X;
  return clampPdfZoom((availableWidth / baseWidthPx) * 100);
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

export function computeHiDpiPixelWidth(
  cssWidth: number,
  devicePixelRatio: number,
): number {
  const dpr = Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1;
  const raw = Math.round(cssWidth * dpr);
  const quantized = Math.ceil(raw / 16) * 16;
  return Math.max(MIN_RENDER_WIDTH_PX, Math.min(MAX_RENDER_WIDTH_PX, quantized));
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

export class BoundedPageCache {
  private readonly maxEntries: number;
  private readonly entries = new Map<string, RenderedPdfPage>();
  private readonly latestByPage = new Map<number, RenderedPdfPage>();

  constructor(maxEntries = MAX_RENDERED_PAGE_CACHE) {
    this.maxEntries = maxEntries;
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
    const k = this.key(pageIndex, pixelWidth);
    this.entries.delete(k);
    this.entries.set(k, rendered);
    this.latestByPage.set(pageIndex, rendered);

    while (this.entries.size > this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) break;
      const evicted = this.entries.get(oldestKey);
      this.entries.delete(oldestKey);
      if (evicted && this.latestByPage.get(evicted.pageIndex) === evicted) {
        let fallback: RenderedPdfPage | undefined;
        for (const entry of this.entries.values()) {
          if (entry.pageIndex === evicted.pageIndex) {
            fallback = entry;
          }
        }
        if (fallback) {
          this.latestByPage.set(evicted.pageIndex, fallback);
        } else {
          this.latestByPage.delete(evicted.pageIndex);
        }
      }
    }
  }

  clear(): void {
    this.entries.clear();
    this.latestByPage.clear();
  }
}
