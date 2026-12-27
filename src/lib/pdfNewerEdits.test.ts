import { describe, expect, it } from "vitest";
import type { PdfAnnotation, PdfBookmarkItem, PdfFormFieldInfo } from "./ipc";
import { newerEdits, type PdfFreeEdits } from "./pdfNewerEdits";

const rect = { left: 0.1, top: 0.2, width: 0.3, height: 0.05 };
const annotation = (id: string, note: string, extra: Partial<PdfAnnotation> = {}): PdfAnnotation => ({
  id, kind: "note", pageIndex: 0, rects: [rect], color: "#F4D06F", quotedText: "", note, ...extra,
});
const bookmark = (id: string, title: string, children: PdfBookmarkItem[] = []): PdfBookmarkItem => ({
  id, title, pageIndex: 0, yPt: null, children,
});
const field = (id: string, name: string, value = "", pageIndex = 0): PdfFormFieldInfo => ({
  id, name, pageIndex, kind: "text", rect, value, checked: false, options: [], exportValue: "",
  multiline: false, readOnly: false,
});
const edits = (some: Partial<PdfFreeEdits>): PdfFreeEdits => ({
  bookmarks: [], annotations: [], images: [], formFields: [], ...some,
});
const sent = (some: Partial<PdfFreeEdits>) => ({ ...edits(some), pageSpecs: null });

describe("newerEdits", () => {
  it("gives exactly the saved state when nothing changed meanwhile", () => {
    const before = sent({
      annotations: [annotation("ann-1", "Added"), annotation("annot-p0-4", "Stored")],
      bookmarks: [bookmark("bm-user-1", "Added", [bookmark("bm-1", "Stored")])],
    });
    const saved = edits({
      annotations: [annotation("annot-p0-0", "Stored"), annotation("ann-1", "Added")],
      bookmarks: [bookmark("bm-1", "Added", [bookmark("bm-2", "Stored")])],
    });
    expect(newerEdits(before, saved).onSaved(before)).toEqual(saved);
  });

  it("follows an Annotation whose old id belongs to another one now", () => {
    const [b, c] = [annotation("annot-p0-1", "B"), annotation("annot-p0-2", "C")];
    const saved = edits({ annotations: [{ ...b, id: "annot-p0-0" }, { ...c, id: "annot-p0-1" }] });
    const newer = newerEdits(sent({ annotations: [b, c] }), saved);
    expect(newer.ids.annotations.get("annot-p0-1")).toBe("annot-p0-0");
    const { annotations } = newer.onSaved(edits({ annotations: [b, { ...c, note: "C2" }] }));
    expect(annotations.map(({ id, note }) => [id, note])).toEqual([
      ["annot-p0-0", "B"],
      ["annot-p0-1", "C2"],
    ]);
  });

  it("follows Annotations that read back differently by their order", () => {
    const shifted = { rects: [{ ...rect, top: 0.4 }] };
    const [b, c] = [annotation("annot-p0-1", "B"), annotation("annot-p0-2", "C")];
    const saved = edits({
      annotations: [annotation("annot-p0-0", "B", shifted), annotation("annot-p0-1", "C", shifted)],
    });
    const { ids } = newerEdits(sent({ annotations: [b, c] }), saved);
    expect([...ids.annotations]).toEqual([
      ["annot-p0-1", "annot-p0-0"],
      ["annot-p0-2", "annot-p0-1"],
    ]);
  });

  it("does not move an edit to an Annotation of another program after Keep Overlay", () => {
    const mine = annotation("annot-p0-1", "Mine");
    const theirs = annotation("annot-p0-0", "Theirs");
    const newer = newerEdits(sent({ annotations: [mine] }), edits({ annotations: [theirs] }), null);
    expect(newer.ids.annotations.get("annot-p0-1")).toBeNull();
    const { annotations } = newer.onSaved(edits({ annotations: [{ ...mine, note: "Mine 2" }] }));
    expect(annotations.map((item) => item.note)).toEqual(["Theirs", "Mine 2"]);
  });

  it("follows form fields whose position moved, with and without a name", () => {
    const before = [field("form-p0-1", "form-p0-1"), field("form-p0-2", "city")];
    const saved = edits({ formFields: [field("form-p0-0", "form-p0-0"), field("form-p0-1", "city")] });
    const newer = newerEdits(sent({ formFields: before }), saved);
    const { formFields } = newer.onSaved(
      edits({ formFields: [before[0], { ...before[1], value: "Lyon" }] }),
    );
    expect(formFields.map(({ id, value }) => [id, value])).toEqual([
      ["form-p0-0", ""],
      ["form-p0-1", "Lyon"],
    ]);
  });

  it("follows form fields back to their old page when the page plan was not kept", () => {
    const before = {
      ...sent({ formFields: [field("form-p0-3", "city")] }),
      pageSpecs: [{ source: { kind: "original" as const, pageIndex: 1 }, rotationDelta: 0 }],
    };
    const saved = edits({ formFields: [field("form-p1-3", "city", "", 1)] });
    const newer = newerEdits(before, saved, null);
    expect(newer.ids.formFields.get("form-p0-3")).toBe("form-p1-3");
    const { formFields } = newer.onSaved(edits({ formFields: [field("form-p0-3", "city", "Lyon")] }));
    expect(formFields[0].value).toBe("Lyon");
  });

  it("keeps Bookmarks that another program added next to newer changes", () => {
    const before = [bookmark("bm-1", "One"), bookmark("bm-2", "Two")];
    const saved = edits({
      bookmarks: [bookmark("bm-1", "Theirs"), bookmark("bm-2", "One", [bookmark("bm-3", "Below")]), bookmark("bm-4", "Two")],
    });
    const newer = newerEdits(sent({ bookmarks: before }), saved, null);
    const { bookmarks } = newer.onSaved(
      edits({ bookmarks: [before[0], { ...before[1], title: "Second" }] }),
    );
    expect(bookmarks).toEqual([
      bookmark("bm-2", "One", [bookmark("bm-3", "Below")]),
      bookmark("bm-4", "Second"),
      bookmark("bm-1", "Theirs"),
    ]);
  });

  it("does not rename a Bookmark of another program that has the same title", () => {
    const mine = { ...bookmark("bm-1", "Notes"), pageIndex: 0 };
    const theirs = { ...bookmark("bm-1", "Notes"), pageIndex: 5 };
    const saved = edits({ bookmarks: [theirs, { ...mine, id: "bm-2" }] });
    const newer = newerEdits(sent({ bookmarks: [mine] }), saved, null);
    const { bookmarks } = newer.onSaved(edits({ bookmarks: [{ ...mine, title: "Mine" }] }));
    expect(bookmarks.map(({ id, title, pageIndex }) => [id, title, pageIndex])).toEqual([
      ["bm-2", "Mine", 0],
      ["bm-1", "Notes", 5],
    ]);
  });

  it("does not replace an Annotation of another program that took over a position", () => {
    const [x, y] = [annotation("annot-p0-0", "X"), annotation("annot-p0-1", "Y")];
    const saved = edits({ annotations: [annotation("annot-p0-0", "Y by them")] });
    const newer = newerEdits(sent({ annotations: [x, y] }), saved, null);
    const { annotations } = newer.onSaved(edits({ annotations: [{ ...x, note: "X2" }, y] }));
    expect(annotations.map((item) => item.note)).toEqual(["Y by them", "X2"]);
    expect(new Set(annotations.map((item) => item.id)).size).toBe(2);
  });

  it("follows a form field without a name whose page was moved before the save", () => {
    const before = field("form-p1-1", "form-p0-1", "", 1);
    const saved = edits({ formFields: [field("form-p1-1", "form-p1-1", "", 1)] });
    const { formFields } = newerEdits(sent({ formFields: [before] }), saved).onSaved(
      edits({ formFields: [{ ...before, value: "Lyon" }] }),
    );
    expect(formFields[0].value).toBe("Lyon");
  });
});
