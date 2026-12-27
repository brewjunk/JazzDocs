import { tick, untrack } from "svelte";
import type { PdfFormFieldInfo } from "./ipc";
import { keepTyping } from "./keepTyping";
import {
  syncFormDrafts,
  withFormDrafts,
  withRadioSelected,
  type PdfFormTexts,
} from "./pdfFormFields";
import { followId, followKeys, type PdfFollowedIds } from "./pdfNewerEdits";
import type { PdfViewerHost } from "./pdfViewerHost";
import { groupByPage } from "./pdfViewport";

/**
 * Filling in the form fields of a PDF Document. Typed text stays a draft until it is committed,
 * so that it is one undo step. Create it while the viewer component initializes.
 */
export class PdfFormFilling {
  private readonly host: PdfViewerHost;
  private drafts = $state<PdfFormTexts>({});
  /** The values the drafts started from. A draft that differs has text not committed yet. */
  private committed: PdfFormTexts = {};
  private readonly fieldsByPage = $derived.by(() => groupByPage(this.host.session.formFields));

  constructor(host: PdfViewerHost) {
    this.host = host;
    // Includes changes by Undo, Redo and saving.
    $effect(() => {
      const synced = syncFormDrafts(
        this.host.session.formFields,
        untrack(() => this.drafts),
        this.committed,
      );
      this.drafts = synced.drafts;
      this.committed = synced.committed;
    });
  }

  reset(): void {
    this.drafts = {};
    this.committed = {};
  }

  onPage(pageIndex: number): PdfFormFieldInfo[] {
    return this.fieldsByPage.get(pageIndex) ?? [];
  }

  shownText(field: PdfFormFieldInfo): string {
    return this.drafts[field.id] ?? field.value;
  }

  type(field: PdfFormFieldInfo, text: string): void {
    this.drafts = { ...this.drafts, [field.id]: text };
  }

  commit(field: PdfFormFieldInfo): void {
    const draft = this.drafts[field.id];
    if (draft === undefined || draft === field.value) return;
    this.change(field, { value: draft });
  }

  commitAll(): void {
    const { session } = this.host;
    session.setFormFields(withFormDrafts(session.formFields, this.drafts));
  }

  toggleCheckbox(field: PdfFormFieldInfo, checked: boolean): void {
    if (field.readOnly || field.checked === checked) return;
    this.change(field, { checked });
  }

  selectRadio(field: PdfFormFieldInfo): void {
    if (field.readOnly || field.checked) return;
    const { session } = this.host;
    session.setFormFields(withRadioSelected(session.formFields, field));
  }

  selectOption(field: PdfFormFieldInfo, value: string): void {
    if (field.readOnly || field.value === value) return;
    this.change(field, { value });
  }

  private change(field: PdfFormFieldInfo, change: Partial<PdfFormFieldInfo>): void {
    const { session } = this.host;
    session.setFormFields(
      session.formFields.map((f) => (f.id === field.id ? { ...f, ...change } : f)),
    );
  }

  /** Lets the user go on in the same field inside `pages` after saving gave it another id. */
  async followIds(ids: PdfFollowedIds, pages: HTMLElement | null): Promise<void> {
    const input = document.activeElement?.closest<HTMLInputElement>("[data-field-id]") ?? null;
    const fieldId = followId(ids.formFields, input?.dataset.fieldId ?? null);
    const goOnTyping = keepTyping(input);
    this.drafts = followKeys(ids.formFields, this.drafts);
    this.committed = followKeys(ids.formFields, this.committed);
    await tick();
    if (fieldId !== null) {
      goOnTyping(pages?.querySelector<HTMLInputElement>(`[data-field-id="${fieldId}"]`));
    }
  }
}
