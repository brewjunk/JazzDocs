import type { PdfNormalizedPoint } from "./ipc";

/** One movement of the eraser over a page. */
export interface EraserSweep {
  from: PdfNormalizedPoint;
  to: PdfNormalizedPoint;
  /** How far from its center line a stroke is erased, in the same unit as `page`. */
  reach: number;
  page: { width: number; height: number };
}

type Range = [start: number, end: number];

/** A shorter rest would only be a dot. A shorter cut is a rounding error. */
const MIN_REST = 1;
const MIN_CUT = 0.01;

/** Which part of the line from `a` to `b` lies within reach, from 0 at `a` to 1 at `b`. */
function erasedRange(
  a: PdfNormalizedPoint,
  b: PdfNormalizedPoint,
  { from, to, reach, page }: EraserSweep,
): Range | null {
  const ax = (a.x - from.x) * page.width;
  const ay = (a.y - from.y) * page.height;
  const dx = (b.x - a.x) * page.width;
  const dy = (b.y - a.y) * page.height;
  const sweepX = (to.x - from.x) * page.width;
  const sweepY = (to.y - from.y) * page.height;
  const sweepLength = Math.hypot(sweepX, sweepY);
  const ranges: Range[] = [];
  const add = (start: number, end: number) => {
    if (start <= end && end >= 0 && start <= 1) ranges.push([Math.max(0, start), Math.min(1, end)]);
  };

  // The swept area is a circle at each end, and a rectangle between them.
  for (const [cx, cy] of [
    [0, 0],
    [sweepX, sweepY],
  ]) {
    const px = ax - cx;
    const py = ay - cy;
    const c = px * px + py * py - reach * reach;
    const lengthSquared = dx * dx + dy * dy;
    if (lengthSquared === 0) {
      if (c <= 0) add(0, 1);
      continue;
    }
    const half = px * dx + py * dy;
    const root = half * half - lengthSquared * c;
    if (root < 0) continue;
    add((-half - Math.sqrt(root)) / lengthSquared, (-half + Math.sqrt(root)) / lengthSquared);
  }
  if (sweepLength > 0) {
    const ux = sweepX / sweepLength;
    const uy = sweepY / sweepLength;
    const along = within(ax * ux + ay * uy, dx * ux + dy * uy, 0, sweepLength);
    const across = within(ay * ux - ax * uy, dy * ux - dx * uy, -reach, reach);
    if (along && across) add(Math.max(along[0], across[0]), Math.min(along[1], across[1]));
  }
  if (ranges.length === 0) return null;
  // The swept area has no dents, so the line is in it only once.
  return [Math.min(...ranges.map(([start]) => start)), Math.max(...ranges.map(([, end]) => end))];
}

/** Where `start + t * step` is between `min` and `max`. */
function within(start: number, step: number, min: number, max: number): Range | null {
  if (step === 0) return start >= min && start <= max ? [-Infinity, Infinity] : null;
  const first = (min - start) / step;
  const second = (max - start) / step;
  return [Math.min(first, second), Math.max(first, second)];
}

/**
 * Rubs a part out of a stroke. Returns what is left, in pieces, or null when the eraser did not
 * touch it.
 */
export function eraseFromStroke(
  points: PdfNormalizedPoint[],
  sweep: EraserSweep,
): PdfNormalizedPoint[][] | null {
  const { page } = sweep;
  const distance = (a: PdfNormalizedPoint, b: PdfNormalizedPoint) =>
    Math.hypot((b.x - a.x) * page.width, (b.y - a.y) * page.height);
  const lengthOf = (piece: PdfNormalizedPoint[]) =>
    piece.slice(1).reduce((sum, point, i) => sum + distance(piece[i], point), 0);

  // A dot, from a click with the brush.
  if (lengthOf(points) < MIN_REST) {
    return points.some((point) => erasedRange(point, point, sweep)) ? [] : null;
  }

  const pieces: PdfNormalizedPoint[][] = [];
  let piece: PdfNormalizedPoint[] = [points[0]];
  let isTouched = false;
  for (let i = 1; i < points.length; i += 1) {
    const a = points[i - 1];
    const b = points[i];
    const range = erasedRange(a, b, sweep);
    if (!range || (range[1] - range[0]) * distance(a, b) < MIN_CUT) {
      piece.push(b);
      continue;
    }
    isTouched = true;
    const at = (t: number) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
    if (range[0] > 0) piece.push(at(range[0]));
    pieces.push(piece);
    piece = range[1] < 1 ? [at(range[1]), b] : [b];
  }
  if (!isTouched) return null;
  pieces.push(piece);
  return pieces.filter((rest) => lengthOf(rest) >= MIN_REST);
}
