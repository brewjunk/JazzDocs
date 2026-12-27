import { describe, expect, it } from "vitest";
import {
  BoundedPageCache,
  computeHiDpiPixelWidth,
  estimateDecodedBitmapBytes,
  isSupersededError,
  orderLayoutsFromViewportCenter,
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
