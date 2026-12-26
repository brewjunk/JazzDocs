import { describe, expect, it } from "vitest";
import {
  defaultCopyMarkdownFileName,
  evaluateCloseRequest,
  selectTargetTabs,
  type CloseCandidateTab,
} from "./unsavedCloseGuard";

const SAMPLE_TABS: CloseCandidateTab[] = [
  {
    id: "tab-1",
    kind: "markdown",
    title: "clean.md",
    path: "C:/Docs/clean.md",
    isDirty: false,
    canAutoSave: false,
  },
  {
    id: "tab-2",
    kind: "markdown",
    title: "notes.md",
    path: "C:/Docs/notes.md",
    isDirty: true,
    canAutoSave: true,
  },
  {
    id: "tab-3",
    kind: "markdown",
    title: "Untitled.md",
    path: null,
    isDirty: true,
    canAutoSave: false,
  },
  {
    id: "tab-4",
    kind: "pdf",
    title: "report.pdf",
    path: "C:/Docs/report.pdf",
    isDirty: true,
    canAutoSave: true,
  },
];

describe("unsavedCloseGuard", () => {
  it("does not prompt or auto-save when closing an unmodified Document", () => {
    const result = evaluateCloseRequest(
      SAMPLE_TABS,
      { kind: "tab", tabId: "tab-1" },
      false,
    );
    expect(result.tabsToAutoSave).toEqual([]);
    expect(result.tabsRequiringPrompt).toEqual([]);
  });

  it("prompts when Auto-Save is off and a closing tab is modified", () => {
    const single = evaluateCloseRequest(
      SAMPLE_TABS,
      { kind: "tab", tabId: "tab-2" },
      false,
    );
    expect(single.tabsToAutoSave).toEqual([]);
    expect(single.tabsRequiringPrompt.map((t) => t.id)).toEqual(["tab-2"]);

    const all = evaluateCloseRequest(SAMPLE_TABS, { kind: "window" }, false);
    expect(all.tabsToAutoSave).toEqual([]);
    expect(all.tabsRequiringPrompt.map((t) => t.id)).toEqual([
      "tab-2",
      "tab-3",
      "tab-4",
    ]);
  });

  it("flushes eligible saved Markdown and PDF Documents when Auto-Save is on, while still prompting for unsaved untitled drafts", () => {
    const result = evaluateCloseRequest(SAMPLE_TABS, { kind: "window" }, true);
    expect(result.tabsToAutoSave).toEqual(["tab-2", "tab-4"]);
    expect(result.tabsRequiringPrompt.map((t) => t.id)).toEqual(["tab-3"]);
  });

  it("selects only the targeted tab for single-tab close and all tabs for window close", () => {
    expect(
      selectTargetTabs(SAMPLE_TABS, { kind: "tab", tabId: "tab-4" }).map(
        (t) => t.id,
      ),
    ).toEqual(["tab-4"]);
    expect(
      selectTargetTabs(SAMPLE_TABS, { kind: "tab", tabId: "missing" }),
    ).toEqual([]);
    expect(selectTargetTabs(SAMPLE_TABS, { kind: "window" })).toHaveLength(4);
  });

  it("builds copy filenames for saved and untitled Markdown Documents", () => {
    expect(defaultCopyMarkdownFileName("notes.md", true)).toBe("notes-copy.md");
    expect(defaultCopyMarkdownFileName("Guide.markdown", true)).toBe(
      "Guide-copy.markdown",
    );
    expect(defaultCopyMarkdownFileName("Untitled.md", false)).toBe(
      "Untitled.md",
    );
    expect(defaultCopyMarkdownFileName("Draft", false)).toBe("Draft.md");
  });
});
