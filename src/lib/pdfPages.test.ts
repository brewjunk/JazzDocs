import { describe, expect, it } from "vitest";
import { PdfEditHistory, type PdfEditSnapshot } from "./pdfPages";

const state = (title: string): PdfEditSnapshot => ({
  pageSpecs: [],
  annotations: [],
  bookmarks: [{ id: "bm-1", title, pageIndex: 0, yPt: null, children: [] }],
  textEdits: [],
  images: [],
  formFields: [],
});
const marked = (step: PdfEditSnapshot) => state(`${step.bookmarks[0].title}*`);

/** The titles that undoing goes through, latest first. */
function undoTitles(history: PdfEditHistory): string[] {
  const titles: string[] = [];
  for (let step = history.peekUndo(); step; step = history.peekUndo()) {
    titles.push(step.bookmarks[0].title);
    history.commitUndo(step);
  }
  return titles;
}

describe("PdfEditHistory.continueAfterSave", () => {
  it("updates only the steps recorded since, and keeps or drops the older ones", () => {
    for (const keepOlder of [true, false]) {
      const history = new PdfEditHistory();
      history.push(state("old"));
      const since = history.stepsRecorded;
      history.push(state("new 1"));
      history.push(state("new 2"));
      history.continueAfterSave(since, marked, keepOlder);
      expect(undoTitles(history)).toEqual(["new 2*", "new 1*", ...(keepOlder ? ["old"] : [])]);
    }
  });

  it("knows the newer steps when the oldest ones were dropped because there are too many", () => {
    const history = new PdfEditHistory();
    for (let i = 0; i < 100; i += 1) history.push(state("old"));
    const since = history.stepsRecorded;
    history.push(state("new"));
    history.continueAfterSave(since, marked, true);
    expect(undoTitles(history)).toEqual(["new*", ...Array(99).fill("old")]);
  });

  it("can redo after a save only when the older steps are kept", () => {
    for (const keepOlder of [true, false]) {
      const history = new PdfEditHistory();
      history.push(state("old"));
      history.commitUndo(state("undone"));
      history.continueAfterSave(history.stepsRecorded, marked, keepOlder);
      expect(history.peekRedo() !== null).toBe(keepOlder);
    }
  });
});
