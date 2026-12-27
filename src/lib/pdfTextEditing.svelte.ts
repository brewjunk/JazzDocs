import { tick } from "svelte";
import type { PdfTextBlock } from "./ipc";
import type { PdfPageRequest } from "./pdfPageView.svelte";
import type { PdfTools } from "./pdfTools.svelte";
import type { PdfViewerHost } from "./pdfViewerHost";
import { setBoundedPageEntry, type PdfPageLayout } from "./pdfViewport";

/** Changing the text that is part of the pages, one text block at a time. */
export class PdfTextEditing {
  private readonly host: PdfViewerHost;
  private readonly tools: PdfTools;
  private readonly blocksByPage = new Map<number, PdfTextBlock[]>();
  private readonly inFlight = new Set<string>();
  private revision = $state(0);
  private editing = $state<PdfTextBlock | null>(null);
  draft = $state("");
  input = $state<HTMLInputElement | null>(null);

  constructor(host: PdfViewerHost, tools: PdfTools) {
    this.host = host;
    this.tools = tools;
  }

  get isEditing(): boolean {
    return this.editing !== null;
  }

  isEditingBlock(block: PdfTextBlock): boolean {
    return (
      this.editing?.pageIndex === block.pageIndex && this.editing.objectIndex === block.objectIndex
    );
  }

  reset(): void {
    this.clearBlocks();
    this.revision = 0;
    this.cancel();
  }

  /** Loads the text blocks again after the pages changed. */
  invalidate(): void {
    this.clearBlocks();
    this.revision += 1;
    this.editing = null;
  }

  private clearBlocks(): void {
    this.blocksByPage.clear();
    this.inFlight.clear();
  }

  /** The text blocks that the user can edit now on this page. */
  onPage(pageIndex: number): PdfTextBlock[] {
    void this.revision;
    if (this.tools.active !== "editText") return [];
    return this.blocksByPage.get(pageIndex) ?? [];
  }

  /** Whether the user wants to edit text, but none of these pages has any. */
  findsNothingOn(layouts: PdfPageLayout[]): boolean {
    void this.revision;
    return (
      this.tools.active === "editText" &&
      layouts.length > 0 &&
      layouts.every((l) => this.blocksByPage.get(l.pageIndex)?.length === 0)
    );
  }

  requestBlocks: PdfPageRequest = (docId, layouts) => {
    for (const { pageIndex } of layouts) {
      if (this.blocksByPage.has(pageIndex)) continue;
      const flightKey = `${docId}:${pageIndex}`;
      if (this.inFlight.has(flightKey)) continue;
      this.inFlight.add(flightKey);
      void this.host.ipc
        .getPdfPageTextBlocks(docId, pageIndex)
        .then((blocks) => {
          if (this.host.session.docId !== docId) return;
          setBoundedPageEntry(this.blocksByPage, pageIndex, blocks);
          this.revision += 1;
        })
        .catch(() => {
          // Document may have been closed while text block extraction was in flight
        })
        .finally(() => {
          this.inFlight.delete(flightKey);
        });
    }
  };

  async start(block: PdfTextBlock): Promise<void> {
    if (this.isEditingBlock(block)) return;
    const { pageIndex, objectIndex } = block;
    const { session } = this.host;
    const { pageSpecs } = session;
    void this.commit();
    // Wait for the reactive pagesVersion flush of any change still being applied, so that it
    // does not close the text block while the user types in it.
    await session.changesApplied();
    await tick();
    if (this.tools.active !== "editText" || this.host.session.pageSpecs !== pageSpecs) return;
    const existingEdit = this.host.session.textEdits.find(
      (e) => e.pageIndex === pageIndex && e.objectIndex === objectIndex,
    );
    const text = existingEdit?.text ?? block.text;
    this.editing = { ...block, text };
    this.draft = text;
    await tick();
    this.input?.focus();
    this.input?.select();
  }

  async commit(): Promise<void> {
    const current = this.editing;
    if (!current) return;
    const { session } = this.host;
    const { pageSpecs } = session;
    const text = this.draft;
    this.editing = null;
    if (text === current.text) return;
    const isApplied = await session.editText({
      pageIndex: current.pageIndex,
      objectIndex: current.objectIndex,
      text,
      originalText: current.text,
    });
    if (!isApplied && !this.editing && this.host.session.pageSpecs === pageSpecs) {
      // Let the user try again instead of losing what they typed.
      this.editing = current;
      this.draft = text;
    }
  }

  cancel(): void {
    this.editing = null;
    this.draft = "";
  }
}
