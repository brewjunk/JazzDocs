import { describe, expect, it } from "vitest";
import { findMatches, replaceAllMatches, replaceMatch } from "./markdownSearch";

describe("markdownSearch", () => {
  it("returns no matches for an empty query", () => {
    expect(findMatches("JazzDocs", "", false)).toEqual([]);
    expect(findMatches("JazzDocs", "", true)).toEqual([]);
  });

  it("finds non-overlapping matches with case sensitivity toggle", () => {
    expect(findMatches("Jazz jazz JAZZ", "jazz", false)).toEqual([
      { from: 0, to: 4 },
      { from: 5, to: 9 },
      { from: 10, to: 14 },
    ]);
    expect(findMatches("Jazz jazz JAZZ", "jazz", true)).toEqual([{ from: 5, to: 9 }]);
    expect(findMatches("aaaa", "aa", false)).toEqual([
      { from: 0, to: 2 },
      { from: 2, to: 4 },
    ]);
  });

  it("replaces a single match slice accurately", () => {
    const text = "Hello world, hello!";
    const matches = findMatches(text, "hello", false);
    expect(replaceMatch(text, matches[1], "hi")).toBe("Hello world, hi!");
  });

  it("replaces all matches and reports the count", () => {
    expect(replaceAllMatches("Foo bar foo FOO", "foo", "baz", false)).toEqual({
      text: "baz bar baz baz",
      count: 3,
    });
    expect(replaceAllMatches("Foo bar foo FOO", "foo", "baz", true)).toEqual({
      text: "Foo bar baz FOO",
      count: 1,
    });
    expect(replaceAllMatches("No hits here", "xyz", "abc", false)).toEqual({
      text: "No hits here",
      count: 0,
    });
  });
});
