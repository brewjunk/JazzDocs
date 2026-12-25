<script lang="ts">
  import { onMount } from "svelte";
  import MarkdownEditor, { type FindBarMode } from "./components/MarkdownEditor.svelte";
  import PdfViewer from "./components/PdfViewer.svelte";
  import StartView from "./components/StartView.svelte";
  import Titlebar, { type MenuId, type TitlebarTab } from "./components/Titlebar.svelte";
  import type {
    ExternalMarkdownChange,
    ExternalPdfChange,
    JazzDocsIpc,
    MarkdownDocument,
    PdfAnnotation,
    PdfBookmarkItem,
    PdfDocumentInfo,
    PdfFormFieldInfo,
    PdfImagePlacement,
    PdfOverlayData,
    PdfPageDimension,
    PdfPageSpec,
    PdfTextEdit,
    RecentDocument,
    RecoverySnapshot,
    RecoveryTab,
    ShareBlockedReason,
    ShareChannel,
    Theme,
  } from "./lib/ipc";
  import {
    annotationsEqual,
    cloneAnnotations,
  } from "./lib/pdfAnnotations";
  import { bookmarksEqual, cloneBookmarkTree } from "./lib/pdfBookmarks";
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
  } from "./lib/pdfContentEdits";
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
  } from "./lib/pdfPages";

  interface MarkdownTab {
    kind: "markdown";
    id: string;
    path: string | null;
    title: string;
    content: string;
    diskContent: string;
    externalChangeContent: string | null;
    recovered: boolean;
  }

  interface PdfTab {
    kind: "pdf";
    id: string;
    path: string;
    title: string;
    docId: string | null;
    pages: PdfPageDimension[];
    pageSpecs: PdfPageSpec[];
    savedPageSpecs: PdfPageSpec[];
    pagesDirty: boolean;
    pagesVersion: number;
    pageManagerOpen: boolean;
    pageOperationBusy: boolean;
    bookmarks: PdfBookmarkItem[];
    savedBookmarks: PdfBookmarkItem[];
    bookmarksDirty: boolean;
    bookmarksVersion: number;
    annotations: PdfAnnotation[];
    savedAnnotations: PdfAnnotation[];
    annotationsDirty: boolean;
    annotationsVersion: number;
    textEdits: PdfTextEdit[];
    savedTextEdits: PdfTextEdit[];
    images: PdfImagePlacement[];
    savedImages: PdfImagePlacement[];
    formFields: PdfFormFieldInfo[];
    savedFormFields: PdfFormFieldInfo[];
    contentEditsDirty: boolean;
    contentEditsVersion: number;
    editHistory: PdfEditHistory;
    annotationStripOpen: boolean;
    hasOverlay: boolean;
    overlayMode: boolean;
    overlayHashMismatch: boolean;
    locked: boolean;
    incorrectPassword: boolean;
    passwordAttemptSeq: number;
    recovered: boolean;
    deferredRecoveryOverlay: PdfOverlayData | null;
  }

  type OpenDocumentTab = MarkdownTab | PdfTab;

  interface DocumentViewportHandle {
    zoomIn: () => void;
    zoomOut: () => void;
    resetZoom: () => void;
    focusFind: () => void;
  }

  interface Props {
    ipc: JazzDocsIpc;
  }

  let { ipc }: Props = $props();

  let nextTabSeq = 1;
  let theme = $state<Theme>("light");
  let reopenLastSession = $state(false);
  let autoSave = $state(false);
  let startupReady = $state(false);
  let autoSaveRevision = $state(0);
  let closingCleanly = false;
  const autoSaveInFlight = new Set<string>();
  let recentDocuments = $state<RecentDocument[]>([]);
  let openTabs = $state<OpenDocumentTab[]>([]);
  let activeTabId = $state<string | null>(null);
  let openMenu = $state<MenuId>(null);
  let errorMessage = $state<string | null>(null);
  let shareBlockedPrompt = $state<{
    tabId: string;
    reason: ShareBlockedReason;
    message: string;
  } | null>(null);
  let shareToastMessage = $state<string | null>(null);
  let shareToastTimer: ReturnType<typeof setTimeout> | null = null;
  let splitPaneOpen = $state(false);
  let bookmarksDrawerOpen = $state(false);
  let findBarMode = $state<FindBarMode>("closed");
  let markdownEditorRef = $state<MarkdownEditor | null>(null);
  let pdfViewerRef = $state<PdfViewer | null>(null);

  function isPdfTabDirty(tab: PdfTab): boolean {
    return (
      tab.bookmarksDirty ||
      tab.annotationsDirty ||
      tab.pagesDirty ||
      tab.contentEditsDirty
    );
  }

  function hasUnembeddedPdfOverlay(tab: PdfTab): boolean {
    return tab.hasOverlay || (tab.overlayMode && isPdfTabDirty(tab));
  }

  function isTabRecoveredUnsaved(tab: OpenDocumentTab): boolean {
    if (!tab.recovered) return false;
    if (tab.kind === "markdown") {
      return tab.content !== tab.diskContent;
    }
    return tab.deferredRecoveryOverlay !== null || isPdfTabDirty(tab);
  }

  const activeTab = $derived(
    openTabs.find((t) => t.id === activeTabId) ?? null,
  );

  const recoveredUnsavedTabs = $derived(
    openTabs.filter((t) => isTabRecoveredUnsaved(t)),
  );

  const activeRecoveredTab = $derived(
    activeTab && isTabRecoveredUnsaved(activeTab) ? activeTab : null,
  );

  const activeMarkdownTab = $derived(
    activeTab?.kind === "markdown" ? activeTab : null,
  );

  const activePdfTab = $derived(
    activeTab?.kind === "pdf" ? activeTab : null,
  );

  const canViewActive = $derived(
    activeMarkdownTab !== null || (activePdfTab !== null && !activePdfTab.locked),
  );

  const activeViewport = $derived<DocumentViewportHandle | null>(
    activeMarkdownTab
      ? markdownEditorRef
      : activePdfTab && !activePdfTab.locked
        ? pdfViewerRef
        : null,
  );

  const canToggleBookmarks = $derived(
    activePdfTab !== null && !activePdfTab.locked,
  );

  const canEditPdf = $derived(
    activePdfTab !== null && !activePdfTab.locked,
  );

  const canUndoRedo = $derived(
    activeMarkdownTab !== null || (activePdfTab !== null && !activePdfTab.locked),
  );

  const canSaveActive = $derived(
    activeMarkdownTab !== null ||
      (activePdfTab !== null && !activePdfTab.locked && activePdfTab.docId !== null),
  );

  const canPdfOverlayActions = $derived(
    activePdfTab !== null && !activePdfTab.locked && activePdfTab.docId !== null,
  );

  const canPrintActive = $derived(
    activeMarkdownTab !== null ||
      (activePdfTab !== null && !activePdfTab.locked && activePdfTab.docId !== null),
  );

  const canShareActive = $derived(canPrintActive);

  const activeShareBlockedPrompt = $derived.by(() => {
    if (
      !shareBlockedPrompt ||
      !activeTab ||
      shareBlockedPrompt.tabId !== activeTab.id
    ) {
      return null;
    }
    if (activeTab.kind === "markdown") {
      if (shareBlockedPrompt.reason === "untitled" && activeTab.path !== null) {
        return null;
      }
      if (
        shareBlockedPrompt.reason === "unsavedChanges" &&
        activeTab.content === activeTab.diskContent
      ) {
        return null;
      }
    } else {
      if (
        shareBlockedPrompt.reason === "unembeddedPdfOverlay" &&
        !hasUnembeddedPdfOverlay(activeTab)
      ) {
        return null;
      }
      if (
        shareBlockedPrompt.reason === "unsavedChanges" &&
        !isPdfTabDirty(activeTab)
      ) {
        return null;
      }
    }
    return shareBlockedPrompt;
  });

  const titlebarTabs = $derived<TitlebarTab[]>(
    openTabs.map((t) => ({
      id: t.id,
      title: t.title,
      isDirty:
        t.kind === "markdown"
          ? t.content !== t.diskContent
          : isPdfTabDirty(t),
    })),
  );

  function pathsEqual(a: string, b: string): boolean {
    return (
      a.replaceAll("\\", "/").toLowerCase() ===
      b.replaceAll("\\", "/").toLowerCase()
    );
  }

  function isPdfPath(path: string): boolean {
    return path.toLowerCase().endsWith(".pdf");
  }

  function defaultPdfFileName(title: string): string {
    const stripped = title.replace(/\.(md|markdown)$/i, "");
    return `${stripped || "Document"}.pdf`;
  }

  function defaultExtractedPdfFileName(title: string): string {
    const stripped = title.replace(/\.pdf$/i, "");
    return `${stripped || "Document"}-extracted.pdf`;
  }

  function defaultCopyPdfFileName(title: string): string {
    const stripped = title.replace(/\.pdf$/i, "");
    return `${stripped || "Document"}-copy.pdf`;
  }

  function buildPdfOverlayData(tab: PdfTab): PdfOverlayData {
    const identitySpecs = createInitialPageSpecs(tab.pages.length);
    const hasPageChanges = !pageSpecsEqual(tab.pageSpecs, identitySpecs);
    return {
      overlayMode: tab.overlayMode,
      bookmarks: cloneBookmarkTree(tab.bookmarks),
      annotations: cloneAnnotations(tab.annotations),
      pageSpecs: hasPageChanges ? clonePageSpecs(tab.pageSpecs) : null,
      textEdits: cloneTextEdits(tab.textEdits),
      images: cloneImagePlacements(tab.images),
      formFields: cloneFormFields(tab.formFields),
    };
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

  function resetPdfTabFromDocumentInfo(tab: PdfTab, doc: PdfDocumentInfo) {
    const {
      overlay,
      annotations: nextAnnotations,
      formFields: nextFormFields,
      pageSpecs: nextPageSpecs,
      textEdits: nextTextEdits,
      images: nextImages,
    } = extractPdfStateFromDocumentInfo(doc);

    tab.docId = doc.docId;
    tab.title = doc.title;
    tab.pages = doc.pages;
    tab.pageSpecs = nextPageSpecs;
    tab.savedPageSpecs = clonePageSpecs(nextPageSpecs);
    tab.pagesDirty = false;
    tab.pagesVersion += 1;
    tab.pageOperationBusy = false;
    tab.bookmarks = cloneBookmarkTree(doc.bookmarks);
    tab.savedBookmarks = cloneBookmarkTree(doc.bookmarks);
    tab.bookmarksDirty = false;
    tab.bookmarksVersion += 1;
    tab.annotations = nextAnnotations;
    tab.savedAnnotations = cloneAnnotations(nextAnnotations);
    tab.annotationsDirty = false;
    tab.annotationsVersion += 1;
    tab.textEdits = nextTextEdits;
    tab.savedTextEdits = cloneTextEdits(nextTextEdits);
    tab.images = nextImages;
    tab.savedImages = cloneImagePlacements(nextImages);
    tab.formFields = nextFormFields;
    tab.savedFormFields = cloneFormFields(nextFormFields);
    tab.contentEditsDirty = false;
    tab.contentEditsVersion += 1;
    tab.editHistory.clear();
    tab.hasOverlay = overlay !== null;
    tab.overlayMode = overlay?.overlayMode ?? false;
    tab.overlayHashMismatch = overlay?.hashMismatch ?? false;
  }

  function appendMarkdownTab(
    doc: MarkdownDocument,
    options?: { diskContent?: string; recovered?: boolean },
  ): string {
    const id = `tab-${nextTabSeq++}`;
    openTabs.push({
      kind: "markdown",
      id,
      path: doc.path,
      title: doc.title,
      content: doc.content,
      diskContent: options?.diskContent ?? doc.content,
      externalChangeContent: null,
      recovered: options?.recovered ?? false,
    });
    return id;
  }

  function appendOpenedPdfTab(doc: PdfDocumentInfo): string {
    const id = `tab-${nextTabSeq++}`;
    const {
      overlay,
      annotations: initialAnnotations,
      formFields: initialFormFields,
      pageSpecs: initialPageSpecs,
      textEdits: initialTextEdits,
      images: initialImages,
    } = extractPdfStateFromDocumentInfo(doc);
    openTabs.push({
      kind: "pdf",
      id,
      path: doc.path,
      title: doc.title,
      docId: doc.docId,
      pages: doc.pages,
      pageSpecs: initialPageSpecs,
      savedPageSpecs: clonePageSpecs(initialPageSpecs),
      pagesDirty: false,
      pagesVersion: 0,
      pageManagerOpen: false,
      pageOperationBusy: false,
      bookmarks: cloneBookmarkTree(doc.bookmarks),
      savedBookmarks: cloneBookmarkTree(doc.bookmarks),
      bookmarksDirty: false,
      bookmarksVersion: 0,
      annotations: initialAnnotations,
      savedAnnotations: cloneAnnotations(initialAnnotations),
      annotationsDirty: false,
      annotationsVersion: 0,
      textEdits: initialTextEdits,
      savedTextEdits: cloneTextEdits(initialTextEdits),
      images: initialImages,
      savedImages: cloneImagePlacements(initialImages),
      formFields: initialFormFields,
      savedFormFields: cloneFormFields(initialFormFields),
      contentEditsDirty: false,
      contentEditsVersion: 0,
      editHistory: new PdfEditHistory(),
      annotationStripOpen: false,
      hasOverlay: overlay !== null,
      overlayMode: overlay?.overlayMode ?? false,
      overlayHashMismatch: overlay?.hashMismatch ?? false,
      locked: false,
      incorrectPassword: false,
      passwordAttemptSeq: 0,
      recovered: false,
      deferredRecoveryOverlay: null,
    });
    return id;
  }

  function appendLockedPdfTab(
    path: string,
    title: string,
    incorrectPassword: boolean,
  ): string {
    const id = `tab-${nextTabSeq++}`;
    openTabs.push({
      kind: "pdf",
      id,
      path,
      title,
      docId: null,
      pages: [],
      pageSpecs: [],
      savedPageSpecs: [],
      pagesDirty: false,
      pagesVersion: 0,
      pageManagerOpen: false,
      pageOperationBusy: false,
      bookmarks: [],
      savedBookmarks: [],
      bookmarksDirty: false,
      bookmarksVersion: 0,
      annotations: [],
      savedAnnotations: [],
      annotationsDirty: false,
      annotationsVersion: 0,
      textEdits: [],
      savedTextEdits: [],
      images: [],
      savedImages: [],
      formFields: [],
      savedFormFields: [],
      contentEditsDirty: false,
      contentEditsVersion: 0,
      editHistory: new PdfEditHistory(),
      annotationStripOpen: false,
      hasOverlay: false,
      overlayMode: false,
      overlayHashMismatch: false,
      locked: true,
      incorrectPassword,
      passwordAttemptSeq: 0,
      recovered: false,
      deferredRecoveryOverlay: null,
    });
    return id;
  }

  async function loadDocumentTab(
    path: string,
    isDisposed?: () => boolean,
  ): Promise<{ id: string; path: string | null; opened: boolean } | null> {
    if (isPdfPath(path)) {
      const result = await ipc.openPdfDocument(path);
      if (isDisposed?.()) {
        if (result.status === "opened") {
          void ipc.closePdfDocument(result.document.docId);
        }
        return null;
      }
      if (result.status === "opened") {
        return {
          id: appendOpenedPdfTab(result.document),
          path: result.document.path,
          opened: true,
        };
      }
      return {
        id: appendLockedPdfTab(result.path, result.title, result.incorrectPassword),
        path: result.path,
        opened: false,
      };
    }

    const doc = await ipc.openMarkdownDocument(path);
    if (isDisposed?.()) {
      if (doc.path) {
        void ipc.unwatchMarkdownDocument(doc.path);
      }
      return null;
    }
    return {
      id: appendMarkdownTab(doc),
      path: doc.path,
      opened: true,
    };
  }

  function unwatchIfUnused(path: string | null) {
    if (
      path &&
      !openTabs.some(
        (t) => t.kind === "markdown" && t.path !== null && pathsEqual(t.path, path),
      )
    ) {
      void ipc.unwatchMarkdownDocument(path);
    }
  }

  function formatError(err: unknown): string {
    return err instanceof Error ? err.message : String(err);
  }

  function applyTheme(next: Theme) {
    theme = next;
    document.documentElement.classList.toggle("dark", next === "dark");
    document.documentElement.style.colorScheme = next;
  }

  async function refreshRecent() {
    recentDocuments = await ipc.listRecentDocuments();
  }

  function persistSession() {
    const openPaths = openTabs
      .map((t) => t.path)
      .filter((p): p is string => p !== null);
    if (ipc.isSecondaryWindow() && openPaths.length === 0) return;
    const current = openTabs.find((t) => t.id === activeTabId) ?? null;
    const activePath = current?.path ?? null;
    void ipc.saveSession({ openPaths, activePath });
  }

  async function handleToggleTheme() {
    openMenu = null;
    const next: Theme = theme === "light" ? "dark" : "light";
    const prefs = await ipc.setTheme(next);
    applyTheme(prefs.theme);
  }

  async function handleToggleReopenLastSession() {
    openMenu = null;
    try {
      const prefs = await ipc.setReopenLastSession(!reopenLastSession);
      reopenLastSession = prefs.reopenLastSession;
    } catch (err) {
      errorMessage = formatError(err);
    }
  }

  async function handleToggleAutoSave() {
    openMenu = null;
    try {
      const prefs = await ipc.setAutoSave(!autoSave);
      autoSave = prefs.autoSave;
    } catch (err) {
      errorMessage = formatError(err);
    }
  }

  async function handleNewWindow() {
    openMenu = null;
    try {
      await ipc.openNewWindow();
    } catch (err) {
      errorMessage = formatError(err);
    }
  }

  async function handleNewMarkdown() {
    openMenu = null;
    errorMessage = null;
    const doc = await ipc.createMarkdownDocument();
    activeTabId = appendMarkdownTab(doc);
  }

  async function openDocumentByPath(path: string) {
    try {
      openMenu = null;
      errorMessage = null;
      const existing = openTabs.find(
        (t) => t.path !== null && pathsEqual(t.path, path),
      );
      if (existing) {
        activeTabId = existing.id;
        persistSession();
        return;
      }

      const loaded = await loadDocumentTab(path);
      if (!loaded) return;
      activeTabId = loaded.id;
      persistSession();
      if (loaded.opened) {
        await refreshRecent();
      }
    } catch (err) {
      errorMessage = formatError(err);
    }
  }

  async function handleUnlockPdf(tab: PdfTab, password: string) {
    try {
      errorMessage = null;
      const result = await ipc.openPdfDocument(tab.path, password);
      const stillOpen = openTabs.some((t) => t.id === tab.id);
      if (!stillOpen) {
        if (result.status === "opened") {
          void ipc.closePdfDocument(result.document.docId);
        }
        return;
      }
      if (result.status === "opened") {
        const deferredOverlay = tab.deferredRecoveryOverlay;
        resetPdfTabFromDocumentInfo(tab, result.document);
        tab.pageManagerOpen = false;
        tab.annotationStripOpen = false;
        tab.locked = false;
        tab.incorrectPassword = false;
        tab.deferredRecoveryOverlay = null;
        if (deferredOverlay) {
          await applyRecoveredPdfOverlay(tab, deferredOverlay);
        }
        await refreshRecent();
      } else {
        tab.incorrectPassword = result.incorrectPassword;
        tab.passwordAttemptSeq += 1;
      }
    } catch (err) {
      errorMessage = formatError(err);
    }
  }

  async function handleOpenDocument() {
    openMenu = null;
    const selected = await ipc.pickOpenDocumentPath();
    if (selected) {
      await openDocumentByPath(selected);
    }
  }

  async function saveMarkdownTab(tab: MarkdownTab, targetPath: string) {
    try {
      errorMessage = null;
      const previousPath = tab.path;
      const contentAtSave = tab.content;
      const saved = await ipc.saveMarkdownDocument(targetPath, contentAtSave);
      tab.path = saved.path;
      tab.title = saved.title;
      tab.diskContent = saved.content;
      if (tab.content === contentAtSave) {
        tab.content = saved.content;
        tab.externalChangeContent = null;
        tab.recovered = false;
      }
      if (previousPath && !pathsEqual(previousPath, targetPath)) {
        unwatchIfUnused(previousPath);
      }
      persistSession();
      await refreshRecent();
    } catch (err) {
      errorMessage = formatError(err);
    }
  }

  function handlePdfBookmarksChange(tab: PdfTab, next: PdfBookmarkItem[]) {
    tab.bookmarks = next;
    tab.bookmarksDirty = !bookmarksEqual(tab.bookmarks, tab.savedBookmarks);
    tab.bookmarksVersion += 1;
  }

  function isPdfContentEditsDirty(tab: PdfTab): boolean {
    return (
      !textEditsEqual(tab.textEdits, tab.savedTextEdits) ||
      !imagePlacementsEqual(tab.images, tab.savedImages) ||
      !formFieldsEqual(tab.formFields, tab.savedFormFields)
    );
  }

  function snapshotPdfTab(tab: PdfTab) {
    return {
      pageSpecs: tab.pageSpecs,
      annotations: tab.annotations,
      bookmarks: tab.bookmarks,
      textEdits: tab.textEdits,
      images: tab.images,
      formFields: tab.formFields,
    };
  }

  function handlePdfAnnotationsChange(tab: PdfTab, next: PdfAnnotation[]) {
    if (annotationsEqual(tab.annotations, next)) return;
    tab.editHistory.push(snapshotPdfTab(tab));
    tab.annotations = cloneAnnotations(next);
    tab.annotationsDirty = !annotationsEqual(tab.annotations, tab.savedAnnotations);
    tab.annotationsVersion += 1;
  }

  async function handlePdfTextEditsChange(tab: PdfTab, next: PdfTextEdit[]) {
    if (tab.locked || !tab.docId || textEditsEqual(tab.textEdits, next)) return;
    const previousSnapshot = snapshotPdfTab(tab);
    try {
      errorMessage = null;
      await ipc.applyPdfTextEdits(tab.docId, next);
      if (!openTabs.some((t) => t.id === tab.id)) return;
      tab.editHistory.push(previousSnapshot);
      tab.textEdits = cloneTextEdits(next);
      tab.contentEditsDirty = isPdfContentEditsDirty(tab);
      tab.contentEditsVersion += 1;
      tab.pagesVersion += 1;
    } catch (err) {
      errorMessage = formatError(err);
    }
  }

  function handlePdfImagesChange(tab: PdfTab, next: PdfImagePlacement[]) {
    if (imagePlacementsEqual(tab.images, next)) return;
    tab.editHistory.push(snapshotPdfTab(tab));
    tab.images = cloneImagePlacements(next);
    tab.contentEditsDirty = isPdfContentEditsDirty(tab);
    tab.contentEditsVersion += 1;
  }

  function handlePdfFormFieldsChange(tab: PdfTab, next: PdfFormFieldInfo[]) {
    if (formFieldsEqual(tab.formFields, next)) return;
    tab.editHistory.push(snapshotPdfTab(tab));
    tab.formFields = cloneFormFields(next);
    tab.contentEditsDirty = isPdfContentEditsDirty(tab);
    tab.contentEditsVersion += 1;
  }

  async function applyPdfPageMutation(
    tab: PdfTab,
    mutation: PagePlanMutationResult | null,
  ): Promise<number[] | null> {
    if (!mutation || tab.locked || !tab.docId || tab.pageOperationBusy) {
      return null;
    }
    const previousSnapshot = snapshotPdfTab(tab);
    tab.pageOperationBusy = true;
    try {
      errorMessage = null;
      const updatedPages = await ipc.applyPdfPagePlan(tab.docId, mutation.specs);
      if (!openTabs.some((t) => t.id === tab.id)) {
        return null;
      }
      tab.editHistory.push(previousSnapshot);
      tab.pageSpecs = clonePageSpecs(mutation.specs);
      tab.pages = updatedPages;
      tab.pagesDirty = !pageSpecsEqual(tab.pageSpecs, tab.savedPageSpecs);
      tab.pagesVersion += 1;

      const remappedAnnotations = remapAnnotationsForPageChange(
        tab.annotations,
        mutation.oldToNewIndex,
      );
      if (!annotationsEqual(tab.annotations, remappedAnnotations)) {
        tab.annotations = remappedAnnotations;
        tab.annotationsDirty = !annotationsEqual(
          tab.annotations,
          tab.savedAnnotations,
        );
        tab.annotationsVersion += 1;
      }
      if (tab.bookmarks.length > 0) {
        const remappedBookmarks = remapBookmarksForPageChange(
          tab.bookmarks,
          mutation.oldToNewIndex,
        );
        if (!bookmarksEqual(tab.bookmarks, remappedBookmarks)) {
          tab.bookmarks = remappedBookmarks;
          tab.bookmarksDirty = !bookmarksEqual(tab.bookmarks, tab.savedBookmarks);
          tab.bookmarksVersion += 1;
        }
      }
      const remappedTextEdits = remapTextEditsForPageChange(
        tab.textEdits,
        mutation.oldToNewIndex,
      );
      const remappedImages = remapImagesForPageChange(
        tab.images,
        mutation.oldToNewIndex,
      );
      const remappedFormFields = remapFormFieldsForPageChange(
        tab.formFields,
        mutation.oldToNewIndex,
      );
      if (remappedTextEdits.length > 0) {
        await ipc.applyPdfTextEdits(tab.docId, remappedTextEdits);
      }
      if (
        !textEditsEqual(tab.textEdits, remappedTextEdits) ||
        !imagePlacementsEqual(tab.images, remappedImages) ||
        !formFieldsEqual(tab.formFields, remappedFormFields)
      ) {
        tab.textEdits = remappedTextEdits;
        tab.images = remappedImages;
        tab.formFields = remappedFormFields;
        tab.contentEditsDirty = isPdfContentEditsDirty(tab);
        tab.contentEditsVersion += 1;
      }
      return mutation.selectedIndices;
    } catch (err) {
      errorMessage = formatError(err);
      return null;
    } finally {
      tab.pageOperationBusy = false;
    }
  }

  function handleRotatePdfPages(
    tab: PdfTab,
    selectedIndices: number[],
    deltaDegrees: number,
  ): Promise<number[] | null> {
    return applyPdfPageMutation(
      tab,
      rotatePagesInPlan(tab.pageSpecs, selectedIndices, deltaDegrees),
    );
  }

  function handleMovePdfPages(
    tab: PdfTab,
    selectedIndices: number[],
    direction: "up" | "down",
  ): Promise<number[] | null> {
    return applyPdfPageMutation(
      tab,
      movePagesInPlan(tab.pageSpecs, selectedIndices, direction),
    );
  }

  function handleReorderPdfPage(
    tab: PdfTab,
    fromIndex: number,
    toIndex: number,
  ): Promise<number[] | null> {
    return applyPdfPageMutation(
      tab,
      reorderPageInPlan(tab.pageSpecs, fromIndex, toIndex),
    );
  }

  function handleDeletePdfPages(
    tab: PdfTab,
    selectedIndices: number[],
  ): Promise<number[] | null> {
    return applyPdfPageMutation(
      tab,
      deletePagesInPlan(tab.pageSpecs, selectedIndices),
    );
  }

  function handleInsertBlankPdfPage(
    tab: PdfTab,
    afterIndex: number | null,
  ): Promise<number[] | null> {
    return applyPdfPageMutation(
      tab,
      insertBlankPageInPlan(tab.pageSpecs, tab.pages, afterIndex),
    );
  }

  async function handleMergePdfPages(
    tab: PdfTab,
    afterIndex: number | null,
  ): Promise<number[] | null> {
    if (tab.locked || !tab.docId || tab.pageOperationBusy) return null;
    const mergePath = await ipc.pickOpenPdfPath();
    if (!mergePath || !openTabs.some((t) => t.id === tab.id)) return null;
    try {
      errorMessage = null;
      const extPages = await ipc.inspectPdfPages(mergePath);
      if (extPages.length === 0 || !openTabs.some((t) => t.id === tab.id)) {
        return null;
      }
      return await applyPdfPageMutation(
        tab,
        mergeExternalPagesInPlan(tab.pageSpecs, mergePath, extPages.length, afterIndex),
      );
    } catch (err) {
      errorMessage = formatError(err);
      return null;
    }
  }

  async function handleExtractPdfPages(
    tab: PdfTab,
    selectedIndices: number[],
  ): Promise<void> {
    if (
      tab.locked ||
      !tab.docId ||
      tab.pageOperationBusy ||
      selectedIndices.length === 0
    ) {
      return;
    }
    const targetPath = await ipc.pickSavePdfPath(
      defaultExtractedPdfFileName(tab.title),
    );
    if (!targetPath) return;
    const sorted = Array.from(new Set(selectedIndices)).sort((a, b) => a - b);
    try {
      errorMessage = null;
      await ipc.extractPdfPages(tab.docId, sorted, targetPath);
    } catch (err) {
      errorMessage = formatError(err);
    }
  }

  async function savePdfTabToOverlay(tab: PdfTab) {
    if (tab.locked || !tab.docId || tab.pageOperationBusy) return;
    const pagesVersionAtSave = tab.pagesVersion;
    const bookmarksVersionAtSave = tab.bookmarksVersion;
    const annotationsVersionAtSave = tab.annotationsVersion;
    const contentEditsVersionAtSave = tab.contentEditsVersion;
    const payload = buildPdfOverlayData(tab);
    try {
      errorMessage = null;
      const snapshot = await ipc.savePdfOverlay(tab.docId, payload);
      if (!openTabs.some((t) => t.id === tab.id)) return;
      tab.hasOverlay = true;
      tab.overlayMode = snapshot.overlayMode;
      tab.overlayHashMismatch = snapshot.hashMismatch;
      if (tab.pagesVersion === pagesVersionAtSave) {
        tab.savedPageSpecs = clonePageSpecs(tab.pageSpecs);
        tab.pagesDirty = false;
      }
      if (tab.bookmarksVersion === bookmarksVersionAtSave) {
        tab.savedBookmarks = cloneBookmarkTree(tab.bookmarks);
        tab.bookmarksDirty = false;
      }
      if (tab.annotationsVersion === annotationsVersionAtSave) {
        tab.savedAnnotations = cloneAnnotations(tab.annotations);
        tab.annotationsDirty = false;
      }
      if (tab.contentEditsVersion === contentEditsVersionAtSave) {
        tab.savedTextEdits = cloneTextEdits(tab.textEdits);
        tab.savedImages = cloneImagePlacements(tab.images);
        tab.savedFormFields = cloneFormFields(tab.formFields);
        tab.contentEditsDirty = false;
      }
      if (!isPdfTabDirty(tab)) {
        tab.recovered = false;
      }
    } catch (err) {
      errorMessage = formatError(err);
    }
  }

  async function embedPdfTabOverlay(tab: PdfTab) {
    if (tab.locked || !tab.docId || tab.pageOperationBusy) return;
    tab.pageOperationBusy = true;
    try {
      errorMessage = null;
      const embedded = await ipc.embedPdfOverlay(
        tab.docId,
        buildPdfOverlayData(tab),
      );
      if (!openTabs.some((t) => t.id === tab.id)) return;
      resetPdfTabFromDocumentInfo(tab, embedded);
      tab.recovered = false;
    } catch (err) {
      errorMessage = formatError(err);
    } finally {
      tab.pageOperationBusy = false;
    }
  }

  const PDF_HASH_MISMATCH_GUARD_MESSAGE =
    "Source PDF changed externally. Choose Reload PDF or Keep Overlay in the banner before saving.";

  async function handleSaveToPdfOverlay() {
    openMenu = null;
    if (!activePdfTab || activePdfTab.locked || !activePdfTab.docId) return;
    if (activePdfTab.overlayHashMismatch) {
      errorMessage = PDF_HASH_MISMATCH_GUARD_MESSAGE;
      return;
    }
    await pdfViewerRef?.commitPendingEdits();
    await savePdfTabToOverlay(activePdfTab);
  }

  async function handleTogglePdfOverlayMode() {
    openMenu = null;
    if (!activePdfTab || activePdfTab.locked || !activePdfTab.docId) return;
    activePdfTab.overlayMode = !activePdfTab.overlayMode;
    // Do not auto-rehash while an external hash-mismatch banner is awaiting user resolution.
    if (activePdfTab.overlayHashMismatch) return;
    // Only persist an overlay when one already exists or the Document has unsaved edits;
    // toggling Overlay Mode on a clean Document should not create an empty overlay that blocks Share.
    if (
      activePdfTab.hasOverlay ||
      (activePdfTab.overlayMode && isPdfTabDirty(activePdfTab))
    ) {
      await pdfViewerRef?.commitPendingEdits();
      await savePdfTabToOverlay(activePdfTab);
    }
  }

  async function handleEmbedPdfOverlay() {
    openMenu = null;
    if (!activePdfTab || activePdfTab.locked || !activePdfTab.docId) return;
    if (activePdfTab.overlayHashMismatch) {
      errorMessage = PDF_HASH_MISMATCH_GUARD_MESSAGE;
      return;
    }
    await pdfViewerRef?.commitPendingEdits();
    await embedPdfTabOverlay(activePdfTab);
  }

  async function handleSavePdfCopy() {
    openMenu = null;
    if (!activePdfTab || activePdfTab.locked || !activePdfTab.docId) return;
    const targetPath = await ipc.pickSavePdfPath(
      defaultCopyPdfFileName(activePdfTab.title),
    );
    if (!targetPath || !openTabs.some((t) => t.id === activePdfTab.id)) return;
    await pdfViewerRef?.commitPendingEdits();
    try {
      errorMessage = null;
      await ipc.savePdfCopy(
        activePdfTab.docId,
        targetPath,
        buildPdfOverlayData(activePdfTab),
      );
    } catch (err) {
      errorMessage = formatError(err);
    }
  }

  async function handleKeepPdfOverlay() {
    const tab = activePdfTab;
    if (!tab || tab.locked || !tab.docId || tab.pageOperationBusy) return;
    const docId = tab.docId;
    await pdfViewerRef?.commitPendingEdits();
    tab.pageOperationBusy = true;
    try {
      errorMessage = null;
      const keptDoc = await ipc.keepPdfOverlay(docId, buildPdfOverlayData(tab));
      if (!openTabs.some((t) => t.id === tab.id)) return;
      resetPdfTabFromDocumentInfo(tab, keptDoc);
    } catch (err) {
      errorMessage = formatError(err);
    } finally {
      tab.pageOperationBusy = false;
    }
  }

  async function handleClearPdfOverlay() {
    const tab = activePdfTab;
    if (!tab || tab.locked || !tab.docId || tab.pageOperationBusy) {
      return;
    }
    const docId = tab.docId;
    tab.pageOperationBusy = true;
    try {
      errorMessage = null;
      const cleanDoc = await ipc.clearPdfOverlay(docId);
      if (!openTabs.some((t) => t.id === tab.id)) return;
      resetPdfTabFromDocumentInfo(tab, cleanDoc);
    } catch (err) {
      errorMessage = formatError(err);
    } finally {
      tab.pageOperationBusy = false;
    }
  }

  async function savePdfTab(tab: PdfTab) {
    if (tab.locked || !tab.docId || tab.pageOperationBusy) return;
    if (tab.overlayHashMismatch) {
      errorMessage = PDF_HASH_MISMATCH_GUARD_MESSAGE;
      return;
    }
    if (tab.overlayMode) {
      await savePdfTabToOverlay(tab);
      return;
    }
    if (tab.hasOverlay) {
      await embedPdfTabOverlay(tab);
      return;
    }
    const pagesVersionAtSave = tab.pagesVersion;
    const bookmarksVersionAtSave = tab.bookmarksVersion;
    const annotationsVersionAtSave = tab.annotationsVersion;
    const contentEditsVersionAtSave = tab.contentEditsVersion;
    const shouldSavePages = tab.pagesDirty;
    const shouldSaveContentEdits = tab.contentEditsDirty;
    const shouldSaveBookmarks =
      tab.bookmarksDirty ||
      (shouldSavePages && tab.bookmarks.length > 0) ||
      (!shouldSavePages && !tab.annotationsDirty && !shouldSaveContentEdits);
    const shouldSaveAnnotations = tab.annotationsDirty;

    if (shouldSavePages || shouldSaveContentEdits) {
      tab.pageOperationBusy = true;
    }
    try {
      errorMessage = null;
      if (shouldSavePages) {
        const savedPages = await ipc.savePdfPages(tab.docId);
        if (
          openTabs.some((t) => t.id === tab.id) &&
          tab.pagesVersion === pagesVersionAtSave
        ) {
          const freshSpecs = createInitialPageSpecs(savedPages.length);
          tab.pages = savedPages;
          tab.pageSpecs = freshSpecs;
          tab.savedPageSpecs = clonePageSpecs(freshSpecs);
          tab.pagesDirty = false;
          tab.pagesVersion += 1;
          // Pre-save page-plan snapshots reference the prior on-disk base document,
          // so reset history cleanly once the new page structure becomes the base.
          tab.editHistory.clear();
        }
      }
      if (shouldSaveContentEdits) {
        const hadObjectEdits = tab.textEdits.length > 0 || tab.images.length > 0;
        // If savePdfPages already saved entry.doc (which includes applied textEdits),
        // avoid double-applying textEdits on the newly saved file.
        const textEditsToPersist = shouldSavePages ? [] : tab.textEdits;
        const savedFormFields = await ipc.savePdfContentEdits(
          tab.docId,
          textEditsToPersist,
          tab.images,
          tab.formFields,
        );
        if (
          openTabs.some((t) => t.id === tab.id) &&
          tab.contentEditsVersion === contentEditsVersionAtSave
        ) {
          tab.textEdits = [];
          tab.savedTextEdits = [];
          tab.images = [];
          tab.savedImages = [];
          tab.formFields = cloneFormFields(savedFormFields);
          tab.savedFormFields = cloneFormFields(savedFormFields);
          tab.contentEditsDirty = false;
          tab.pagesVersion += 1;
          if (hadObjectEdits) {
            tab.editHistory.clear();
          }
        }
      }
      if (shouldSaveBookmarks) {
        const savedBookmarks = await ipc.savePdfBookmarks(tab.docId, tab.bookmarks);
        if (
          openTabs.some((t) => t.id === tab.id) &&
          tab.bookmarksVersion === bookmarksVersionAtSave
        ) {
          tab.bookmarks = cloneBookmarkTree(savedBookmarks);
          tab.savedBookmarks = cloneBookmarkTree(savedBookmarks);
          tab.bookmarksDirty = false;
        }
      }
      if (shouldSaveAnnotations) {
        const savedAnnotations = await ipc.savePdfAnnotations(
          tab.docId,
          tab.annotations,
        );
        if (
          openTabs.some((t) => t.id === tab.id) &&
          tab.annotationsVersion === annotationsVersionAtSave
        ) {
          tab.annotations = cloneAnnotations(savedAnnotations);
          tab.savedAnnotations = cloneAnnotations(savedAnnotations);
          tab.annotationsDirty = false;
        }
      }
      if (!isPdfTabDirty(tab)) {
        tab.recovered = false;
      }
    } catch (err) {
      errorMessage = formatError(err);
    } finally {
      if (shouldSavePages || shouldSaveContentEdits) {
        tab.pageOperationBusy = false;
      }
    }
  }

  async function handleSave() {
    openMenu = null;
    if (activeMarkdownTab) {
      if (!activeMarkdownTab.path) {
        await handleSaveAs();
        return;
      }
      await saveMarkdownTab(activeMarkdownTab, activeMarkdownTab.path);
      return;
    }
    if (activePdfTab && !activePdfTab.locked && activePdfTab.docId) {
      await pdfViewerRef?.commitPendingEdits();
      await savePdfTab(activePdfTab);
    }
  }

  async function handleSaveAs() {
    openMenu = null;
    if (!activeMarkdownTab) return;
    const targetPath = await ipc.pickSaveMarkdownPath(activeMarkdownTab.title);
    if (!targetPath) return;
    await saveMarkdownTab(activeMarkdownTab, targetPath);
  }

  async function handleSaveAsPdf() {
    openMenu = null;
    if (!activeMarkdownTab) return;
    const targetPath = await ipc.pickSavePdfPath(
      defaultPdfFileName(activeMarkdownTab.title),
    );
    if (!targetPath) return;
    try {
      errorMessage = null;
      await ipc.exportMarkdownToPdf(
        activeMarkdownTab.content,
        activeMarkdownTab.path,
        targetPath,
      );
    } catch (err) {
      errorMessage = formatError(err);
    }
  }

  async function handlePrint() {
    openMenu = null;
    if (activeMarkdownTab) {
      try {
        errorMessage = null;
        await ipc.printMarkdownDocument(
          activeMarkdownTab.content,
          activeMarkdownTab.path,
          activeMarkdownTab.title,
        );
      } catch (err) {
        errorMessage = formatError(err);
      }
      return;
    }
    if (!activePdfTab || activePdfTab.locked || !activePdfTab.docId) return;
    try {
      errorMessage = null;
      await ipc.printPdfDocument(activePdfTab.docId);
    } catch (err) {
      errorMessage = formatError(err);
    }
  }

  function showShareToast(message: string) {
    if (shareToastTimer !== null) {
      clearTimeout(shareToastTimer);
    }
    shareToastMessage = message;
    shareToastTimer = setTimeout(() => {
      shareToastMessage = null;
      shareToastTimer = null;
    }, 5000);
  }

  async function handleShare(channel: ShareChannel) {
    openMenu = null;
    const tab = activeTab;
    if (!tab) return;
    if (tab.kind === "pdf" && (tab.locked || !tab.docId)) return;

    if (tab.kind === "pdf") {
      await pdfViewerRef?.commitPendingEdits();
      if (!openTabs.some((t) => t.id === tab.id)) return;
    }

    const request =
      tab.kind === "markdown"
        ? {
            channel,
            kind: "markdown" as const,
            path: tab.path,
            hasUnsavedChanges: tab.content !== tab.diskContent,
            hasUnembeddedOverlay: false,
          }
        : {
            channel,
            kind: "pdf" as const,
            path: tab.path,
            hasUnsavedChanges: isPdfTabDirty(tab),
            hasUnembeddedOverlay: hasUnembeddedPdfOverlay(tab),
          };

    try {
      errorMessage = null;
      const result = await ipc.shareDocument(request);
      if (!openTabs.some((t) => t.id === tab.id)) return;
      if (result.status === "blocked") {
        if (tab.kind === "pdf" && result.reason === "unembeddedPdfOverlay") {
          tab.hasOverlay = true;
        }
        shareBlockedPrompt = {
          tabId: tab.id,
          reason: result.reason,
          message: result.message,
        };
      } else {
        if (shareBlockedPrompt?.tabId === tab.id) {
          shareBlockedPrompt = null;
        }
        if (result.hint) {
          showShareToast(result.hint);
        }
      }
    } catch (err) {
      errorMessage = formatError(err);
    }
  }

  async function handleShareBlockedAction() {
    const prompt = activeShareBlockedPrompt;
    if (!prompt) return;
    if (prompt.reason === "unembeddedPdfOverlay") {
      await handleEmbedPdfOverlay();
    } else {
      await handleSave();
    }
  }

  function handleSelectTab(id: string) {
    openMenu = null;
    activeTabId = id;
    if (findBarMode === "replace") {
      const next = openTabs.find((t) => t.id === id);
      if (next?.kind === "pdf") {
        findBarMode = "find";
      }
    }
    persistSession();
  }

  function handleCloseTab(id: string) {
    openMenu = null;
    const idx = openTabs.findIndex((t) => t.id === id);
    if (idx < 0) return;
    const [closed] = openTabs.splice(idx, 1);
    if (closed.kind === "markdown") {
      unwatchIfUnused(closed.path);
    } else if (closed.docId) {
      void ipc.closePdfDocument(closed.docId);
    }
    if (activeTabId === id) {
      const next = openTabs[Math.min(idx, openTabs.length - 1)] ?? null;
      activeTabId = next ? next.id : null;
    }
    if (openTabs.length === 0) {
      errorMessage = null;
      findBarMode = "closed";
    }
    persistSession();
  }

  function handleExternalChange(change: ExternalMarkdownChange) {
    for (const tab of openTabs) {
      if (tab.kind !== "markdown") continue;
      if (tab.path === null || !pathsEqual(tab.path, change.path)) continue;
      const isClean =
        tab.content === tab.diskContent && tab.externalChangeContent === null;
      if (isClean) {
        tab.content = change.content;
        tab.diskContent = change.content;
      } else {
        tab.externalChangeContent = change.content;
      }
    }
  }

  function handleExternalPdfChange(change: ExternalPdfChange) {
    for (const tab of openTabs) {
      if (tab.kind !== "pdf") continue;
      if (!pathsEqual(tab.path, change.path)) continue;
      tab.hasOverlay = true;
      tab.overlayHashMismatch = true;
    }
  }

  function handleReloadExternal() {
    if (!activeMarkdownTab || activeMarkdownTab.externalChangeContent === null) return;
    activeMarkdownTab.content = activeMarkdownTab.externalChangeContent;
    activeMarkdownTab.diskContent = activeMarkdownTab.externalChangeContent;
    activeMarkdownTab.externalChangeContent = null;
  }

  function handleKeepMine() {
    if (!activeMarkdownTab || activeMarkdownTab.externalChangeContent === null) return;
    activeMarkdownTab.diskContent = activeMarkdownTab.externalChangeContent;
    activeMarkdownTab.externalChangeContent = null;
  }

  function handleCloseWindow() {
    closingCleanly = true;
    persistSession();
    for (const tab of openTabs) {
      if (tab.kind === "markdown" && tab.path) {
        void ipc.unwatchMarkdownDocument(tab.path);
      } else if (tab.kind === "pdf" && tab.docId) {
        void ipc.closePdfDocument(tab.docId);
      }
    }
    void ipc.markCleanShutdown().finally(() => {
      void ipc.closeWindow();
    });
  }

  async function applyRecoveredPdfOverlay(
    pdfTab: PdfTab,
    pending: PdfOverlayData,
    isDisposed?: () => boolean,
  ) {
    if (!pdfTab.docId) return;
    if (pending.pageSpecs && pending.pageSpecs.length > 0) {
      try {
        const updatedPages = await ipc.applyPdfPagePlan(
          pdfTab.docId,
          pending.pageSpecs,
        );
        if (isDisposed?.()) return;
        pdfTab.pages = updatedPages;
        pdfTab.pageSpecs = clonePageSpecs(pending.pageSpecs);
        pdfTab.pagesDirty = !pageSpecsEqual(
          pdfTab.pageSpecs,
          pdfTab.savedPageSpecs,
        );
        pdfTab.pagesVersion += 1;
      } catch {
        // Skip stale page specs if source PDF changed externally
      }
    }
    if (pending.textEdits.length > 0) {
      try {
        await ipc.applyPdfTextEdits(pdfTab.docId, pending.textEdits);
      } catch {
        // Keep remaining recovered edits even if text block indices shifted
      }
    }
    if (isDisposed?.()) return;
    pdfTab.bookmarks = cloneBookmarkTree(pending.bookmarks);
    pdfTab.bookmarksDirty = !bookmarksEqual(
      pdfTab.bookmarks,
      pdfTab.savedBookmarks,
    );
    pdfTab.bookmarksVersion += 1;
    pdfTab.annotations = cloneAnnotations(pending.annotations);
    pdfTab.annotationsDirty = !annotationsEqual(
      pdfTab.annotations,
      pdfTab.savedAnnotations,
    );
    pdfTab.annotationsVersion += 1;
    pdfTab.textEdits = cloneTextEdits(pending.textEdits);
    pdfTab.images = cloneImagePlacements(pending.images);
    if (pending.formFields.length > 0) {
      pdfTab.formFields = cloneFormFields(pending.formFields);
    }
    pdfTab.contentEditsDirty = isPdfContentEditsDirty(pdfTab);
    pdfTab.contentEditsVersion += 1;
    pdfTab.overlayMode = pending.overlayMode;
    pdfTab.recovered = isPdfTabDirty(pdfTab);
  }

  function buildRecoverySnapshot(): RecoverySnapshot {
    const tabs: RecoveryTab[] = openTabs.map((tab) => {
      if (tab.kind === "markdown") {
        return {
          kind: "markdown",
          tabId: tab.id,
          path: tab.path,
          title: tab.title,
          content: tab.content,
          diskContent: tab.diskContent,
          hasUnsavedChanges: tab.content !== tab.diskContent,
        };
      }
      if (tab.locked && tab.deferredRecoveryOverlay) {
        return {
          kind: "pdf",
          tabId: tab.id,
          path: tab.path,
          title: tab.title,
          pendingOverlay: tab.deferredRecoveryOverlay,
          hasUnsavedChanges: true,
        };
      }
      const pendingOverlay = buildPdfOverlayData(tab);
      if (tab.pagesDirty) {
        pendingOverlay.pageSpecs = clonePageSpecs(tab.pageSpecs);
      }
      return {
        kind: "pdf",
        tabId: tab.id,
        path: tab.path,
        title: tab.title,
        pendingOverlay,
        hasUnsavedChanges: isPdfTabDirty(tab),
      };
    });
    return {
      version: 1,
      activeTabId,
      tabs,
    };
  }

  function canAutoSaveMarkdown(tab: MarkdownTab): boolean {
    return (
      tab.path !== null &&
      tab.content !== tab.diskContent &&
      tab.externalChangeContent === null &&
      !tab.recovered
    );
  }

  function canAutoSavePdf(tab: PdfTab): boolean {
    return (
      !tab.locked &&
      tab.docId !== null &&
      !tab.pageOperationBusy &&
      !tab.overlayHashMismatch &&
      !tab.recovered &&
      isPdfTabDirty(tab)
    );
  }

  async function saveRecoveredTab(tab: OpenDocumentTab) {
    if (tab.kind === "markdown") {
      if (!tab.path) {
        const targetPath = await ipc.pickSaveMarkdownPath(tab.title);
        if (!targetPath) return;
        await saveMarkdownTab(tab, targetPath);
        return;
      }
      await saveMarkdownTab(tab, tab.path);
      return;
    }
    if (!tab.locked && tab.docId) {
      if (activePdfTab?.id === tab.id) {
        await pdfViewerRef?.commitPendingEdits();
      }
      await savePdfTab(tab);
    }
  }

  async function discardRecoveredTab(tab: OpenDocumentTab) {
    if (tab.kind === "markdown") {
      if (tab.path === null) {
        handleCloseTab(tab.id);
      } else {
        tab.content = tab.diskContent;
        tab.recovered = false;
      }
      return;
    }
    if (!tab.locked && tab.docId) {
      try {
        errorMessage = null;
        if (!pageSpecsEqual(tab.pageSpecs, tab.savedPageSpecs)) {
          const restoredPages = await ipc.applyPdfPagePlan(
            tab.docId,
            tab.savedPageSpecs,
          );
          if (!openTabs.some((t) => t.id === tab.id)) return;
          tab.pages = restoredPages;
          tab.pageSpecs = clonePageSpecs(tab.savedPageSpecs);
          tab.pagesDirty = false;
          tab.pagesVersion += 1;
        }
        if (!textEditsEqual(tab.textEdits, tab.savedTextEdits)) {
          await ipc.applyPdfTextEdits(tab.docId, tab.savedTextEdits);
          if (!openTabs.some((t) => t.id === tab.id)) return;
          tab.pagesVersion += 1;
        }
      } catch (err) {
        errorMessage = formatError(err);
        return;
      }
    }
    tab.bookmarks = cloneBookmarkTree(tab.savedBookmarks);
    tab.bookmarksDirty = false;
    tab.bookmarksVersion += 1;
    tab.annotations = cloneAnnotations(tab.savedAnnotations);
    tab.annotationsDirty = false;
    tab.annotationsVersion += 1;
    tab.textEdits = cloneTextEdits(tab.savedTextEdits);
    tab.images = cloneImagePlacements(tab.savedImages);
    tab.formFields = cloneFormFields(tab.savedFormFields);
    tab.contentEditsDirty = false;
    tab.contentEditsVersion += 1;
    tab.editHistory.clear();
    tab.deferredRecoveryOverlay = null;
    tab.recovered = false;
  }

  async function handleSaveAllRecovered() {
    for (const tab of [...recoveredUnsavedTabs]) {
      await saveRecoveredTab(tab);
    }
  }

  async function handleDiscardAllRecovered() {
    for (const tab of [...recoveredUnsavedTabs]) {
      await discardRecoveredTab(tab);
    }
    if (recoveredUnsavedTabs.length === 0 && openTabs.length === 0) {
      void ipc.clearRecoveryCache();
    }
  }

  $effect(() => {
    if (!startupReady || closingCleanly) return;
    const snapshot = buildRecoverySnapshot();
    const timer = window.setTimeout(() => {
      if (closingCleanly) return;
      void ipc.saveRecoverySnapshot(snapshot);
    }, 150);
    return () => {
      window.clearTimeout(timer);
    };
  });

  $effect(() => {
    if (!startupReady || !autoSave || closingCleanly) return;
    void autoSaveRevision;
    const dirtyMarkdownTabs = openTabs.filter(
      (tab): tab is MarkdownTab =>
        tab.kind === "markdown" && canAutoSaveMarkdown(tab),
    );
    const dirtyPdfTabs = openTabs.filter(
      (tab): tab is PdfTab => tab.kind === "pdf" && canAutoSavePdf(tab),
    );
    // Read reactive versions/contents so Svelte tracks subsequent edits on already-dirty tabs.
    const _markdownTrack = dirtyMarkdownTabs.map((t) => t.content);
    const _pdfTrack = dirtyPdfTabs.map(
      (t) =>
        `${t.pagesVersion}:${t.bookmarksVersion}:${t.annotationsVersion}:${t.contentEditsVersion}`,
    );
    void _markdownTrack;
    void _pdfTrack;

    if (dirtyMarkdownTabs.length === 0 && dirtyPdfTabs.length === 0) return;

    const timer = window.setTimeout(() => {
      if (closingCleanly || !autoSave) return;
      for (const tab of dirtyMarkdownTabs) {
        if (!canAutoSaveMarkdown(tab) || !tab.path || autoSaveInFlight.has(tab.id)) {
          continue;
        }
        autoSaveInFlight.add(tab.id);
        void saveMarkdownTab(tab, tab.path).finally(() => {
          autoSaveInFlight.delete(tab.id);
          autoSaveRevision += 1;
        });
      }
      for (const tab of dirtyPdfTabs) {
        if (!canAutoSavePdf(tab) || autoSaveInFlight.has(tab.id)) {
          continue;
        }
        autoSaveInFlight.add(tab.id);
        void savePdfTabToOverlay(tab).finally(() => {
          autoSaveInFlight.delete(tab.id);
          autoSaveRevision += 1;
        });
      }
    }, 450);

    return () => {
      window.clearTimeout(timer);
    };
  });

  function handleCloseDocument() {
    if (activeTabId) {
      handleCloseTab(activeTabId);
    }
  }

  function handleToggleMenu(menu: Exclude<MenuId, null>) {
    openMenu = openMenu === menu ? null : menu;
  }

  function handleToggleSplitPane() {
    openMenu = null;
    if (!activeMarkdownTab) return;
    splitPaneOpen = !splitPaneOpen;
  }

  function handleToggleBookmarksDrawer() {
    openMenu = null;
    if (!canToggleBookmarks) return;
    bookmarksDrawerOpen = !bookmarksDrawerOpen;
  }

  function handleToggleAnnotationStrip() {
    openMenu = null;
    if (!activePdfTab || activePdfTab.locked) return;
    activePdfTab.annotationStripOpen = !activePdfTab.annotationStripOpen;
  }

  function handleTogglePageManager() {
    openMenu = null;
    if (!activePdfTab || activePdfTab.locked) return;
    activePdfTab.pageManagerOpen = !activePdfTab.pageManagerOpen;
  }

  function handleZoomIn() {
    openMenu = null;
    activeViewport?.zoomIn();
  }

  function handleZoomOut() {
    openMenu = null;
    activeViewport?.zoomOut();
  }

  function handleResetZoom() {
    openMenu = null;
    activeViewport?.resetZoom();
  }

  function handleOpenFind(mode: Exclude<FindBarMode, "closed">) {
    openMenu = null;
    if (!canViewActive) return;
    if (mode === "replace" && !activeMarkdownTab) return;
    findBarMode = mode;
    activeViewport?.focusFind();
  }

  async function applyPdfHistoryStep(direction: "undo" | "redo") {
    const tab = activePdfTab;
    if (!tab || tab.locked || !tab.docId || tab.pageOperationBusy) return;
    await pdfViewerRef?.commitPendingEdits();
    const currentSnapshot = snapshotPdfTab(tab);
    const next =
      direction === "undo"
        ? tab.editHistory.peekUndo()
        : tab.editHistory.peekRedo();
    if (!next) return;

    const pageSpecsChanged = !pageSpecsEqual(tab.pageSpecs, next.pageSpecs);
    const textEditsChanged = !textEditsEqual(tab.textEdits, next.textEdits);
    if (pageSpecsChanged || textEditsChanged) {
      tab.pageOperationBusy = true;
      try {
        errorMessage = null;
        if (pageSpecsChanged) {
          const updatedPages = await ipc.applyPdfPagePlan(tab.docId, next.pageSpecs);
          if (!openTabs.some((t) => t.id === tab.id)) return;
          tab.pages = updatedPages;
          tab.pageSpecs = clonePageSpecs(next.pageSpecs);
          tab.pagesDirty = !pageSpecsEqual(tab.pageSpecs, tab.savedPageSpecs);
        }
        if (textEditsChanged) {
          await ipc.applyPdfTextEdits(tab.docId, next.textEdits);
          if (!openTabs.some((t) => t.id === tab.id)) return;
        }
        tab.pagesVersion += 1;
      } catch (err) {
        errorMessage = formatError(err);
        return;
      } finally {
        tab.pageOperationBusy = false;
      }
    }

    // Commit stack transition only after any async PDFium update succeeded
    if (direction === "undo") {
      tab.editHistory.commitUndo(currentSnapshot);
    } else {
      tab.editHistory.commitRedo(currentSnapshot);
    }

    tab.annotations = cloneAnnotations(next.annotations);
    tab.annotationsDirty = !annotationsEqual(tab.annotations, tab.savedAnnotations);
    tab.annotationsVersion += 1;
    tab.bookmarks = cloneBookmarkTree(next.bookmarks);
    tab.bookmarksDirty = !bookmarksEqual(tab.bookmarks, tab.savedBookmarks);
    tab.bookmarksVersion += 1;
    tab.textEdits = cloneTextEdits(next.textEdits);
    tab.images = cloneImagePlacements(next.images);
    tab.formFields = cloneFormFields(next.formFields);
    tab.contentEditsDirty = isPdfContentEditsDirty(tab);
    tab.contentEditsVersion += 1;
  }

  function handleUndo() {
    openMenu = null;
    if (activeMarkdownTab) {
      markdownEditorRef?.undo();
      return;
    }
    void applyPdfHistoryStep("undo");
  }

  function handleRedo() {
    openMenu = null;
    if (activeMarkdownTab) {
      markdownEditorRef?.redo();
      return;
    }
    void applyPdfHistoryStep("redo");
  }

  function isEditableTarget(target: EventTarget | null): boolean {
    if (target instanceof HTMLTextAreaElement) return true;
    if (target instanceof HTMLInputElement) {
      return !["checkbox", "radio", "button", "submit", "reset"].includes(
        target.type,
      );
    }
    return false;
  }

  function handleKeydown(event: KeyboardEvent) {
    if (event.defaultPrevented) return;
    if (event.key === "Escape") {
      if (openMenu !== null) {
        openMenu = null;
        return;
      }
      if (findBarMode !== "closed") {
        findBarMode = "closed";
        return;
      }
      if (activePdfTab?.pageManagerOpen) {
        activePdfTab.pageManagerOpen = false;
        return;
      }
      return;
    }
    if (!event.ctrlKey && !event.metaKey) return;
    const key = event.key.toLowerCase();
    if (key === "s" && canSaveActive) {
      event.preventDefault();
      if (event.shiftKey && activeMarkdownTab) {
        void handleSaveAs();
      } else {
        void handleSave();
      }
    } else if (key === "b" && canToggleBookmarks) {
      if (isEditableTarget(event.target)) return;
      event.preventDefault();
      handleToggleBookmarksDrawer();
    } else if (key === "p" && (activePdfTab || activeMarkdownTab)) {
      event.preventDefault();
      if (canPrintActive) {
        void handlePrint();
      }
    } else if (key === "o") {
      event.preventDefault();
      void handleOpenDocument();
    } else if (key === "n") {
      event.preventDefault();
      if (event.shiftKey) {
        void handleNewWindow();
      } else {
        void handleNewMarkdown();
      }
    } else if (key === "w" && activeTabId) {
      event.preventDefault();
      handleCloseTab(activeTabId);
    } else if (key === "\\" && activeMarkdownTab) {
      event.preventDefault();
      handleToggleSplitPane();
    } else if (key === "f" && canViewActive) {
      event.preventDefault();
      handleOpenFind("find");
    } else if (key === "h" && activeMarkdownTab) {
      event.preventDefault();
      handleOpenFind("replace");
    } else if (key === "0" && canViewActive) {
      event.preventDefault();
      handleResetZoom();
    } else if ((key === "=" || key === "+") && canViewActive) {
      event.preventDefault();
      handleZoomIn();
    } else if (key === "-" && canViewActive) {
      event.preventDefault();
      handleZoomOut();
    } else if (key === "a" && event.shiftKey && canEditPdf) {
      if (isEditableTarget(event.target)) return;
      event.preventDefault();
      handleToggleAnnotationStrip();
    } else if (key === "m" && event.shiftKey && canEditPdf) {
      if (isEditableTarget(event.target)) return;
      event.preventDefault();
      handleTogglePageManager();
    } else if (key === "z" && canUndoRedo) {
      if (isEditableTarget(event.target)) return;
      event.preventDefault();
      if (event.shiftKey) {
        handleRedo();
      } else {
        handleUndo();
      }
    } else if (key === "y" && canUndoRedo) {
      if (isEditableTarget(event.target)) return;
      event.preventDefault();
      handleRedo();
    }
  }

  onMount(() => {
    let unlistenDrop: (() => void) | null = null;
    let unlistenOpenDocuments: (() => void) | null = null;
    let unlistenExternal: (() => void) | null = null;
    let unlistenExternalPdf: (() => void) | null = null;
    let disposed = false;

    let openQueue: Promise<void> = Promise.resolve();
    let releaseOpenQueue!: () => void;
    const startupGate = new Promise<void>((resolve) => {
      releaseOpenQueue = resolve;
    });
    openQueue = startupGate;

    function enqueueOpenDocuments(paths: string[]) {
      openQueue = openQueue.then(async () => {
        for (const path of paths) {
          if (disposed) return;
          await openDocumentByPath(path);
        }
      });
    }

    void ipc
      .onFileDrop((paths) => {
        enqueueOpenDocuments(paths);
      })
      .then((unlisten) => {
        if (disposed) {
          unlisten();
        } else {
          unlistenDrop = unlisten;
        }
      });

    const openDocumentsReady = ipc
      .onOpenDocuments((paths) => {
        enqueueOpenDocuments(paths);
      })
      .then((unlisten) => {
        if (disposed) {
          unlisten();
        } else {
          unlistenOpenDocuments = unlisten;
        }
      });

    void ipc
      .onExternalMarkdownChange((change) => {
        handleExternalChange(change);
      })
      .then((unlisten) => {
        if (disposed) {
          unlisten();
        } else {
          unlistenExternal = unlisten;
        }
      });

    void ipc
      .onExternalPdfChange((change) => {
        handleExternalPdfChange(change);
      })
      .then((unlisten) => {
        if (disposed) {
          unlisten();
        } else {
          unlistenExternalPdf = unlisten;
        }
      });

    void (async () => {
      try {
        await openDocumentsReady;
        if (disposed) return;

        const [prefs, recent, recoverySnapshot, launchPaths] = await Promise.all([
          ipc.getPreferences(),
          ipc.listRecentDocuments(),
          ipc.isSecondaryWindow()
            ? Promise.resolve(null)
            : ipc.beginRecoverySession(),
          ipc.isSecondaryWindow()
            ? Promise.resolve([])
            : ipc.takeLaunchPaths(),
        ]);
      if (disposed) return;
      applyTheme(prefs.theme);
      reopenLastSession = prefs.reopenLastSession;
      autoSave = prefs.autoSave;
      recentDocuments = recent;

      if (
        recoverySnapshot &&
        recoverySnapshot.tabs.length > 0 &&
        !ipc.isSecondaryWindow()
      ) {
        let activeRestoredId: string | null = null;
        for (const rTab of recoverySnapshot.tabs) {
          if (disposed) return;
          if (rTab.kind === "markdown") {
            let diskContent = rTab.diskContent;
            let title = rTab.title;
            if (rTab.path !== null) {
              try {
                const diskDoc = await ipc.openMarkdownDocument(rTab.path);
                if (disposed) {
                  if (diskDoc.path) void ipc.unwatchMarkdownDocument(diskDoc.path);
                  return;
                }
                diskContent = diskDoc.content;
                title = diskDoc.title;
              } catch {
                // Source file may have been moved/deleted; preserve recovered buffer anyway.
              }
            }
            const isUnsaved = rTab.hasUnsavedChanges && rTab.content !== diskContent;
            const id = appendMarkdownTab(
              {
                path: rTab.path,
                title,
                content: rTab.content,
              },
              {
                diskContent,
                recovered: isUnsaved,
              },
            );
            if (recoverySnapshot.activeTabId === rTab.tabId) {
              activeRestoredId = id;
            }
          } else {
            try {
              const loaded = await loadDocumentTab(rTab.path, () => disposed);
              if (!loaded) return;
              if (recoverySnapshot.activeTabId === rTab.tabId) {
                activeRestoredId = loaded.id;
              }
              if (rTab.hasUnsavedChanges) {
                const pdfTab = openTabs.find(
                  (t): t is PdfTab => t.kind === "pdf" && t.id === loaded.id,
                );
                if (pdfTab) {
                  if (loaded.opened && pdfTab.docId) {
                    await applyRecoveredPdfOverlay(
                      pdfTab,
                      rTab.pendingOverlay,
                      () => disposed,
                    );
                  } else if (pdfTab.locked) {
                    pdfTab.deferredRecoveryOverlay = rTab.pendingOverlay;
                    pdfTab.recovered = true;
                  }
                }
              }
            } catch {
              // Skip PDF Documents that were moved or deleted before recovery
            }
          }
        }
        if (openTabs.length > 0) {
          activeTabId = activeRestoredId ?? openTabs[0].id;
          await refreshRecent();
        }
      } else if (prefs.reopenLastSession && !ipc.isSecondaryWindow()) {
        const session = await ipc.getSession();
        if (disposed) return;
        let activeRestoredId: string | null = null;
        for (const path of session.openPaths) {
          try {
            const loaded = await loadDocumentTab(path, () => disposed);
            if (!loaded) return;
            if (
              session.activePath &&
              loaded.path &&
              pathsEqual(loaded.path, session.activePath)
            ) {
              activeRestoredId = loaded.id;
            }
          } catch {
            // Skip Documents that were moved or deleted since last session
          }
        }
        if (openTabs.length > 0) {
          activeTabId = activeRestoredId ?? openTabs[0].id;
          await refreshRecent();
        }
      }

        for (const path of launchPaths) {
          if (disposed) return;
          await openDocumentByPath(path);
        }

        if (!disposed) {
          startupReady = true;
        }
      } finally {
        releaseOpenQueue();
      }
    })();

    return () => {
      disposed = true;
      if (shareToastTimer !== null) {
        clearTimeout(shareToastTimer);
        shareToastTimer = null;
      }
      unlistenDrop?.();
      unlistenOpenDocuments?.();
      unlistenExternal?.();
      unlistenExternalPdf?.();
    };
  });
</script>

<svelte:window onkeydown={handleKeydown} />

<div
  class="flex h-screen flex-col bg-white text-zinc-900 dark:bg-zinc-950 dark:text-zinc-100"
  onclick={() => {
    if (openMenu !== null) openMenu = null;
  }}
  role="presentation"
>
  <Titlebar
    {theme}
    {reopenLastSession}
    {autoSave}
    {splitPaneOpen}
    {bookmarksDrawerOpen}
    annotationStripOpen={activePdfTab?.annotationStripOpen ?? false}
    pageManagerOpen={activePdfTab?.pageManagerOpen ?? false}
    pdfOverlayMode={activePdfTab?.overlayMode ?? false}
    activeDocumentKind={activeTab?.kind ?? null}
    canSave={canSaveActive}
    {canPdfOverlayActions}
    canViewDocument={canViewActive}
    {canToggleBookmarks}
    {canEditPdf}
    {canUndoRedo}
    canPrint={canPrintActive}
    canShare={canShareActive}
    tabs={titlebarTabs}
    {activeTabId}
    {openMenu}
    onToggleMenu={handleToggleMenu}
    onNewMarkdown={() => void handleNewMarkdown()}
    onNewWindow={() => void handleNewWindow()}
    onOpenDocument={() => void handleOpenDocument()}
    onSave={() => void handleSave()}
    onSaveToPdfOverlay={() => void handleSaveToPdfOverlay()}
    onTogglePdfOverlayMode={() => void handleTogglePdfOverlayMode()}
    onEmbedPdfOverlay={() => void handleEmbedPdfOverlay()}
    onSavePdfCopy={() => void handleSavePdfCopy()}
    onSaveAs={() => void handleSaveAs()}
    onSaveAsPdf={() => void handleSaveAsPdf()}
    onPrint={() => void handlePrint()}
    onShareOutlook={() => void handleShare("outlook")}
    onShareGmail={() => void handleShare("gmail")}
    onCloseDocument={handleCloseDocument}
    onToggleAutoSave={() => void handleToggleAutoSave()}
    onToggleReopenLastSession={() => void handleToggleReopenLastSession()}
    onUndo={handleUndo}
    onRedo={handleRedo}
    onFind={() => handleOpenFind("find")}
    onFindReplace={() => handleOpenFind("replace")}
    onToggleSplitPane={handleToggleSplitPane}
    onToggleBookmarksDrawer={handleToggleBookmarksDrawer}
    onToggleAnnotationStrip={handleToggleAnnotationStrip}
    onTogglePageManager={handleTogglePageManager}
    onZoomIn={handleZoomIn}
    onZoomOut={handleZoomOut}
    onResetZoom={handleResetZoom}
    onSelectTab={handleSelectTab}
    onCloseTab={handleCloseTab}
    onToggleTheme={() => void handleToggleTheme()}
    onMinimize={() => void ipc.minimizeWindow()}
    onToggleMaximize={() => void ipc.toggleMaximizeWindow()}
    onCloseWindow={handleCloseWindow}
  />

  {#if errorMessage}
    <div
      role="alert"
      class="flex items-center justify-between border-b border-red-200 bg-red-50 px-4 py-2 text-xs text-red-700 dark:border-red-900/60 dark:bg-red-950/60 dark:text-red-300"
    >
      <span>{errorMessage}</span>
      <button
        type="button"
        onclick={() => (errorMessage = null)}
        class="ml-4 font-medium underline"
      >
        Dismiss
      </button>
    </div>
  {/if}

  {#if activeShareBlockedPrompt}
    <div
      data-testid="share-blocked-banner"
      role="alert"
      class="flex items-center justify-between gap-4 border-b border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/50 dark:text-amber-200"
    >
      <span>{activeShareBlockedPrompt.message}</span>
      <div class="flex shrink-0 items-center gap-2">
        <button
          type="button"
          onclick={() => void handleShareBlockedAction()}
          class="rounded bg-amber-900 px-2.5 py-1 font-medium text-white hover:bg-amber-800 dark:bg-amber-200 dark:text-amber-950 dark:hover:bg-amber-100"
        >
          {activeShareBlockedPrompt.reason === "unembeddedPdfOverlay"
            ? "Embed into PDF"
            : "Save"}
        </button>
        <button
          type="button"
          onclick={() => (shareBlockedPrompt = null)}
          class="rounded border border-amber-300 bg-white px-2.5 py-1 font-medium text-amber-900 hover:bg-amber-100 dark:border-amber-800 dark:bg-zinc-900 dark:text-amber-200 dark:hover:bg-amber-950"
        >
          Dismiss
        </button>
      </div>
    </div>
  {/if}

  {#if activeRecoveredTab || recoveredUnsavedTabs.length > 0}
    <div
      data-testid="recovery-banner"
      role="status"
      class="flex items-center justify-between gap-4 border-b border-emerald-200 bg-emerald-50/80 px-4 py-1.5 text-xs text-emerald-900 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-200"
    >
      <span>
        {#if activeRecoveredTab}
          Recovered unsaved changes for {activeRecoveredTab.title} after an unexpected exit.
        {:else}
          Recovered unsaved changes in {recoveredUnsavedTabs.length} {recoveredUnsavedTabs.length === 1 ? "Document" : "Documents"} after an unexpected exit.
        {/if}
      </span>
      <div class="flex shrink-0 items-center gap-2">
        <button
          type="button"
          onclick={() =>
            void (activeRecoveredTab
              ? saveRecoveredTab(activeRecoveredTab)
              : handleSaveAllRecovered())}
          class="rounded bg-emerald-900 px-2.5 py-1 font-medium text-white hover:bg-emerald-800 dark:bg-emerald-200 dark:text-emerald-950 dark:hover:bg-emerald-100"
        >
          Save
        </button>
        <button
          type="button"
          onclick={() =>
            void (activeRecoveredTab
              ? discardRecoveredTab(activeRecoveredTab)
              : handleDiscardAllRecovered())}
          class="rounded border border-emerald-300 bg-white px-2.5 py-1 font-medium text-emerald-900 hover:bg-emerald-100 dark:border-emerald-800 dark:bg-zinc-900 dark:text-emerald-200 dark:hover:bg-emerald-950"
        >
          Discard
        </button>
      </div>
    </div>
  {/if}

  {#if activeMarkdownTab && activeMarkdownTab.externalChangeContent !== null}
    <div
      role="alert"
      class="flex items-center justify-between gap-4 border-b border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/50 dark:text-amber-200"
    >
      <span>{activeMarkdownTab.title} was modified outside JazzDocs.</span>
      <div class="flex shrink-0 items-center gap-2">
        <button
          type="button"
          onclick={handleReloadExternal}
          class="rounded bg-amber-900 px-2.5 py-1 font-medium text-white hover:bg-amber-800 dark:bg-amber-200 dark:text-amber-950 dark:hover:bg-amber-100"
        >
          Reload
        </button>
        <button
          type="button"
          onclick={handleKeepMine}
          class="rounded border border-amber-300 bg-white px-2.5 py-1 font-medium text-amber-900 hover:bg-amber-100 dark:border-amber-800 dark:bg-zinc-900 dark:text-amber-200 dark:hover:bg-amber-950"
        >
          Keep mine
        </button>
        <button
          type="button"
          onclick={() => void handleSaveAs()}
          class="rounded border border-amber-300 bg-white px-2.5 py-1 font-medium text-amber-900 hover:bg-amber-100 dark:border-amber-800 dark:bg-zinc-900 dark:text-amber-200 dark:hover:bg-amber-950"
        >
          Save As
        </button>
      </div>
    </div>
  {/if}

  {#if activePdfTab && !activePdfTab.locked && activePdfTab.overlayHashMismatch}
    <div
      role="alert"
      class="flex items-center justify-between gap-4 border-b border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/50 dark:text-amber-200"
    >
      <span>
        {activePdfTab.title} was modified outside JazzDocs. Your PDF Overlay may no longer align.
      </span>
      <div class="flex shrink-0 items-center gap-2">
        <button
          type="button"
          onclick={() => void handleKeepPdfOverlay()}
          class="rounded bg-amber-900 px-2.5 py-1 font-medium text-white hover:bg-amber-800 dark:bg-amber-200 dark:text-amber-950 dark:hover:bg-amber-100"
        >
          Keep Overlay
        </button>
        <button
          type="button"
          onclick={() => void handleSavePdfCopy()}
          class="rounded border border-amber-300 bg-white px-2.5 py-1 font-medium text-amber-900 hover:bg-amber-100 dark:border-amber-800 dark:bg-zinc-900 dark:text-amber-200 dark:hover:bg-amber-950"
        >
          Embed to Copy
        </button>
        <button
          type="button"
          onclick={() => void handleClearPdfOverlay()}
          class="rounded border border-amber-300 bg-white px-2.5 py-1 font-medium text-amber-900 hover:bg-amber-100 dark:border-amber-800 dark:bg-zinc-900 dark:text-amber-200 dark:hover:bg-amber-950"
        >
          Clear Overlay
        </button>
      </div>
    </div>
  {:else if activePdfTab && !activePdfTab.locked && (activePdfTab.hasOverlay || activePdfTab.overlayMode)}
    <div
      role="status"
      class="flex items-center justify-between gap-4 border-b border-sky-200 bg-sky-50/80 px-4 py-1.5 text-xs text-sky-900 dark:border-sky-900/60 dark:bg-sky-950/40 dark:text-sky-200"
    >
      <span>
        {activePdfTab.overlayMode
          ? "PDF Overlay mode active — saves stay non-destructive."
          : "PDF Overlay active — source PDF is unmodified."}
      </span>
      <div class="flex shrink-0 items-center gap-2">
        <button
          type="button"
          onclick={() => void handleEmbedPdfOverlay()}
          class="rounded bg-sky-900 px-2.5 py-1 font-medium text-white hover:bg-sky-800 dark:bg-sky-200 dark:text-sky-950 dark:hover:bg-sky-100"
        >
          Embed into PDF
        </button>
        <button
          type="button"
          onclick={() => void handleSavePdfCopy()}
          class="rounded border border-sky-300 bg-white px-2.5 py-1 font-medium text-sky-900 hover:bg-sky-100 dark:border-sky-800 dark:bg-zinc-900 dark:text-sky-200 dark:hover:bg-sky-950"
        >
          Save a Copy
        </button>
        {#if activePdfTab.hasOverlay}
          <button
            type="button"
            onclick={() => void handleClearPdfOverlay()}
            class="rounded border border-sky-300 bg-white px-2.5 py-1 font-medium text-sky-900 hover:bg-sky-100 dark:border-sky-800 dark:bg-zinc-900 dark:text-sky-200 dark:hover:bg-sky-950"
          >
            Clear Overlay
          </button>
        {/if}
      </div>
    </div>
  {/if}

  <main class="flex flex-1 flex-col overflow-hidden">
    {#if activeMarkdownTab}
      <MarkdownEditor
        bind:this={markdownEditorRef}
        documentId={activeMarkdownTab.id}
        documentPath={activeMarkdownTab.path}
        bind:content={activeMarkdownTab.content}
        {theme}
        {splitPaneOpen}
        {findBarMode}
        resolveAssetUrl={(path) => ipc.resolveAssetUrl(path)}
        onCloseFindBar={() => (findBarMode = "closed")}
      />
    {:else if activePdfTab}
      <PdfViewer
        bind:this={pdfViewerRef}
        {ipc}
        docId={activePdfTab.docId}
        path={activePdfTab.path}
        title={activePdfTab.title}
        pages={activePdfTab.pages}
        pagesVersion={activePdfTab.pagesVersion}
        bookmarks={activePdfTab.bookmarks}
        annotations={activePdfTab.annotations}
        textEdits={activePdfTab.textEdits}
        images={activePdfTab.images}
        formFields={activePdfTab.formFields}
        locked={activePdfTab.locked}
        incorrectPassword={activePdfTab.incorrectPassword}
        passwordAttemptSeq={activePdfTab.passwordAttemptSeq}
        findBarOpen={findBarMode !== "closed"}
        {bookmarksDrawerOpen}
        annotationStripOpen={activePdfTab.annotationStripOpen}
        pageManagerOpen={activePdfTab.pageManagerOpen}
        pageOperationBusy={activePdfTab.pageOperationBusy}
        onUnlock={(password) => handleUnlockPdf(activePdfTab, password)}
        onCancelUnlock={() => handleCloseTab(activePdfTab.id)}
        onCloseFindBar={() => (findBarMode = "closed")}
        onCloseBookmarksDrawer={() => (bookmarksDrawerOpen = false)}
        onOpenAnnotationStrip={() => {
          activePdfTab.annotationStripOpen = true;
        }}
        onCloseAnnotationStrip={() => {
          activePdfTab.annotationStripOpen = false;
        }}
        onClosePageManager={() => {
          activePdfTab.pageManagerOpen = false;
        }}
        onBookmarksChange={(next) => handlePdfBookmarksChange(activePdfTab, next)}
        onAnnotationsChange={(next) => handlePdfAnnotationsChange(activePdfTab, next)}
        onTextEditsChange={(next) => handlePdfTextEditsChange(activePdfTab, next)}
        onImagesChange={(next) => handlePdfImagesChange(activePdfTab, next)}
        onFormFieldsChange={(next) => handlePdfFormFieldsChange(activePdfTab, next)}
        onError={(msg) => {
          errorMessage = msg;
        }}
        onRotatePages={(selected, delta) =>
          handleRotatePdfPages(activePdfTab, selected, delta)
        }
        onMovePages={(selected, dir) =>
          handleMovePdfPages(activePdfTab, selected, dir)
        }
        onReorderPage={(from, to) => handleReorderPdfPage(activePdfTab, from, to)}
        onDeletePages={(selected) => handleDeletePdfPages(activePdfTab, selected)}
        onInsertBlankPage={(afterIdx) =>
          handleInsertBlankPdfPage(activePdfTab, afterIdx)
        }
        onMergePdf={(afterIdx) => handleMergePdfPages(activePdfTab, afterIdx)}
        onExtractPages={(selected) => handleExtractPdfPages(activePdfTab, selected)}
      />
    {:else}
      <StartView
        {recentDocuments}
        onNewMarkdown={() => void handleNewMarkdown()}
        onOpenDocument={() => void handleOpenDocument()}
        onOpenRecent={(path) => void openDocumentByPath(path)}
      />
    {/if}
  </main>

  {#if shareToastMessage}
    <div
      data-testid="share-toast"
      role="status"
      aria-live="polite"
      class="pointer-events-none fixed bottom-4 left-1/2 z-30 -translate-x-1/2 rounded-full border border-zinc-200 bg-white/95 px-4 py-1.5 text-xs font-medium text-zinc-800 shadow-md backdrop-blur-xs dark:border-zinc-700 dark:bg-zinc-900/95 dark:text-zinc-100"
    >
      {shareToastMessage}
    </div>
  {/if}
</div>
