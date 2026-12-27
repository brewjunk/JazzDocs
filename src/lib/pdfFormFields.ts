import type { PdfFormFieldInfo } from "./ipc";

/** Text by the id of the form field it belongs to. */
export type PdfFormTexts = Record<string, string>;

/**
 * What the text fields show after the form fields changed: the new values, except where the user
 * is typing. `committed` holds the values the drafts started from, so a draft that differs from
 * them has text that is not committed yet.
 */
export function syncFormDrafts(
  fields: PdfFormFieldInfo[],
  drafts: PdfFormTexts,
  committed: PdfFormTexts,
): { drafts: PdfFormTexts; committed: PdfFormTexts } {
  const nextDrafts: PdfFormTexts = {};
  const nextCommitted: PdfFormTexts = {};
  for (const field of fields) {
    if (field.kind !== "text") continue;
    const draft = drafts[field.id];
    const isTyping = draft !== undefined && draft !== committed[field.id];
    nextDrafts[field.id] = isTyping ? draft : field.value;
    nextCommitted[field.id] = field.value;
  }
  return { drafts: nextDrafts, committed: nextCommitted };
}

/** The form fields with the typed text in them. */
export function withFormDrafts(
  fields: PdfFormFieldInfo[],
  drafts: PdfFormTexts,
): PdfFormFieldInfo[] {
  return fields.map((field) =>
    field.kind === "text" ? { ...field, value: drafts[field.id] ?? field.value } : field,
  );
}

/** Selects one radio button and clears the others of its group. */
export function withRadioSelected(
  fields: PdfFormFieldInfo[],
  selected: PdfFormFieldInfo,
): PdfFormFieldInfo[] {
  return fields.map((field) =>
    field.kind === "radio" && field.name === selected.name
      ? { ...field, checked: field.id === selected.id }
      : field,
  );
}
