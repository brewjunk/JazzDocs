import type {
  JazzDocsIpc,
  PdfAnnotation,
  PdfBookmarkItem,
  PdfDocumentInfo,
  PdfEditedVersion,
  PdfFormFieldInfo,
  PdfImagePlacement,
  PdfOverlayData,
  PdfPageDimension,
  PdfPageSpec,
  PdfTextEdit,
} from "./ipc";
import { annotationsEqual, cloneAnnotations } from "./pdfAnnotations";
import { bookmarksEqual, cloneBookmarkTree, withUniqueBookmarkIds } from "./pdfBookmarks";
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
  upsertTextEdit,
} from "./pdfContentEdits";
import {
  clonePageSpecs,
  createInitialPageSpecs,
  deletePagesInPlan,
  insertBlankPageInPlan,
  mergeExternalPagesInPlan,
  movePagesInPlan,
  pageSpecsEqual,
  pageTurns,
  PdfEditHistory,
  remapAnnotationsForPageChange,
  remapBookmarksForPageChange,
  reorderPageInPlan,
  rotatePagesInPlan,
  type PagePlanMutationResult,
  type PdfEditSnapshot,
} from "./pdfPages";
import { newerEdits, type PdfFollowedIds } from "./pdfNewerEdits";
import { storedIdsMoved } from "./pdfStoredIds";
import { unsupportedCharactersMessage } from "./markdownPdfReport";

export const PDF_EDITS_NOT_KEPT_MESSAGE =
  "Some page or text changes no longer fit the new version of the PDF Document and were not kept.";

export const PDF_CHANGED_ON_DISK_MESSAGE =
  "The PDF Document changed outside JazzDocs. Choose what to do in the banner first.";

export const PDF_IMAGE_BEING_SAVED_MESSAGE =
  "This image is being saved into the PDF Document and can't be changed any more.";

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
  /** The last change that the backend has to apply to the open document. */
  private lastDocumentChange: Promise<unknown> = Promise.resolve();
  /** Images that become part of the page right now. They could not be taken out of it again. */
  private imagesBeingEmbedded: PdfImagePlacement[] = [];
  private readonly idFollowers = new Set<(ids: PdfFollowedIds) => void>();
  /** On-disk page count of the source PDF (-1 when opened with an active page-plan overlay). */
  private basePageCount = 0;

  docId = $state<string | null>(null);
  path = $state("");
  title = $state("");
  /** The page the user is on, from 1. The viewer goes to it when it shows this PDF Document. */
  pageNumber = $state(1);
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
  /** The edits in the PDF Overlay could not be read, and the user has not dismissed that yet. */
  overlayDamaged = $state(false);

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

    this.bookmarks = withUniqueBookmarkIds(doc.bookmarks);
    this.savedBookmarks = cloneBookmarkTree(this.bookmarks);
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
    this.overlayDamaged = doc.overlayDamaged ?? false;
    this.locked = false;
    this.incorrectPassword = false;
  }

  /**
   * Goes on with the saved document, and puts what the user did since `sent` was sent on top of
   * it. That stays unsaved and can be undone. `since` is the number of undo steps at that time.
   */
  private continueWithSaved(
    doc: PdfDocumentInfo,
    sent: PdfOverlayData,
    since: number,
    keepOlderHistory: boolean,
  ): void {
    const current = this.snapshot();
    const currentOverlayMode = this.overlayMode;
    this.applyOpenedDocument(doc, false);
    const saved = this.snapshot();
    const newer = newerEdits(sent, saved, doc.overlay ? doc.overlay.pageSpecs : undefined);
    this.editHistory.continueAfterSave(
      since,
      (state) => ({ ...saved, ...newer.onSaved(state) }),
      keepOlderHistory,
    );
    const { bookmarks, annotations, images, formFields } = newer.onSaved(current);
    this.bookmarks = bookmarks;
    this.annotations = annotations;
    this.images = images;
    this.formFields = formFields;
    if (currentOverlayMode !== sent.overlayMode) this.overlayMode = currentOverlayMode;
    for (const follow of this.idFollowers) follow(newer.ids);
  }

  /**
   * Tells `follow` when saving gave items other ids, before anything is shown with them. Returns
   * a function that stops this.
   */
  onIdsFollowed(follow: (ids: PdfFollowedIds) => void): () => void {
    this.idFollowers.add(follow);
    return () => this.idFollowers.delete(follow);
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
      // The recovered changes replace everything, so the user must not edit before that.
      this.locked = true;
      try {
        await this.applyRecoveredOverlay(deferredOverlay);
      } finally {
        this.locked = false;
      }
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
    if (bookmarksEqual(this.bookmarks, next)) return;
    this.editHistory.push(this.snapshot());
    this.bookmarks = cloneBookmarkTree(next);
    this.bookmarksVersion += 1;
  }

  setAnnotations(next: PdfAnnotation[]): void {
    if (annotationsEqual(this.annotations, next)) return;
    this.editHistory.push(this.snapshot());
    this.annotations = cloneAnnotations(next);
    this.annotationsVersion += 1;
  }

  /**
   * Runs changes to the pages and text of the open document, and replacing it, one after the
   * other, so that each one builds on the one before. Other edits do not wait. A change therefore
   * has to take its undo snapshot when it is done, or undoing it would also undo what the user did
   * meanwhile.
   */
  private inOrder<T>(change: () => Promise<T>): Promise<T> {
    const result = this.lastDocumentChange.then(change);
    this.lastDocumentChange = result.catch(() => undefined);
    return result;
  }

  /** Resolves once the changes made so far are in the open document. */
  async changesApplied(): Promise<void> {
    await this.lastDocumentChange;
  }

  /**
   * Makes the open document show these pages with these text edits, and returns its pages. A new
   * page plan drops the text edits, so they always have to be applied again after one. If that
   * fails, the document goes back to what the session holds.
   */
  private async showInDocument(
    docId: string,
    pageSpecs: PdfPageSpec[],
    textEdits: PdfTextEdit[],
  ): Promise<PdfPageDimension[]> {
    const hasNewPages = !pageSpecsEqual(this.pageSpecs, pageSpecs);
    let pages = this.pages;
    try {
      if (hasNewPages) {
        pages = await this.ipc.applyPdfPagePlan(docId, pageSpecs);
      }
      if (
        !textEditsEqual(this.textEdits, textEdits) ||
        (hasNewPages && textEdits.length > 0)
      ) {
        await this.ipc.applyPdfTextEdits(docId, textEdits);
      }
      return pages;
    } catch (err) {
      // The user is told about the first failure.
      await this.putBackDocument(docId, hasNewPages).catch(() => undefined);
      throw err;
    }
  }

  private async putBackDocument(docId: string, hasNewPages: boolean): Promise<void> {
    if (hasNewPages) await this.ipc.applyPdfPagePlan(docId, this.pageSpecs);
    await this.ipc.applyPdfTextEdits(docId, this.textEdits);
  }

  /** Returns whether the open document has the edit now. */
  async editText(edit: PdfTextEdit): Promise<boolean> {
    const docId = this.docId;
    if (this.locked || !docId) return false;
    try {
      await this.inOrder(async () => {
        const next = upsertTextEdit(this.textEdits, edit);
        if (this.disposed || textEditsEqual(this.textEdits, next)) return;
        this.clearError();
        await this.showInDocument(docId, this.pageSpecs, next);
        if (this.disposed) return;
        this.editHistory.push(this.snapshot());
        this.textEdits = next;
        this.contentEditsVersion += 1;
        this.pagesVersion += 1;
      });
      return true;
    } catch (err) {
      this.reportError(err);
      return false;
    }
  }

  setImages(next: PdfImagePlacement[]): void {
    if (imagePlacementsEqual(this.images, next)) return;
    const isEmbeddedAsShown = (image: PdfImagePlacement) =>
      next.some((other) => imagePlacementsEqual([other], [image]));
    if (!this.imagesBeingEmbedded.every(isEmbeddedAsShown)) {
      this.onError?.(PDF_IMAGE_BEING_SAVED_MESSAGE);
      return;
    }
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
    plan: () => PagePlanMutationResult | null | Promise<PagePlanMutationResult | null>,
  ): Promise<number[] | null> {
    const docId = this.docId;
    if (this.locked || !docId || this.pageOperationBusy) return null;
    this.pageOperationBusy = true;
    try {
      return await this.inOrder(async () => {
        this.clearError();
        const mutation = await plan();
        if (!mutation || this.disposed) return null;
        const turns = pageTurns(this.pageSpecs, mutation);
        const remappedTextEdits = remapTextEditsForPageChange(
          this.textEdits,
          mutation.oldToNewIndex,
        );
        const updatedPages = await this.showInDocument(
          docId,
          mutation.specs,
          remappedTextEdits,
        );
        if (this.disposed) return null;

        this.editHistory.push(this.snapshot());
        this.pageSpecs = clonePageSpecs(mutation.specs);
        this.pages = updatedPages;
        this.pagesVersion += 1;

        const remappedAnnotations = remapAnnotationsForPageChange(
          this.annotations,
          mutation.oldToNewIndex,
          turns,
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

        const remappedImages = remapImagesForPageChange(
          this.images,
          mutation.oldToNewIndex,
          turns,
        );
        const remappedFormFields = remapFormFieldsForPageChange(
          this.formFields,
          mutation.oldToNewIndex,
          turns,
        );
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
      });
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
    return this.applyPageMutation(() =>
      rotatePagesInPlan(this.pageSpecs, selectedIndices, deltaDegrees),
    );
  }

  movePages(
    selectedIndices: number[],
    direction: "up" | "down",
  ): Promise<number[] | null> {
    return this.applyPageMutation(() =>
      movePagesInPlan(this.pageSpecs, selectedIndices, direction),
    );
  }

  reorderPage(fromIndex: number, toIndex: number): Promise<number[] | null> {
    return this.applyPageMutation(() =>
      reorderPageInPlan(this.pageSpecs, fromIndex, toIndex),
    );
  }

  deletePages(selectedIndices: number[]): Promise<number[] | null> {
    return this.applyPageMutation(() =>
      deletePagesInPlan(this.pageSpecs, selectedIndices),
    );
  }

  insertBlankPage(afterIndex: number | null): Promise<number[] | null> {
    return this.applyPageMutation(() =>
      insertBlankPageInPlan(this.pageSpecs, this.pages, afterIndex),
    );
  }

  async mergePdf(afterIndex: number | null): Promise<number[] | null> {
    if (this.locked || !this.docId || this.pageOperationBusy) return null;
    const mergePath = await this.ipc.pickOpenPdfPath();
    if (!mergePath || this.disposed) return null;
    return this.applyPageMutation(async () => {
      const extPages = await this.ipc.inspectPdfPages(mergePath);
      return mergeExternalPagesInPlan(this.pageSpecs, mergePath, extPages.length, afterIndex);
    });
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
    const docId = this.docId;
    if (this.locked || !docId || this.pageOperationBusy) return;
    this.pageOperationBusy = true;
    try {
      await this.inOrder(async () => {
        const next =
          direction === "undo"
            ? this.editHistory.peekUndo()
            : this.editHistory.peekRedo();
        if (!next || this.disposed) return;

        const hasNewPages = !pageSpecsEqual(this.pageSpecs, next.pageSpecs);
        const hasNewText = !textEditsEqual(this.textEdits, next.textEdits);
        let pages = this.pages;
        if (hasNewPages || hasNewText) {
          const revisionBefore = this.editRevision;
          this.clearError();
          pages = await this.showInDocument(docId, next.pageSpecs, next.textEdits);
          if (this.disposed) return;
          if (this.editRevision !== revisionBefore) {
            // The user went on editing, so this is no longer the last action. Undo nothing.
            await this.putBackDocument(docId, hasNewPages);
            this.pagesVersion += 1;
            return;
          }
        }
        const current = this.snapshot();
        if (direction === "undo") {
          this.editHistory.commitUndo(current);
        } else {
          this.editHistory.commitRedo(current);
        }

        if (hasNewPages) {
          this.pages = pages;
          this.pageSpecs = next.pageSpecs;
        }
        if (hasNewPages || hasNewText) {
          this.pagesVersion += 1;
        }
        this.annotations = next.annotations;
        this.annotationsVersion += 1;
        this.bookmarks = next.bookmarks;
        this.bookmarksVersion += 1;
        this.textEdits = next.textEdits;
        this.images = next.images;
        this.formFields = next.formFields;
        this.contentEditsVersion += 1;
      });
    } catch (err) {
      this.reportError(err);
    } finally {
      this.pageOperationBusy = false;
    }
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

  async embed(): Promise<void> {
    if (this.locked || !this.docId || this.pageOperationBusy) return;
    if (this.changedOnDisk) {
      this.onError?.(PDF_CHANGED_ON_DISK_MESSAGE);
      return;
    }
    this.pageOperationBusy = true;
    try {
      this.clearError();
      const docId = this.docId;
      await this.inOrder(async () => {
        if (this.disposed) return;
        const payload = this.buildOverlayData();
        const shouldClearHistory =
          this.hasOverlay ||
          payload.pageSpecs !== null ||
          payload.textEdits.length > 0 ||
          payload.images.length > 0;
        const stepsAtSave = this.editHistory.stepsRecorded;
        this.imagesBeingEmbedded = payload.images;
        const result = await this.ipc.embedPdfDocument(docId, payload);
        if (this.disposed) return;
        if (result.status === "conflict") {
          this.markExternalChange();
          this.onError?.(PDF_CHANGED_ON_DISK_MESSAGE);
          return;
        }
        const idsMoved = storedIdsMoved(
          this.savedBookmarks,
          payload,
          result.document,
        );
        this.continueWithSaved(
          result.document,
          payload,
          stepsAtSave,
          !shouldClearHistory && !idsMoved,
        );
        this.recovered = false;
      });
    } catch (err) {
      this.reportError(err);
    } finally {
      this.imagesBeingEmbedded = [];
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
    // Edits that are being saved right now would otherwise be in the copy twice.
    await this.changesApplied();
    if (this.disposed) return null;
    try {
      this.clearError();
      await this.ipc.savePdfCopy(this.docId, targetPath, this.buildOverlayData());
      return targetPath;
    } catch (err) {
      this.reportError(err);
      return null;
    }
  }

  /** Prints what the user sees, with edits that are not saved yet. */
  async print(): Promise<void> {
    if (this.locked || !this.docId) return;
    if (this.changedOnDisk) {
      this.onError?.(PDF_CHANGED_ON_DISK_MESSAGE);
      return;
    }
    const docId = this.docId;
    // Edits that are being saved right now would otherwise be printed twice.
    await this.changesApplied();
    if (this.disposed) return;
    try {
      this.clearError();
      const result = await this.ipc.printPdfDocument(docId, this.buildOverlayData());
      if (this.disposed) return;
      if (result.status === "conflict") {
        this.markExternalChange();
        this.onError?.(PDF_CHANGED_ON_DISK_MESSAGE);
      } else if (result.status === "printed") {
        const warning = unsupportedCharactersMessage(result, "printed");
        if (warning) this.onError?.(warning);
      }
    } catch (err) {
      this.reportError(err);
    }
  }

  async keepOverlay(): Promise<void> {
    if (this.locked || !this.docId || this.pageOperationBusy) return;
    const docId = this.docId;
    this.pageOperationBusy = true;
    try {
      this.clearError();
      await this.inOrder(async () => {
        if (this.disposed) return;
        const sent = this.buildOverlayData();
        const stepsAtSave = this.editHistory.stepsRecorded;
        const keptDoc = await this.ipc.keepPdfOverlay(docId, sent);
        if (this.disposed) return;
        this.continueWithSaved(keptDoc, sent, stepsAtSave, false);
        const kept = keptDoc.overlay;
        if (
          kept &&
          ((sent.pageSpecs && !kept.pageSpecs) ||
            kept.textEdits.length < sent.textEdits.length)
        ) {
          this.onError?.(PDF_EDITS_NOT_KEPT_MESSAGE);
        }
      });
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
      await this.inOrder(async () => {
        const cleanDoc = await this.ipc.clearPdfOverlay(docId);
        if (!this.disposed) this.resetFromDocumentInfo(cleanDoc);
      });
    } catch (err) {
      this.reportError(err);
    } finally {
      this.pageOperationBusy = false;
    }
  }

  applyRecoveredOverlay(
    pending: PdfOverlayData,
    isDisposed?: () => boolean,
    editedVersion?: PdfEditedVersion | null,
  ): Promise<void> {
    return this.inOrder(() => this.recover(pending, isDisposed, editedVersion));
  }

  /** Unlike other changes, keeps whatever can be recovered when a part of it fails. */
  private async recover(
    pending: PdfOverlayData,
    isDisposed?: () => boolean,
    editedVersion?: PdfEditedVersion | null,
  ): Promise<void> {
    if (!this.docId) return;
    if (editedVersion) {
      const hasChanged = await this.ipc.resumePdfEdits(this.docId, editedVersion);
      if (this.disposed || isDisposed?.()) return;
      if (hasChanged) this.markExternalChange();
    }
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
        // The recovered edits are on the pages of this plan, which Keep Overlay needs to know.
        if (this.changedOnDisk) this.pageSpecs = clonePageSpecs(pending.pageSpecs);
      }
    }
    // Without recovered text edits, those of the PDF Overlay have to go: the user undid them.
    if (pending.textEdits.length > 0 || this.textEdits.length > 0) {
      try {
        await this.ipc.applyPdfTextEdits(this.docId, pending.textEdits);
      } catch {
        // Keep remaining recovered edits even if text block indices shifted
      }
      this.pagesVersion += 1;
    }
    if (this.disposed || isDisposed?.()) return;
    this.bookmarks = withUniqueBookmarkIds(pending.bookmarks);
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
    const docId = this.docId;
    if (this.locked || !docId) {
      this.dropUnsavedEdits();
      return;
    }
    try {
      await this.inOrder(async () => {
        this.clearError();
        const restoredPages = await this.showInDocument(
          docId,
          this.savedPageSpecs,
          this.savedTextEdits,
        );
        if (this.disposed) return;
        this.pages = restoredPages;
        this.pageSpecs = clonePageSpecs(this.savedPageSpecs);
        this.pagesVersion += 1;
        this.dropUnsavedEdits();
      });
    } catch (err) {
      this.reportError(err);
    }
  }

  private dropUnsavedEdits(): void {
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
