import type { PdfAnnotation, PdfNormalizedPoint } from "./ipc";
import {
  computeInkBounds,
  DEFAULT_INK_STROKE_WIDTH,
  isHighlightBrushAnnotation,
} from "./pdfAnnotations";
import type { WindowDrag } from "./pdfDrag.svelte";
import { eraseFromStroke, flattenStroke } from "./pdfEraser";
import { followId, type PdfFollowedIds } from "./pdfNewerEdits";
import type { PdfTools } from "./pdfTools.svelte";
import type { PdfViewerHost } from "./pdfViewerHost";

/** Half the width of the eraser in CSS pixels, which is as large as its cursor at any zoom. */
const ERASER_RADIUS_PX = 7;

/** Rubbing out strokes of the Highlight Brush. Nothing changes until the user lets go. */
export class PdfErasing {
  private readonly host: PdfViewerHost;
  private readonly tools: PdfTools;
  private readonly windowDrag: WindowDrag;
  /** What is left of the strokes that this drag has touched, by Annotation. */
  private left = $state.raw<ReadonlyMap<string, PdfNormalizedPoint[][]>>(new Map());

  /** The strokes of this drag as short lines, made once, as each time rounds them a little more. */
  private flat = new Map<PdfNormalizedPoint[], PdfNormalizedPoint[]>();

  readonly isActive = $derived.by(() => this.tools.active === "eraser");

  constructor(host: PdfViewerHost, tools: PdfTools, windowDrag: WindowDrag) {
    this.host = host;
    this.tools = tools;
    this.windowDrag = windowDrag;
  }

  take(): void {
    this.tools.active = "eraser";
  }

  /** The strokes to show for an Annotation, without what the user is rubbing out. */
  strokesOf(annotation: PdfAnnotation): PdfNormalizedPoint[][] {
    return this.left.get(annotation.id) ?? annotation.inkStrokes ?? [];
  }

  start(event: MouseEvent, pageIndex: number): void {
    const pageEl = event.currentTarget as HTMLElement | null;
    if (!pageEl) return;
    event.preventDefault();
    // Also beside the page, or the eraser would rub along its edge there.
    const pointAt = ({ clientX, clientY }: MouseEvent) => {
      const { left, top, width, height } = pageEl.getBoundingClientRect();
      return { x: (clientX - left) / width, y: (clientY - top) / height };
    };
    let from = pointAt(event);
    this.windowDrag.start(
      (moveEvent) => {
        const to = pointAt(moveEvent);
        this.sweep(pageEl, pageIndex, from, to);
        from = to;
      },
      () => this.finish(),
    );
    // After `start`, which drops an earlier drag.
    this.left = new Map();
    this.flat = new Map();
    this.sweep(pageEl, pageIndex, from, from);
  }

  private sweep(
    pageEl: HTMLElement,
    pageIndex: number,
    from: PdfNormalizedPoint,
    to: PdfNormalizedPoint,
  ): void {
    const { session } = this.host;
    const pageInfo = session.pages[pageIndex];
    const shown = pageEl.getBoundingClientRect();
    if (!pageInfo || shown.width <= 0) return;
    const page = { width: pageInfo.widthPt, height: pageInfo.heightPt };
    const radius = (ERASER_RADIUS_PX * page.width) / shown.width;
    const next = new Map(this.left);
    for (const annotation of session.annotations) {
      if (annotation.pageIndex !== pageIndex || !isHighlightBrushAnnotation(annotation)) continue;
      const width = annotation.strokeWidth ?? DEFAULT_INK_STROKE_WIDTH;
      let isTouched = false;
      const strokes = this.strokesOf(annotation).flatMap((stroke) => {
        if (stroke.length === 0) return [stroke];
        const flat = this.flat.get(stroke) ?? flattenStroke(stroke, page);
        this.flat.set(stroke, flat);
        const rest = eraseFromStroke(flat, width, { from, to, radius, page });
        if (rest) isTouched = true;
        // What is left is flat already.
        for (const piece of rest ?? []) this.flat.set(piece, piece);
        return rest ?? [stroke];
      });
      if (isTouched) next.set(annotation.id, strokes);
    }
    this.left = next;
  }

  private finish(): void {
    const { left } = this;
    this.left = new Map();
    if (left.size === 0) return;
    const { session } = this.host;
    session.setAnnotations(
      session.annotations.flatMap((annotation) => {
        const inkStrokes = left.get(annotation.id);
        if (!inkStrokes) return [annotation];
        const bounds = computeInkBounds(inkStrokes);
        return bounds ? [{ ...annotation, inkStrokes, rects: [bounds] }] : [];
      }),
    );
  }

  /** Goes on with the same Annotations after saving gave them other ids. */
  followIds(ids: PdfFollowedIds): void {
    if (this.left.size === 0) return;
    this.left = new Map(
      [...this.left].flatMap(([id, strokes]) => {
        const newId = followId(ids.annotations, id);
        return newId === null ? [] : [[newId, strokes] as const];
      }),
    );
  }

  /** Brings back what the user is rubbing out. */
  cancel(): void {
    this.left = new Map();
  }
}
