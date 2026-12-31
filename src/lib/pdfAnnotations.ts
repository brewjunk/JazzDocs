import type {
  PdfAnnotation,
  PdfAnnotationKind,
  PdfNormalizedPoint,
  PdfNormalizedRect,
  PdfTextSpan,
} from "./ipc";
import type { PdfPageLayout } from "./pdfViewport";
import {
  clampNormalizedRect,
  clampNormalizedResizeRect,
  nextUniqueId,
  rotateNormalizedRect,
} from "./pdfGeometry";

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

/** Bright marker colors for the Highlight Brush. */
export const FLUORESCENT_PALETTE: readonly AnnotationColorSwatch[] = [
  { id: "fluorescentYellow", name: "Fluorescent Yellow", hex: "#F5FF00" },
  { id: "fluorescentGreen", name: "Fluorescent Green", hex: "#39FF14" },
  { id: "fluorescentPink", name: "Fluorescent Pink", hex: "#FF3EB5" },
  { id: "fluorescentOrange", name: "Fluorescent Orange", hex: "#FF9100" },
  { id: "fluorescentBlue", name: "Fluorescent Blue", hex: "#00E5FF" },
] as const;

export const DEFAULT_HIGHLIGHT_COLOR = HIGHLIGHT_PALETTE[0].hex;
export const DEFAULT_UNDERLINE_COLOR = "#3B82F6";
export const DEFAULT_STRIKETHROUGH_COLOR = "#DC2626";
export const DEFAULT_NOTE_COLOR = "#F4D06F";
export const DEFAULT_TEXT_BOX_COLOR = "#18181B";
export const DEFAULT_TEXT_BOX_FONT_SIZE = 12;
export const DEFAULT_TEXT_BOX_WIDTH_NORM = 0.28;
export const DEFAULT_TEXT_BOX_HEIGHT_NORM = 0.08;
const MIN_TEXT_BOX_WIDTH_NORM = 0.08;
const MIN_TEXT_BOX_HEIGHT_NORM = 0.04;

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

export const HIGHLIGHT_BRUSH_THICKNESS_OPTIONS: readonly InkThicknessOption[] = [
  { id: "extraThin", label: "Extra Thin", widthPt: 6 },
  { id: "thin", label: "Thin", widthPt: 10 },
  { id: "medium", label: "Medium", widthPt: 16 },
  { id: "thick", label: "Thick", widthPt: 24 },
] as const;

export const DEFAULT_HIGHLIGHT_BRUSH_WIDTH =
  HIGHLIGHT_BRUSH_THICKNESS_OPTIONS[2].widthPt;
/** The ends of the Size slider in Reading Mode, in points. */
export const MIN_HIGHLIGHT_BRUSH_WIDTH = 4;
export const MAX_HIGHLIGHT_BRUSH_WIDTH = 40;
export const MIN_HIGHLIGHT_BRUSH_OPACITY = 0.15;
export const MAX_HIGHLIGHT_BRUSH_OPACITY = 0.8;
export const HIGHLIGHT_BRUSH_OPACITY = 0.42;
/** Fluorescent colors look like pastels when they are as transparent as those. */
export const FLUORESCENT_BRUSH_OPACITY = 0.75;

export function clampHighlightBrushOpacity(opacity: number): number {
  if (!Number.isFinite(opacity)) return HIGHLIGHT_BRUSH_OPACITY;
  return Math.max(
    MIN_HIGHLIGHT_BRUSH_OPACITY,
    Math.min(MAX_HIGHLIGHT_BRUSH_OPACITY, opacity),
  );
}

export function isFluorescentColor(color: string): boolean {
  return FLUORESCENT_PALETTE.some((swatch) => sameHexColor(swatch.hex, color));
}

function defaultBrushOpacity(color: string): number {
  return isFluorescentColor(color) ? FLUORESCENT_BRUSH_OPACITY : HIGHLIGHT_BRUSH_OPACITY;
}

/** The opacity follows the new color, unless the user has set one of their own. */
export function brushOpacityForColor(
  oldColor: string,
  newColor: string,
  opacity: number,
): number {
  return Math.abs(opacity - defaultBrushOpacity(oldColor)) < 0.005
    ? defaultBrushOpacity(newColor)
    : opacity;
}

export const NOTE_PIN_SIZE_NORM = 0.032;

const RECT_EPSILON = 1e-4;

export function sameHexColor(a: string, b: string): boolean {
  return a.trim().toUpperCase() === b.trim().toUpperCase();
}

export function nextUniqueAnnotationId(existing: PdfAnnotation[]): string {
  return nextUniqueId(
    "ann",
    existing.map((a) => a.id),
  );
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
      Math.abs((x.opacity ?? 1) - (y.opacity ?? 1)) > RECT_EPSILON ||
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

export function isHighlightBrushAnnotation(annot: PdfAnnotation): boolean {
  return (
    annot.kind === "ink" &&
    annot.opacity !== undefined &&
    annot.opacity < 0.99
  );
}

export function annotationDisplayLabel(annot: PdfAnnotation): string {
  if (isHighlightBrushAnnotation(annot)) {
    return "Highlight Brush";
  }
  return annotationKindLabel(annot.kind);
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

export type PdfTextMarkupKind = "highlight" | "underline" | "strikethrough";

/** Whether the user can type text into this kind of Annotation. */
export function hasEditableText(kind: PdfAnnotationKind): boolean {
  return kind === "highlight" || kind === "note" || kind === "textBox";
}

export function isTextMarkupKind(kind: string): kind is PdfTextMarkupKind {
  return (
    kind === "highlight" || kind === "underline" || kind === "strikethrough"
  );
}

/** The side of its box on which marked text stands, where an underline goes. */
export function textBaselineSide(
  annot: PdfAnnotation,
): "bottom" | "left" | "top" | "right" {
  switch (annot.textRotation) {
    case 90:
      return "left";
    case 180:
      return "top";
    case 270:
      return "right";
    default:
      return "bottom";
  }
}

/** The box of a note placed at a point, kept a little away from the edges of the page. */
export function notePinRect(point: PdfNormalizedPoint): PdfNormalizedRect {
  const max = 1 - NOTE_PIN_SIZE_NORM - 0.02;
  return {
    left: Math.max(0.02, Math.min(max, point.x)),
    top: Math.max(0.02, Math.min(max, point.y)),
    width: NOTE_PIN_SIZE_NORM,
    height: NOTE_PIN_SIZE_NORM,
  };
}

export function clampTextBoxRect(rect: PdfNormalizedRect): PdfNormalizedRect {
  return clampNormalizedRect(
    rect,
    MIN_TEXT_BOX_WIDTH_NORM,
    MIN_TEXT_BOX_HEIGHT_NORM,
  );
}

export function clampTextBoxResizeRect(
  origin: PdfNormalizedRect,
  nextWidth: number,
  nextHeight: number,
): PdfNormalizedRect {
  return clampNormalizedResizeRect(
    origin,
    nextWidth,
    nextHeight,
    MIN_TEXT_BOX_WIDTH_NORM,
    MIN_TEXT_BOX_HEIGHT_NORM,
  );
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

const STRAIGHT_LINE_AXIS_SNAP_TAN = Math.tan((15 * Math.PI) / 180);

/**
 * Computes the constrained endpoint for a Shift-held straight-line stroke.
 * Snaps cleanly to exact horizontal (0°) or vertical (90°) when within 15° of an axis
 * so highlighting lines of text is effortless, and otherwise preserves a crisp straight
 * line at any diagonal angle.
 */
export function snapStraightStrokePoint(
  start: PdfNormalizedPoint,
  current: PdfNormalizedPoint,
  pageWidth = 1,
  pageHeight = 1,
): PdfNormalizedPoint {
  const w = pageWidth > 0 ? pageWidth : 1;
  const h = pageHeight > 0 ? pageHeight : 1;
  const dxPx = (current.x - start.x) * w;
  const dyPx = (current.y - start.y) * h;
  const absDx = Math.abs(dxPx);
  const absDy = Math.abs(dyPx);
  if (absDx < 1e-6 && absDy < 1e-6) {
    return { x: start.x, y: start.y };
  }
  if (absDy <= absDx * STRAIGHT_LINE_AXIS_SNAP_TAN) {
    return { x: current.x, y: start.y };
  }
  if (absDx <= absDy * STRAIGHT_LINE_AXIS_SNAP_TAN) {
    return { x: start.x, y: current.y };
  }
  return { x: current.x, y: current.y };
}

const MIN_STROKE_STEP_NORM = 0.002;

/**
 * Continues a stroke to a point. With the size of the page the stroke becomes one straight line.
 * Returns the same points when the mouse has hardly moved.
 */
export function extendStroke(
  points: PdfNormalizedPoint[],
  point: PdfNormalizedPoint,
  straightOnPage: { width: number; height: number } | null,
): PdfNormalizedPoint[] {
  const start = points[0];
  if (straightOnPage) {
    const { width, height } = straightOnPage;
    return [start, snapStraightStrokePoint(start, point, width, height)];
  }
  const last = points[points.length - 1];
  const step = Math.hypot(point.x - last.x, point.y - last.y);
  return step >= MIN_STROKE_STEP_NORM || points.length < 2 ? [...points, point] : points;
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
  /** How far the text is turned clockwise on the displayed page. */
  textRotation: number;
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

function mergeSameLineRects(rects: PdfNormalizedRect[]): PdfNormalizedRect[] {
  if (rects.length <= 1) return rects;
  const merged: PdfNormalizedRect[] = [{ ...rects[0] }];
  for (let i = 1; i < rects.length; i += 1) {
    const cur = rects[i];
    const prev = merged[merged.length - 1];
    const prevRight = prev.left + prev.width;
    const curRight = cur.left + cur.width;
    const sameLine =
      Math.abs(prev.top - cur.top) <= Math.max(prev.height, cur.height) * 0.35 &&
      Math.abs(prev.height - cur.height) <= Math.max(prev.height, cur.height) * 0.4;
    const closeHorizontally =
      cur.left <= prevRight + 0.015 && curRight >= prev.left - 0.015;
    if (sameLine && closeHorizontally) {
      const nextLeft = Math.min(prev.left, cur.left);
      const nextTop = Math.min(prev.top, cur.top);
      const nextRight = Math.max(prevRight, curRight);
      const nextBottom = Math.max(prev.top + prev.height, cur.top + cur.height);
      prev.left = nextLeft;
      prev.top = nextTop;
      prev.width = nextRight - nextLeft;
      prev.height = nextBottom - nextTop;
    } else {
      merged.push({ ...cur });
    }
  }
  return merged;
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

  const pageRect = startPageEl.getBoundingClientRect();
  const spanElements = Array.from(
    startPageEl.querySelectorAll<HTMLElement>('[data-testid="pdf-text-span"]'),
  );
  // Text can read in several directions on one page. Each part is measured as if the page were
  // turned so that it reads from left to right.
  const rectsByRotation = new Map<number, PdfNormalizedRect[]>();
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
    const trimmed = slice.trim();
    if (!trimmed) continue;

    const leadingWs = slice.length - slice.trimStart().length;
    const trailingWs = slice.length - slice.trimEnd().length;
    const trimmedStart = startChar + leadingWs;
    const trimmedEnd = endChar - trailingWs;
    const coversWholeSpan = trimmed === fullText.trim();
    const rotation = span.rotation ?? 0;
    const line = rotateNormalizedRect(span.rect, -rotation);

    let rectLeft: number;
    let rectWidth: number;

    if (coversWholeSpan) {
      rectLeft = line.left;
      rectWidth = Math.max(0.005, line.width);
    } else {
      const startFrac = trimmedStart / len;
      const endFrac = trimmedEnd / len;
      rectLeft = line.left + line.width * startFrac;
      rectWidth = Math.max(0.005, line.width * (endFrac - startFrac));

      // Prefer exact visual glyph bounds from the browser's DOM Range (accounting for
      // proportional font widths and scaleX alignment) when live layout geometry is available.
      if (pageRect.width > 0 && pageRect.height > 0) {
        const textNode = spanEl.firstChild;
        if (textNode && textNode.nodeType === Node.TEXT_NODE) {
          try {
            const subRange = document.createRange();
            subRange.setStart(textNode, trimmedStart);
            subRange.setEnd(textNode, trimmedEnd);
            const subRect = subRange.getBoundingClientRect();
            const measured = rotateNormalizedRect(
              {
                left: (subRect.left - pageRect.left) / pageRect.width,
                top: (subRect.top - pageRect.top) / pageRect.height,
                width: subRect.width / pageRect.width,
                height: subRect.height / pageRect.height,
              },
              -rotation,
            );
            if (measured.width > 0) {
              const lineRight = line.left + line.width;
              const clampedLeft = Math.max(line.left, Math.min(lineRight, measured.left));
              const clampedRight = Math.max(
                clampedLeft,
                Math.min(lineRight, measured.left + measured.width),
              );
              if (clampedRight - clampedLeft > 0.001) {
                rectLeft = clampedLeft;
                rectWidth = clampedRight - clampedLeft;
              }
            }
          } catch {
            // Fall back to proportional character fraction above
          }
        }
      }
    }

    const rects = rectsByRotation.get(rotation) ?? [];
    rectsByRotation.set(rotation, rects);
    rects.push({ left: rectLeft, top: line.top, width: rectWidth, height: line.height });
    parts.push(trimmed);
  }

  const [textRotation] = rectsByRotation.keys();
  if (textRotation === undefined) {
    return null;
  }

  return {
    pageIndex,
    quotedText: parts.join(" "),
    rects: [...rectsByRotation].flatMap(([rotation, rects]) =>
      mergeSameLineRects(rects).map((rect) => rotateNormalizedRect(rect, rotation)),
    ),
    textRotation,
  };
}
