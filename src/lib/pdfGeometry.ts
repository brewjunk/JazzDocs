import type { PdfNormalizedPoint, PdfNormalizedRect } from "./ipc";

export function nextUniqueId(
  prefix: string,
  existingIds: Iterable<string>,
): string {
  const used = new Set(existingIds);
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    let candidate = `${prefix}-${crypto.randomUUID()}`;
    while (used.has(candidate)) {
      candidate = `${prefix}-${crypto.randomUUID()}`;
    }
    return candidate;
  }
  let seq = used.size + 1;
  while (used.has(`${prefix}-${seq}`)) {
    seq += 1;
  }
  return `${prefix}-${seq}`;
}

export function clampNormalizedRect(
  rect: PdfNormalizedRect,
  minWidth: number,
  minHeight: number,
): PdfNormalizedRect {
  const width = Math.max(minWidth, Math.min(0.96, rect.width));
  const height = Math.max(minHeight, Math.min(0.96, rect.height));
  const left = Math.max(0.01, Math.min(0.99 - width, rect.left));
  const top = Math.max(0.01, Math.min(0.99 - height, rect.top));
  return { left, top, width, height };
}

export function clampNormalizedResizeRect(
  origin: PdfNormalizedRect,
  nextWidth: number,
  nextHeight: number,
  minWidth: number,
  minHeight: number,
): PdfNormalizedRect {
  const maxWidth = Math.max(minWidth, 0.99 - origin.left);
  const maxHeight = Math.max(minHeight, 0.99 - origin.top);
  return {
    left: origin.left,
    top: origin.top,
    width: Math.max(minWidth, Math.min(maxWidth, nextWidth)),
    height: Math.max(minHeight, Math.min(maxHeight, nextHeight)),
  };
}

/** Brings any number of degrees into the range from 0 to 359. */
export function normalizeRotationDegrees(degrees: number): number {
  const mod = Math.round(degrees) % 360;
  return mod < 0 ? mod + 360 : mod;
}

export function isSideways(degrees: number): boolean {
  return normalizeRotationDegrees(degrees) % 180 !== 0;
}

/** Where a point on a page ends up when the page is turned clockwise in steps of 90 degrees. */
export function rotateNormalizedPoint(
  { x, y }: PdfNormalizedPoint,
  degrees: number,
): PdfNormalizedPoint {
  switch (normalizeRotationDegrees(degrees)) {
    case 90:
      return { x: 1 - y, y: x };
    case 180:
      return { x: 1 - x, y: 1 - y };
    case 270:
      return { x: y, y: 1 - x };
    default:
      return { x, y };
  }
}

/** Where a rectangle on a page ends up when the page is turned clockwise. */
export function rotateNormalizedRect(
  { left, top, width, height }: PdfNormalizedRect,
  degrees: number,
): PdfNormalizedRect {
  switch (normalizeRotationDegrees(degrees)) {
    case 90:
      return { left: 1 - top - height, top: left, width: height, height: width };
    case 180:
      return { left: 1 - left - width, top: 1 - top - height, width, height };
    case 270:
      return { left: top, top: 1 - left - width, width: height, height: width };
    default:
      return { left, top, width, height };
  }
}

/** Where on a page a point of the window is, at most on its edge. */
export function normalizedPointIn(
  page: { left: number; top: number; width: number; height: number },
  clientX: number,
  clientY: number,
): PdfNormalizedPoint {
  if (page.width <= 0 || page.height <= 0) return { x: 0.5, y: 0.5 };
  return {
    x: Math.max(0, Math.min(1, (clientX - page.left) / page.width)),
    y: Math.max(0, Math.min(1, (clientY - page.top) / page.height)),
  };
}
