import { describe, expect, it } from "vitest";
import {
  BoundedPageCache,
  computeHiDpiPixelWidth,
  computeOpeningZoom,
  computeRevealScroll,
  estimateDecodedBitmapBytes,
  groupByPage,
  isSupersededError,
  orderLayoutsFromViewportCenter,
  setBoundedPageEntry,
  wheelZoomDelta,
} from "./pdfViewport";

describe("pdfViewport memory and render prioritization", () => {
  it("supersedes previous zoom widths for the same page and revokes evicted blob URLs under a decoded-byte budget", () => {
    const released: string[] = [];
    // Budget: 30 MB decoded RGBA (~3 pages at 1600x1200x4 = 7.68 MB each)
    const cache = new BoundedPageCache({
      maxEntries: 10,
      minEntries: 2,
      maxDecodedBytes: 24 * 1024 * 1024,
      onReleasePage: (page) => released.push(page.dataUrl),
    });

    cache.set(0, 800, {
      pageIndex: 0,
      width: 800,
      height: 1000,
      dataUrl: "blob:http://tauri.localhost/p0-800",
    });
    // Re-rendering page 0 at 1600px immediately supersedes and releases p0-800
    cache.set(0, 1600, {
      pageIndex: 0,
      width: 1600,
      height: 2000,
      dataUrl: "blob:http://tauri.localhost/p0-1600",
    });
    expect(cache.size).toBe(1);
    expect(released).toEqual(["blob:http://tauri.localhost/p0-800"]);

    // Adding more high-res pages evicts oldest LRU pages to stay within 24 MB decoded budget
    cache.set(1, 1600, {
      pageIndex: 1,
      width: 1600,
      height: 2000,
      dataUrl: "blob:http://tauri.localhost/p1-1600",
    });
    cache.set(2, 1600, {
      pageIndex: 2,
      width: 1600,
      height: 2000,
      dataUrl: "blob:http://tauri.localhost/p2-1600",
    });

    // Each 1600x2000 RGBA bitmap is 12.8 MB; 2 pages = 25.6 MB (minEntries = 2), so page 0 was evicted
    expect(cache.size).toBe(2);
    expect(cache.hasAny(0)).toBe(false);
    expect(released).toContain("blob:http://tauri.localhost/p0-1600");
    expect(cache.totalDecodedBytes).toBe(
      2 * estimateDecodedBitmapBytes({ width: 1600, height: 2000 }),
    );

    cache.clear();
    expect(cache.size).toBe(0);
    expect(cache.totalDecodedBytes).toBe(0);
    expect(released).toContain("blob:http://tauri.localhost/p1-1600");
    expect(released).toContain("blob:http://tauri.localhost/p2-1600");
  });

  it("caps HiDPI render width at crisp 2240px Retina resolution and quantizes high-zoom steps by 64px", () => {
    expect(computeHiDpiPixelWidth(816, 2)).toBe(1664);
    expect(computeHiDpiPixelWidth(2400, 2)).toBe(2240);
  });

  it("orders visible layouts from viewport center outward so on-screen pages render before overscan", () => {
    const layouts = [
      { pageIndex: 10, top: 10000, width: 800, height: 1000 },
      { pageIndex: 11, top: 11016, width: 800, height: 1000 },
      { pageIndex: 12, top: 12032, width: 800, height: 1000 },
      { pageIndex: 13, top: 13048, width: 800, height: 1000 },
      { pageIndex: 14, top: 14064, width: 800, height: 1000 },
    ];
    // Viewport centered on page 12 (top 12032..13032)
    const ordered = orderLayoutsFromViewportCenter(layouts, 12132, 800);
    expect(ordered[0].pageIndex).toBe(12);
    expect([ordered[1].pageIndex, ordered[2].pageIndex].sort()).toEqual([11, 13]);
  });

  it("keeps every visible page, however many there are, and shrinks back afterwards", () => {
    const cache = new BoundedPageCache({ maxEntries: 2, minEntries: 1 });
    const add = (pageIndex: number) =>
      cache.set(pageIndex, 100, { pageIndex, width: 100, height: 100, dataUrl: `data:p${pageIndex}` });
    cache.reserve(4);
    [0, 1, 2, 3].forEach(add);
    expect([0, 1, 2, 3].every((page) => cache.hasAny(page))).toBe(true);
    cache.reserve(1);
    add(4);
    expect(cache.size).toBe(2);
  });

  it("tells a skipped request from a failed one", () => {
    expect(isSupersededError(new Error("PDF error: PDF page render superseded"))).toBe(true);
    expect(isSupersededError("PDF error: PDF page text extraction superseded")).toBe(true);
    expect(isSupersededError(new Error("Failed to render page 0"))).toBe(false);
  });
});

describe("Opening zoom", () => {
  // A Letter page is 612pt wide, which is 816px at 100%. 48px stay free beside it.
  const letter = [{ pageIndex: 0, widthPt: 612, heightPt: 792 }];
  const receipt = [{ pageIndex: 0, widthPt: 150, heightPt: 400 }];

  it("never opens a PDF Document above 100%", () => {
    expect(computeOpeningZoom(letter, 3840)).toBe(100);
    expect(computeOpeningZoom(receipt, 1120)).toBe(100);
  });

  it("fits a page that is wider than the window to the width", () => {
    expect(computeOpeningZoom(letter, 456)).toBe(50);
    expect(computeOpeningZoom(letter, 864)).toBe(100);
    expect(computeOpeningZoom(letter, 855)).toBe(99);
  });

  it("opens at 100% while the width of the window is not known", () => {
    expect(computeOpeningZoom(letter, 0)).toBe(100);
  });
});

describe("Zooming and scrolling", () => {
  it("zooms in when the wheel turns up, by at least one percent", () => {
    expect(wheelZoomDelta(-100)).toBe(12);
    expect(wheelZoomDelta(100)).toBe(-12);
    expect(wheelZoomDelta(-1)).toBe(1);
    expect(wheelZoomDelta(1)).toBe(-1);
  });

  const layout = {
    totalHeight: 2000,
    maxPageWidth: 1000,
    layouts: [
      { pageIndex: 0, top: 0, width: 1000, height: 1000 },
      { pageIndex: 1, top: 1000, width: 1000, height: 1000 },
    ],
  };
  const reveal = (pageIndex: number, left: number, top: number, scrollLeft: number) =>
    computeRevealScroll({
      layout,
      pageIndex,
      rect: { left, top, width: 0.1, height: 0.02 },
      viewportWidth: 600,
      scrollLeft,
    });

  it("scrolls down to a part of a page and not sideways when it is visible", () => {
    expect(reveal(1, 0.1, 0.5, 30)).toEqual({ scrollTop: 1380, scrollLeft: 30 });
  });

  it("scrolls sideways when the part is outside the visible width", () => {
    // The part starts at 800px plus the space beside the page, and is shown 200px from the edge.
    const target = reveal(0, 0.8, 0, 0);
    expect(target?.scrollTop).toBe(0);
    expect(target?.scrollLeft).toBeGreaterThanOrEqual(600);
    expect(target?.scrollLeft).toBeLessThanOrEqual(650);
  });

  it("goes nowhere for a page that does not exist", () => {
    expect(reveal(5, 0.1, 0.5, 0)).toBeNull();
  });

  it("forgets the page content stored longest ago", () => {
    const entries = new Map<number, string>();
    setBoundedPageEntry(entries, 1, "a", 2);
    setBoundedPageEntry(entries, 2, "b", 2);
    setBoundedPageEntry(entries, 1, "a again", 2);
    setBoundedPageEntry(entries, 3, "c", 2);
    expect([...entries]).toEqual([
      [1, "a again"],
      [3, "c"],
    ]);
  });
});

describe("Items on pages", () => {
  it("groups items by page in their original order", () => {
    const items = [
      { id: "a", pageIndex: 2 },
      { id: "b", pageIndex: 0 },
      { id: "c", pageIndex: 2 },
    ];
    expect([...groupByPage(items)]).toEqual([
      [2, [items[0], items[2]]],
      [0, [items[1]]],
    ]);
  });
});
