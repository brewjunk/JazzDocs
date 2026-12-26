import { describe, expect, it } from "vitest";
import {
  applyDiskChange,
  applySave,
  keepOwnVersion,
  type MarkdownTabState,
  restoreMarkdownTab,
} from "./markdownTabState";

function tab(content: string, diskContent: string, external: string | null = null): MarkdownTabState {
  return { content, diskContent, externalChangeContent: external, recovered: false };
}

describe("applyDiskChange", () => {
  it("shows the new version when there is nothing to lose", () => {
    const state = tab("a", "a");
    applyDiskChange(state, "b");
    expect(state).toEqual(tab("b", "b"));
  });

  it("leaves unsaved changes for the author to decide about", () => {
    const state = tab("mine", "a");
    applyDiskChange(state, "b");
    expect(state).toEqual(tab("mine", "a", "b"));
    keepOwnVersion(state);
    expect(state).toEqual(tab("mine", "b"));
  });

  it("drops the question when disk returns to a known version", () => {
    const reverted = tab("mine", "a", "b");
    applyDiskChange(reverted, "a");
    expect(reverted).toEqual(tab("mine", "a"));

    const same = tab("mine", "a", "b");
    applyDiskChange(same, "mine");
    expect(same).toEqual(tab("mine", "mine"));
  });
});

describe("applySave", () => {
  it("keeps typing and changes that happened during the save", () => {
    const before = tab("one", "a");
    const typed = tab("one two", "a");
    applySave(typed, before, false);
    expect(typed).toEqual(tab("one two", "one"));

    const changedAgain = tab("one", "a", "theirs");
    applySave(changedAgain, before, false);
    expect(changedAgain).toEqual(tab("one", "one", "theirs"));
  });

  it("starts afresh at a new path", () => {
    const state = tab("one", "a", "theirs");
    applySave(state, { ...state }, true);
    expect(state).toEqual(tab("one", "one"));
  });
});

describe("restoreMarkdownTab", () => {
  const snapshot = { content: "mine", diskContent: "a", hasUnsavedChanges: true };

  it("keeps unsaved changes and points out a newer version on disk", () => {
    expect(restoreMarkdownTab(snapshot, "a")).toEqual({ ...tab("mine", "a"), recovered: true });
    expect(restoreMarkdownTab(snapshot, null)).toEqual({ ...tab("mine", "a"), recovered: true });
    expect(restoreMarkdownTab(snapshot, "b")).toEqual({
      ...tab("mine", "a", "b"),
      recovered: true,
    });
    expect(restoreMarkdownTab(snapshot, "mine")).toEqual(tab("mine", "mine"));
  });

  it("uses the version on disk when there were no unsaved changes", () => {
    const clean = { content: "a", diskContent: "a", hasUnsavedChanges: false };
    expect(restoreMarkdownTab(clean, "b")).toEqual(tab("b", "b"));
    expect(restoreMarkdownTab(clean, null)).toEqual(tab("a", "a"));
  });
});
