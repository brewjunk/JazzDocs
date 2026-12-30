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

/**
 * The size of one page, so that two of them fit on the screen side by side. The height follows from
 * the width as it does in a rendered page, so that its picture is not stretched by a pixel.
 */
export function paperSize(shape: number, screen: BookSize, zoom: number): BookSize {
  const height = Math.max(
    2,
    Math.min(screen.height - ROOM_ABOVE, (screen.width - ROOM_BESIDE) / 2 / shape),
  );
  const width = Math.max(2, Math.round((height * shape * zoom) / 2) * 2);
  return { width, height: Math.max(2, Math.round(width / shape)) };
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

/** Two pages are shown, and the pages of three spreads are ready to turn. */
const SHOWN_PAGES = 2;
const TURNING_PICTURES = 6;
/** The part of the limit that the shown pages always leave to the turning pictures. */
const KEPT_FOR_TURNING = 1 / 8;
/** The sizes of pictures are rounded to whole pixels. */
const ROUNDING_BYTES = 256 * 1024;

/** How many bytes the picture of one shown page may take. */
export function maxShownPageBytes(maxBytes: number): number {
  return (maxBytes * (1 - KEPT_FOR_TURNING)) / SHOWN_PAGES;
}

/**
 * How large the pictures for turning are, compared with the paper on the screen. With `most`,
 * they and the shown pages just stay within the limit. `scale` is the one to use.
 */
export function turningPictureScale(
  paperBytes: number,
  /** The picture of the largest shown page. It can have less detail than the paper. */
  shownPageBytes: number,
  maxBytes: number,
): { scale: number; most: number } {
  const fittingBeside = (shownBytes: number, limit: number) =>
    Math.sqrt(
      Math.max(0, limit - shownBytes * SHOWN_PAGES) / (Math.max(1, paperBytes) * TURNING_PICTURES),
    );
  const most = fittingBeside(shownPageBytes, maxBytes - ROUNDING_BYTES);
  const usual = Math.max(0.25, fittingBeside(paperBytes, maxBytes));
  return { scale: Math.min(1, usual, most), most };
}

/** The shade where the pages meet: how dark it is at each distance from the spine. */
export const SPINE_SHADE = {
  color: [30, 22, 10],
  /** Distance in page widths, and opacity. */
  stops: [
    [0, 0.42],
    [0.006, 0.3],
    [0.02, 0.17],
    [0.05, 0.08],
    [0.1, 0.03],
    [0.17, 0],
  ],
} as const;

export function spineShadeCss(side: "left" | "right"): string {
  const [r, g, b] = SPINE_SHADE.color;
  const stops = SPINE_SHADE.stops.map(
    ([at, opacity]) => `rgba(${r}, ${g}, ${b}, ${opacity}) ${at * 100}%`,
  );
  return `linear-gradient(to ${side === "right" ? "right" : "left"}, ${stops.join(", ")})`;
}
