import { describe, expect, it } from "vitest";
import {
  bookShift,
  firstPageOfSpread,
  isSameSpread,
  lastSpread,
  pagesOfSpread,
  pagesToPrepare,
  spreadLabel,
  spreadOfPage,
} from "./pdfSpreads";

describe("The order of pages in Reading Mode", () => {
  it("starts with page 1 alone as the cover, then shows two pages at a time", () => {
    expect(pagesOfSpread(0, 6)).toEqual({ left: null, right: 0 });
    expect(pagesOfSpread(1, 6)).toEqual({ left: 1, right: 2 });
    expect(pagesOfSpread(2, 6)).toEqual({ left: 3, right: 4 });
    expect(pagesOfSpread(3, 6)).toEqual({ left: 5, right: null });
  });

  it("knows which pages can be seen at once", () => {
    expect(isSameSpread(1, 2)).toBe(true);
    expect(isSameSpread(2, 3)).toBe(false);
    expect(isSameSpread(0, 1)).toBe(false);
  });

  it.each([1, 2, 3, 6, 7, 600])("shows every page of %i exactly once", (pageCount) => {
    const shown: number[] = [];
    for (let spread = 0; spread <= lastSpread(pageCount); spread += 1) {
      const { left, right } = pagesOfSpread(spread, pageCount);
      for (const page of [left, right]) {
        if (page === null) continue;
        shown.push(page);
        expect(spreadOfPage(page)).toBe(spread);
      }
    }
    expect(shown).toEqual(Array.from({ length: pageCount }, (_, index) => index));
  });

  it("names the pages that are shown", () => {
    expect(spreadLabel(0, 6)).toBe("1 of 6");
    expect(spreadLabel(1, 6)).toBe("2–3 of 6");
    expect(spreadLabel(3, 6)).toBe("6 of 6");
    expect(firstPageOfSpread(0, 6)).toBe(0);
    expect(firstPageOfSpread(2, 6)).toBe(3);
  });

  it("puts a single page in the middle of the screen", () => {
    expect(bookShift(0, 6)).toBe(-0.5);
    expect(bookShift(1, 6)).toBe(0);
    expect(bookShift(3, 6)).toBe(0.5);
  });

  it("prepares the shown pages first, then the next and the previous ones", () => {
    expect(pagesToPrepare(5, 600)).toEqual([9, 10, 11, 12, 7, 8]);
    expect(pagesToPrepare(0, 600)).toEqual([0, 1, 2]);
    expect(pagesToPrepare(3, 6)).toEqual([5, 3, 4]);
  });
});
