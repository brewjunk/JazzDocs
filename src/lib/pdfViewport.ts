import type { PdfPageDimension, RenderedPdfPage } from "./ipc";

export const POINTS_TO_CSS_PX = 96 / 72;
export const PDF_MIN_ZOOM = 25;
export const PDF_MAX_ZOOM = 400;
export const PAGE_GAP_PX = 16;
export const VIEWPORT_PADDING_Y = 24;
export const VIEWPORT_PADDING_X = 48;
export const DEFAULT_VIEWPORT_HEIGHT = 800;
export const MAX_RENDERED_PAGE_CACHE = 24;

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

export function computeCursorCenteredScroll(params: {
  prevZoom: number;
  nextZoom: number;
  scrollLeft: number;
  scrollTop: number;
  cursorX: number;
  cursorY: number;
}): { scrollLeft: number; scrollTop: number } {
  const scale = params.nextZoom / params.prevZoom;
  const nextScrollLeft = (params.scrollLeft + params.cursorX) * scale - params.cursorX;
  const nextScrollTop = (params.scrollTop + params.cursorY) * scale - params.cursorY;
  return {
    scrollLeft: Math.max(0, Math.round(nextScrollLeft)),
    scrollTop: Math.max(0, Math.round(nextScrollTop)),
  };
}

export function computeHiDpiPixelWidth(
  cssWidth: number,
  devicePixelRatio: number,
): number {
  const dpr = Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1;
  const raw = Math.round(cssWidth * dpr);
  const quantized = Math.ceil(raw / 16) * 16;
  return Math.max(64, Math.min(4096, quantized));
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
        this.latestByPage.delete(evicted.pageIndex);
      }
    }
  }

  clear(): void {
    this.entries.clear();
    this.latestByPage.clear();
  }
}
