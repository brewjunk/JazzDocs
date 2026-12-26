import { describe, expect, it } from "vitest";
import { diffSequences, mergeText } from "./textMerge";

const changes = (a: string, b: string) => diffSequences([...a], [...b], (x, y) => x === y);

describe("diffSequences", () => {
  it("finds the changed ranges", () => {
    expect(changes("abc", "abc")).toEqual([]);
    expect(changes("abc", "axc")).toEqual([{ aFrom: 1, aTo: 2, bFrom: 1, bTo: 2 }]);
    expect(changes("", "ab")).toEqual([{ aFrom: 0, aTo: 0, bFrom: 0, bTo: 2 }]);
    expect(changes("ab", "")).toEqual([{ aFrom: 0, aTo: 2, bFrom: 0, bTo: 0 }]);
  });

  it("describes a way from one sequence to the other", () => {
    const pairs = [
      ["kitten sitting", "sitting kitten"],
      ["aaaa", "aabaa"],
      ["the quick fox", "a quick brown fox!"],
    ];
    for (const [a, b] of pairs) {
      let result = "";
      let cursor = 0;
      for (const { aFrom, aTo, bFrom, bTo } of changes(a, b)) {
        result += a.slice(cursor, aFrom) + b.slice(bFrom, bTo);
        cursor = aTo;
      }
      expect(result + a.slice(cursor)).toBe(b);
    }
  });
});

describe("mergeText", () => {
  it("applies an edit to differently formatted text", () => {
    const [first] = mergeText("**a** b", "__a__ b", "**a** b c");
    expect(first).toBe("__a__ b c");
  });

  it("keeps repetitive text in place", () => {
    const base = Array.from({ length: 40 }, (_, i) => `* \`f${i}\`(a: b)  \n  Does it.`);
    const source = base.map((item) => item.replace("  \n  ", "\\\n   ").replace("* ", " * "));
    const editItem = (items: string[]) =>
      items.map((item, i) => (i === 20 ? item.replace("Does", "Does not do") : item));
    const edited = editItem(base);
    const expected = editItem(source);
    const [first] = mergeText(base.join("\n"), source.join("\n"), edited.join("\n"));
    expect(first).toBe(expected.join("\n"));
  });

  it("gives up one piece of formatting before several", () => {
    const [, second] = mergeText("**a** b c", "__a__ b\nc", "**a**x b c");
    expect(second).toContain("\nc");
  });

  it("ends with the edited text alone", () => {
    const all = [...mergeText("**a** b", "__a__ b", "**a** b c")];
    expect(all[all.length - 1]).toBe("**a** b c");
  });
});
