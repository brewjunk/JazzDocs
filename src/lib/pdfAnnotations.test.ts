import { describe, expect, it, vi } from "vitest";
import type { PdfAnnotation } from "./ipc";
import {
  annotationDisplayLabel,
  brushOpacityForColor,
  clampHighlightBrushOpacity,
  FLUORESCENT_BRUSH_OPACITY,
  FLUORESCENT_PALETTE,
  HIGHLIGHT_PALETTE,
  DEFAULT_HIGHLIGHT_BRUSH_WIDTH,
  extendStroke,
  extractSelectionFromPdfPages,
  hasEditableText,
  HIGHLIGHT_BRUSH_OPACITY,
  HIGHLIGHT_BRUSH_THICKNESS_OPTIONS,
  isHighlightBrushAnnotation,
  MAX_HIGHLIGHT_BRUSH_OPACITY,
  MIN_HIGHLIGHT_BRUSH_OPACITY,
  NOTE_PIN_SIZE_NORM,
  notePinRect,
  snapStraightStrokePoint,
  textBaselineSide,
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

  it("follows a new brush color with the opacity, but keeps one the user has set", () => {
    const pastel = HIGHLIGHT_PALETTE[0].hex;
    const fluorescent = FLUORESCENT_PALETTE[0].hex;
    expect(brushOpacityForColor(pastel, fluorescent, HIGHLIGHT_BRUSH_OPACITY)).toBe(
      FLUORESCENT_BRUSH_OPACITY,
    );
    expect(brushOpacityForColor(fluorescent, pastel, FLUORESCENT_BRUSH_OPACITY)).toBe(
      HIGHLIGHT_BRUSH_OPACITY,
    );
    expect(brushOpacityForColor(pastel, fluorescent, 0.6)).toBe(0.6);
  });

  it("includes Extra Thin (6pt) for Highlight Brush while keeping Medium (16pt) as default", () => {
    const extraThin = HIGHLIGHT_BRUSH_THICKNESS_OPTIONS.find(
      (opt) => opt.id === "extraThin",
    );
    expect(extraThin).toEqual({ id: "extraThin", label: "Extra Thin", widthPt: 6 });
    expect(DEFAULT_HIGHLIGHT_BRUSH_WIDTH).toBe(16);
  });

  it("snaps Shift-held straight strokes horizontally/vertically within 15° and preserves diagonal angles", () => {
    const start = { x: 0.1, y: 0.3 };

    // Near-horizontal drag with slight vertical wobble snaps dead-flat
    const flat = snapStraightStrokePoint(start, { x: 0.7, y: 0.32 }, 800, 1000);
    expect(flat).toEqual({ x: 0.7, y: 0.3 });

    // Near-vertical drag with slight horizontal wobble snaps dead-vertical
    const vertical = snapStraightStrokePoint(start, { x: 0.12, y: 0.8 }, 800, 1000);
    expect(vertical).toEqual({ x: 0.1, y: 0.8 });

    // Diagonal drag (~45°) remains straight from start to current without axis snapping
    const diagonal = snapStraightStrokePoint(start, { x: 0.5, y: 0.62 }, 800, 1000);
    expect(diagonal).toEqual({ x: 0.5, y: 0.62 });
  });

  it("extracts exact visual DOM sub-range bounds for partial word/sentence selections and merges adjacent same-line segments", () => {
    const container = document.createElement("div");
    const page = document.createElement("div");
    page.dataset.testid = "pdf-page";
    page.dataset.pageIndex = "0";
    page.getBoundingClientRect = () => new DOMRect(100, 50, 800, 1000);

    const span0 = document.createElement("span");
    span0.dataset.testid = "pdf-text-span";
    span0.dataset.spanIndex = "0";
    span0.textContent = "iii WWW";

    const span1 = document.createElement("span");
    span1.dataset.testid = "pdf-text-span";
    span1.dataset.spanIndex = "1";
    span1.textContent = "bold";

    page.append(span0, span1);
    container.append(page);
    document.body.append(container);

    try {
      const spansByPage = new Map([
        [
          0,
          [
            { text: "iii WWW", rect: { left: 0.1, top: 0.2, width: 0.4, height: 0.03 } },
            { text: "bold", rect: { left: 0.505, top: 0.2, width: 0.12, height: 0.03 } },
          ],
        ],
      ]);

      // Select "WWW" inside span0 (chars 4..7) + "bold" in span1.
      // Simulate proportional layout where "WWW" starts at x=260px (0.20 normalized) instead of 4/7 (~0.33).
      const origCreateRange = document.createRange.bind(document);
      const createRangeSpy = vi.spyOn(document, "createRange").mockImplementation(() => {
        const r = origCreateRange();
        r.getBoundingClientRect = () => new DOMRect(100 + 800 * 0.2, 250, 800 * 0.3, 30);
        return r;
      });

      const range = origCreateRange();
      range.setStart(span0.firstChild!, 4);
      range.setEnd(span1.firstChild!, 4);
      const sel = window.getSelection()!;
      sel.removeAllRanges();
      sel.addRange(range);

      const extracted = extractSelectionFromPdfPages(sel, container, spansByPage);
      createRangeSpy.mockRestore();

      expect(extracted).not.toBeNull();
      expect(extracted!.quotedText).toBe("WWW bold");
      // Same-line adjacent rects merged into 1 seamless bar starting at measured proportional left=0.20 through span1 right=0.625
      expect(extracted!.rects).toHaveLength(1);
      expect(extracted!.rects[0].left).toBeCloseTo(0.2, 3);
      expect(extracted!.rects[0].width).toBeCloseTo(0.425, 3);
    } finally {
      window.getSelection()?.removeAllRanges();
      container.remove();
    }
  });

  it("selects part of a line that reads downwards on a rotated page", () => {
    const container = document.createElement("div");
    const page = document.createElement("div");
    page.dataset.testid = "pdf-page";
    page.dataset.pageIndex = "0";
    for (const [index, text] of ["one two", "three"].entries()) {
      const span = document.createElement("span");
      span.dataset.testid = "pdf-text-span";
      span.dataset.spanIndex = String(index);
      span.textContent = text;
      page.append(span);
    }
    container.append(page);
    document.body.append(container);
    const spans = [
      { text: "one two", rect: { left: 0.8, top: 0.1, width: 0.03, height: 0.35 }, rotation: 90 },
      { text: "three", rect: { left: 0.8, top: 0.455, width: 0.03, height: 0.2 }, rotation: 90 },
    ];

    try {
      const range = document.createRange();
      range.setStart(page.children[0].firstChild!, 4);
      range.setEnd(page.children[1].firstChild!, 5);
      const selection = window.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);

      const extracted = extractSelectionFromPdfPages(selection, container, new Map([[0, spans]]))!;
      // "two" starts at 4 of 7 characters, down the page, and joins "three" on the same line.
      expect(extracted.quotedText).toBe("two three");
      expect(extracted.textRotation).toBe(90);
      expect(extracted.rects).toHaveLength(1);
      expect(extracted.rects[0].left).toBeCloseTo(0.8, 6);
      expect(extracted.rects[0].width).toBeCloseTo(0.03, 6);
      expect(extracted.rects[0].top).toBeCloseTo(0.3, 6);
      expect(extracted.rects[0].height).toBeCloseTo(0.355, 6);
    } finally {
      window.getSelection()?.removeAllRanges();
      container.remove();
    }
  });

  it("finds the side of the box on which marked text stands", () => {
    const annot = { id: "a", kind: "underline" as const, pageIndex: 0, rects: [], color: "", quotedText: "", note: "" };
    const sides = [undefined, 90, 180, 270].map((textRotation) =>
      textBaselineSide({ ...annot, textRotation }),
    );
    expect(sides).toEqual(["bottom", "left", "top", "right"]);
  });
});

describe("Placing and drawing Annotations", () => {
  it("adds points to a stroke only when the mouse really moved", () => {
    const start = { x: 0.1, y: 0.1 };
    const next = { x: 0.2, y: 0.15 };
    const stroke = extendStroke([start], next, null);
    expect(stroke).toEqual([start, next]);
    expect(extendStroke(stroke, { x: 0.2005, y: 0.15 }, null)).toBe(stroke);
  });

  it("turns a stroke into one straight line", () => {
    const points = [
      { x: 0.1, y: 0.1 },
      { x: 0.2, y: 0.3 },
      { x: 0.3, y: 0.2 },
    ];
    // Nearly horizontal, so it becomes exactly horizontal.
    expect(extendStroke(points, { x: 0.8, y: 0.11 }, { width: 600, height: 800 })).toEqual([
      { x: 0.1, y: 0.1 },
      { x: 0.8, y: 0.1 },
    ]);
  });

  it("keeps a Note away from the edges of the page", () => {
    expect(notePinRect({ x: 0.4, y: 0.6 })).toMatchObject({ left: 0.4, top: 0.6 });
    const corner = notePinRect({ x: 1, y: 0 });
    expect(corner.left + NOTE_PIN_SIZE_NORM).toBeCloseTo(0.98);
    expect(corner.top).toBe(0.02);
  });

  it("lets the user type text into Highlights, Notes and Text Boxes only", () => {
    expect((["highlight", "note", "textBox"] as const).every((k) => hasEditableText(k))).toBe(true);
    expect((["underline", "strikethrough", "ink"] as const).some((k) => hasEditableText(k))).toBe(
      false,
    );
  });
});
