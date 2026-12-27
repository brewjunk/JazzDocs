import { describe, expect, it } from "vitest";
import type { PdfBookmarkItem } from "./ipc";
import { bookmarkIds, nextUniqueBookmarkId, withUniqueBookmarkIds } from "./pdfBookmarks";

function bookmark(id: string, title: string, children: PdfBookmarkItem[] = []): PdfBookmarkItem {
  return { id, title, pageIndex: 0, yPt: 700, children };
}

describe("Bookmark ids", () => {
  it("gives a new Bookmark an id that no Bookmark has, at any level", () => {
    const tree = [bookmark("bm-1", "Chapter", [bookmark("bm-user-1", "Nested")])];
    expect(bookmarkIds(tree)).not.toContain(nextUniqueBookmarkId(tree));
  });

  it("repairs ids that a PDF Overlay from an older version holds twice", () => {
    const tree = [
      bookmark("bm-1", "Chapter", [bookmark("bm-user-1", "Nested")]),
      bookmark("bm-user-1", "Second"),
      bookmark("bm-user-1", "Third"),
    ];
    const repaired = withUniqueBookmarkIds(tree);
    const ids = bookmarkIds(repaired);
    expect(new Set(ids).size).toBe(4);
    expect(ids.slice(0, 2)).toEqual(["bm-1", "bm-user-1"]);
    expect(repaired.map((item) => item.title)).toEqual(["Chapter", "Second", "Third"]);
    expect(repaired[0].children[0].title).toBe("Nested");
  });
});
