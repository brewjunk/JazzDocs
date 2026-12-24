import type { PdfBookmarkItem } from "./ipc";

export function cloneBookmarkTree(items: PdfBookmarkItem[]): PdfBookmarkItem[] {
  return items.map((item) => ({
    ...item,
    children: cloneBookmarkTree(item.children),
  }));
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
