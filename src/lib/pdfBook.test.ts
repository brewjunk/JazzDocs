import { describe, expect, it } from "vitest";
import { clampPan, maxShownPageBytes, pageBoxOn, paperShape, paperSize, turningPictureScale } from "./pdfBook";
import { marksKey, wrapText } from "./pdfPagePicture";

const A4 = { widthPt: 595, heightPt: 842 };
const LANDSCAPE = { widthPt: 842, heightPt: 595 };

describe("The open book of Reading Mode", () => {
  it("has the shape of most pages, not of an odd cover", () => {
    expect(paperShape([LANDSCAPE, A4, A4, A4])).toBeCloseTo(595 / 842);
    expect(paperShape([])).toBeCloseTo(612 / 792);
  });

  it.each([
    ["a wide screen", { width: 3440, height: 1440 }],
    ["a laptop", { width: 1366, height: 768 }],
    ["an upright tablet", { width: 800, height: 1280 }],
  ])("fits two pages on %s", (_, screen) => {
    const paper = paperSize(595 / 842, screen, 1);
    expect(paper.width * 2).toBeLessThanOrEqual(screen.width);
    expect(paper.height).toBeLessThanOrEqual(screen.height);
    expect(paper.width / paper.height).toBeCloseTo(595 / 842, 1);
  });

  it("fits a page of another shape into the middle of its paper", () => {
    const paper = { width: 600, height: 850 };
    expect(pageBoxOn(paper, A4)).toEqual({ left: 0, top: 0, ...paper });
    const box = pageBoxOn(paper, LANDSCAPE);
    expect(box.width).toBe(600);
    expect(box.left).toBe(0);
    expect(box.top * 2 + box.height).toBeCloseTo(850, -1);
    expect(box.width / box.height).toBeCloseTo(842 / 595, 1);
  });

  it("only moves when it is zoomed, and stays on the screen", () => {
    const paper = { width: 1200, height: 1700 };
    const screen = { width: 1400, height: 900 };
    expect(clampPan({ x: 500, y: 500 }, paper, screen, 1)).toEqual({ x: 0, y: 0 });
    expect(clampPan({ x: 5000, y: -5000 }, paper, screen, 2)).toEqual({ x: 540, y: -440 });
  });

  it("uses smaller pictures for turning when memory is short", () => {
    const MB = 1024 * 1024;
    expect(turningPictureScale(5 * MB, 5 * MB, 96 * MB).scale).toBe(1);
    const { scale } = turningPictureScale(13 * MB, 13 * MB, 96 * MB);
    expect(scale).toBeLessThan(1);
    expect(13 * 2 + 13 * 6 * scale ** 2).toBeLessThanOrEqual(96);
  });

  it("can always turn a page, also beside the largest pages", () => {
    const MB = 1024 * 1024;
    const shown = maxShownPageBytes(96 * MB);
    const paper = 200 * MB;
    const { scale } = turningPictureScale(paper, shown, 96 * MB);
    expect(scale).toBeGreaterThan(0.05);
    expect(shown * 2 + paper * 6 * scale ** 2).toBeLessThanOrEqual(96 * MB);
  });
});

describe("The picture of a page that turns", () => {
  it("is painted again when a Note is added or its text changes", () => {
    const note = {
      id: "a1",
      kind: "note" as const,
      pageIndex: 0,
      rects: [{ left: 0.1, top: 0.1, width: 0, height: 0 }],
      color: "#FFD54F",
      quotedText: "",
      note: "",
    };
    const empty = { annotations: [], images: [], fields: [] };
    const keys = [
      marksKey(empty),
      marksKey({ ...empty, annotations: [note] }),
      marksKey({ ...empty, annotations: [{ ...note, note: "For the exam" }] }),
    ];
    expect(new Set(keys).size).toBe(3);
  });

  it("wraps text like a text box, also words that are too long", () => {
    const measure = (text: string) => text.length;
    expect(wrapText("one two three", 8, measure)).toEqual(["one two ", "three"]);
    expect(wrapText("abcdefghij", 4, measure)).toEqual(["abcd", "efgh", "ij"]);
    expect(wrapText("a\n\nb", 4, measure)).toEqual(["a", "", "b"]);
  });
});
