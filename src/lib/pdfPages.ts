import type {
  PdfAnnotation,
  PdfBookmarkItem,
  PdfFormFieldInfo,
  PdfImagePlacement,
  PdfPageDimension,
  PdfPageSource,
  PdfPageSpec,
  PdfTextEdit,
} from "./ipc";
import { cloneAnnotations, isTextMarkupKind } from "./pdfAnnotations";
import { cloneBookmarkTree } from "./pdfBookmarks";
import {
  cloneFormFields,
  cloneImagePlacements,
  cloneTextEdits,
} from "./pdfContentEdits";
import {
  normalizeRotationDegrees,
  rotateNormalizedPoint,
  rotateNormalizedRect,
} from "./pdfGeometry";

const MAX_PDF_HISTORY_STEPS = 100;
const DEFAULT_BLANK_WIDTH_PT = 612;
const DEFAULT_BLANK_HEIGHT_PT = 792;

export function createInitialPageSpecs(pageCount: number): PdfPageSpec[] {
  return Array.from({ length: pageCount }, (_, pageIndex) => ({
    source: { kind: "original", pageIndex },
    rotationDelta: 0,
  }));
}

function clonePageSource(source: PdfPageSource): PdfPageSource {
  if (source.kind === "original") {
    return { kind: "original", pageIndex: source.pageIndex };
  }
  if (source.kind === "external") {
    return { kind: "external", path: source.path, pageIndex: source.pageIndex };
  }
  return { kind: "blank", widthPt: source.widthPt, heightPt: source.heightPt };
}

export function clonePageSpecs(specs: PdfPageSpec[]): PdfPageSpec[] {
  return specs.map((spec) => ({
    source: clonePageSource(spec.source),
    rotationDelta: normalizeRotationDegrees(spec.rotationDelta),
  }));
}

export function pageSpecsEqual(a: PdfPageSpec[], b: PdfPageSpec[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i];
    const y = b[i];
    if (
      normalizeRotationDegrees(x.rotationDelta) !==
      normalizeRotationDegrees(y.rotationDelta)
    ) {
      return false;
    }
    if (x.source.kind !== y.source.kind) return false;
    if (x.source.kind === "original" && y.source.kind === "original") {
      if (x.source.pageIndex !== y.source.pageIndex) return false;
    } else if (x.source.kind === "external" && y.source.kind === "external") {
      if (
        x.source.path !== y.source.path ||
        x.source.pageIndex !== y.source.pageIndex
      ) {
        return false;
      }
    } else if (x.source.kind === "blank" && y.source.kind === "blank") {
      if (
        Math.abs(x.source.widthPt - y.source.widthPt) > 0.01 ||
        Math.abs(x.source.heightPt - y.source.heightPt) > 0.01
      ) {
        return false;
      }
    }
  }
  return true;
}

export interface PagePlanMutationResult {
  specs: PdfPageSpec[];
  selectedIndices: number[];
  oldToNewIndex: Map<number, number>;
}

function identityMap(length: number): Map<number, number> {
  const map = new Map<number, number>();
  for (let i = 0; i < length; i += 1) {
    map.set(i, i);
  }
  return map;
}

function sortedValidIndices(indices: number[], length: number): number[] {
  return Array.from(
    new Set(indices.filter((idx) => Number.isInteger(idx) && idx >= 0 && idx < length)),
  ).sort((a, b) => a - b);
}

export function rotatePagesInPlan(
  specs: PdfPageSpec[],
  selectedIndices: number[],
  deltaDegrees: number,
): PagePlanMutationResult | null {
  const valid = sortedValidIndices(selectedIndices, specs.length);
  if (valid.length === 0) return null;
  const selectedSet = new Set(valid);
  const next = specs.map((spec, idx) =>
    selectedSet.has(idx)
      ? {
          source: clonePageSource(spec.source),
          rotationDelta: normalizeRotationDegrees(spec.rotationDelta + deltaDegrees),
        }
      : {
          source: clonePageSource(spec.source),
          rotationDelta: normalizeRotationDegrees(spec.rotationDelta),
        },
  );
  return {
    specs: next,
    selectedIndices: valid,
    oldToNewIndex: identityMap(specs.length),
  };
}

export function movePagesInPlan(
  specs: PdfPageSpec[],
  selectedIndices: number[],
  direction: "up" | "down",
): PagePlanMutationResult | null {
  const valid = sortedValidIndices(selectedIndices, specs.length);
  if (valid.length === 0 || specs.length < 2) return null;

  const tagged = specs.map((spec, oldIndex) => ({
    spec: {
      source: clonePageSource(spec.source),
      rotationDelta: normalizeRotationDegrees(spec.rotationDelta),
    },
    oldIndex,
    selected: false,
  }));
  for (const idx of valid) {
    tagged[idx].selected = true;
  }

  let moved = false;
  if (direction === "up") {
    for (let i = 1; i < tagged.length; i += 1) {
      if (tagged[i].selected && !tagged[i - 1].selected) {
        const tmp = tagged[i - 1];
        tagged[i - 1] = tagged[i];
        tagged[i] = tmp;
        moved = true;
      }
    }
  } else {
    for (let i = tagged.length - 2; i >= 0; i -= 1) {
      if (tagged[i].selected && !tagged[i + 1].selected) {
        const tmp = tagged[i + 1];
        tagged[i + 1] = tagged[i];
        tagged[i] = tmp;
        moved = true;
      }
    }
  }

  if (!moved) return null;

  const oldToNewIndex = new Map<number, number>();
  const nextSelected: number[] = [];
  tagged.forEach((item, newIdx) => {
    oldToNewIndex.set(item.oldIndex, newIdx);
    if (item.selected) nextSelected.push(newIdx);
  });

  return {
    specs: tagged.map((item) => item.spec),
    selectedIndices: nextSelected,
    oldToNewIndex,
  };
}

export function reorderPageInPlan(
  specs: PdfPageSpec[],
  fromIndex: number,
  toIndex: number,
): PagePlanMutationResult | null {
  if (
    fromIndex < 0 ||
    fromIndex >= specs.length ||
    toIndex < 0 ||
    toIndex >= specs.length ||
    fromIndex === toIndex
  ) {
    return null;
  }
  const tagged = specs.map((spec, oldIndex) => ({
    spec: {
      source: clonePageSource(spec.source),
      rotationDelta: normalizeRotationDegrees(spec.rotationDelta),
    },
    oldIndex,
  }));
  const [moved] = tagged.splice(fromIndex, 1);
  tagged.splice(toIndex, 0, moved);

  const oldToNewIndex = new Map<number, number>();
  tagged.forEach((item, newIdx) => {
    oldToNewIndex.set(item.oldIndex, newIdx);
  });

  return {
    specs: tagged.map((item) => item.spec),
    selectedIndices: [toIndex],
    oldToNewIndex,
  };
}

export function deletePagesInPlan(
  specs: PdfPageSpec[],
  selectedIndices: number[],
): PagePlanMutationResult | null {
  const valid = sortedValidIndices(selectedIndices, specs.length);
  if (valid.length === 0 || valid.length >= specs.length) {
    return null;
  }
  const deleteSet = new Set(valid);
  const next: PdfPageSpec[] = [];
  const oldToNewIndex = new Map<number, number>();
  specs.forEach((spec, oldIdx) => {
    if (!deleteSet.has(oldIdx)) {
      oldToNewIndex.set(oldIdx, next.length);
      next.push({
        source: clonePageSource(spec.source),
        rotationDelta: normalizeRotationDegrees(spec.rotationDelta),
      });
    }
  });
  const fallbackSelected = Math.min(valid[0], next.length - 1);
  return {
    specs: next,
    selectedIndices: [fallbackSelected],
    oldToNewIndex,
  };
}

export function insertBlankPageInPlan(
  specs: PdfPageSpec[],
  pages: PdfPageDimension[],
  afterIndex: number | null,
): PagePlanMutationResult {
  const insertAt =
    afterIndex !== null && afterIndex >= 0 && afterIndex < specs.length
      ? afterIndex + 1
      : specs.length;
  const referencePage =
    afterIndex !== null && pages[afterIndex] ? pages[afterIndex] : pages[0];
  const widthPt =
    referencePage && referencePage.widthPt > 0
      ? referencePage.widthPt
      : DEFAULT_BLANK_WIDTH_PT;
  const heightPt =
    referencePage && referencePage.heightPt > 0
      ? referencePage.heightPt
      : DEFAULT_BLANK_HEIGHT_PT;

  const next = clonePageSpecs(specs);
  next.splice(insertAt, 0, {
    source: { kind: "blank", widthPt, heightPt },
    rotationDelta: 0,
  });

  const oldToNewIndex = new Map<number, number>();
  for (let oldIdx = 0; oldIdx < specs.length; oldIdx += 1) {
    oldToNewIndex.set(oldIdx, oldIdx >= insertAt ? oldIdx + 1 : oldIdx);
  }

  return {
    specs: next,
    selectedIndices: [insertAt],
    oldToNewIndex,
  };
}

export function mergeExternalPagesInPlan(
  specs: PdfPageSpec[],
  externalPath: string,
  externalPageCount: number,
  afterIndex: number | null,
): PagePlanMutationResult | null {
  if (externalPageCount <= 0) return null;
  const insertAt =
    afterIndex !== null && afterIndex >= 0 && afterIndex < specs.length
      ? afterIndex + 1
      : specs.length;

  const inserted: PdfPageSpec[] = Array.from(
    { length: externalPageCount },
    (_, pageIndex) => ({
      source: { kind: "external", path: externalPath, pageIndex },
      rotationDelta: 0,
    }),
  );

  const next = clonePageSpecs(specs);
  next.splice(insertAt, 0, ...inserted);

  const oldToNewIndex = new Map<number, number>();
  for (let oldIdx = 0; oldIdx < specs.length; oldIdx += 1) {
    oldToNewIndex.set(
      oldIdx,
      oldIdx >= insertAt ? oldIdx + externalPageCount : oldIdx,
    );
  }

  const selectedIndices = Array.from(
    { length: externalPageCount },
    (_, i) => insertAt + i,
  );

  return {
    specs: next,
    selectedIndices,
    oldToNewIndex,
  };
}

/** How far a page operation turns each page, by the index the page had before. */
export function pageTurns(
  before: PdfPageSpec[],
  { specs, oldToNewIndex }: PagePlanMutationResult,
): Map<number, number> {
  const turns = new Map<number, number>();
  for (const [oldIndex, newIndex] of oldToNewIndex) {
    const turn = specs[newIndex].rotationDelta - before[oldIndex].rotationDelta;
    turns.set(oldIndex, normalizeRotationDegrees(turn));
  }
  return turns;
}

function turnAnnotation(annot: PdfAnnotation, degrees: number): void {
  annot.rects = annot.rects.map((rect) => rotateNormalizedRect(rect, degrees));
  annot.inkStrokes = annot.inkStrokes?.map((stroke) =>
    stroke.map((point) => rotateNormalizedPoint(point, degrees)),
  );
  if (isTextMarkupKind(annot.kind)) {
    annot.textRotation = normalizeRotationDegrees((annot.textRotation ?? 0) + degrees);
  }
}

export function remapAnnotationsForPageChange(
  annotations: PdfAnnotation[],
  oldToNewIndex: Map<number, number>,
  turns: Map<number, number>,
): PdfAnnotation[] {
  const cloned = cloneAnnotations(annotations);
  const result: PdfAnnotation[] = [];
  for (const annot of cloned) {
    const mapped = oldToNewIndex.get(annot.pageIndex);
    if (mapped === undefined) continue;
    const turn = turns.get(annot.pageIndex) ?? 0;
    if (turn !== 0) turnAnnotation(annot, turn);
    annot.pageIndex = mapped;
    result.push(annot);
  }
  return result;
}

export function remapBookmarksForPageChange(
  bookmarks: PdfBookmarkItem[],
  oldToNewIndex: Map<number, number>,
): PdfBookmarkItem[] {
  return bookmarks.map((bm) => ({
    ...bm,
    pageIndex:
      bm.pageIndex === null
        ? null
        : (oldToNewIndex.get(bm.pageIndex) ?? null),
    children: remapBookmarksForPageChange(bm.children, oldToNewIndex),
  }));
}

export interface PdfEditSnapshot {
  pageSpecs: PdfPageSpec[];
  annotations: PdfAnnotation[];
  bookmarks: PdfBookmarkItem[];
  textEdits: PdfTextEdit[];
  images: PdfImagePlacement[];
  formFields: PdfFormFieldInfo[];
}

function cloneSnapshot(snapshot: PdfEditSnapshot): PdfEditSnapshot {
  return {
    pageSpecs: clonePageSpecs(snapshot.pageSpecs),
    annotations: cloneAnnotations(snapshot.annotations),
    bookmarks: cloneBookmarkTree(snapshot.bookmarks),
    textEdits: cloneTextEdits(snapshot.textEdits),
    images: cloneImagePlacements(snapshot.images),
    formFields: cloneFormFields(snapshot.formFields),
  };
}

export class PdfEditHistory {
  private undoStack: PdfEditSnapshot[] = [];
  private redoStack: PdfEditSnapshot[] = [];
  /** How many steps were ever recorded. It tells which ones are newer than a moment. */
  stepsRecorded = 0;

  push(previousState: PdfEditSnapshot): void {
    this.undoStack.push(cloneSnapshot(previousState));
    this.stepsRecorded += 1;
    if (this.undoStack.length > MAX_PDF_HISTORY_STEPS) {
      this.undoStack.shift();
    }
    this.redoStack = [];
  }

  peekUndo(): PdfEditSnapshot | null {
    if (this.undoStack.length === 0) return null;
    return cloneSnapshot(this.undoStack[this.undoStack.length - 1]);
  }

  peekRedo(): PdfEditSnapshot | null {
    if (this.redoStack.length === 0) return null;
    return cloneSnapshot(this.redoStack[this.redoStack.length - 1]);
  }

  commitUndo(currentState: PdfEditSnapshot): PdfEditSnapshot | null {
    const previous = this.undoStack.pop();
    if (!previous) return null;
    this.redoStack.push(cloneSnapshot(currentState));
    return cloneSnapshot(previous);
  }

  commitRedo(currentState: PdfEditSnapshot): PdfEditSnapshot | null {
    const next = this.redoStack.pop();
    if (!next) return null;
    this.undoStack.push(cloneSnapshot(currentState));
    return cloneSnapshot(next);
  }

  /**
   * Updates the steps recorded since `stepsRecorded` was `since`. Without `keepOlder`, the ones
   * before that and those to redo are dropped.
   */
  continueAfterSave(
    since: number,
    update: (state: PdfEditSnapshot) => PdfEditSnapshot,
    keepOlder: boolean,
  ): void {
    const olderCount = Math.max(0, this.undoStack.length - (this.stepsRecorded - since));
    const older = this.undoStack.slice(0, olderCount);
    const newer = this.undoStack.slice(olderCount).map((state) => cloneSnapshot(update(state)));
    if (!keepOlder) this.redoStack = [];
    this.undoStack = [...(keepOlder ? older : []), ...newer];
  }

  clear(): void {
    this.undoStack = [];
    this.redoStack = [];
  }
}
