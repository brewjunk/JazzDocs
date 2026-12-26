import { describe, expect, it } from "vitest";
import type { PdfAnnotation } from "./ipc";
import {
  annotationDisplayLabel,
  clampHighlightBrushOpacity,
  HIGHLIGHT_BRUSH_OPACITY,
  isHighlightBrushAnnotation,
  MAX_HIGHLIGHT_BRUSH_OPACITY,
  MIN_HIGHLIGHT_BRUSH_OPACITY,
} from "./pdfAnnotations";

function makeAnnotation(overrides: Partial<PdfAnnotation>): PdfAnnotation {
  return {
    id: "ann-1",
    kind: "ink",
    pageIndex: 0,
    rects: [{ left: 0.1, top: 0.1, width: 0.2, height: 0.05 }],
    color: "#F4D06F",
    quotedText: "",
    note: "",
    ...overrides,
  };
}

describe("pdfAnnotations helpers", () => {
  it("distinguishes Highlight Brush strokes from opaque Freehand Ink and other annotation kinds", () => {
    const brush = makeAnnotation({ kind: "ink", opacity: 0.42 });
    const opaqueInkDefault = makeAnnotation({ kind: "ink" });
    const opaqueInkExplicit = makeAnnotation({ kind: "ink", opacity: 1 });
    const textHighlight = makeAnnotation({ kind: "highlight", opacity: 0.4 });

    expect(isHighlightBrushAnnotation(brush)).toBe(true);
    expect(isHighlightBrushAnnotation(opaqueInkDefault)).toBe(false);
    expect(isHighlightBrushAnnotation(opaqueInkExplicit)).toBe(false);
    expect(isHighlightBrushAnnotation(textHighlight)).toBe(false);
  });

  it("returns accurate display labels for Highlight Brush, Freehand Ink, and standard annotations", () => {
    expect(annotationDisplayLabel(makeAnnotation({ kind: "ink", opacity: 0.4 }))).toBe(
      "Highlight Brush",
    );
    expect(annotationDisplayLabel(makeAnnotation({ kind: "ink" }))).toBe(
      "Freehand Ink",
    );
    expect(annotationDisplayLabel(makeAnnotation({ kind: "highlight" }))).toBe(
      "Highlight",
    );
    expect(annotationDisplayLabel(makeAnnotation({ kind: "note" }))).toBe(
      "Note",
    );
  });

  it("clamps Highlight Brush opacity within valid bounds and falls back on non-finite values", () => {
    expect(clampHighlightBrushOpacity(0.05)).toBe(MIN_HIGHLIGHT_BRUSH_OPACITY);
    expect(clampHighlightBrushOpacity(0.95)).toBe(MAX_HIGHLIGHT_BRUSH_OPACITY);
    expect(clampHighlightBrushOpacity(0.5)).toBe(0.5);
    expect(clampHighlightBrushOpacity(Number.NaN)).toBe(HIGHLIGHT_BRUSH_OPACITY);
  });
});
