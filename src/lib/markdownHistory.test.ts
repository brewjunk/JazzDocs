import { describe, expect, it } from "vitest";
import { MarkdownHistory } from "./markdownHistory";

describe("MarkdownHistory", () => {
  it("starts clean with no undo or redo steps", () => {
    const history = new MarkdownHistory("initial");
    expect(history.canUndo).toBe(false);
    expect(history.canRedo).toBe(false);
    expect(history.undo()).toBeNull();
    expect(history.redo()).toBeNull();
  });

  it("ignores duplicate content pushes and supports undo/redo", () => {
    const history = new MarkdownHistory("a");
    history.push("a", "inline", 1000);
    expect(history.canUndo).toBe(false);

    history.push("ab", "inline", 1000);
    history.push("abc", "inline", 2000);
    expect(history.canUndo).toBe(true);
    expect(history.undo()).toBe("ab");
    expect(history.undo()).toBe("a");
    expect(history.undo()).toBeNull();
    expect(history.canRedo).toBe(true);
    expect(history.redo()).toBe("ab");
    expect(history.redo()).toBe("abc");
    expect(history.redo()).toBeNull();
  });

  it("coalesces rapid edits from the same non-replace source within 500ms", () => {
    const history = new MarkdownHistory("a");
    history.push("ab", "inline", 1000);
    history.push("abc", "inline", 1300);
    history.push("abcd", "inline", 1600);

    // All three rapid inline edits collapse into one step
    expect(history.undo()).toBe("a");
    expect(history.canUndo).toBe(false);
  });

  it("does not coalesce across different sources, replace edits, or gaps > 500ms", () => {
    const history = new MarkdownHistory("start");
    history.push("one", "inline", 1000);
    history.push("two", "raw", 1100);
    history.push("three", "replace", 1200);
    history.push("four", "replace", 1250);
    history.push("five", "inline", 2000);

    expect(history.undo()).toBe("four");
    expect(history.undo()).toBe("three");
    expect(history.undo()).toBe("two");
    expect(history.undo()).toBe("one");
    expect(history.undo()).toBe("start");
  });

  it("discards the redo tail when a new edit is pushed and resets cleanly", () => {
    const history = new MarkdownHistory("v0");
    history.push("v1", "inline", 1000);
    history.push("v2", "inline", 2000);
    expect(history.undo()).toBe("v1");
    expect(history.canRedo).toBe(true);

    history.push("v1-branch", "inline", 3000);
    expect(history.canRedo).toBe(false);
    expect(history.undo()).toBe("v1");

    history.reset("fresh");
    expect(history.canUndo).toBe(false);
    expect(history.canRedo).toBe(false);
  });

  it("caps stored entries at 200", () => {
    const history = new MarkdownHistory("e0");
    for (let i = 1; i <= 250; i += 1) {
      history.push(`e${i}`, "replace", i * 1000);
    }
    let steps = 0;
    while (history.undo() !== null) {
      steps += 1;
    }
    expect(steps).toBe(199);
  });
});
