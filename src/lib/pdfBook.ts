import type { PdfPageDimension } from "./ipc";

/** How the open book of Reading Mode lies on the screen. Sizes are in CSS pixels. */
export interface BookSize {
  width: number;
  height: number;
}

const DEFAULT_PAGE: Pick<PdfPageDimension, "widthPt" | "heightPt"> = { widthPt: 612, heightPt: 792 };
const ROOM_BESIDE = 70;
const ROOM_ABOVE = 44;
/** Pages this close to the shape of the paper fill it, instead of leaving a thin margin. */
const SAME_SHAPE = 0.015;

export const MIN_BOOK_ZOOM = 1;
export const MAX_BOOK_ZOOM = 4;

/** The paper of the book has the shape that most pages have. */
export function paperShape(pages: Pick<PdfPageDimension, "widthPt" | "heightPt">[]): number {
  const counts = new Map<number, { shape: number; count: number }>();
  let common = { shape: DEFAULT_PAGE.widthPt / DEFAULT_PAGE.heightPt, count: 0 };
  for (const { widthPt, heightPt } of pages) {
    if (!(widthPt > 0) || !(heightPt > 0)) continue;
    const shape = widthPt / heightPt;
    const key = Math.round(shape * 50);
    const entry = counts.get(key) ?? { shape, count: 0 };
    entry.count += 1;
    counts.set(key, entry);
    if (entry.count > common.count) common = entry;
  }
  return common.shape;
}

/** The size of one page, so that two of them fit on the screen side by side. */
export function paperSize(shape: number, screen: BookSize, zoom: number): BookSize {
  const height = Math.max(
    2,
    Math.min(screen.height - ROOM_ABOVE, (screen.width - ROOM_BESIDE) / 2 / shape),
  );
  const even = (length: number) => Math.max(2, Math.round((length * zoom) / 2) * 2);
  return { width: even(height * shape), height: even(height) };
}

export interface PageBox extends BookSize {
  left: number;
  top: number;
}

/** Where a page lies on its paper. A page of another shape is fitted into the middle. */
export function pageBoxOn(
  paper: BookSize,
  page: Pick<PdfPageDimension, "widthPt" | "heightPt"> | undefined,
): PageBox {
  const { widthPt, heightPt } = page ?? DEFAULT_PAGE;
  const paperRatio = paper.width / paper.height;
  const ratio = widthPt > 0 && heightPt > 0 ? widthPt / heightPt : paperRatio;
  if (Math.abs(ratio / paperRatio - 1) <= SAME_SHAPE) return { left: 0, top: 0, ...paper };
  const width = Math.round(Math.min(paper.width, paper.height * ratio));
  const height = Math.round(Math.min(paper.height, paper.width / ratio));
  return {
    left: Math.round((paper.width - width) / 2),
    top: Math.round((paper.height - height) / 2),
    width,
    height,
  };
}

/** Keeps the zoomed book on the screen. */
export function clampPan(
  pan: { x: number; y: number },
  paper: BookSize,
  screen: BookSize,
  zoom: number,
): { x: number; y: number } {
  if (zoom <= MIN_BOOK_ZOOM) return { x: 0, y: 0 };
  const limit = (book: number, room: number) => Math.max(0, (book - room) / 2 + 40);
  const maxX = limit(paper.width * 2, screen.width);
  const maxY = limit(paper.height, screen.height);
  return {
    x: Math.round(Math.min(maxX, Math.max(-maxX, pan.x))),
    y: Math.round(Math.min(maxY, Math.max(-maxY, pan.y))),
  };
}

/**
 * How much smaller the pictures for turning have to be, so that they and the shown pages stay
 * within the limit.
 */
export function turningPictureScale(
  pageBytes: number,
  shownPages: number,
  turningPages: number,
  maxBytes: number,
): number {
  const room = maxBytes - pageBytes * shownPages;
  const wanted = pageBytes * turningPages;
  if (wanted <= 0 || room >= wanted) return 1;
  return Math.max(0.25, Math.sqrt(Math.max(0, room) / wanted));
}

/** The shade where the pages meet: how dark it is at each distance from the spine. */
export const SPINE_SHADE = {
  color: [30, 22, 10],
  /** Distance in page widths, and opacity. */
  stops: [
    [0, 0.3],
    [0.0125, 0.15],
    [0.047, 0.045],
    [0.104, 0],
  ],
} as const;

export function spineShadeCss(side: "left" | "right"): string {
  const [r, g, b] = SPINE_SHADE.color;
  const stops = SPINE_SHADE.stops.map(
    ([at, opacity]) => `rgba(${r}, ${g}, ${b}, ${opacity}) ${at * 100}%`,
  );
  return `linear-gradient(to ${side === "right" ? "right" : "left"}, ${stops.join(", ")})`;
}
