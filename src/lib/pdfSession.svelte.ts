import type {
  JazzDocsIpc,
  PdfAnnotation,
  PdfBookmarkItem,
  PdfDocumentInfo,
  PdfFormFieldInfo,
  PdfImagePlacement,
  PdfOverlayData,
  PdfPageDimension,
  PdfPageSpec,
  PdfTextEdit,
} from "./ipc";
import { annotationsEqual, cloneAnnotations } from "./pdfAnnotations";
import { bookmarksEqual, cloneBookmarkTree } from "./pdfBookmarks";
import {
  cloneFormFields,
  cloneImagePlacements,
  cloneTextEdits,
  formFieldsEqual,
  imagePlacementsEqual,
  remapFormFieldsForPageChange,
  remapImagesForPageChange,
  remapTextEditsForPageChange,
  textEditsEqual,
} from "./pdfContentEdits";
import {
  clonePageSpecs,
  createInitialPageSpecs,
  deletePagesInPlan,
  insertBlankPageInPlan,
  mergeExternalPagesInPlan,
  movePagesInPlan,
  pageSpecsEqual,
  PdfEditHistory,
  remapAnnotationsForPageChange,
  remapBookmarksForPageChange,
  reorderPageInPlan,
  rotatePagesInPlan,
  type PagePlanMutationResult,
  type PdfEditSnapshot,
} from "./pdfPages";

export const PDF_CHANGED_ON_DISK_MESSAGE =
  "The PDF Document changed outside JazzDocs. Choose what to do in the banner before saving.";

function formatError(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === "string") return err;
  return "An unexpected error occurred.";
}

function defaultExtractedPdfFileName(title: string): string {
  const stripped = title.replace(/\.pdf$/i, "");
  return `${stripped || "Document"}-extracted.pdf`;
}

function defaultCopyPdfFileName(title: string): string {
  const stripped = title.replace(/\.pdf$/i, "");
  return `${stripped || "Document"}-copy.pdf`;
}

function extractPdfStateFromDocumentInfo(doc: PdfDocumentInfo) {
  const overlay = doc.overlay ?? null;
  const annotations = cloneAnnotations(doc.annotations ?? []);
  const formFields = cloneFormFields(doc.formFields ?? []);
  const pageSpecs =
    overlay?.pageSpecs && overlay.pageSpecs.length > 0
      ? clonePageSpecs(overlay.pageSpecs)
      : createInitialPageSpecs(doc.pages.length);
  const textEdits = cloneTextEdits(overlay?.textEdits ?? []);
  const images = cloneImagePlacements(overlay?.images ?? []);
  return {
    overlay,
    annotations,
    formFields,
    pageSpecs,
    textEdits,
    images,
  };
}

export interface PdfSessionOptions {
  ipc: JazzDocsIpc;
  onError?: (message: string | null) => void;
}

/**
 * Deep reactive module owning all editing state, undo/redo history, page-plan
 * remapping, and **PDF Overlay** / embedded persistence for one open **PDF Document**.
 */
export class PdfDocumentSession {
  private readonly ipc: JazzDocsIpc;
  private readonly onError?: (message: string | null) => void;
  private readonly editHistory = new PdfEditHistory();
  private disposed = false;
  /** On-disk page count of the source PDF (-1 when opened with an active page-plan overlay). */
  private basePageCount = 0;

  docId = $state<string | null>(null);
  path = $state("");
  title = $state("");
  pages = $state<PdfPageDimension[]>([]);
  pageSpecs = $state<PdfPageSpec[]>([]);
  private savedPageSpecs = $state<PdfPageSpec[]>([]);
  pagesVersion = $state(0);
  pageManagerOpen = $state(false);
  pageOperationBusy = $state(false);

  bookmarks = $state<PdfBookmarkItem[]>([]);
  private savedBookmarks = $state<PdfBookmarkItem[]>([]);
  bookmarksVersion = $state(0);

  annotations = $state<PdfAnnotation[]>([]);
  private savedAnnotations = $state<PdfAnnotation[]>([]);
  annotationsVersion = $state(0);

  textEdits = $state<PdfTextEdit[]>([]);
  private savedTextEdits = $state<PdfTextEdit[]>([]);
  images = $state<PdfImagePlacement[]>([]);
  private savedImages = $state<PdfImagePlacement[]>([]);
  formFields = $state<PdfFormFieldInfo[]>([]);
  private savedFormFields = $state<PdfFormFieldInfo[]>([]);
  contentEditsVersion = $state(0);

  annotationStripOpen = $state(false);
  hasOverlay = $state(false);
  overlayMode = $state(false);
  /** Another program changed the PDF Document, and the user has not chosen yet what to do. */
  changedOnDisk = $state(false);

  locked = $state(false);
  incorrectPassword = $state(false);
  passwordAttemptSeq = $state(0);

  recovered = $state(false);
  deferredRecoveryOverlay = $state<PdfOverlayData | null>(null);

  pagesDirty = $derived(!pageSpecsEqual(this.pageSpecs, this.savedPageSpecs));
  bookmarksDirty = $derived(!bookmarksEqual(this.bookmarks, this.savedBookmarks));
  annotationsDirty = $derived(
    !annotationsEqual(this.annotations, this.savedAnnotations),
  );
  contentEditsDirty = $derived(
    !textEditsEqual(this.textEdits, this.savedTextEdits) ||
      !imagePlacementsEqual(this.images, this.savedImages) ||
      !formFieldsEqual(this.formFields, this.savedFormFields),
  );
  isDirty = $derived(
    this.pagesDirty ||
      this.bookmarksDirty ||
      this.annotationsDirty ||
      this.contentEditsDirty,
  );
  hasUnembeddedOverlay = $derived(
    this.hasOverlay || (this.overlayMode && this.isDirty),
  );
  editRevision = $derived(
    `${this.pagesVersion}:${this.bookmarksVersion}:${this.annotationsVersion}:${this.contentEditsVersion}`,
  );

  private constructor(options: PdfSessionOptions) {
    this.ipc = options.ipc;
    this.onError = options.onError;
  }

  static fromOpened(
    doc: PdfDocumentInfo,
    options: PdfSessionOptions,
  ): PdfDocumentSession {
    const session = new PdfDocumentSession(options);
    session.path = doc.path;
    session.applyOpenedDocument(doc, true);
    return session;
  }

  static fromLocked(
    path: string,
    title: string,
    incorrectPassword: boolean,
    options: PdfSessionOptions,
  ): PdfDocumentSession {
    const session = new PdfDocumentSession(options);
    session.path = path;
    session.title = title;
    session.locked = true;
    session.incorrectPassword = incorrectPassword;
    return session;
  }

  dispose(): void {
    this.disposed = true;
  }

  private reportError(err: unknown): void {
    this.onError?.(formatError(err));
  }

  private clearError(): void {
    this.onError?.(null);
  }

  private snapshot(): PdfEditSnapshot {
    return {
      pageSpecs: this.pageSpecs,
      annotations: this.annotations,
      bookmarks: this.bookmarks,
      textEdits: this.textEdits,
      images: this.images,
      formFields: this.formFields,
    };
  }

  private applyOpenedDocument(doc: PdfDocumentInfo, clearHistory: boolean): void {
    const {
      overlay,
      annotations,
      formFields,
      pageSpecs,
      textEdits,
      images,
    } = extractPdfStateFromDocumentInfo(doc);

    this.docId = doc.docId;
    this.title = doc.title;
    this.pages = doc.pages;
    this.basePageCount =
      overlay?.pageSpecs && overlay.pageSpecs.length > 0 ? -1 : doc.pages.length;
    this.pageSpecs = pageSpecs;
    this.savedPageSpecs = clonePageSpecs(pageSpecs);
    this.pagesVersion += 1;
    this.pageOperationBusy = false;

    this.bookmarks = cloneBookmarkTree(doc.bookmarks);
    this.savedBookmarks = cloneBookmarkTree(doc.bookmarks);
    this.bookmarksVersion += 1;

    this.annotations = annotations;
    this.savedAnnotations = cloneAnnotations(annotations);
    this.annotationsVersion += 1;

    this.textEdits = textEdits;
    this.savedTextEdits = cloneTextEdits(textEdits);
    this.images = images;
    this.savedImages = cloneImagePlacements(images);
    this.formFields = formFields;
    this.savedFormFields = cloneFormFields(formFields);
    this.contentEditsVersion += 1;

    if (clearHistory) {
      this.editHistory.clear();
    }
    this.hasOverlay = overlay !== null;
    this.overlayMode = overlay?.overlayMode ?? false;
    this.changedOnDisk = overlay?.hashMismatch ?? false;
    this.locked = false;
    this.incorrectPassword = false;
  }

  resetFromDocumentInfo(doc: PdfDocumentInfo): void {
    this.applyOpenedDocument(doc, true);
  }

  markExternalChange(): void {
    this.changedOnDisk = true;
  }

  async unlockWithDocument(doc: PdfDocumentInfo): Promise<void> {
    const deferredOverlay = this.deferredRecoveryOverlay;
    this.resetFromDocumentInfo(doc);
    this.pageManagerOpen = false;
    this.annotationStripOpen = false;
    this.deferredRecoveryOverlay = null;
    if (deferredOverlay) {
      await this.applyRecoveredOverlay(deferredOverlay);
    }
  }

  markIncorrectPassword(): void {
    this.incorrectPassword = true;
    this.passwordAttemptSeq += 1;
  }

  buildOverlayData(): PdfOverlayData {
    const hasPageChanges =
      this.basePageCount < 0 ||
      this.pageSpecs.length !== this.basePageCount ||
      !pageSpecsEqual(this.pageSpecs, createInitialPageSpecs(this.basePageCount));
    return {
      overlayMode: this.overlayMode,
      bookmarks: cloneBookmarkTree(this.bookmarks),
      annotations: cloneAnnotations(this.annotations),
      pageSpecs: hasPageChanges ? clonePageSpecs(this.pageSpecs) : null,
      textEdits: cloneTextEdits(this.textEdits),
      images: cloneImagePlacements(this.images),
      formFields: cloneFormFields(this.formFields),
    };
  }

  buildRecoveryOverlay(): PdfOverlayData {
    const pendingOverlay = this.buildOverlayData();
    if (this.pagesDirty) {
      pendingOverlay.pageSpecs = clonePageSpecs(this.pageSpecs);
    }
    return pendingOverlay;
  }

  setBookmarks(next: PdfBookmarkItem[]): void {
    this.bookmarks = cloneBookmarkTree(next);
    this.bookmarksVersion += 1;
  }

  setAnnotations(next: PdfAnnotation[]): void {
    if (annotationsEqual(this.annotations, next)) return;
    this.editHistory.push(this.snapshot());
    this.annotations = cloneAnnotations(next);
    this.annotationsVersion += 1;
  }

  async setTextEdits(next: PdfTextEdit[]): Promise<void> {
    if (this.locked || !this.docId || textEditsEqual(this.textEdits, next)) {
      return;
    }
    const previousSnapshot = this.snapshot();
    try {
      this.clearError();
      await this.ipc.applyPdfTextEdits(this.docId, next);
      if (this.disposed) return;
      this.editHistory.push(previousSnapshot);
      this.textEdits = cloneTextEdits(next);
      this.contentEditsVersion += 1;
      this.pagesVersion += 1;
    } catch (err) {
      this.reportError(err);
    }
  }

  setImages(next: PdfImagePlacement[]): void {
    if (imagePlacementsEqual(this.images, next)) return;
    this.editHistory.push(this.snapshot());
    this.images = cloneImagePlacements(next);
    this.contentEditsVersion += 1;
  }

  setFormFields(next: PdfFormFieldInfo[]): void {
    if (formFieldsEqual(this.formFields, next)) return;
    this.editHistory.push(this.snapshot());
    this.formFields = cloneFormFields(next);
    this.contentEditsVersion += 1;
  }

  private async applyPageMutation(
    mutation: PagePlanMutationResult | null,
  ): Promise<number[] | null> {
    if (!mutation || this.locked || !this.docId || this.pageOperationBusy) {
      return null;
    }
    const previousSnapshot = this.snapshot();
    this.pageOperationBusy = true;
    try {
      this.clearError();
      const updatedPages = await this.ipc.applyPdfPagePlan(
        this.docId,
        mutation.specs,
      );
      if (this.disposed) return null;

      this.editHistory.push(previousSnapshot);
      this.pageSpecs = clonePageSpecs(mutation.specs);
      this.pages = updatedPages;
      this.pagesVersion += 1;

      const remappedAnnotations = remapAnnotationsForPageChange(
        this.annotations,
        mutation.oldToNewIndex,
      );
      if (!annotationsEqual(this.annotations, remappedAnnotations)) {
        this.annotations = remappedAnnotations;
        this.annotationsVersion += 1;
      }
      if (this.bookmarks.length > 0) {
        const remappedBookmarks = remapBookmarksForPageChange(
          this.bookmarks,
          mutation.oldToNewIndex,
        );
        if (!bookmarksEqual(this.bookmarks, remappedBookmarks)) {
          this.bookmarks = remappedBookmarks;
          this.bookmarksVersion += 1;
        }
      }

      const remappedTextEdits = remapTextEditsForPageChange(
        this.textEdits,
        mutation.oldToNewIndex,
      );
      const remappedImages = remapImagesForPageChange(
        this.images,
        mutation.oldToNewIndex,
      );
      const remappedFormFields = remapFormFieldsForPageChange(
        this.formFields,
        mutation.oldToNewIndex,
      );
      if (remappedTextEdits.length > 0) {
        await this.ipc.applyPdfTextEdits(this.docId, remappedTextEdits);
        if (this.disposed) return null;
      }
      if (
        !textEditsEqual(this.textEdits, remappedTextEdits) ||
        !imagePlacementsEqual(this.images, remappedImages) ||
        !formFieldsEqual(this.formFields, remappedFormFields)
      ) {
        this.textEdits = remappedTextEdits;
        this.images = remappedImages;
        this.formFields = remappedFormFields;
        this.contentEditsVersion += 1;
      }
      return mutation.selectedIndices;
    } catch (err) {
      this.reportError(err);
      return null;
    } finally {
      this.pageOperationBusy = false;
    }
  }

  rotatePages(
    selectedIndices: number[],
    deltaDegrees: number,
  ): Promise<number[] | null> {
    return this.applyPageMutation(
      rotatePagesInPlan(this.pageSpecs, selectedIndices, deltaDegrees),
    );
  }

  movePages(
    selectedIndices: number[],
    direction: "up" | "down",
  ): Promise<number[] | null> {
    return this.applyPageMutation(
      movePagesInPlan(this.pageSpecs, selectedIndices, direction),
    );
  }

  reorderPage(fromIndex: number, toIndex: number): Promise<number[] | null> {
    return this.applyPageMutation(
      reorderPageInPlan(this.pageSpecs, fromIndex, toIndex),
    );
  }

  deletePages(selectedIndices: number[]): Promise<number[] | null> {
    return this.applyPageMutation(
      deletePagesInPlan(this.pageSpecs, selectedIndices),
    );
  }

  insertBlankPage(afterIndex: number | null): Promise<number[] | null> {
    return this.applyPageMutation(
      insertBlankPageInPlan(this.pageSpecs, this.pages, afterIndex),
    );
  }

  async mergePdf(afterIndex: number | null): Promise<number[] | null> {
    if (this.locked || !this.docId || this.pageOperationBusy) return null;
    const mergePath = await this.ipc.pickOpenPdfPath();
    if (!mergePath || this.disposed) return null;
    try {
      this.clearError();
      const extPages = await this.ipc.inspectPdfPages(mergePath);
      if (extPages.length === 0 || this.disposed) return null;
      return await this.applyPageMutation(
        mergeExternalPagesInPlan(
          this.pageSpecs,
          mergePath,
          extPages.length,
          afterIndex,
        ),
      );
    } catch (err) {
      this.reportError(err);
      return null;
    }
  }

  async extractPages(selectedIndices: number[]): Promise<void> {
    if (
      this.locked ||
      !this.docId ||
      this.pageOperationBusy ||
      selectedIndices.length === 0
    ) {
      return;
    }
    const targetPath = await this.ipc.pickSavePdfPath(
      defaultExtractedPdfFileName(this.title),
    );
    if (!targetPath || this.disposed) return;
    const sorted = Array.from(new Set(selectedIndices)).sort((a, b) => a - b);
    try {
      this.clearError();
      await this.ipc.extractPdfPages(this.docId, sorted, targetPath);
    } catch (err) {
      this.reportError(err);
    }
  }

  async applyHistoryStep(direction: "undo" | "redo"): Promise<void> {
    if (this.locked || !this.docId || this.pageOperationBusy) return;
    const currentSnapshot = this.snapshot();
    const next =
      direction === "undo"
        ? this.editHistory.peekUndo()
        : this.editHistory.peekRedo();
    if (!next) return;

    const pageSpecsChanged = !pageSpecsEqual(this.pageSpecs, next.pageSpecs);
    const textEditsChanged = !textEditsEqual(this.textEdits, next.textEdits);
    if (pageSpecsChanged || textEditsChanged) {
      this.pageOperationBusy = true;
      try {
        this.clearError();
        if (pageSpecsChanged) {
          const updatedPages = await this.ipc.applyPdfPagePlan(
            this.docId,
            next.pageSpecs,
          );
          if (this.disposed) return;
          this.pages = updatedPages;
          this.pageSpecs = clonePageSpecs(next.pageSpecs);
        }
        if (textEditsChanged) {
          await this.ipc.applyPdfTextEdits(this.docId, next.textEdits);
          if (this.disposed) return;
        }
        this.pagesVersion += 1;
      } catch (err) {
        this.reportError(err);
        return;
      } finally {
        this.pageOperationBusy = false;
      }
    }

    if (direction === "undo") {
      this.editHistory.commitUndo(currentSnapshot);
    } else {
      this.editHistory.commitRedo(currentSnapshot);
    }

    this.annotations = cloneAnnotations(next.annotations);
    this.annotationsVersion += 1;
    this.bookmarks = cloneBookmarkTree(next.bookmarks);
    this.bookmarksVersion += 1;
    this.textEdits = cloneTextEdits(next.textEdits);
    this.images = cloneImagePlacements(next.images);
    this.formFields = cloneFormFields(next.formFields);
    this.contentEditsVersion += 1;
  }

  async saveToOverlay(): Promise<void> {
    if (this.locked || !this.docId || this.pageOperationBusy) return;
    if (this.changedOnDisk) {
      this.onError?.(PDF_CHANGED_ON_DISK_MESSAGE);
      return;
    }
    const pagesVersionAtSave = this.pagesVersion;
    const bookmarksVersionAtSave = this.bookmarksVersion;
    const annotationsVersionAtSave = this.annotationsVersion;
    const contentEditsVersionAtSave = this.contentEditsVersion;
    const payload = this.buildOverlayData();
    try {
      this.clearError();
      const snapshot = await this.ipc.savePdfOverlay(this.docId, payload);
      if (this.disposed) return;
      this.hasOverlay = true;
      this.overlayMode = snapshot.overlayMode;
      this.changedOnDisk = snapshot.hashMismatch;
      if (this.pagesVersion === pagesVersionAtSave) {
        this.savedPageSpecs = clonePageSpecs(this.pageSpecs);
      }
      if (this.bookmarksVersion === bookmarksVersionAtSave) {
        this.savedBookmarks = cloneBookmarkTree(this.bookmarks);
      }
      if (this.annotationsVersion === annotationsVersionAtSave) {
        this.savedAnnotations = cloneAnnotations(this.annotations);
      }
      if (this.contentEditsVersion === contentEditsVersionAtSave) {
        this.savedTextEdits = cloneTextEdits(this.textEdits);
        this.savedImages = cloneImagePlacements(this.images);
        this.savedFormFields = cloneFormFields(this.formFields);
      }
      if (!this.isDirty) {
        this.recovered = false;
      }
    } catch (err) {
      this.reportError(err);
    }
  }

  /**
   * Whether an id now stands for something else, because ids can be positions in the PDF Document.
   * Undoing to a state with the old ids would then edit the wrong Annotation, form field or Bookmark.
   */
  private storedIdsMoved(sent: PdfOverlayData, saved: PdfDocumentInfo): boolean {
    const sameIds = (a: { id: string }[], b: { id: string }[]) => {
      const ids = new Set(a.map((item) => item.id));
      return ids.size === b.length && b.every((item) => ids.has(item.id));
    };
    const flatIds = (items: PdfBookmarkItem[]): string[] =>
      items.flatMap((item) => [item.id, ...flatIds(item.children)]);
    const storedBookmarks = new Set(flatIds(this.savedBookmarks));
    const savedBookmarks = flatIds(saved.bookmarks);
    return (
      !sameIds(sent.annotations, saved.annotations ?? []) ||
      !sameIds(sent.formFields, saved.formFields ?? []) ||
      flatIds(sent.bookmarks).some(
        (id, index) => storedBookmarks.has(id) && savedBookmarks[index] !== id,
      )
    );
  }

  async embed(): Promise<void> {
    if (this.locked || !this.docId || this.pageOperationBusy) return;
    if (this.changedOnDisk) {
      this.onError?.(PDF_CHANGED_ON_DISK_MESSAGE);
      return;
    }
    const payload = this.buildOverlayData();
    const shouldClearHistory =
      this.hasOverlay ||
      payload.pageSpecs !== null ||
      payload.textEdits.length > 0 ||
      payload.images.length > 0;
    this.pageOperationBusy = true;
    try {
      this.clearError();
      const result = await this.ipc.embedPdfDocument(this.docId, payload);
      if (this.disposed) return;
      if (result.status === "conflict") {
        this.markExternalChange();
        this.onError?.(PDF_CHANGED_ON_DISK_MESSAGE);
        return;
      }
      const idsMoved = this.storedIdsMoved(payload, result.document);
      this.applyOpenedDocument(result.document, shouldClearHistory || idsMoved);
      this.recovered = false;
    } catch (err) {
      this.reportError(err);
    } finally {
      this.pageOperationBusy = false;
    }
  }

  async save(): Promise<void> {
    if (this.locked || !this.docId || this.pageOperationBusy) return;
    if (this.changedOnDisk) {
      this.onError?.(PDF_CHANGED_ON_DISK_MESSAGE);
      return;
    }
    if (this.overlayMode) {
      await this.saveToOverlay();
      return;
    }
    await this.embed();
  }

  async toggleOverlayMode(): Promise<void> {
    if (this.locked || !this.docId) return;
    this.overlayMode = !this.overlayMode;
    // Do not save while the conflict banner is waiting for the user's choice.
    if (this.changedOnDisk) return;
    // Only persist an overlay when one already exists or the Document has unsaved edits;
    // toggling Overlay Mode on a clean Document must not create an empty overlay that blocks Share.
    if (this.hasOverlay || (this.overlayMode && this.isDirty)) {
      await this.saveToOverlay();
    }
  }

  async saveCopy(): Promise<string | null> {
    if (this.locked || !this.docId) return null;
    const targetPath = await this.ipc.pickSavePdfPath(
      defaultCopyPdfFileName(this.title),
    );
    if (!targetPath || this.disposed) return null;
    try {
      this.clearError();
      await this.ipc.savePdfCopy(this.docId, targetPath, this.buildOverlayData());
      return targetPath;
    } catch (err) {
      this.reportError(err);
      return null;
    }
  }

  async keepOverlay(): Promise<void> {
    if (this.locked || !this.docId || this.pageOperationBusy) return;
    const docId = this.docId;
    this.pageOperationBusy = true;
    try {
      this.clearError();
      const keptDoc = await this.ipc.keepPdfOverlay(docId, this.buildOverlayData());
      if (this.disposed) return;
      this.resetFromDocumentInfo(keptDoc);
    } catch (err) {
      this.reportError(err);
    } finally {
      this.pageOperationBusy = false;
    }
  }

  async clearOverlay(): Promise<void> {
    if (this.locked || !this.docId || this.pageOperationBusy) return;
    const docId = this.docId;
    this.pageOperationBusy = true;
    try {
      this.clearError();
      const cleanDoc = await this.ipc.clearPdfOverlay(docId);
      if (this.disposed) return;
      this.resetFromDocumentInfo(cleanDoc);
    } catch (err) {
      this.reportError(err);
    } finally {
      this.pageOperationBusy = false;
    }
  }

  async applyRecoveredOverlay(
    pending: PdfOverlayData,
    isDisposed?: () => boolean,
  ): Promise<void> {
    if (!this.docId) return;
    if (pending.pageSpecs && pending.pageSpecs.length > 0) {
      try {
        const updatedPages = await this.ipc.applyPdfPagePlan(
          this.docId,
          pending.pageSpecs,
        );
        if (this.disposed || isDisposed?.()) return;
        this.pages = updatedPages;
        this.pageSpecs = clonePageSpecs(pending.pageSpecs);
        this.pagesVersion += 1;
      } catch {
        // Skip stale page specs if source PDF changed externally
      }
    }
    if (pending.textEdits.length > 0) {
      try {
        await this.ipc.applyPdfTextEdits(this.docId, pending.textEdits);
      } catch {
        // Keep remaining recovered edits even if text block indices shifted
      }
    }
    if (this.disposed || isDisposed?.()) return;
    this.bookmarks = cloneBookmarkTree(pending.bookmarks);
    this.bookmarksVersion += 1;
    this.annotations = cloneAnnotations(pending.annotations);
    this.annotationsVersion += 1;
    this.textEdits = cloneTextEdits(pending.textEdits);
    this.images = cloneImagePlacements(pending.images);
    if (pending.formFields.length > 0) {
      this.formFields = cloneFormFields(pending.formFields);
    }
    this.contentEditsVersion += 1;
    this.overlayMode = pending.overlayMode;
    this.recovered = this.isDirty;
  }

  async discardRecovered(): Promise<void> {
    if (!this.locked && this.docId) {
      try {
        this.clearError();
        if (!pageSpecsEqual(this.pageSpecs, this.savedPageSpecs)) {
          const restoredPages = await this.ipc.applyPdfPagePlan(
            this.docId,
            this.savedPageSpecs,
          );
          if (this.disposed) return;
          this.pages = restoredPages;
          this.pageSpecs = clonePageSpecs(this.savedPageSpecs);
          this.pagesVersion += 1;
        }
        if (!textEditsEqual(this.textEdits, this.savedTextEdits)) {
          await this.ipc.applyPdfTextEdits(this.docId, this.savedTextEdits);
          if (this.disposed) return;
          this.pagesVersion += 1;
        }
      } catch (err) {
        this.reportError(err);
        return;
      }
    }
    this.bookmarks = cloneBookmarkTree(this.savedBookmarks);
    this.bookmarksVersion += 1;
    this.annotations = cloneAnnotations(this.savedAnnotations);
    this.annotationsVersion += 1;
    this.textEdits = cloneTextEdits(this.savedTextEdits);
    this.images = cloneImagePlacements(this.savedImages);
    this.formFields = cloneFormFields(this.savedFormFields);
    this.contentEditsVersion += 1;
    this.editHistory.clear();
    this.deferredRecoveryOverlay = null;
    this.recovered = false;
  }
}
