import { describe, expect, it } from "vitest";
import { restoreLineEndings, toEditorLineEndings } from "./lineEndings";

describe("Line endings", () => {
  it.each(["a\nb\n", "a\r\nb\r\n", "a\rb\r", "a\r\nb\nc\r\n", "", "no break"])(
    "survive editing %j without changes",
    (text) => {
      expect(toEditorLineEndings(text)).not.toContain("\r");
      expect(restoreLineEndings(toEditorLineEndings(text), text)).toBe(text);
    },
  );

  it("of new lines follow the Document", () => {
    expect(restoreLineEndings("a\nnew\nb\n", "a\r\nb\r\n")).toBe("a\r\nnew\r\nb\r\n");
    expect(restoreLineEndings("a\nnew\n", "a\n")).toBe("a\nnew\n");
  });

  it("stay with their lines when they are mixed", () => {
    expect(restoreLineEndings("a\nb\nnew\nc\n", "a\r\nb\nc\r\n")).toBe("a\r\nb\nnew\r\nc\r\n");
  });
});
