import type { PdfTextSpan } from "./ipc";
import { normalizeRotationDegrees } from "./pdfGeometry";

/**
 * The text layer is invisible, so it uses a font that ships with Windows instead of
 * the app's web font. That keeps measured widths valid from the first paint.
 */
export const TEXT_LAYER_FONT_FAMILY = "Arial, sans-serif";

const MEASURE_FONT_SIZE_PX = 100;
const MIN_FONT_SIZE_PX = 6;
const FONT_TO_SPAN_HEIGHT_RATIO = 0.85;
const MIN_WIDTH_SCALE = 0.2;
const MAX_WIDTH_SCALE = 5;

/** Returns the width of `text` in em, or null when text cannot be measured. */
type MeasureTextEm = (text: string) => number | null;

let measureContext: OffscreenCanvasRenderingContext2D | null | undefined;

/** Measures on an off-screen canvas, which never forces the page to lay out. */
const measureTextEm: MeasureTextEm = (text) => {
  if (measureContext === undefined) {
    measureContext =
      typeof OffscreenCanvas === "undefined"
        ? null
        : new OffscreenCanvas(1, 1).getContext("2d");
    if (measureContext) {
      measureContext.font = `${MEASURE_FONT_SIZE_PX}px ${TEXT_LAYER_FONT_FAMILY}`;
      measureContext.textRendering = "geometricPrecision";
    }
  }
  return measureContext
    ? measureContext.measureText(text).width / MEASURE_FONT_SIZE_PX
    : null;
};

function percent(fraction: number): string {
  return `${Number((fraction * 100).toFixed(4))}%`;
}

/** Inline style that places a span over its text on a page of the given CSS pixel size. */
export function textSpanStyle(
  span: PdfTextSpan,
  pageWidth: number,
  pageHeight: number,
  measure: MeasureTextEm = measureTextEm,
): string {
  const { left, top, width, height } = span.rect;
  const rotation = normalizeRotationDegrees(span.rotation ?? 0);
  const isSideways = rotation === 90 || rotation === 270;
  const lineLength = isSideways ? height * pageHeight : width * pageWidth;
  const lineHeight = isSideways ? width * pageWidth : height * pageHeight;
  const fontSize = Math.max(
    MIN_FONT_SIZE_PX,
    Math.round(lineHeight * FONT_TO_SPAN_HEIGHT_RATIO),
  );
  // The text is turned around the corner of the box where it starts.
  const startX = rotation === 90 || rotation === 180 ? left + width : left;
  const startY = rotation === 180 || rotation === 270 ? top + height : top;
  const style = `left: ${percent(startX)}; top: ${percent(startY)}; height: ${percent(lineHeight / pageHeight)}; font-size: ${fontSize}px;`;

  const naturalWidth = (measure(span.text) ?? 0) * fontSize;
  const scale = naturalWidth > 0 ? lineLength / naturalWidth : 0;
  const transforms: string[] = [];
  if (rotation !== 0) transforms.push(`rotate(${rotation}deg)`);
  if (scale >= MIN_WIDTH_SCALE && scale <= MAX_WIDTH_SCALE) {
    transforms.push(`scaleX(${scale.toFixed(4)})`);
  }
  return transforms.length > 0 ? `${style} transform: ${transforms.join(" ")};` : style;
}
