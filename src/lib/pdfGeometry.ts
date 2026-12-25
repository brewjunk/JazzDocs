import type { PdfNormalizedRect } from "./ipc";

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
