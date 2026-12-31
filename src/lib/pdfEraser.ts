import type { PdfNormalizedPoint } from "./ipc";

/** One movement of the eraser over a page. */
export interface EraserSweep {
  from: PdfNormalizedPoint;
  to: PdfNormalizedPoint;
  /** Half the width of the eraser, in the same unit as `page`. */
  radius: number;
  page: { width: number; height: number };
}

type Range = [start: number, end: number];

/** A shorter rest would only be a dot. A shorter cut is a rounding error. */
const MIN_REST = 1;
const MIN_CUT = 0.01;
/** The gap that a cut leaves at least, and the longest line in a flattened curve. */
const MIN_GAP = 1;
const FLAT_STEP = 3;

/** Which part of the line from `a` to `b` lies within reach, from 0 at `a` to 1 at `b`. */
function erasedRange(
  a: PdfNormalizedPoint,
  b: PdfNormalizedPoint,
  { from, to, page }: EraserSweep,
  reach: number,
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
 * The curve that `buildSmoothSvgPath` draws through these points, as short lines. The eraser has to
 * follow what the user sees, and cutting the curve must not bend the rest of it.
 */
export function flattenStroke(
  points: PdfNormalizedPoint[],
  page: { width: number; height: number },
): PdfNormalizedPoint[] {
  if (points.length < 3) return points;
  const flat = [points[0]];
  let start = points[0];
  for (let i = 1; i < points.length - 1; i += 1) {
    const control = points[i];
    const end = { x: (control.x + points[i + 1].x) / 2, y: (control.y + points[i + 1].y) / 2 };
    const length = distance(start, control, page) + distance(control, end, page);
    const steps = Math.max(1, Math.ceil(length / FLAT_STEP));
    for (let step = 1; step <= steps; step += 1) {
      const t = step / steps;
      const on = (a: number, b: number, c: number) =>
        (1 - t) * (1 - t) * a + 2 * (1 - t) * t * b + t * t * c;
      flat.push({ x: on(start.x, control.x, end.x), y: on(start.y, control.y, end.y) });
    }
    start = end;
  }
  flat.push(points[points.length - 1]);
  return flat;
}

function distance(
  a: PdfNormalizedPoint,
  b: PdfNormalizedPoint,
  page: { width: number; height: number },
): number {
  return Math.hypot((b.x - a.x) * page.width, (b.y - a.y) * page.height);
}

/**
 * Rubs a part out of a stroke of this width, which has to be flat. Returns what is left, in pieces,
 * or null when the eraser did not touch it.
 */
export function eraseFromStroke(
  points: PdfNormalizedPoint[],
  width: number,
  sweep: EraserSweep,
): PdfNormalizedPoint[][] | null {
  const { page, radius } = sweep;
  // Up to the edge of the paint, as the ends of a stroke are round.
  const reach = radius + width / 2;
  // Further out, the round ends on both sides of a cut would still meet.
  const cuttingReach = Math.sqrt(Math.max(0, reach ** 2 - ((width + MIN_GAP) / 2) ** 2));
  const lengthOf = (piece: PdfNormalizedPoint[]) =>
    piece.slice(1).reduce((sum, point, i) => sum + distance(piece[i], point, page), 0);

  // A dot, from a click with the brush.
  if (lengthOf(points) < MIN_REST) {
    return points.some((point) => erasedRange(point, point, sweep, reach)) ? [] : null;
  }

  // Positions along the stroke: 2.5 is halfway between the points 2 and 3.
  const end = points.length - 1;
  const cuts: { start: number; end: number; isDeep: boolean }[] = [];
  for (let i = 0; i < end; i += 1) {
    const [a, b] = [points[i], points[i + 1]];
    const range = erasedRange(a, b, sweep, reach);
    if (!range || (range[1] - range[0]) * distance(a, b, page) < MIN_CUT) continue;
    const isDeep = erasedRange(a, b, sweep, cuttingReach) !== null;
    const previous = cuts[cuts.length - 1];
    if (previous && range[0] === 0 && previous.end === i) {
      previous.end = i + range[1];
      previous.isDeep ||= isDeep;
    } else {
      cuts.push({ start: i + range[0], end: i + range[1], isDeep });
    }
  }
  const made = cuts.filter((cut) => cut.isDeep || cut.start === 0 || cut.end === end);
  if (made.length === 0) return null;

  const at = (position: number): PdfNormalizedPoint => {
    const i = Math.min(Math.floor(position), end - 1);
    const t = position - i;
    const [a, b] = [points[i], points[i + 1]];
    return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
  };
  const between = (from: number, to: number) => [
    at(from),
    ...points.slice(Math.floor(from) + 1, Math.ceil(to)),
    at(to),
  ];
  return [...made.map((cut) => cut.start), end]
    .map((to, i) => [i === 0 ? 0 : made[i - 1].end, to] as const)
    .filter(([from, to]) => to > from)
    .map(([from, to]) => between(from, to))
    .filter((piece) => lengthOf(piece) >= MIN_REST);
}
