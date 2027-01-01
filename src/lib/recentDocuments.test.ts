import { describe, expect, it } from "vitest";
import { createFakeAppHost } from "../test/fakeAppHost";
import type { RecentDocument } from "./ipc";
import { RecentDocuments } from "./recentDocuments.svelte";

const stored: RecentDocument[] = [1, 2, 3, 4, 5, 6, 7].map((n) => ({
  path: `C:/Docs/${n}.md`,
  title: `${n}.md`,
  kind: "markdown",
}));

function titlesWithout(open: string[]): string[] {
  const recent = new RecentDocuments(createFakeAppHost().host.ipc);
  recent.use(stored);
  return recent.notOpen((path) => open.includes(path)).map((doc) => doc.title);
}

describe("Recent Documents that are not open", () => {
  it("are at most 5, with the most recent first", () => {
    expect(titlesWithout([])).toEqual(["1.md", "2.md", "3.md", "4.md", "5.md"]);
  });

  it("leave out open Documents before the list is cut", () => {
    expect(titlesWithout(["C:/Docs/1.md", "C:/Docs/3.md"])).toEqual([
      "2.md",
      "4.md",
      "5.md",
      "6.md",
      "7.md",
    ]);
  });

  it("are none when all are open", () => {
    expect(titlesWithout(stored.map((doc) => doc.path))).toEqual([]);
  });
});
