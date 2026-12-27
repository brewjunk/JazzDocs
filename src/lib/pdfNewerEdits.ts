import type {
  PdfAnnotation,
  PdfBookmarkItem,
  PdfFormFieldInfo,
  PdfImagePlacement,
  PdfOverlayData,
  PdfPageSpec,
} from "./ipc";
import { annotationsEqual, cloneAnnotations } from "./pdfAnnotations";
import { bookmarkIds, bookmarksEqual, cloneBookmarkTree } from "./pdfBookmarks";
import {
  cloneFormFields,
  cloneImagePlacements,
  imagePlacementsEqual,
  remapFormFieldsForPageChange,
  remapImagesForPageChange,
} from "./pdfContentEdits";
import { nextUniqueId, normalizeRotationDegrees } from "./pdfGeometry";
import { remapAnnotationsForPageChange, remapBookmarksForPageChange } from "./pdfPages";

/** The edits that the user can make while the PDF Document is being saved. */
export interface PdfFreeEdits {
  bookmarks: PdfBookmarkItem[];
  annotations: PdfAnnotation[];
  images: PdfImagePlacement[];
  formFields: PdfFormFieldInfo[];
}

/** The id that each saved item has now, by the id it was sent with. `null` if it is gone. */
export type FollowedIds = Map<string, string | null>;

export interface PdfFollowedIds {
  bookmarks: FollowedIds;
  annotations: FollowedIds;
  formFields: FollowedIds;
}

/** The id that the item with the old `id` has now. Items added since keep theirs. */
export function followId(ids: FollowedIds, id: string | null): string | null {
  if (id === null) return null;
  const now = ids.get(id);
  return now === undefined ? id : now;
}

/** Gives the entries of `values`, which are stored by id, the ids that the items have now. */
export function followKeys<T>(ids: FollowedIds, values: Record<string, T>): Record<string, T> {
  const followed: Record<string, T> = {};
  for (const [id, value] of Object.entries(values)) {
    const now = followId(ids, id);
    if (now !== null) followed[now] = value;
  }
  return followed;
}

export interface PdfNewerEdits {
  ids: PdfFollowedIds;
  /** Puts what differs between `edits` and the sent state on top of the saved state. */
  onSaved: (edits: PdfFreeEdits) => PdfFreeEdits;
}

type SentEdits = PdfFreeEdits & Pick<PdfOverlayData, "pageSpecs">;

/** By item of the first list, its counterpart in the second. */
type Pairs<T> = Map<T, T>;

/** Finds counterparts, the surest matches first. No item is used twice. */
function pairItems<T>(
  sent: T[],
  saved: T[],
  passes: Array<(sent: T, saved: T) => boolean>,
): Pairs<T> {
  const pairs: Pairs<T> = new Map();
  const taken = new Set<T>();
  for (const isMatch of passes) {
    for (const item of sent) {
      if (pairs.has(item)) continue;
      const match = saved.find((other) => !taken.has(other) && isMatch(item, other));
      if (!match) continue;
      pairs.set(item, match);
      taken.add(match);
    }
  }
  return pairs;
}

function followedIds<T extends { id: string }>(sent: T[], pairs: Pairs<T>): FollowedIds {
  return new Map(sent.map((item) => [item.id, pairs.get(item)?.id ?? null]));
}

function sameAnnotationContent(a: PdfAnnotation, b: PdfAnnotation): boolean {
  // The text under marked text is read again, and line endings can change.
  const content = (item: PdfAnnotation): PdfAnnotation => ({
    ...item,
    id: "",
    quotedText: "",
    note: item.note.replace(/\r\n?/g, "\n"),
  });
  return annotationsEqual([content(a)], [content(b)]);
}

/** Whether an id is a position, as made by `read_annotations` and `form_field_id` in Rust. */
function isPositionId(id: string): boolean {
  return /^(annot|form)-p\d+-\d+$/.test(id);
}

function pairAnnotations(sent: PdfAnnotation[], saved: PdfAnnotation[], isEmbedded: boolean) {
  const samePlace = (a: PdfAnnotation, b: PdfAnnotation) =>
    a.kind === b.kind && a.pageIndex === b.pageIndex;
  return pairItems(sent, saved, [
    (a, b) => a.id === b.id && sameAnnotationContent(a, b),
    sameAnnotationContent,
    // A position is no proof, because another Annotation can have it now.
    (a, b) => a.id === b.id && !isPositionId(a.id) && samePlace(a, b),
    // An embed keeps the order and adds no entries of its own, so what is left pairs up in order.
    ...(isEmbedded ? [samePlace] : []),
  ]);
}

/** The ids of form fields are positions, but the fields of a page never change places. */
function pairFormFields(sent: PdfFormFieldInfo[], saved: PdfFormFieldInfo[]) {
  const sameField = (a: PdfFormFieldInfo, b: PdfFormFieldInfo) => {
    // A field without a name is called by the id it had when it was read.
    const name = (field: PdfFormFieldInfo) => (isPositionId(field.name) ? "" : field.name);
    return (
      a.pageIndex === b.pageIndex &&
      a.kind === b.kind &&
      a.exportValue === b.exportValue &&
      name(a) === name(b)
    );
  };
  return pairItems(sent, saved, [sameField]);
}

function flatBookmarks(items: PdfBookmarkItem[]): PdfBookmarkItem[] {
  return items.flatMap((item) => [item, ...flatBookmarks(item.children)]);
}

function pairBookmarks(
  sentTree: PdfBookmarkItem[],
  savedTree: PdfBookmarkItem[],
  isEmbedded: boolean,
) {
  const sent = flatBookmarks(sentTree);
  const saved = flatBookmarks(savedTree);
  // An embed writes exactly what was sent. Keep Overlay can bring in Bookmarks of another
  // program anywhere, so there the order proves nothing.
  if (isEmbedded && sent.length === saved.length) {
    return new Map(sent.map((item, index) => [item, saved[index]]));
  }
  return pairItems(sent, saved, [
    (a, b) => a.title === b.title && a.pageIndex === b.pageIndex && a.yPt === b.yPt,
    (a, b) => a.title === b.title,
  ]);
}

/** Merges a flat list. What the user did not touch is taken from `saved`. */
function mergeList<T extends { id: string }>(
  edited: T[],
  sent: T[],
  saved: T[],
  pairs: Pairs<T>,
  isSame: (a: T, b: T) => boolean,
): T[] {
  const sentOfSaved = new Map([...pairs].map(([sentItem, savedItem]) => [savedItem, sentItem]));
  const editedById = new Map(edited.map((item) => [item.id, item]));
  const sentById = new Map(sent.map((item) => [item.id, item]));
  const merged: T[] = [];
  for (const savedItem of saved) {
    const sentItem = sentOfSaved.get(savedItem);
    const editedItem = sentItem && editedById.get(sentItem.id);
    if (!sentItem) {
      merged.push(savedItem);
    } else if (editedItem) {
      merged.push(
        isSame(sentItem, editedItem) ? savedItem : { ...editedItem, id: savedItem.id },
      );
    }
  }
  const usedIds = new Set(saved.map((item) => item.id));
  for (const item of edited) {
    const sentItem = sentById.get(item.id);
    if (sentItem && (pairs.has(sentItem) || isSame(sentItem, item))) continue;
    const id = usedIds.has(item.id) ? nextUniqueId("new", usedIds) : item.id;
    usedIds.add(id);
    merged.push({ ...item, id });
  }
  return merged;
}

/** Merges the trees. The structure is the one the user sees. */
function mergeBookmarks(
  edited: PdfBookmarkItem[],
  sent: PdfBookmarkItem[],
  saved: PdfBookmarkItem[],
  pairs: Pairs<PdfBookmarkItem>,
): PdfBookmarkItem[] {
  if (bookmarksEqual(edited, sent)) return cloneBookmarkTree(saved);
  const sentById = new Map(flatBookmarks(sent).map((item) => [item.id, item]));
  const paired = new Set(pairs.values());
  const usedIds = new Set(bookmarkIds(saved));

  /** What only the saved PDF Document has, because another program added it. */
  const onlySaved = (items: PdfBookmarkItem[]): PdfBookmarkItem[] =>
    items
      .filter((item) => !paired.has(item))
      .map((item) => ({ ...item, children: onlySaved(item.children) }));
  const place = (item: PdfBookmarkItem): PdfBookmarkItem => {
    const sentItem = sentById.get(item.id);
    const savedItem = sentItem && pairs.get(sentItem);
    const children = item.children.map(place);
    if (sentItem && savedItem) {
      const isTouched =
        item.title !== sentItem.title ||
        item.pageIndex !== sentItem.pageIndex ||
        item.yPt !== sentItem.yPt;
      return {
        ...(isTouched ? item : savedItem),
        id: savedItem.id,
        children: [...children, ...onlySaved(savedItem.children)],
      };
    }
    const id = usedIds.has(item.id) ? nextUniqueId("bm-user", usedIds) : item.id;
    usedIds.add(id);
    return { ...item, id, children };
  };
  return [...edited.map(place), ...onlySaved(saved)];
}

/** Moves edits back to the pages they were made on, when the page plan was not kept. */
function withoutPagePlan(edits: PdfFreeEdits, specs: PdfPageSpec[]): PdfFreeEdits {
  const pages = new Map<number, number>();
  const turns = new Map<number, number>();
  specs.forEach(({ source, rotationDelta }, planned) => {
    if (source.kind !== "original") return;
    pages.set(planned, source.pageIndex);
    turns.set(planned, normalizeRotationDegrees(-rotationDelta));
  });
  return {
    bookmarks: remapBookmarksForPageChange(edits.bookmarks, pages),
    annotations: remapAnnotationsForPageChange(edits.annotations, pages, turns),
    images: remapImagesForPageChange(edits.images, pages, turns),
    formFields: remapFormFieldsForPageChange(edits.formFields, pages, turns),
  };
}

/**
 * Brings edits that the user made while `sent` was being saved together with the result. Saving
 * changes ids, because they can be positions in the PDF Document, so every sent item is paired
 * with its saved counterpart. `keptPageSpecs` is the page plan that Keep Overlay has kept, and is
 * `undefined` after an embed, which makes the edits part of the PDF Document.
 */
export function newerEdits(
  sent: SentEdits,
  saved: PdfFreeEdits,
  keptPageSpecs?: PdfPageSpec[] | null,
): PdfNewerEdits {
  const lostPlan = keptPageSpecs === null ? sent.pageSpecs : null;
  const placed = (edits: PdfFreeEdits) => (lostPlan ? withoutPagePlan(edits, lostPlan) : edits);
  const sentNow = placed(sent);

  const isEmbedded = keptPageSpecs === undefined;
  const bookmarks = pairBookmarks(sentNow.bookmarks, saved.bookmarks, isEmbedded);
  const annotations = pairAnnotations(sentNow.annotations, saved.annotations, isEmbedded);
  const images = pairItems(sentNow.images, saved.images, [(a, b) => a.id === b.id]);
  const formFields = pairFormFields(sentNow.formFields, saved.formFields);

  const formFieldIds = followedIds(sentNow.formFields, formFields);
  return {
    ids: {
      bookmarks: followedIds(flatBookmarks(sentNow.bookmarks), bookmarks),
      annotations: followedIds(sentNow.annotations, annotations),
      // Moving a form field to another page changes its id.
      formFields: new Map(
        sent.formFields.map((field) => {
          const [moved] = placed({ ...sent, formFields: [field] }).formFields;
          return [field.id, (moved && formFieldIds.get(moved.id)) ?? null];
        }),
      ),
    },
    onSaved: (edits) => {
      const edited = placed(edits);
      const editedFields = new Map(edited.formFields.map((field) => [field.id, field]));
      const sentFields = new Map(
        [...formFields].map(([sentField, savedField]) => [savedField, sentField]),
      );
      return {
        bookmarks: mergeBookmarks(
          edited.bookmarks,
          sentNow.bookmarks,
          saved.bookmarks,
          bookmarks,
        ),
        annotations: cloneAnnotations(
          mergeList(
            edited.annotations,
            sentNow.annotations,
            saved.annotations,
            annotations,
            (a, b) => annotationsEqual([a], [b]),
          ),
        ),
        images: cloneImagePlacements(
          mergeList(edited.images, sentNow.images, saved.images, images, (a, b) =>
            imagePlacementsEqual([a], [b]),
          ),
        ),
        formFields: cloneFormFields(
          saved.formFields.map((field) => {
            const before = sentFields.get(field);
            const after = before && editedFields.get(before.id);
            const isTouched =
              after && (after.value !== before.value || after.checked !== before.checked);
            return isTouched
              ? { ...field, value: after.value, checked: after.checked }
              : field;
          }),
        ),
      };
    },
  };
}
