import { fromPartial } from "@total-typescript/shoehorn";
import { describe, expect, it } from "vitest";
import type { PdfAnnotation, PdfBookmarkItem, PdfFormFieldInfo } from "./ipc";
import { storedIdsMoved } from "./pdfStoredIds";

const annotation = (id: string) => fromPartial<PdfAnnotation>({ id });
const field = (id: string) => fromPartial<PdfFormFieldInfo>({ id });
const bookmark = (id: string, children: PdfBookmarkItem[] = []): PdfBookmarkItem => ({
  id,
  title: id,
  pageIndex: 0,
  yPt: null,
  children,
});
const content = (annotations: string[], fields: string[], bookmarks: PdfBookmarkItem[]) => ({
  annotations: annotations.map(annotation),
  formFields: fields.map(field),
  bookmarks,
});

describe("storedIdsMoved", () => {
  it("is false when every stored id still means the same", () => {
    const stored = [bookmark("bm-0", [bookmark("bm-1")])];
    const sent = content(["a", "new"], ["form-p0-1"], [...stored, bookmark("added")]);
    const saved = content(["new", "a"], ["form-p0-1"], [...stored, bookmark("bm-2")]);
    expect(storedIdsMoved(stored, sent, saved)).toBe(false);
  });

  it("is true when deleting an Annotation moved the ones after it", () => {
    const sent = content(["annot-p0-1"], [], []);
    expect(storedIdsMoved([], sent, content(["annot-p0-0"], [], []))).toBe(true);
  });

  it("is true when a form field moved", () => {
    const sent = content([], ["form-p0-3"], []);
    expect(storedIdsMoved([], sent, content([], ["form-p0-2"], []))).toBe(true);
  });

  it("is true when stored Bookmarks changed places", () => {
    const stored = [bookmark("bm-0"), bookmark("bm-1")];
    const sent = content([], [], [stored[1], stored[0]]);
    expect(storedIdsMoved(stored, sent, content([], [], stored))).toBe(true);
  });
});
