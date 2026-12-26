import type { PdfTextSpan } from "./ipc";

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
export type MeasureTextEm = (text: string) => number | null;

let measureContext: OffscreenCanvasRenderingContext2D | null | undefined;

/** Measures on an off-screen canvas, which never forces the page to lay out. */
export const measureTextEm: MeasureTextEm = (text) => {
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

/** Inline style that places a span over its text on a page of the given CSS pixel size. */
export function textSpanStyle(
  span: PdfTextSpan,
  pageWidth: number,
  pageHeight: number,
  measure: MeasureTextEm = measureTextEm,
): string {
  const { left, top, width, height } = span.rect;
  const fontSize = Math.max(
    MIN_FONT_SIZE_PX,
    Math.round(height * pageHeight * FONT_TO_SPAN_HEIGHT_RATIO),
  );
  const style = `left: ${left * 100}%; top: ${top * 100}%; height: ${height * 100}%; font-size: ${fontSize}px;`;

  const naturalWidth = (measure(span.text) ?? 0) * fontSize;
  const scale = naturalWidth > 0 ? (width * pageWidth) / naturalWidth : 0;
  return scale >= MIN_WIDTH_SCALE && scale <= MAX_WIDTH_SCALE
    ? `${style} transform: scaleX(${scale.toFixed(4)});`
    : style;
}
