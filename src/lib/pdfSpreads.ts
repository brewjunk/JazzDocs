/**
 * The order of pages in Reading Mode. Spread 0 is the front cover with page 1 alone on the right.
 * After it come pages 2 and 3, 4 and 5, and so on. Page indices count from 0.
 */
export interface PdfSpread {
  left: number | null;
  right: number | null;
}

export type SpreadSide = keyof PdfSpread;

export function spreadOfPage(pageIndex: number): number {
  return Math.floor((pageIndex + 1) / 2);
}

/** Whether both pages can be seen at once. */
export function isSameSpread(pageIndex: number, otherPageIndex: number): boolean {
  return spreadOfPage(pageIndex) === spreadOfPage(otherPageIndex);
}

export function lastSpread(pageCount: number): number {
  return Math.floor(Math.max(0, pageCount) / 2);
}

export function pagesOfSpread(spread: number, pageCount: number): PdfSpread {
  const pageAt = (index: number) => (index >= 0 && index < pageCount ? index : null);
  return { left: pageAt(spread * 2 - 1), right: pageAt(spread * 2) };
}

/** The page a spread is called by, such as when leaving Reading Mode. */
export function firstPageOfSpread(spread: number, pageCount: number): number {
  const { left, right } = pagesOfSpread(spread, pageCount);
  return left ?? right ?? 0;
}

/** Such as "2–3 of 14", or "1 of 14" for the cover. */
export function spreadLabel(spread: number, pageCount: number): string {
  const { left, right } = pagesOfSpread(spread, pageCount);
  const shown = [left, right].filter((page) => page !== null).map((page) => page + 1);
  return `${shown.join("–")} of ${pageCount}`;
}

/** How far the book lies to the side, in page widths, so that a single page is in the middle. */
export function bookShift(spread: number, pageCount: number): number {
  const { left, right } = pagesOfSpread(spread, pageCount);
  if (left === null) return -0.5;
  return right === null ? 0.5 : 0;
}

/** The pages to have ready, most urgent first: those shown, then the next, then the previous. */
export function pagesToPrepare(spread: number, pageCount: number): number[] {
  return [spread, spread + 1, spread - 1].flatMap((wanted) => {
    const { left, right } = pagesOfSpread(wanted, pageCount);
    return [left, right].filter((page) => page !== null);
  });
}
