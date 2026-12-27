import type { PdfBookmarkItem } from "./ipc";
import { nextUniqueId } from "./pdfGeometry";

export function cloneBookmarkTree(items: PdfBookmarkItem[]): PdfBookmarkItem[] {
  return items.map((item) => ({
    ...item,
    children: cloneBookmarkTree(item.children),
  }));
}

export function bookmarksEqual(
  a: PdfBookmarkItem[],
  b: PdfBookmarkItem[],
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i];
    const y = b[i];
    if (
      x.id !== y.id ||
      x.title !== y.title ||
      x.pageIndex !== y.pageIndex ||
      x.yPt !== y.yPt ||
      !bookmarksEqual(x.children, y.children)
    ) {
      return false;
    }
  }
  return true;
}

export function bookmarkIds(items: PdfBookmarkItem[]): string[] {
  return items.flatMap((item) => [item.id, ...bookmarkIds(item.children)]);
}

export function nextUniqueBookmarkId(existing: PdfBookmarkItem[]): string {
  return nextUniqueId("bm-user", bookmarkIds(existing));
}

/** Copies the tree. PDF Overlays from older versions can hold the same id more than once. */
export function withUniqueBookmarkIds(items: PdfBookmarkItem[]): PdfBookmarkItem[] {
  const allIds = bookmarkIds(items);
  const usedIds = new Set<string>();
  const copy = (item: PdfBookmarkItem): PdfBookmarkItem => {
    const id = usedIds.has(item.id)
      ? nextUniqueId("bm-user", [...allIds, ...usedIds])
      : item.id;
    usedIds.add(id);
    return { ...item, id, children: item.children.map(copy) };
  };
  return items.map(copy);
}

export function addBookmarkToTree(
  items: PdfBookmarkItem[],
  bookmark: PdfBookmarkItem,
): PdfBookmarkItem[] {
  return [...items, bookmark];
}

export function renameBookmarkInTree(
  items: PdfBookmarkItem[],
  id: string,
  newTitle: string,
): PdfBookmarkItem[] {
  const trimmed = newTitle.trim();
  if (!trimmed) return items;
  let changed = false;
  const next = items.map((item) => {
    if (item.id === id) {
      if (item.title === trimmed) return item;
      changed = true;
      return { ...item, title: trimmed };
    }
    if (item.children.length === 0) return item;
    const nextChildren = renameBookmarkInTree(item.children, id, trimmed);
    if (nextChildren !== item.children) {
      changed = true;
      return { ...item, children: nextChildren };
    }
    return item;
  });
  return changed ? next : items;
}

export function reorderBookmarkInTree(
  items: PdfBookmarkItem[],
  id: string,
  direction: "up" | "down",
): PdfBookmarkItem[] {
  const idx = items.findIndex((item) => item.id === id);
  if (idx >= 0) {
    const targetIdx = direction === "up" ? idx - 1 : idx + 1;
    if (targetIdx < 0 || targetIdx >= items.length) return items;
    const next = [...items];
    const [moved] = next.splice(idx, 1);
    next.splice(targetIdx, 0, moved);
    return next;
  }

  let changed = false;
  const next = items.map((item) => {
    if (item.children.length === 0) return item;
    const nextChildren = reorderBookmarkInTree(item.children, id, direction);
    if (nextChildren !== item.children) {
      changed = true;
      return { ...item, children: nextChildren };
    }
    return item;
  });
  return changed ? next : items;
}

export function deleteBookmarkInTree(
  items: PdfBookmarkItem[],
  id: string,
): PdfBookmarkItem[] {
  let changed = false;
  const next: PdfBookmarkItem[] = [];
  for (const item of items) {
    if (item.id === id) {
      changed = true;
      continue;
    }
    if (item.children.length > 0) {
      const nextChildren = deleteBookmarkInTree(item.children, id);
      if (nextChildren !== item.children) {
        changed = true;
        next.push({ ...item, children: nextChildren });
        continue;
      }
    }
    next.push(item);
  }
  return changed ? next : items;
}
