import { describe, expect, it } from "vitest";
import type { PdfFormFieldInfo } from "./ipc";
import { syncFormDrafts, withFormDrafts, withRadioSelected } from "./pdfFormFields";

const field = (id: string, more: Partial<PdfFormFieldInfo> = {}): PdfFormFieldInfo => ({
  id,
  name: id,
  pageIndex: 0,
  kind: "text",
  rect: { left: 0, top: 0, width: 0.1, height: 0.1 },
  value: "",
  checked: false,
  exportValue: "",
  options: [],
  readOnly: false,
  multiline: false,
  ...more,
});

describe("PDF form fields", () => {
  it("shows new values, but keeps text the user is typing", () => {
    const fields = [field("name", { value: "Undone" }), field("city", { value: "Undone" })];
    const synced = syncFormDrafts(
      fields,
      { name: "Ella", city: "Paris, still typ" },
      { name: "Ella", city: "Paris" },
    );
    expect(synced.drafts).toEqual({ name: "Undone", city: "Paris, still typ" });
    expect(synced.committed).toEqual({ name: "Undone", city: "Undone" });
  });

  it("forgets the text of fields that are gone and ignores fields without text", () => {
    const synced = syncFormDrafts([field("agree", { kind: "checkbox" })], { old: "a" }, { old: "a" });
    expect(synced).toEqual({ drafts: {}, committed: {} });
  });

  it("puts typed text only into text fields", () => {
    const fields = [
      field("name", { value: "Ella" }),
      field("city", { value: "Paris" }),
      field("size", { kind: "select", value: "M" }),
    ];
    const values = withFormDrafts(fields, { name: "", size: "L" }).map((f) => f.value);
    expect(values).toEqual(["", "Paris", "M"]);
  });

  it("clears only the other radio buttons of the same group", () => {
    const fields = [
      field("r1", { kind: "radio", name: "tempo", checked: true }),
      field("r2", { kind: "radio", name: "tempo" }),
      field("r3", { kind: "radio", name: "key", checked: true }),
      field("c1", { kind: "checkbox", name: "tempo", checked: true }),
    ];
    const checked = withRadioSelected(fields, fields[1]).map((f) => f.checked);
    expect(checked).toEqual([false, true, true, true]);
  });
});
