import { isTextMarkupKind, type PdfTextMarkupKind } from "./pdfAnnotations";

export type PdfAnnotationTool =
  | "select"
  | "highlight"
  | "highlightBrush"
  | "underline"
  | "strikethrough"
  | "note"
  | "textBox"
  | "ink"
  | "eraser"
  | "editText";

/** The tool that decides what a click or drag on a page does. */
export class PdfTools {
  active = $state<PdfAnnotationTool>("select");
  readonly isFreehand = $derived.by(
    () => this.active === "ink" || this.active === "highlightBrush",
  );
  /** What the user marks text with, if the tool does that. */
  readonly markupKind = $derived.by<PdfTextMarkupKind | null>(() =>
    isTextMarkupKind(this.active) ? this.active : null,
  );
  /** Clicks and drags belong to the page, not to what is shown on it. */
  readonly worksOnPage = $derived.by(() => this.active !== "select");

  /** Picks up a tool, or puts it down when the user already has it. */
  toggle(tool: PdfAnnotationTool): void {
    this.active = this.active === tool ? "select" : tool;
  }

  putDown(): void {
    this.active = "select";
  }
}
