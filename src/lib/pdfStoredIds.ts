import type { PdfBookmarkItem, PdfDocumentInfo, PdfOverlayData } from "./ipc";

function sameIds(a: { id: string }[], b: { id: string }[]): boolean {
  const ids = new Set(a.map((item) => item.id));
  return ids.size === b.length && b.every((item) => ids.has(item.id));
}

function flatIds(items: PdfBookmarkItem[]): string[] {
  return items.flatMap((item) => [item.id, ...flatIds(item.children)]);
}

/**
 * Whether an id stands for something else after saving, because ids can be positions in the
 * PDF Document. Undoing to a state with the old ids would then edit the wrong Annotation, form
 * field or Bookmark.
 */
export function storedIdsMoved(
  storedBookmarks: PdfBookmarkItem[],
  sent: Pick<PdfOverlayData, "annotations" | "formFields" | "bookmarks">,
  saved: Pick<PdfDocumentInfo, "annotations" | "formFields" | "bookmarks">,
): boolean {
  const storedIds = new Set(flatIds(storedBookmarks));
  const savedIds = flatIds(saved.bookmarks);
  return (
    !sameIds(sent.annotations, saved.annotations ?? []) ||
    !sameIds(sent.formFields, saved.formFields ?? []) ||
    flatIds(sent.bookmarks).some(
      (id, index) => storedIds.has(id) && savedIds[index] !== id,
    )
  );
}
