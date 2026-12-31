import { tick } from "svelte";
import type { PdfAnnotation, PdfNormalizedRect } from "./ipc";
import { keepTyping } from "./keepTyping";
import {
  annotationScrollTop,
  brushOpacityForColor,
  clampHighlightBrushOpacity,
  clampTextBoxRect,
  clampTextBoxResizeRect,
  DEFAULT_HIGHLIGHT_COLOR,
  DEFAULT_INK_STROKE_WIDTH,
  DEFAULT_NOTE_COLOR,
  DEFAULT_STRIKETHROUGH_COLOR,
  DEFAULT_TEXT_BOX_COLOR,
  DEFAULT_TEXT_BOX_FONT_SIZE,
  DEFAULT_TEXT_BOX_HEIGHT_NORM,
  DEFAULT_TEXT_BOX_WIDTH_NORM,
  DEFAULT_UNDERLINE_COLOR,
  hasEditableText,
  HIGHLIGHT_BRUSH_OPACITY,
  isHighlightBrushAnnotation,
  isTextMarkupKind,
  nextUniqueAnnotationId,
  notePinRect,
  sameHexColor,
  type PdfTextMarkupKind,
  type PdfTextSelectionResult,
} from "./pdfAnnotations";
import { pageElementOf, PdfBoxDrag, type PdfBoxDragMode, type WindowDrag } from "./pdfDrag.svelte";
import { normalizedPointIn } from "./pdfGeometry";
import { followId, type PdfFollowedIds } from "./pdfNewerEdits";
import type { PdfPageView } from "./pdfPageView.svelte";
import type { PdfTools } from "./pdfTools.svelte";
import type { PdfViewerHost } from "./pdfViewerHost";
import { groupByPage } from "./pdfViewport";

/**
 * Creating, selecting and changing Annotations, except for drawing ink. Typed text stays a draft
 * until it is committed, so that it is one undo step. Create it while the viewer component
 * initializes.
 */
export class PdfAnnotationEditing {
  private readonly host: PdfViewerHost;
  private readonly view: PdfPageView;
  private readonly tools: PdfTools;
  private readonly drag: PdfBoxDrag;

  highlightColor = $state<string>(DEFAULT_HIGHLIGHT_COLOR);
  /** Text the user selected before choosing what to do with it. */
  private pendingSelection = $state<PdfTextSelectionResult | null>(null);
  private selectedId = $state<string | null>(null);
  /** The text of the selected Annotation, as typed so far. */
  draft = $state("");
  /** Live opacity preview while dragging the Highlight Brush opacity slider. */
  private draftOpacity = $state<{ id: string; opacity: number } | null>(null);
  private lastDraftId: string | null = null;
  private lastDraftNote = "";
  private suppressNextClick = false;
  noteInput = $state<HTMLTextAreaElement | null>(null);
  textBoxInput = $state<HTMLTextAreaElement | null>(null);

  private readonly annotationsByPage = $derived.by(() =>
    groupByPage(this.host.session.annotations),
  );
  readonly selected = $derived.by(() =>
    this.selectedId
      ? (this.host.session.annotations.find((a) => a.id === this.selectedId) ?? null)
      : null,
  );
  readonly selectedTextBox = $derived.by(() =>
    this.selected?.kind === "textBox" ? this.selected : null,
  );

  constructor(host: PdfViewerHost, view: PdfPageView, tools: PdfTools, windowDrag: WindowDrag) {
    this.host = host;
    this.view = view;
    this.tools = tools;
    this.drag = new PdfBoxDrag(windowDrag, {
      clampMove: clampTextBoxRect,
      clampResize: clampTextBoxResizeRect,
      onDrop: (id, rect) => this.change(id, { rects: [rect] }),
    });
    $effect(() => this.syncDraft());
  }

  get hasPendingSelection(): boolean {
    return this.pendingSelection !== null;
  }

  get hasSelected(): boolean {
    return this.selectedId !== null;
  }

  get isDragging(): boolean {
    return this.drag.isActive;
  }

  reset(): void {
    this.pendingSelection = null;
    this.selectedId = null;
    this.draft = "";
    this.draftOpacity = null;
    this.drag.cancel();
  }

  onPage(pageIndex: number): PdfAnnotation[] {
    return this.annotationsByPage.get(pageIndex) ?? [];
  }

  isSelected(annot: PdfAnnotation): boolean {
    return this.selectedId === annot.id;
  }

  /** Where the text box is shown, which differs from where it is stored while the user drags it. */
  shownRect(annot: PdfAnnotation): PdfNormalizedRect | null {
    return this.drag.rectOf(annot.id) ?? annot.rects[0] ?? null;
  }

  /** Opacity shown on screen, which differs from what is stored while dragging the slider. */
  shownOpacity(annot: PdfAnnotation, fallback = 1): number {
    if (this.draftOpacity?.id === annot.id) return this.draftOpacity.opacity;
    return annot.opacity ?? fallback;
  }

  private find(id: string): PdfAnnotation | undefined {
    return this.host.session.annotations.find((a) => a.id === id);
  }

  private add(created: Omit<PdfAnnotation, "id">): PdfAnnotation {
    const { session } = this.host;
    const annot = { ...created, id: nextUniqueAnnotationId(session.annotations) };
    session.setAnnotations([...session.annotations, annot]);
    return annot;
  }

  private change(id: string, change: Partial<PdfAnnotation>): void {
    const { session } = this.host;
    session.setAnnotations(session.annotations.map((a) => (a.id === id ? { ...a, ...change } : a)));
  }

  // Selecting

  select(annot: PdfAnnotation, focusText = false): void {
    this.commitText();
    this.setSelected(annot);
    if (focusText) {
      void tick().then(() => {
        (annot.kind === "textBox" ? this.textBoxInput : this.noteInput)?.focus();
      });
    }
  }

  /** Selects an Annotation and starts the draft from its text. */
  private setSelected(annot: PdfAnnotation): void {
    this.selectedId = annot.id;
    this.draft = annot.note;
    this.lastDraftId = annot.id;
    this.lastDraftNote = annot.note;
  }

  /** Scrolls to an Annotation and selects it. */
  goTo(annot: PdfAnnotation): void {
    this.view.scrollTo(annotationScrollTop(this.view.layout.layouts, annot));
    this.select(annot);
  }

  clearSelection = (): void => {
    this.commitText();
    this.selectedId = null;
    this.lastDraftId = null;
    this.lastDraftNote = "";
  };

  /** Selects nothing any more, because something else is selected. Does not commit the draft. */
  deselect(): void {
    this.commitInkOpacity();
    this.selectedId = null;
  }

  // Typed text

  commitText = (): void => {
    this.commitInkOpacity();
    const current = this.selected;
    if (!current || !hasEditableText(current.kind) || this.draft === current.note) return;
    const note = this.draft;
    this.lastDraftId = current.id;
    this.lastDraftNote = note;
    this.change(current.id, { note });
  };

  /** Replaces the draft only for another Annotation, or when its text changed, such as by Undo. */
  private syncDraft(): void {
    const current = this.selected;
    if (!current) {
      if (this.selectedId !== null) {
        this.selectedId = null;
        this.draft = "";
      }
      this.lastDraftId = null;
      this.lastDraftNote = "";
      return;
    }
    if (current.id !== this.lastDraftId || current.note !== this.lastDraftNote) {
      this.draft = current.note;
      this.lastDraftId = current.id;
      this.lastDraftNote = current.note;
    }
  }

  /** Goes on with the same Annotation after saving gave it another id. */
  async followIds(ids: PdfFollowedIds): Promise<void> {
    const goOnTyping = keepTyping(this.textBoxInput);
    this.selectedId = followId(ids.annotations, this.selectedId);
    this.lastDraftId = followId(ids.annotations, this.lastDraftId);
    this.drag.follow((id) => followId(ids.annotations, id));
    await tick();
    goOnTyping(this.textBoxInput);
  }

  // Marking text

  forgetPendingSelection(): void {
    this.pendingSelection = null;
  }

  /** Marks the text the user has selected on a page. Returns false when there is none. */
  markSelectedText(kind: PdfTextMarkupKind): boolean {
    const selection = this.pendingSelection ?? this.view.selectedText();
    if (!selection) return false;
    this.mark(selection, kind);
    return true;
  }

  /** The user let go of the mouse, so there may be selected text to mark now or later. */
  takeSelectedText(): void {
    const { active, markupKind } = this.tools;
    if (active !== "select" && !markupKind) return;
    const selection = this.view.selectedText();
    if (!selection) {
      this.pendingSelection = null;
      return;
    }
    if (!markupKind) {
      this.pendingSelection = selection;
      return;
    }
    this.mark(selection, markupKind);
    // The click that ends the drag must not close the new Annotation.
    this.suppressNextClick = true;
    setTimeout(() => {
      this.suppressNextClick = false;
    }, 0);
  }

  /** Whether this click only ended a drag over text. */
  takeSuppressedClick(): boolean {
    const isSuppressed = this.suppressNextClick;
    this.suppressNextClick = false;
    return isSuppressed;
  }

  private mark(selection: PdfTextSelectionResult, kind: PdfTextMarkupKind): void {
    const colors = {
      highlight: this.highlightColor,
      underline: DEFAULT_UNDERLINE_COLOR,
      strikethrough: DEFAULT_STRIKETHROUGH_COLOR,
    };
    const created = this.add({
      kind,
      pageIndex: selection.pageIndex,
      rects: selection.rects.map((r) => ({ ...r })),
      color: colors[kind],
      quotedText: selection.quotedText,
      note: "",
      ...(selection.textRotation !== 0 ? { textRotation: selection.textRotation } : {}),
    });
    window.getSelection()?.removeAllRanges();
    this.pendingSelection = null;
    this.setSelected(created);
  }

  // Notes and text boxes

  /** Puts a new note or text box where the user clicked on the page. */
  place(event: MouseEvent, pageIndex: number, kind: "note" | "textBox"): void {
    const pageEl = event.currentTarget as HTMLElement | null;
    if (!pageEl) return;
    const point = normalizedPointIn(pageEl.getBoundingClientRect(), event.clientX, event.clientY);
    const placed =
      kind === "textBox"
        ? {
            rects: [
              clampTextBoxRect({
                left: point.x,
                top: point.y,
                width: DEFAULT_TEXT_BOX_WIDTH_NORM,
                height: DEFAULT_TEXT_BOX_HEIGHT_NORM,
              }),
            ],
            color: DEFAULT_TEXT_BOX_COLOR,
            fontSize: DEFAULT_TEXT_BOX_FONT_SIZE,
          }
        : { rects: [notePinRect(point)], color: DEFAULT_NOTE_COLOR };
    const created = this.add({ kind, pageIndex, quotedText: "", note: "", ...placed });
    this.tools.putDown();
    this.select(created, true);
  }

  startTextBoxDrag(event: MouseEvent, annot: PdfAnnotation, mode: PdfBoxDragMode): void {
    const rect = annot.rects[0];
    const pageEl = pageElementOf(event);
    if (event.button !== 0 || !rect || !pageEl) return;
    event.stopPropagation();
    event.preventDefault();
    this.commitText();
    if (!this.isSelected(annot)) this.setSelected(annot);
    this.drag.start(event, pageEl, { id: annot.id, rect }, mode);
  }

  // Changing

  recolor(id: string, color: string): void {
    this.commitText();
    const existing = this.find(id);
    if (!existing || sameHexColor(existing.color, color)) return;
    this.change(
      id,
      isHighlightBrushAnnotation(existing) && existing.opacity !== undefined
        ? { color, opacity: brushOpacityForColor(existing.color, color, existing.opacity) }
        : { color },
    );
  }

  /** Returns false when no marked text is selected. */
  recolorSelectedMarkup(color: string): boolean {
    if (!this.selected || !isTextMarkupKind(this.selected.kind)) return false;
    this.recolor(this.selected.id, color);
    return true;
  }

  previewInkOpacity(id: string, opacity: number): void {
    if (this.find(id)?.kind !== "ink") return;
    this.draftOpacity = { id, opacity: clampHighlightBrushOpacity(opacity) };
  }

  commitInkOpacity(id?: string, opacity?: number): void {
    const targetId = id ?? this.draftOpacity?.id;
    const rawOpacity =
      opacity ?? (this.draftOpacity && this.draftOpacity.id === targetId ? this.draftOpacity.opacity : undefined);
    if (!targetId || rawOpacity === undefined) {
      this.draftOpacity = null;
      return;
    }
    if (this.draftOpacity?.id === targetId) {
      this.draftOpacity = null;
    }
    const existing = this.find(targetId);
    if (existing?.kind !== "ink") return;
    const nextOpacity = clampHighlightBrushOpacity(rawOpacity);
    if (Math.abs((existing.opacity ?? HIGHLIGHT_BRUSH_OPACITY) - nextOpacity) < 0.001) return;
    this.change(targetId, { opacity: nextOpacity });
  }

  setInkOpacity(id: string, opacity: number): void {
    this.commitText();
    this.commitInkOpacity(id, opacity);
  }

  setInkWidth(id: string, widthPt: number): void {
    this.commitText();
    const existing = this.find(id);
    if (existing?.kind !== "ink") return;
    if (Math.abs((existing.strokeWidth ?? DEFAULT_INK_STROKE_WIDTH) - widthPt) < 0.01) return;
    this.change(id, { strokeWidth: widthPt });
  }

  setFontSize(id: string, fontSizePt: number): void {
    this.commitText();
    const existing = this.find(id);
    if (existing?.kind !== "textBox") return;
    if (Math.abs((existing.fontSize ?? DEFAULT_TEXT_BOX_FONT_SIZE) - fontSizePt) < 0.01) return;
    this.change(id, { fontSize: fontSizePt });
  }

  setNote = (id: string, note: string): void => {
    const existing = this.find(id);
    if (!existing || existing.note === note) return;
    this.change(id, { note });
    if (this.selectedId === id) this.draft = note;
  };

  delete = (id: string): void => {
    const { session } = this.host;
    if (!this.find(id)) return;
    if (this.draftOpacity?.id === id) this.draftOpacity = null;
    if (this.selectedId === id) {
      this.selectedId = null;
      this.draft = "";
    }
    session.setAnnotations(session.annotations.filter((a) => a.id !== id));
  };

  deleteSelected(): void {
    if (this.selectedId !== null) this.delete(this.selectedId);
  }
}
