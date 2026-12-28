import type { PdfAnnotation, PdfNormalizedPoint } from "./ipc";
import {
  brushOpacityForColor,
  computeInkBounds,
  DEFAULT_HIGHLIGHT_BRUSH_WIDTH,
  DEFAULT_HIGHLIGHT_COLOR,
  DEFAULT_INK_COLOR,
  DEFAULT_INK_STROKE_WIDTH,
  extendStroke,
  FLUORESCENT_PALETTE,
  HIGHLIGHT_BRUSH_OPACITY,
  isFluorescentColor,
  nextUniqueAnnotationId,
} from "./pdfAnnotations";
import type { WindowDrag } from "./pdfDrag.svelte";
import { normalizedPointIn } from "./pdfGeometry";
import type { PdfTools } from "./pdfTools.svelte";
import type { PdfViewerHost } from "./pdfViewerHost";

/** Drawing with the ink pen and the Highlight Brush. */
export class PdfInkDrawing {
  private readonly host: PdfViewerHost;
  private readonly tools: PdfTools;
  private readonly windowDrag: WindowDrag;

  brushColor = $state<string>(DEFAULT_HIGHLIGHT_COLOR);
  brushWidth = $state<number>(DEFAULT_HIGHLIGHT_BRUSH_WIDTH);
  brushOpacity = $state<number>(HIGHLIGHT_BRUSH_OPACITY);
  penColor = $state<string>(DEFAULT_INK_COLOR);
  penWidth = $state<number>(DEFAULT_INK_STROKE_WIDTH);
  private stroke = $state<{ pageIndex: number; points: PdfNormalizedPoint[] } | null>(null);

  readonly isBrush = $derived.by(() => this.tools.active === "highlightBrush");
  /** How the next stroke looks. Only the brush has an opacity. */
  readonly style = $derived.by(() =>
    this.isBrush
      ? { color: this.brushColor, strokeWidth: this.brushWidth, opacity: this.brushOpacity }
      : { color: this.penColor, strokeWidth: this.penWidth },
  );

  constructor(host: PdfViewerHost, tools: PdfTools, windowDrag: WindowDrag) {
    this.host = host;
    this.tools = tools;
    this.windowDrag = windowDrag;
  }

  pickBrushColor(color: string): void {
    this.brushOpacity = brushOpacityForColor(this.brushColor, color, this.brushOpacity);
    this.brushColor = color;
  }

  /** Picks up the brush for Reading Mode, which only has the fluorescent colors. */
  takeFluorescentBrush(): void {
    if (!isFluorescentColor(this.brushColor)) this.pickBrushColor(FLUORESCENT_PALETTE[0].hex);
    this.tools.active = "highlightBrush";
  }

  get isDrawing(): boolean {
    return this.stroke !== null;
  }

  /** The stroke that the user is drawing on this page right now. */
  strokeOnPage(pageIndex: number): PdfNormalizedPoint[] | null {
    return this.stroke?.pageIndex === pageIndex ? this.stroke.points : null;
  }

  start(event: MouseEvent, pageIndex: number): void {
    const pageEl = event.currentTarget as HTMLElement | null;
    if (!pageEl) return;
    event.preventDefault();

    const { style } = this;
    const isStraight = event.shiftKey;
    const pointAt = ({ clientX, clientY }: MouseEvent) =>
      normalizedPointIn(pageEl.getBoundingClientRect(), clientX, clientY);
    this.stroke = { pageIndex, points: [pointAt(event)] };

    this.windowDrag.start(
      (moveEvent) => {
        if (!this.stroke) return;
        const { points } = this.stroke;
        const next = extendStroke(
          points,
          pointAt(moveEvent),
          isStraight || moveEvent.shiftKey ? pageEl.getBoundingClientRect() : null,
        );
        if (next !== points) this.stroke = { ...this.stroke, points: next };
      },
      () => {
        const finished = this.stroke;
        this.stroke = null;
        if (!finished) return;
        const strokes = [finished.points];
        const bounds = computeInkBounds(strokes);
        if (!bounds) return;
        const { session } = this.host;
        const created: PdfAnnotation = {
          id: nextUniqueAnnotationId(session.annotations),
          kind: "ink",
          pageIndex: finished.pageIndex,
          rects: [bounds],
          quotedText: "",
          note: "",
          inkStrokes: strokes,
          ...style,
        };
        session.setAnnotations([...session.annotations, created]);
      },
    );
  }

  /** Drops the stroke that the user is drawing. */
  cancel(): void {
    this.stroke = null;
  }
}
