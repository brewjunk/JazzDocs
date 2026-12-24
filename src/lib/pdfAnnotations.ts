import type {
  PdfAnnotation,
  PdfAnnotationKind,
  PdfNormalizedPoint,
  PdfNormalizedRect,
  PdfTextSpan,
} from "./ipc";
import type { PdfPageLayout } from "./pdfViewport";

export interface AnnotationColorSwatch {
  id: string;
  name: string;
  hex: string;
}

export const HIGHLIGHT_PALETTE: readonly AnnotationColorSwatch[] = [
  { id: "amber", name: "Amber", hex: "#F4D06F" },
  { id: "sage", name: "Sage", hex: "#A8D5BA" },
  { id: "sky", name: "Sky", hex: "#A9C9E8" },
  { id: "rose", name: "Rose", hex: "#EAB8B8" },
  { id: "lavender", name: "Lavender", hex: "#C9BCE8" },
] as const;

export const DEFAULT_HIGHLIGHT_COLOR = HIGHLIGHT_PALETTE[0].hex;
export const DEFAULT_UNDERLINE_COLOR = "#3B82F6";
export const DEFAULT_STRIKETHROUGH_COLOR = "#DC2626";
export const DEFAULT_NOTE_COLOR = "#F4D06F";
export const DEFAULT_TEXT_BOX_COLOR = "#18181B";
export const DEFAULT_TEXT_BOX_FONT_SIZE = 12;
export const DEFAULT_TEXT_BOX_WIDTH_NORM = 0.28;
export const DEFAULT_TEXT_BOX_HEIGHT_NORM = 0.08;
export const MIN_TEXT_BOX_WIDTH_NORM = 0.08;
export const MIN_TEXT_BOX_HEIGHT_NORM = 0.04;

export const INK_PALETTE: readonly AnnotationColorSwatch[] = [
  { id: "charcoal", name: "Charcoal", hex: "#18181B" },
  { id: "crimson", name: "Crimson", hex: "#DC2626" },
  { id: "cobalt", name: "Cobalt", hex: "#2563EB" },
  { id: "forest", name: "Forest", hex: "#16A34A" },
  { id: "amber", name: "Amber", hex: "#D97706" },
] as const;

export interface InkThicknessOption {
  id: string;
  label: string;
  widthPt: number;
}

export const INK_THICKNESS_OPTIONS: readonly InkThicknessOption[] = [
  { id: "thin", label: "Thin", widthPt: 1.5 },
  { id: "medium", label: "Medium", widthPt: 3 },
  { id: "thick", label: "Thick", widthPt: 5 },
] as const;

export const DEFAULT_INK_COLOR = INK_PALETTE[0].hex;
export const DEFAULT_INK_STROKE_WIDTH = INK_THICKNESS_OPTIONS[1].widthPt;

export const NOTE_PIN_SIZE_NORM = 0.032;

const MAX_HISTORY_STEPS = 100;
const RECT_EPSILON = 1e-4;

export function sameHexColor(a: string, b: string): boolean {
  return a.trim().toUpperCase() === b.trim().toUpperCase();
}

export function nextUniqueAnnotationId(existing: PdfAnnotation[]): string {
  const used = new Set(existing.map((a) => a.id));
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    let candidate = `ann-${crypto.randomUUID()}`;
    while (used.has(candidate)) {
      candidate = `ann-${crypto.randomUUID()}`;
    }
    return candidate;
  }
  let seq = existing.length + 1;
  while (used.has(`ann-${seq}`)) {
    seq += 1;
  }
  return `ann-${seq}`;
}

export function cloneAnnotations(annotations: PdfAnnotation[]): PdfAnnotation[] {
  return annotations.map((a) => ({
    ...a,
    rects: a.rects.map((r) => ({ ...r })),
    ...(a.inkStrokes !== undefined
      ? {
          inkStrokes: a.inkStrokes.map((stroke) =>
            stroke.map((pt) => ({ ...pt })),
          ),
        }
      : {}),
  }));
}

export function annotationsEqual(
  a: PdfAnnotation[],
  b: PdfAnnotation[],
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i];
    const y = b[i];
    const xStrokes = x.inkStrokes ?? [];
    const yStrokes = y.inkStrokes ?? [];
    if (
      x.id !== y.id ||
      x.kind !== y.kind ||
      x.pageIndex !== y.pageIndex ||
      !sameHexColor(x.color, y.color) ||
      x.quotedText !== y.quotedText ||
      x.note !== y.note ||
      x.rects.length !== y.rects.length ||
      xStrokes.length !== yStrokes.length ||
      Math.abs((x.strokeWidth ?? 0) - (y.strokeWidth ?? 0)) > RECT_EPSILON ||
      Math.abs((x.fontSize ?? 0) - (y.fontSize ?? 0)) > RECT_EPSILON
    ) {
      return false;
    }
    for (let j = 0; j < x.rects.length; j += 1) {
      const rx = x.rects[j];
      const ry = y.rects[j];
      if (
        Math.abs(rx.left - ry.left) > RECT_EPSILON ||
        Math.abs(rx.top - ry.top) > RECT_EPSILON ||
        Math.abs(rx.width - ry.width) > RECT_EPSILON ||
        Math.abs(rx.height - ry.height) > RECT_EPSILON
      ) {
        return false;
      }
    }
    for (let s = 0; s < xStrokes.length; s += 1) {
      const sx = xStrokes[s];
      const sy = yStrokes[s];
      if (sx.length !== sy.length) return false;
      for (let p = 0; p < sx.length; p += 1) {
        if (
          Math.abs(sx[p].x - sy[p].x) > RECT_EPSILON ||
          Math.abs(sx[p].y - sy[p].y) > RECT_EPSILON
        ) {
          return false;
        }
      }
    }
  }
  return true;
}

export class PdfAnnotationHistory {
  private undoStack: PdfAnnotation[][] = [];
  private redoStack: PdfAnnotation[][] = [];

  push(previousState: PdfAnnotation[]): void {
    this.undoStack.push(cloneAnnotations(previousState));
    if (this.undoStack.length > MAX_HISTORY_STEPS) {
      this.undoStack.shift();
    }
    this.redoStack = [];
  }

  undo(currentState: PdfAnnotation[]): PdfAnnotation[] | null {
    const previous = this.undoStack.pop();
    if (!previous) return null;
    this.redoStack.push(cloneAnnotations(currentState));
    return cloneAnnotations(previous);
  }

  redo(currentState: PdfAnnotation[]): PdfAnnotation[] | null {
    const next = this.redoStack.pop();
    if (!next) return null;
    this.undoStack.push(cloneAnnotations(currentState));
    return cloneAnnotations(next);
  }

  clear(): void {
    this.undoStack = [];
    this.redoStack = [];
  }
}

export function annotationKindLabel(kind: PdfAnnotationKind): string {
  switch (kind) {
    case "highlight":
      return "Highlight";
    case "underline":
      return "Underline";
    case "strikethrough":
      return "Strikethrough";
    case "note":
      return "Note";
    case "textBox":
      return "Text Box";
    case "ink":
      return "Freehand Ink";
  }
}

export function isTextMarkupKind(kind: PdfAnnotationKind): boolean {
  return (
    kind === "highlight" || kind === "underline" || kind === "strikethrough"
  );
}

export function clampTextBoxRect(rect: PdfNormalizedRect): PdfNormalizedRect {
  const width = Math.max(MIN_TEXT_BOX_WIDTH_NORM, Math.min(0.96, rect.width));
  const height = Math.max(MIN_TEXT_BOX_HEIGHT_NORM, Math.min(0.96, rect.height));
  const left = Math.max(0.01, Math.min(0.99 - width, rect.left));
  const top = Math.max(0.01, Math.min(0.99 - height, rect.top));
  return { left, top, width, height };
}

export function clampTextBoxResizeRect(
  origin: PdfNormalizedRect,
  nextWidth: number,
  nextHeight: number,
): PdfNormalizedRect {
  const maxWidth = Math.max(MIN_TEXT_BOX_WIDTH_NORM, 0.99 - origin.left);
  const maxHeight = Math.max(MIN_TEXT_BOX_HEIGHT_NORM, 0.99 - origin.top);
  return {
    left: origin.left,
    top: origin.top,
    width: Math.max(MIN_TEXT_BOX_WIDTH_NORM, Math.min(maxWidth, nextWidth)),
    height: Math.max(MIN_TEXT_BOX_HEIGHT_NORM, Math.min(maxHeight, nextHeight)),
  };
}

export function computeInkBounds(
  strokes: PdfNormalizedPoint[][],
): PdfNormalizedRect | null {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const stroke of strokes) {
    for (const pt of stroke) {
      if (pt.x < minX) minX = pt.x;
      if (pt.y < minY) minY = pt.y;
      if (pt.x > maxX) maxX = pt.x;
      if (pt.y > maxY) maxY = pt.y;
    }
  }
  if (!Number.isFinite(minX) || !Number.isFinite(minY)) {
    return null;
  }
  const pad = 0.008;
  const left = Math.max(0, minX - pad);
  const top = Math.max(0, minY - pad);
  const right = Math.min(1, maxX + pad);
  const bottom = Math.min(1, maxY + pad);
  return {
    left,
    top,
    width: Math.max(0.016, right - left),
    height: Math.max(0.016, bottom - top),
  };
}

export function buildSmoothSvgPath(
  points: PdfNormalizedPoint[],
  pageWidth: number,
  pageHeight: number,
): string {
  if (points.length === 0) return "";
  const sx = (x: number) => (x * pageWidth).toFixed(2);
  const sy = (y: number) => (y * pageHeight).toFixed(2);
  if (points.length === 1) {
    const x = sx(points[0].x);
    const y = sy(points[0].y);
    return `M ${x} ${y} L ${x} ${y}`;
  }
  if (points.length === 2) {
    return `M ${sx(points[0].x)} ${sy(points[0].y)} L ${sx(points[1].x)} ${sy(points[1].y)}`;
  }
  let d = `M ${sx(points[0].x)} ${sy(points[0].y)}`;
  for (let i = 1; i < points.length - 1; i += 1) {
    const midX = ((points[i].x + points[i + 1].x) / 2) * pageWidth;
    const midY = ((points[i].y + points[i + 1].y) / 2) * pageHeight;
    d += ` Q ${sx(points[i].x)} ${sy(points[i].y)} ${midX.toFixed(2)} ${midY.toFixed(2)}`;
  }
  const last = points[points.length - 1];
  d += ` L ${sx(last.x)} ${sy(last.y)}`;
  return d;
}

export function annotationScrollTop(
  layouts: PdfPageLayout[],
  annotation: PdfAnnotation,
): number | null {
  const pageLayout = layouts[annotation.pageIndex];
  if (!pageLayout) return null;
  const firstRect = annotation.rects[0];
  const offsetPx = firstRect ? firstRect.top * pageLayout.height : 0;
  return Math.max(0, Math.round(pageLayout.top + offsetPx - 120));
}

export interface PdfTextSelectionResult {
  pageIndex: number;
  quotedText: string;
  rects: PdfNormalizedRect[];
}

function getSpanOffset(
  node: Node,
  offset: number,
  spanEl: HTMLElement,
): number {
  if (node === spanEl) {
    return offset === 0 ? 0 : (spanEl.textContent?.length ?? 0);
  }
  return offset;
}

export function extractSelectionFromPdfPages(
  selection: Selection | null,
  container: HTMLElement | null,
  spansByPage: Map<number, PdfTextSpan[]>,
): PdfTextSelectionResult | null {
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed || !container) {
    return null;
  }

  const range = selection.getRangeAt(0);
  const startEl =
    range.startContainer instanceof Element
      ? range.startContainer
      : range.startContainer.parentElement;
  const endEl =
    range.endContainer instanceof Element
      ? range.endContainer
      : range.endContainer.parentElement;

  const startPageEl = startEl?.closest<HTMLElement>('[data-testid="pdf-page"]');
  const endPageEl = endEl?.closest<HTMLElement>('[data-testid="pdf-page"]');
  if (!startPageEl || !endPageEl || startPageEl !== endPageEl) {
    return null;
  }
  if (!container.contains(startPageEl)) {
    return null;
  }

  const pageIndex = Number(startPageEl.dataset.pageIndex);
  if (!Number.isInteger(pageIndex) || pageIndex < 0) {
    return null;
  }

  const pageSpans = spansByPage.get(pageIndex);
  if (!pageSpans || pageSpans.length === 0) {
    return null;
  }

  const spanElements = Array.from(
    startPageEl.querySelectorAll<HTMLElement>('[data-testid="pdf-text-span"]'),
  );
  const rects: PdfNormalizedRect[] = [];
  const parts: string[] = [];

  for (const spanEl of spanElements) {
    const idx = Number(spanEl.dataset.spanIndex);
    const span = pageSpans[idx];
    if (!span) continue;

    let intersects = false;
    try {
      intersects = range.intersectsNode(spanEl);
    } catch {
      intersects = false;
    }
    if (!intersects) continue;

    const fullText = span.text;
    const len = fullText.length;
    if (len === 0) continue;

    const startsInSpan = spanEl.contains(range.startContainer);
    const endsInSpan = spanEl.contains(range.endContainer);

    const startChar = startsInSpan
      ? Math.max(0, Math.min(len, getSpanOffset(range.startContainer, range.startOffset, spanEl)))
      : 0;
    const endChar = endsInSpan
      ? Math.max(0, Math.min(len, getSpanOffset(range.endContainer, range.endOffset, spanEl)))
      : len;

    if (endChar <= startChar) continue;

    const slice = fullText.slice(startChar, endChar);
    if (!slice.trim()) continue;

    const startFrac = startChar / len;
    const endFrac = endChar / len;
    rects.push({
      left: span.rect.left + span.rect.width * startFrac,
      top: span.rect.top,
      width: Math.max(0.005, span.rect.width * (endFrac - startFrac)),
      height: span.rect.height,
    });
    parts.push(slice.trim());
  }

  if (rects.length === 0) {
    return null;
  }

  return {
    pageIndex,
    quotedText: parts.join(" "),
    rects,
  };
}
