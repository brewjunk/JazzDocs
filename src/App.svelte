<script lang="ts">
  import { onMount, untrack } from "svelte";
  import AboutModal from "./components/AboutModal.svelte";
  import FloatingZoomSlider from "./components/FloatingZoomSlider.svelte";
  import HelpModal from "./components/HelpModal.svelte";
  import MarkdownEditor, {
    MARKDOWN_MAX_ZOOM,
    MARKDOWN_MIN_ZOOM,
    type FindBarMode,
  } from "./components/MarkdownEditor.svelte";
  import PdfViewer from "./components/PdfViewer.svelte";
  import StartView from "./components/StartView.svelte";
  import TemplatePickerModal, {
    type TemplateCollisionState,
  } from "./components/TemplatePickerModal.svelte";
  import Titlebar, { type MenuId, type TitlebarTab } from "./components/Titlebar.svelte";
  import UnsavedChangesModal from "./components/UnsavedChangesModal.svelte";
  import UpdateModal from "./components/UpdateModal.svelte";
  import jazzIcon from "./assets/jazz.png";
  import {
    acceptDiskVersion,
    applyDiskChange,
    applySave,
    keepOwnVersion,
    type MarkdownTabState,
    restoreMarkdownTab,
  } from "./lib/markdownTabState";
  import { buildDefaultTemplateSavePath } from "./lib/markdownTemplates";
  import { floatingPop, modalBackdrop, modalPop } from "./lib/motion";
  import { withOrderedWrites } from "./lib/orderedWrites";
  import { pathsEqual } from "./lib/paths";
  import { PDF_MAX_ZOOM, PDF_MIN_ZOOM } from "./lib/pdfViewport";
  import {
    defaultCopyMarkdownFileName,
    evaluateCloseRequest,
    selectTargetTabs,
    type CloseCandidateTab,
    type CloseTarget,
  } from "./lib/unsavedCloseGuard";
  import type {
    AppPreferences,
    ExternalMarkdownChange,
    ExternalPdfChange,
    JazzDocsIpc,
    MarkdownDocument,
    MarkdownTemplateInfo,
    PdfDocumentInfo,
    RecentDocument,
    RecoverySnapshot,
    RecoveryTab,
    ShareBlockedReason,
    ShareChannel,
    Theme,
  } from "./lib/ipc";
  import { PdfDocumentSession } from "./lib/pdfSession.svelte";

  interface MarkdownTab extends MarkdownTabState {
    kind: "markdown";
    id: string;
    path: string | null;
    title: string;
  }

  interface PdfTab {
    kind: "pdf";
    id: string;
    session: PdfDocumentSession;
  }

  type OpenDocumentTab = MarkdownTab | PdfTab;

  interface DocumentViewportHandle {
    zoomIn: () => void;
    zoomOut: () => void;
    setZoom: (percent: number) => void;
    resetZoom: () => void;
    focusFind: () => void;
  }

  interface Props {
    ipc: JazzDocsIpc;
  }

  let props: Props = $props();
  // The adapter never changes while the app is running.
  const ipc = withOrderedWrites(untrack(() => props.ipc));

  const APP_VERSION = "0.1.3";
  const PDF_TIP_STORAGE_KEY = "jazzdocs.seenPdfAnnotateTip";

  let nextTabSeq = 1;
  let theme = $state<Theme>("light");
  let reopenLastSession = $state(false);
  let autoSave = $state(false);
  let startupReady = $state(false);
  let autoSaveRevision = $state(0);
  /** The window takes no input any more, because nothing typed from now on would be saved. */
  let closingCleanly = $state(false);
  let isReadyToClose = false;
  const autoSaveInFlight = new Map<string, Promise<void>>();
  let unsavedCloseTarget = $state<CloseTarget | null>(null);
  let unsavedCloseBusy = $state(false);
  let recentDocuments = $state<RecentDocument[]>([]);
  let openTabs = $state<OpenDocumentTab[]>([]);
  let activeTabId = $state<string | null>(null);
  let openMenu = $state<MenuId>(null);
  let helpModalOpen = $state(false);
  let aboutModalOpen = $state(false);
  let updateModalOpen = $state(false);
  let templatePickerOpen = $state(false);
  let templateCatalog = $state<MarkdownTemplateInfo[]>([]);
  let templateCustomDir = $state("");
  let templateLoading = $state(false);
  let templateCreating = $state(false);
  let templateError = $state<string | null>(null);
  let templateCollision = $state<TemplateCollisionState | null>(null);
  let activeZoom = $state(100);
  let zoomSliderOpen = $state(true);
  let isFullscreen = $state(false);
  let fullscreenTopHover = $state(false);
  let pdfFirstTimeTipOpen = $state(false);
  let pdfFirstTimeTipTimer: ReturnType<typeof setTimeout> | null = null;
  let openingDocument = $state<{
    title: string;
    path: string;
    progress: number;
  } | null>(null);
  let openingProgressTimer: ReturnType<typeof setInterval> | null = null;
  let openingRequestSeq = 0;
  let pdfEditChoiceByTab = $state<Record<string, "original" | "copy">>({});
  let errorMessage = $state<string | null>(null);
  let shareBlockedPrompt = $state<{
    tabId: string;
    reason: ShareBlockedReason;
    message: string;
  } | null>(null);
  let shareDialog = $state<
    | {
        mode: "confirmGmail";
        tabId: string;
        fileName: string;
        path: string;
        kind: "markdown" | "pdf";
      }
    | {
        mode: "pasteNotice";
        fileName: string;
        message: string;
        path: string | null;
      }
    | null
  >(null);
  let splitPaneOpen = $state(false);
  let bookmarksDrawerOpen = $state(false);
  let findBarMode = $state<FindBarMode>("closed");
  let markdownEditorRef = $state<MarkdownEditor | null>(null);
  let pdfViewerRef = $state<PdfViewer | null>(null);

  function tabPath(tab: OpenDocumentTab): string | null {
    return tab.kind === "markdown" ? tab.path : tab.session.path;
  }

  function tabTitle(tab: OpenDocumentTab): string {
    return tab.kind === "markdown" ? tab.title : tab.session.title;
  }

  function isTabRecoveredUnsaved(tab: OpenDocumentTab): boolean {
    if (tab.kind === "markdown") {
      return tab.recovered && tab.content !== tab.diskContent;
    }
    return (
      tab.session.recovered &&
      (tab.session.deferredRecoveryOverlay !== null || tab.session.isDirty)
    );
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

  const activePdfSession = $derived(activePdfTab?.session ?? null);

  const canViewActive = $derived(
    activeMarkdownTab !== null ||
      (activePdfSession !== null && !activePdfSession.locked),
  );

  const activeViewport = $derived<DocumentViewportHandle | null>(
    activeMarkdownTab
      ? markdownEditorRef
      : activePdfSession && !activePdfSession.locked
        ? pdfViewerRef
        : null,
  );

  const canToggleBookmarks = $derived(
    activePdfSession !== null && !activePdfSession.locked,
  );

  const canEditPdf = $derived(
    activePdfSession !== null && !activePdfSession.locked,
  );

  const zoomMin = $derived(
    activeTab?.kind === "pdf" ? PDF_MIN_ZOOM : MARKDOWN_MIN_ZOOM,
  );
  const zoomMax = $derived(
    activeTab?.kind === "pdf" ? PDF_MAX_ZOOM : MARKDOWN_MAX_ZOOM,
  );

  const canUndoRedo = $derived(
    activeMarkdownTab !== null ||
      (activePdfSession !== null && !activePdfSession.locked),
  );

  const canSaveActive = $derived(
    activeMarkdownTab !== null ||
      (activePdfSession !== null &&
        !activePdfSession.locked &&
        activePdfSession.docId !== null),
  );

  const canPdfOverlayActions = $derived(
    activePdfSession !== null &&
      !activePdfSession.locked &&
      activePdfSession.docId !== null,
  );

  const canPrintActive = $derived(
    activeMarkdownTab !== null ||
      (activePdfSession !== null &&
        !activePdfSession.locked &&
        activePdfSession.docId !== null),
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
        !activeTab.session.hasUnembeddedOverlay
      ) {
        return null;
      }
      if (
        shareBlockedPrompt.reason === "unsavedChanges" &&
        !activeTab.session.isDirty
      ) {
        return null;
      }
    }
    return shareBlockedPrompt;
  });

  const activePdfCopyPrompt = $derived.by(() => {
    const tab = activePdfTab;
    if (!tab) return null;
    const session = tab.session;
    if (
      session.locked ||
      !session.docId ||
      !session.isDirty ||
      session.overlayMode ||
      session.recovered
    ) {
      return null;
    }
    if (pdfEditChoiceByTab[tab.id]) {
      return null;
    }
    return tab;
  });

  function isTabDirty(tab: OpenDocumentTab): boolean {
    if (tab.kind === "markdown") {
      return tab.content !== tab.diskContent;
    }
    return (
      tab.session.isDirty ||
      (tab.session.locked && tab.session.deferredRecoveryOverlay !== null)
    );
  }

  const titlebarTabs = $derived<TitlebarTab[]>(
    openTabs.map((t) => ({
      id: t.id,
      title: tabTitle(t),
      kind: t.kind,
      isDirty: isTabDirty(t),
    })),
  );

  function isPdfPath(path: string): boolean {
    return path.toLowerCase().endsWith(".pdf");
  }

  function defaultPdfFileName(title: string): string {
    const stripped = title.replace(/\.(md|markdown)$/i, "");
    return `${stripped || "Document"}.pdf`;
  }

  function createPdfSessionOptions() {
    return {
      ipc,
      onError: (msg: string | null) => {
        errorMessage = msg;
      },
    };
  }

  function appendMarkdownTab(
    doc: MarkdownDocument,
    restored?: MarkdownTabState,
  ): string {
    const id = `tab-${nextTabSeq++}`;
    openTabs.push({
      kind: "markdown",
      id,
      path: doc.path,
      title: doc.title,
      content: doc.content,
      diskContent: doc.content,
      externalChangeContent: null,
      recovered: false,
      ...restored,
    });
    return id;
  }

  function appendOpenedPdfTab(doc: PdfDocumentInfo): string {
    const id = `tab-${nextTabSeq++}`;
    openTabs.push({
      kind: "pdf",
      id,
      session: PdfDocumentSession.fromOpened(doc, createPdfSessionOptions()),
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
      session: PdfDocumentSession.fromLocked(
        path,
        title,
        incorrectPassword,
        createPdfSessionOptions(),
      ),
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
    try {
      recentDocuments = await ipc.listRecentDocuments();
    } catch {
      // The recent list must not make opening, saving or starting fail.
    }
  }

  function persistSession() {
    const openPaths = openTabs
      .map((t) => tabPath(t))
      .filter((p): p is string => p !== null);
    if (ipc.isSecondaryWindow() && openPaths.length === 0) return;
    const current = openTabs.find((t) => t.id === activeTabId) ?? null;
    const activePath = current ? tabPath(current) : null;
    ipc.saveSession({ openPaths, activePath }).catch(() => {
      // Saved again with the next change.
    });
  }

  async function handleToggleTheme() {
    openMenu = null;
    const next: Theme = theme === "light" ? "dark" : "light";
    try {
      const prefs = await ipc.setTheme(next);
      applyTheme(prefs.theme);
    } catch (err) {
      errorMessage = formatError(err);
    }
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
    activateTab(appendMarkdownTab(doc));
  }

  function activeDocumentPath(): string | null {
    if (!activeTab) return null;
    return activeTab.kind === "markdown" ? activeTab.path : activeTab.session.path;
  }

  async function loadMarkdownTemplates() {
    templateLoading = true;
    templateError = null;
    try {
      const catalog = await ipc.listMarkdownTemplates();
      templateCatalog = catalog.templates;
      templateCustomDir = catalog.customDir;
    } catch (err) {
      templateError = formatError(err);
    } finally {
      templateLoading = false;
    }
  }

  async function handleOpenTemplatePicker() {
    openMenu = null;
    errorMessage = null;
    templateError = null;
    templateCollision = null;
    templatePickerOpen = true;
    await loadMarkdownTemplates();
  }

  function handleCloseTemplatePicker() {
    templatePickerOpen = false;
    templateCollision = null;
    templateError = null;
  }

  async function openCreatedMarkdownDocument(doc: MarkdownDocument) {
    const existing = doc.path
      ? openTabs.find(
          (t): t is MarkdownTab =>
            t.kind === "markdown" &&
            t.path !== null &&
            pathsEqual(t.path, doc.path!),
        )
      : undefined;
    if (existing) {
      existing.title = doc.title;
      existing.content = doc.content;
      existing.diskContent = doc.content;
      existing.externalChangeContent = null;
      existing.recovered = false;
      activateTab(existing.id);
    } else {
      activateTab(appendMarkdownTab(doc));
    }
    persistSession();
    await refreshRecent();
  }

  async function executeCreateFromTemplate(
    template: MarkdownTemplateInfo,
    targetPath: string,
    title: string,
    date: string,
    allowOverwrite: boolean,
  ) {
    templateCreating = true;
    templateError = null;
    try {
      const result = await ipc.createMarkdownFromTemplate(
        template.id,
        targetPath,
        title.trim() || null,
        date,
        allowOverwrite,
      );
      if (result.status === "alreadyExists") {
        templateCollision = {
          template,
          title,
          date,
          path: result.path,
          suggestedPath: result.suggestedPath,
        };
        return;
      }
      templateCollision = null;
      templatePickerOpen = false;
      await openCreatedMarkdownDocument(result.document);
    } catch (err) {
      templateError = formatError(err);
    } finally {
      templateCreating = false;
    }
  }

  async function handleSelectCreateTemplate(
    template: MarkdownTemplateInfo,
    title: string,
    date: string,
  ) {
    templateCollision = null;
    templateError = null;
    const defaultPath = buildDefaultTemplateSavePath(
      activeDocumentPath(),
      template.defaultFilename,
    );
    const targetPath = await ipc.pickSaveMarkdownPath(defaultPath);
    if (!targetPath) return;
    await executeCreateFromTemplate(template, targetPath, title, date, false);
  }

  async function handleOpenCustomTemplatesFolder() {
    templateError = null;
    try {
      const dir = await ipc.openCustomTemplatesDir();
      if (dir) {
        templateCustomDir = dir;
      }
    } catch (err) {
      templateError = formatError(err);
    }
  }

  function stopOpeningProgressTimer() {
    if (openingProgressTimer !== null) {
      clearInterval(openingProgressTimer);
      openingProgressTimer = null;
    }
  }

  function fileNameFromPath(path: string): string {
    const normalized = path.replaceAll("\\", "/");
    return normalized.split("/").pop() || path;
  }

  function isJsdomEnvironment(): boolean {
    return (
      typeof navigator !== "undefined" &&
      navigator.userAgent.toLowerCase().includes("jsdom")
    );
  }

  async function openDocumentByPath(path: string) {
    const existing = openTabs.find((t) => {
      const p = tabPath(t);
      return p !== null && pathsEqual(p, path);
    });
    if (existing) {
      openMenu = null;
      errorMessage = null;
      activateTab(existing.id);
      persistSession();
      return;
    }

    const requestSeq = ++openingRequestSeq;
    const openStartedAt = Date.now();
    stopOpeningProgressTimer();
    openMenu = null;
    errorMessage = null;
    openingDocument = {
      title: fileNameFromPath(path),
      path,
      progress: 14,
    };

    // Ease smoothly toward 92% while the backend opens PDFium / parses the Document.
    openingProgressTimer = setInterval(() => {
      if (!openingDocument || requestSeq !== openingRequestSeq) {
        stopOpeningProgressTimer();
        return;
      }
      const remaining = 92 - openingDocument.progress;
      if (remaining > 0.5) {
        openingDocument = {
          ...openingDocument,
          progress: Math.min(92, openingDocument.progress + Math.max(1.5, remaining * 0.22)),
        };
      }
    }, 80);

    try {
      // Yield one frame in the real browser so the loading overlay paints immediately
      // before IPC work saturates the UI thread.
      if (!isJsdomEnvironment() && typeof requestAnimationFrame !== "undefined") {
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      }

      const loaded = await loadDocumentTab(path);
      if (!loaded) return;
      activateTab(loaded.id);
      persistSession();
      if (loaded.opened) {
        await refreshRecent();
      }
      if (requestSeq === openingRequestSeq && openingDocument) {
        stopOpeningProgressTimer();
        openingDocument = { ...openingDocument, progress: 100 };
        const elapsedMs = Date.now() - openStartedAt;
        if (!isJsdomEnvironment() && (isPdfPath(path) || elapsedMs >= 80)) {
          await new Promise<void>((resolve) => setTimeout(resolve, 140));
        }
      }
    } catch (err) {
      errorMessage = formatError(err);
    } finally {
      if (requestSeq === openingRequestSeq) {
        stopOpeningProgressTimer();
        openingDocument = null;
      }
    }
  }

  async function handleUnlockPdf(tab: PdfTab, password: string) {
    try {
      errorMessage = null;
      const result = await ipc.openPdfDocument(tab.session.path, password);
      const stillOpen = openTabs.some((t) => t.id === tab.id);
      if (!stillOpen) {
        if (result.status === "opened") {
          void ipc.closePdfDocument(result.document.docId);
        }
        return;
      }
      if (result.status === "opened") {
        await tab.session.unlockWithDocument(result.document);
        await refreshRecent();
      } else {
        tab.session.markIncorrectPassword();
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

  const markdownSaves = new Map<string, Promise<void>>();

  /** Saves one after the other, so that a tab never takes its own save for a newer version. */
  function saveMarkdownTab(tab: MarkdownTab, newPath?: string): Promise<void> {
    const previous = markdownSaves.get(tab.id) ?? Promise.resolve();
    const save = previous.then(async () => {
      const targetPath = newPath ?? tab.path;
      if (targetPath) await writeMarkdownTab(tab, targetPath);
    });
    markdownSaves.set(tab.id, save);
    return save;
  }

  async function writeMarkdownTab(tab: MarkdownTab, targetPath: string) {
    try {
      errorMessage = null;
      const previousPath = tab.path;
      const isNewPath = previousPath === null || !pathsEqual(previousPath, targetPath);
      const before = { ...tab };
      const result = await ipc.saveMarkdownDocument(
        targetPath,
        before.content,
        isNewPath ? null : before.diskContent,
      );
      if (result.status === "conflict") {
        applyDiskChange(tab, result.content);
        errorMessage = `${tab.title} has newer changes on disk. Choose Reload, Keep mine or Save As first.`;
        return;
      }
      const saved = result.document;
      tab.path = saved.path;
      tab.title = saved.title;
      applySave(tab, before, isNewPath);
      if (saved.path) {
        handleExternalChange({ path: saved.path, content: saved.content }, tab);
      }
      if (previousPath && isNewPath) {
        unwatchIfUnused(previousPath);
      }
      persistSession();
      await refreshRecent();
    } catch (err) {
      errorMessage = formatError(err);
    }
  }

  async function handleSaveToPdfOverlay() {
    openMenu = null;
    if (!activePdfSession || activePdfSession.locked || !activePdfSession.docId) return;
    await pdfViewerRef?.commitPendingEdits();
    await activePdfSession.saveToOverlay();
  }

  async function handleTogglePdfOverlayMode() {
    openMenu = null;
    if (!activePdfSession || activePdfSession.locked || !activePdfSession.docId) return;
    await pdfViewerRef?.commitPendingEdits();
    await activePdfSession.toggleOverlayMode();
  }

  async function handleEmbedPdfOverlay() {
    openMenu = null;
    if (!activePdfSession || activePdfSession.locked || !activePdfSession.docId) return;
    await pdfViewerRef?.commitPendingEdits();
    await activePdfSession.embed();
  }

  async function handleSavePdfCopy() {
    openMenu = null;
    if (!activePdfSession || activePdfSession.locked || !activePdfSession.docId) return;
    await pdfViewerRef?.commitPendingEdits();
    await activePdfSession.saveCopy();
  }

  async function handleSaveAndEditPdfCopy() {
    const tab = activePdfCopyPrompt;
    if (!tab || tab.session.locked || !tab.session.docId) return;
    await pdfViewerRef?.commitPendingEdits();
    const copyPath = await tab.session.saveCopy();
    if (!copyPath) return;
    const originalTabId = tab.id;
    await openDocumentByPath(copyPath);
    const openedCopyTab = openTabs.find(
      (t) => t.kind === "pdf" && pathsEqual(t.session.path, copyPath),
    );
    if (openedCopyTab) {
      pdfEditChoiceByTab[openedCopyTab.id] = "copy";
    }
    if (openedCopyTab && openedCopyTab.id !== originalTabId) {
      closeTabImmediately(originalTabId);
    } else {
      pdfEditChoiceByTab[originalTabId] = "copy";
    }
  }

  function handleChooseEditOriginalPdf() {
    const tab = activePdfCopyPrompt;
    if (!tab) return;
    pdfEditChoiceByTab[tab.id] = "original";
  }

  async function handleChooseUsePdfOverlay() {
    const tab = activePdfCopyPrompt;
    if (!tab) return;
    pdfEditChoiceByTab[tab.id] = "original";
    if (!tab.session.overlayMode) {
      await handleTogglePdfOverlayMode();
    }
  }

  async function handleKeepPdfOverlay() {
    if (!activePdfSession || activePdfSession.locked || !activePdfSession.docId) return;
    await pdfViewerRef?.commitPendingEdits();
    await activePdfSession.keepOverlay();
  }

  async function handleClearPdfOverlay() {
    if (!activePdfSession || activePdfSession.locked || !activePdfSession.docId) return;
    await activePdfSession.clearOverlay();
  }

  async function handleSave() {
    openMenu = null;
    if (activeMarkdownTab) {
      if (!activeMarkdownTab.path) {
        await handleSaveAs();
        return;
      }
      await saveMarkdownTab(activeMarkdownTab);
      return;
    }
    if (activePdfSession && !activePdfSession.locked && activePdfSession.docId) {
      await pdfViewerRef?.commitPendingEdits();
      await activePdfSession.save();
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
    if (!activePdfSession || activePdfSession.locked || !activePdfSession.docId) return;
    try {
      errorMessage = null;
      await ipc.printPdfDocument(activePdfSession.docId);
    } catch (err) {
      errorMessage = formatError(err);
    }
  }

  async function handleRevealInExplorer(path: string) {
    try {
      await ipc.revealInExplorer(path);
    } catch (err) {
      errorMessage = formatError(err);
    }
  }

  async function handleOpenExternalUrl(url: string) {
    try {
      await ipc.openExternalUrl(url);
    } catch (err) {
      errorMessage = formatError(err);
    }
  }

  async function executeShareRequest(
    tab: OpenDocumentTab,
    channel: ShareChannel,
  ) {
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
            path: tab.session.path,
            hasUnsavedChanges: tab.session.isDirty,
            hasUnembeddedOverlay: tab.session.hasUnembeddedOverlay,
          };

    try {
      errorMessage = null;
      const result = await ipc.shareDocument(request);
      if (!openTabs.some((t) => t.id === tab.id)) return;
      if (result.status === "blocked") {
        if (tab.kind === "pdf" && result.reason === "unembeddedPdfOverlay") {
          tab.session.hasOverlay = true;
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
        if (result.hint && channel !== "gmail") {
          shareDialog = {
            mode: "pasteNotice",
            fileName: result.fileName,
            message: result.hint,
            path: result.path,
          };
        }
      }
    } catch (err) {
      errorMessage = formatError(err);
    }
  }

  async function handleConfirmGmailShare() {
    const dialog = shareDialog;
    if (!dialog || dialog.mode !== "confirmGmail") return;
    shareDialog = null;
    const tab = openTabs.find((t) => t.id === dialog.tabId);
    if (!tab) return;
    await executeShareRequest(tab, "gmail");
  }

  async function handleShare(channel: ShareChannel) {
    openMenu = null;
    const tab = activeTab;
    if (!tab) return;
    if (tab.kind === "pdf" && (tab.session.locked || !tab.session.docId)) return;

    if (tab.kind === "pdf") {
      await pdfViewerRef?.commitPendingEdits();
      if (!openTabs.some((t) => t.id === tab.id)) return;
    }

    if (channel === "gmail") {
      const path = tabPath(tab);
      const isDirty =
        tab.kind === "markdown"
          ? tab.content !== tab.diskContent
          : tab.session.isDirty;
      const hasUnembedded =
        tab.kind === "pdf" && tab.session.hasUnembeddedOverlay;
      if (path && !isDirty && !hasUnembedded) {
        shareDialog = {
          mode: "confirmGmail",
          tabId: tab.id,
          fileName: tabTitle(tab),
          path,
          kind: tab.kind,
        };
        return;
      }
    }

    await executeShareRequest(tab, channel);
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

  /** Shows a tab. Text the user is typing belongs to the tab they leave, so it is kept first. */
  function activateTab(id: string) {
    if (id !== activeTabId) void pdfViewerRef?.commitPendingEdits();
    activeTabId = id;
  }

  function handleSelectTab(id: string) {
    openMenu = null;
    activateTab(id);
    if (findBarMode === "replace") {
      const next = openTabs.find((t) => t.id === id);
      if (next?.kind === "pdf") {
        findBarMode = "find";
      }
    }
    persistSession();
  }

  function closeTabImmediately(id: string) {
    openMenu = null;
    const idx = openTabs.findIndex((t) => t.id === id);
    if (idx < 0) return;
    const [closed] = openTabs.splice(idx, 1);
    delete pdfEditChoiceByTab[id];
    markdownSaves.delete(id);
    if (
      unsavedCloseTarget?.kind === "tab" &&
      unsavedCloseTarget.tabId === id
    ) {
      unsavedCloseTarget = null;
    }
    if (closed.kind === "markdown") {
      unwatchIfUnused(closed.path);
    } else {
      closed.session.dispose();
      if (closed.session.docId) {
        void ipc.closePdfDocument(closed.session.docId);
      }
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

  async function performWindowClose() {
    if (closingCleanly) return;
    closingCleanly = true;
    unsavedCloseTarget = null;
    persistSession();
    for (const tab of openTabs) {
      if (tab.kind === "markdown" && tab.path) {
        void ipc.unwatchMarkdownDocument(tab.path);
      } else if (tab.kind === "pdf") {
        tab.session.dispose();
        if (tab.session.docId) {
          void ipc.closePdfDocument(tab.session.docId);
        }
      }
    }
    await workInProgress({ kind: "window" });
    await ipc.writesFinished();
    try {
      await ipc.markCleanShutdown();
    } catch {
      // The app tries once more when it exits.
    }
    isReadyToClose = true;
    void ipc.closeWindow();
  }

  function executeImmediateClose(target: CloseTarget) {
    if (target.kind === "tab") {
      closeTabImmediately(target.tabId);
    } else {
      void performWindowClose();
    }
  }

  function buildCloseCandidates(): CloseCandidateTab[] {
    return openTabs.map((tab) => ({
      id: tab.id,
      kind: tab.kind,
      title: tabTitle(tab),
      path: tabPath(tab),
      isDirty: isTabDirty(tab),
      canAutoSave:
        tab.kind === "markdown"
          ? canAutoSaveMarkdown(tab)
          : canAutoSavePdf(tab),
    }));
  }

  const unsavedCloseTabs = $derived.by<CloseCandidateTab[]>(() => {
    if (!unsavedCloseTarget) return [];
    return selectTargetTabs(buildCloseCandidates(), unsavedCloseTarget).filter(
      (t) => t.isDirty,
    );
  });

  function getDirtyTargetTabs(target: CloseTarget): OpenDocumentTab[] {
    if (target.kind === "tab") {
      const found = openTabs.find((t) => t.id === target.tabId);
      return found && isTabDirty(found) ? [found] : [];
    }
    return openTabs.filter((t) => isTabDirty(t));
  }

  async function flushAutoSaveForTab(tabId: string): Promise<void> {
    const inFlight = autoSaveInFlight.get(tabId);
    if (inFlight) {
      await inFlight;
    }
    const tab = openTabs.find((t) => t.id === tabId);
    if (!tab) return;
    if (tab.kind === "markdown" && canAutoSaveMarkdown(tab) && tab.path) {
      await saveMarkdownTab(tab);
    } else if (tab.kind === "pdf" && canAutoSavePdf(tab)) {
      await tab.session.saveToOverlay();
    }
  }

  /** Waits for saves and for PDF edits that are not in their Document yet. */
  async function workInProgress(target: CloseTarget): Promise<void> {
    const tabs = openTabs.filter((t) => target.kind === "window" || t.id === target.tabId);
    await Promise.all(
      tabs.map((t) => (t.kind === "pdf" ? t.session.changesApplied() : markdownSaves.get(t.id))),
    );
  }

  async function requestClose(target: CloseTarget) {
    openMenu = null;
    if (unsavedCloseBusy || closingCleanly) return;

    if (
      activePdfTab &&
      !activePdfTab.session.locked &&
      (target.kind === "window" || target.tabId === activePdfTab.id)
    ) {
      await pdfViewerRef?.commitPendingEdits();
    }

    // A Document that is being saved right now needs no question, but one with an edit that is
    // still being applied does.
    await workInProgress(target);

    const initial = evaluateCloseRequest(
      buildCloseCandidates(),
      target,
      autoSave,
    );
    for (const tabId of initial.tabsToAutoSave) {
      await flushAutoSaveForTab(tabId);
    }

    const remaining = evaluateCloseRequest(
      buildCloseCandidates(),
      target,
      false,
    );
    if (remaining.tabsRequiringPrompt.length === 0) {
      unsavedCloseTarget = null;
      executeImmediateClose(target);
      return;
    }

    unsavedCloseTarget = target;
  }

  function handleCloseTab(id: string) {
    void requestClose({ kind: "tab", tabId: id });
  }

  function handleCancelUnsavedClose() {
    if (unsavedCloseBusy) return;
    unsavedCloseTarget = null;
  }

  function handleUnsavedIgnoreChanges() {
    const target = unsavedCloseTarget;
    if (!target || unsavedCloseBusy) return;
    unsavedCloseTarget = null;
    executeImmediateClose(target);
  }

  async function handleUnsavedSaveNow() {
    const target = unsavedCloseTarget;
    if (!target || unsavedCloseBusy) return;
    const tabsToSave = getDirtyTargetTabs(target);
    unsavedCloseBusy = true;
    try {
      for (const tab of tabsToSave) {
        if (!openTabs.some((t) => t.id === tab.id)) continue;
        if (tab.kind === "markdown") {
          let newPath: string | undefined;
          if (!tab.path) {
            newPath = (await ipc.pickSaveMarkdownPath(tab.title)) ?? undefined;
            if (!newPath) {
              unsavedCloseTarget = null;
              return;
            }
          }
          await saveMarkdownTab(tab, newPath);
          if (isTabDirty(tab)) {
            unsavedCloseTarget = null;
            return;
          }
        } else {
          if (tab.session.locked || !tab.session.docId) {
            errorMessage = `Unlock ${tab.session.title} before saving, or choose Ignore Changes.`;
            unsavedCloseTarget = null;
            return;
          }
          if (activePdfTab?.id === tab.id) {
            await pdfViewerRef?.commitPendingEdits();
          }
          await tab.session.save();
          if (isTabDirty(tab)) {
            unsavedCloseTarget = null;
            return;
          }
        }
      }
      unsavedCloseTarget = null;
      executeImmediateClose(target);
    } finally {
      unsavedCloseBusy = false;
    }
  }

  async function handleUnsavedSaveCopy() {
    const target = unsavedCloseTarget;
    if (!target || unsavedCloseBusy) return;
    const tabsToCopy = getDirtyTargetTabs(target);
    unsavedCloseBusy = true;
    try {
      for (const tab of tabsToCopy) {
        if (!openTabs.some((t) => t.id === tab.id)) continue;
        if (tab.kind === "markdown") {
          const defaultName = defaultCopyMarkdownFileName(
            tab.title,
            tab.path !== null,
          );
          const copyPath = await ipc.pickSaveMarkdownPath(defaultName);
          if (!copyPath) {
            unsavedCloseTarget = null;
            return;
          }
          if (tab.path !== null && pathsEqual(tab.path, copyPath)) {
            errorMessage =
              "Choose a different path for Save a Copy, or use Save Now to update the original Document.";
            unsavedCloseTarget = null;
            return;
          }
          try {
            errorMessage = null;
            const savedCopy = await ipc.saveMarkdownDocument(
              copyPath,
              tab.content,
              null,
            );
            if (savedCopy.status === "saved" && savedCopy.document.path) {
              const { path, content } = savedCopy.document;
              handleExternalChange({ path, content });
              unwatchIfUnused(path);
            }
            await refreshRecent();
          } catch (err) {
            errorMessage = formatError(err);
            unsavedCloseTarget = null;
            return;
          }
        } else {
          if (tab.session.locked || !tab.session.docId) {
            errorMessage = `Unlock ${tab.session.title} before saving a copy, or choose Ignore Changes.`;
            unsavedCloseTarget = null;
            return;
          }
          if (activePdfTab?.id === tab.id) {
            await pdfViewerRef?.commitPendingEdits();
          }
          const copyPath = await tab.session.saveCopy();
          if (!copyPath) {
            unsavedCloseTarget = null;
            return;
          }
          await refreshRecent();
        }
      }
      unsavedCloseTarget = null;
      executeImmediateClose(target);
    } finally {
      unsavedCloseBusy = false;
    }
  }

  function handleExternalChange(change: ExternalMarkdownChange, savedTab?: MarkdownTab) {
    for (const tab of openTabs) {
      if (tab.kind !== "markdown" || tab.id === savedTab?.id) continue;
      if (tab.path === null || !pathsEqual(tab.path, change.path)) continue;
      applyDiskChange(tab, change.content);
    }
  }

  function handleExternalPdfChange(change: ExternalPdfChange) {
    for (const tab of openTabs) {
      if (tab.kind === "pdf" && tab.session.docId === change.docId) {
        tab.session.markExternalChange();
      }
    }
  }

  function handleReloadExternal() {
    if (!activeMarkdownTab || activeMarkdownTab.externalChangeContent === null) return;
    acceptDiskVersion(activeMarkdownTab, activeMarkdownTab.externalChangeContent);
    errorMessage = null;
  }

  function handleKeepMine() {
    if (!activeMarkdownTab || activeMarkdownTab.externalChangeContent === null) return;
    keepOwnVersion(activeMarkdownTab);
    errorMessage = null;
  }

  function handleCloseWindow() {
    void requestClose({ kind: "window" });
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
      const s = tab.session;
      if (s.locked && s.deferredRecoveryOverlay) {
        return {
          kind: "pdf",
          tabId: tab.id,
          path: s.path,
          title: s.title,
          pendingOverlay: s.deferredRecoveryOverlay,
          hasUnsavedChanges: true,
        };
      }
      return {
        kind: "pdf",
        tabId: tab.id,
        path: s.path,
        title: s.title,
        pendingOverlay: s.buildRecoveryOverlay(),
        hasUnsavedChanges: s.isDirty,
        docId: s.docId,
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
    const s = tab.session;
    return (
      !s.locked &&
      s.docId !== null &&
      !s.pageOperationBusy &&
      !s.changedOnDisk &&
      !s.recovered &&
      s.isDirty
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
      await saveMarkdownTab(tab);
      return;
    }
    if (!tab.session.locked && tab.session.docId) {
      if (activePdfTab?.id === tab.id) {
        await pdfViewerRef?.commitPendingEdits();
      }
      await tab.session.save();
    }
  }

  async function discardRecoveredTab(tab: OpenDocumentTab) {
    if (tab.kind === "markdown") {
      if (tab.path === null) {
        closeTabImmediately(tab.id);
      } else {
        acceptDiskVersion(tab, tab.externalChangeContent ?? tab.diskContent);
        errorMessage = null;
      }
      return;
    }
    await tab.session.discardRecovered();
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
      ipc.saveRecoverySnapshot(snapshot).catch(() => {
        // Saved again with the next change.
      });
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
    const _pdfTrack = dirtyPdfTabs.map((t) => t.session.editRevision);
    void _markdownTrack;
    void _pdfTrack;

    if (dirtyMarkdownTabs.length === 0 && dirtyPdfTabs.length === 0) return;

    const timer = window.setTimeout(() => {
      if (closingCleanly || !autoSave) return;
      for (const tab of dirtyMarkdownTabs) {
        if (!canAutoSaveMarkdown(tab) || !tab.path || autoSaveInFlight.has(tab.id)) {
          continue;
        }
        const promise = saveMarkdownTab(tab).finally(() => {
          autoSaveInFlight.delete(tab.id);
          autoSaveRevision += 1;
        });
        autoSaveInFlight.set(tab.id, promise);
      }
      for (const tab of dirtyPdfTabs) {
        if (!canAutoSavePdf(tab) || autoSaveInFlight.has(tab.id)) {
          continue;
        }
        const promise = tab.session.saveToOverlay().finally(() => {
          autoSaveInFlight.delete(tab.id);
          autoSaveRevision += 1;
        });
        autoSaveInFlight.set(tab.id, promise);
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
    if (!activePdfSession || activePdfSession.locked) return;
    activePdfSession.annotationStripOpen = !activePdfSession.annotationStripOpen;
  }

  function handleTogglePageManager() {
    openMenu = null;
    if (!activePdfSession || activePdfSession.locked) return;
    void pdfViewerRef?.commitPendingEdits();
    activePdfSession.pageManagerOpen = !activePdfSession.pageManagerOpen;
  }

  function handleZoomIn() {
    activeViewport?.zoomIn();
  }

  function handleZoomOut() {
    activeViewport?.zoomOut();
  }

  function handleSetZoom(percent: number) {
    activeZoom = percent;
    activeViewport?.setZoom(percent);
  }

  function handleResetZoom() {
    openMenu = null;
    activeViewport?.resetZoom();
  }

  function handleToggleZoomSlider() {
    openMenu = null;
    zoomSliderOpen = !zoomSliderOpen;
  }

  async function setFullscreenState(next: boolean) {
    if (isFullscreen === next) return;
    const prev = isFullscreen;
    isFullscreen = next;
    fullscreenTopHover = false;
    try {
      await ipc.setFullscreen(next);
    } catch (err) {
      isFullscreen = prev;
      errorMessage = formatError(err);
    }
  }

  function handleToggleFullscreen() {
    openMenu = null;
    if (!isFullscreen && !canEditPdf) return;
    void setFullscreenState(!isFullscreen);
  }

  function dismissPdfFirstTimeTip() {
    pdfFirstTimeTipOpen = false;
    if (pdfFirstTimeTipTimer !== null) {
      clearTimeout(pdfFirstTimeTipTimer);
      pdfFirstTimeTipTimer = null;
    }
  }

  $effect(() => {
    if (!canEditPdf && isFullscreen) {
      void setFullscreenState(false);
    }
  });

  $effect(() => {
    if (!activePdfSession || activePdfSession.locked) {
      if (pdfFirstTimeTipOpen) {
        dismissPdfFirstTimeTip();
      }
      return;
    }
    try {
      if (window.localStorage.getItem(PDF_TIP_STORAGE_KEY) === "1") return;
      window.localStorage.setItem(PDF_TIP_STORAGE_KEY, "1");
    } catch {
      return;
    }
    pdfFirstTimeTipOpen = true;
    if (pdfFirstTimeTipTimer !== null) {
      clearTimeout(pdfFirstTimeTipTimer);
    }
    pdfFirstTimeTipTimer = setTimeout(() => {
      pdfFirstTimeTipOpen = false;
      pdfFirstTimeTipTimer = null;
    }, 8000);
  });

  function handleOpenFind(mode: Exclude<FindBarMode, "closed">) {
    openMenu = null;
    if (!canViewActive) return;
    if (mode === "replace" && !activeMarkdownTab) return;
    findBarMode = mode;
    activeViewport?.focusFind();
  }

  async function applyPdfHistoryStep(direction: "undo" | "redo") {
    if (!activePdfSession || activePdfSession.locked || !activePdfSession.docId) return;
    await pdfViewerRef?.commitPendingEdits();
    await activePdfSession.applyHistoryStep(direction);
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
    if (event.defaultPrevented || closingCleanly) return;
    if (event.key === "F1") {
      event.preventDefault();
      openMenu = null;
      helpModalOpen = !helpModalOpen;
      return;
    }
    if (event.key === "F11") {
      event.preventDefault();
      if (isFullscreen || canEditPdf) {
        handleToggleFullscreen();
      }
      return;
    }
    if (event.key === "Escape") {
      if (unsavedCloseTarget !== null) {
        if (!unsavedCloseBusy) {
          unsavedCloseTarget = null;
        }
        return;
      }
      if (shareDialog) {
        shareDialog = null;
        return;
      }
      if (pdfFirstTimeTipOpen) {
        dismissPdfFirstTimeTip();
        return;
      }
      if (helpModalOpen) {
        helpModalOpen = false;
        return;
      }
      if (aboutModalOpen) {
        aboutModalOpen = false;
        return;
      }
      if (updateModalOpen) {
        updateModalOpen = false;
        return;
      }
      if (templatePickerOpen) {
        handleCloseTemplatePicker();
        return;
      }
      if (openMenu !== null) {
        openMenu = null;
        return;
      }
      if (isFullscreen) {
        void setFullscreenState(false);
        return;
      }
      if (findBarMode !== "closed") {
        findBarMode = "closed";
        return;
      }
      if (activePdfSession?.pageManagerOpen) {
        activePdfSession.pageManagerOpen = false;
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
    } else if (key === "t" && event.shiftKey) {
      event.preventDefault();
      void handleOpenTemplatePicker();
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

  const DEFAULT_PREFERENCES: AppPreferences = {
    theme: "light",
    reopenLastSession: false,
    autoSave: false,
  };

  /** Lets each startup read fail on its own, so that one bad file never stops the others. */
  async function orDefault<T>(read: Promise<T>, fallback: T): Promise<T> {
    try {
      return await read;
    } catch {
      return fallback;
    }
  }

  onMount(() => {
    let unlistenDrop: (() => void) | null = null;
    let unlistenOpenDocuments: (() => void) | null = null;
    let unlistenExternal: (() => void) | null = null;
    let unlistenExternalPdf: (() => void) | null = null;
    let unlistenWindowClose: (() => void) | null = null;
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
      .onWindowCloseRequested(() => {
        if (isReadyToClose) return true;
        void requestClose({ kind: "window" });
        return false;
      })
      .then((unlisten) => {
        if (disposed) {
          unlisten();
        } else {
          unlistenWindowClose = unlisten;
        }
      });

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
          orDefault(ipc.getPreferences(), DEFAULT_PREFERENCES),
          orDefault(ipc.listRecentDocuments(), []),
          ipc.isSecondaryWindow()
            ? Promise.resolve(null)
            : orDefault(ipc.beginRecoverySession(), null),
          ipc.isSecondaryWindow()
            ? Promise.resolve([])
            : orDefault(ipc.takeLaunchPaths(), []),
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
            let diskContent: string | null = null;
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
            const id = appendMarkdownTab(
              {
                path: rTab.path,
                title,
                content: rTab.content,
              },
              restoreMarkdownTab(rTab, diskContent),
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
                  if (loaded.opened && pdfTab.session.docId) {
                    await pdfTab.session.applyRecoveredOverlay(
                      rTab.pendingOverlay,
                      () => disposed,
                      rTab.editedVersion,
                    );
                  } else if (pdfTab.session.locked) {
                    pdfTab.session.deferredRecoveryOverlay = rTab.pendingOverlay;
                    pdfTab.session.recovered = true;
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
        const session = await orDefault(ipc.getSession(), {
          openPaths: [],
          activePath: null,
        });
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
      stopOpeningProgressTimer();
      if (pdfFirstTimeTipTimer !== null) {
        clearTimeout(pdfFirstTimeTipTimer);
        pdfFirstTimeTipTimer = null;
      }
      unlistenDrop?.();
      unlistenOpenDocuments?.();
      unlistenExternal?.();
      unlistenExternalPdf?.();
      unlistenWindowClose?.();
    };
  });
</script>

<svelte:window onkeydown={handleKeydown} />

{#if closingCleanly}
  <div
    role="status"
    class="fixed bottom-4 left-1/2 z-50 -translate-x-1/2 rounded-md bg-zinc-900 px-3 py-1.5 text-xs text-white dark:bg-zinc-100 dark:text-zinc-900"
  >
    Finishing saves before closing…
  </div>
{/if}

<div
  inert={closingCleanly}
  class={`relative flex h-screen flex-col bg-white text-zinc-900 dark:bg-zinc-950 dark:text-zinc-100 ${
    isFullscreen
      ? "rounded-none border-0"
      : "overflow-hidden rounded-xl border border-zinc-300/80 dark:border-zinc-700/80"
  }`}
  onclick={() => {
    if (openMenu !== null) {
      openMenu = null;
      if (isFullscreen) {
        fullscreenTopHover = false;
      }
    }
  }}
  role="presentation"
>
  {#if isFullscreen}
    <div
      data-testid="fullscreen-top-hover-zone"
      role="presentation"
      onmouseenter={() => (fullscreenTopHover = true)}
      class="fixed inset-x-0 top-0 z-40 h-3"
    ></div>
  {/if}

  {#if !isFullscreen || fullscreenTopHover || openMenu !== null}
    <div
      role="presentation"
      onmouseleave={() => {
        if (isFullscreen && openMenu === null) {
          fullscreenTopHover = false;
        }
      }}
      class={isFullscreen ? "fixed inset-x-0 top-0 z-50 shadow-lg" : "shrink-0"}
    >
      <Titlebar
        {theme}
        {reopenLastSession}
        {autoSave}
        {splitPaneOpen}
        {bookmarksDrawerOpen}
        annotationStripOpen={activePdfSession?.annotationStripOpen ?? false}
        pageManagerOpen={activePdfSession?.pageManagerOpen ?? false}
        pdfOverlayMode={activePdfSession?.overlayMode ?? false}
        zoom={activeZoom}
        {zoomMin}
        {zoomMax}
        {zoomSliderOpen}
        {isFullscreen}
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
        onNewFromTemplate={() => void handleOpenTemplatePicker()}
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
        onShareGmail={() => void handleShare("gmail")}
        onOpenHelp={() => {
          openMenu = null;
          helpModalOpen = true;
        }}
        onCheckForUpdates={() => {
          openMenu = null;
          updateModalOpen = true;
        }}
        onOpenAbout={() => {
          openMenu = null;
          aboutModalOpen = true;
        }}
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
        onSetZoom={handleSetZoom}
        onResetZoom={handleResetZoom}
        onToggleZoomSlider={handleToggleZoomSlider}
        onToggleFullscreen={handleToggleFullscreen}
        onSelectTab={handleSelectTab}
        onCloseTab={handleCloseTab}
        onToggleTheme={() => void handleToggleTheme()}
        onMinimize={() => void ipc.minimizeWindow()}
        onToggleMaximize={() => void ipc.toggleMaximizeWindow()}
        onCloseWindow={handleCloseWindow}
      />
    </div>
  {/if}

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
          Recovered unsaved changes for {tabTitle(activeRecoveredTab)} after an unexpected exit.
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
      <span>{activeMarkdownTab.title} was changed outside this window.</span>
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

  {#if activePdfSession && !activePdfSession.locked && activePdfSession.changedOnDisk}
    <div
      role="alert"
      class="flex items-center justify-between gap-4 border-b border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/50 dark:text-amber-200"
    >
      <span>
        {activePdfSession.title} was modified outside JazzDocs.
        {#if activePdfSession.hasOverlay}
          Your PDF Overlay may no longer align.
        {:else if activePdfSession.isDirty}
          Keep your unsaved edits in a PDF Overlay, or reload to discard them.
        {/if}
      </span>
      <div class="flex shrink-0 items-center gap-2">
        {#if activePdfSession.hasOverlay || activePdfSession.isDirty}
          <button
            type="button"
            onclick={() => void handleKeepPdfOverlay()}
            class="rounded bg-amber-900 px-2.5 py-1 font-medium text-white hover:bg-amber-800 dark:bg-amber-200 dark:text-amber-950 dark:hover:bg-amber-100"
          >
            {activePdfSession.hasOverlay ? "Keep Overlay" : "Keep as Overlay"}
          </button>
          <button
            type="button"
            onclick={() => void handleSavePdfCopy()}
            class="rounded border border-amber-300 bg-white px-2.5 py-1 font-medium text-amber-900 hover:bg-amber-100 dark:border-amber-800 dark:bg-zinc-900 dark:text-amber-200 dark:hover:bg-amber-950"
          >
            Embed to Copy
          </button>
        {/if}
        <button
          type="button"
          onclick={() => void handleClearPdfOverlay()}
          class="rounded border border-amber-300 bg-white px-2.5 py-1 font-medium text-amber-900 hover:bg-amber-100 dark:border-amber-800 dark:bg-zinc-900 dark:text-amber-200 dark:hover:bg-amber-950"
        >
          {activePdfSession.hasOverlay ? "Clear Overlay" : "Reload PDF"}
        </button>
      </div>
    </div>
  {:else if activePdfSession && !activePdfSession.locked && (activePdfSession.hasOverlay || activePdfSession.overlayMode)}
    <div
      role="status"
      class="flex items-center justify-between gap-4 border-b border-sky-200 bg-sky-50/80 px-4 py-1.5 text-xs text-sky-900 dark:border-sky-900/60 dark:bg-sky-950/40 dark:text-sky-200"
    >
      <span>
        {activePdfSession.overlayMode
          ? "PDF Overlay mode active: saves stay non-destructive."
          : "PDF Overlay active: source PDF is unmodified."}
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
        {#if activePdfSession.hasOverlay}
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

  {#if activePdfCopyPrompt}
    <div
      data-testid="pdf-edit-copy-banner"
      role="region"
      aria-label="Edit PDF copy prompt"
      class="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-200 bg-zinc-50 px-4 py-2 text-xs text-zinc-800 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200"
    >
      <span>
        Modifying <strong class="font-semibold">{activePdfCopyPrompt.session.title}</strong>. Would you like to save and edit a copy first so Save won't overwrite the original?
      </span>
      <div class="flex shrink-0 items-center gap-2">
        <button
          type="button"
          onclick={() => void handleSaveAndEditPdfCopy()}
          class="rounded bg-zinc-900 px-2.5 py-1 font-medium text-white hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
        >
          Save &amp; Edit Copy
        </button>
        <button
          type="button"
          onclick={handleChooseEditOriginalPdf}
          class="rounded border border-zinc-300 bg-white px-2.5 py-1 font-medium text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-200 dark:hover:bg-zinc-800"
        >
          Edit Original
        </button>
        <button
          type="button"
          onclick={() => void handleChooseUsePdfOverlay()}
          class="rounded px-2 py-1 text-zinc-500 hover:bg-zinc-200/70 hover:text-zinc-800 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
        >
          Use Overlay
        </button>
      </div>
    </div>
  {/if}

  <main class="relative flex flex-1 flex-col overflow-hidden">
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
        onZoomChange={(z) => (activeZoom = z)}
      />
    {:else if activePdfTab}
      <PdfViewer
        bind:this={pdfViewerRef}
        {ipc}
        session={activePdfTab.session}
        findBarOpen={findBarMode !== "closed"}
        {bookmarksDrawerOpen}
        onUnlock={(password) => handleUnlockPdf(activePdfTab, password)}
        onCancelUnlock={() => handleCloseTab(activePdfTab.id)}
        onCloseFindBar={() => (findBarMode = "closed")}
        onCloseBookmarksDrawer={() => (bookmarksDrawerOpen = false)}
        onError={(msg) => {
          errorMessage = msg;
        }}
        onZoomChange={(z) => (activeZoom = z)}
      />
    {:else}
      <StartView
        {recentDocuments}
        openingPath={openingDocument?.path ?? null}
        onNewMarkdown={() => void handleNewMarkdown()}
        onNewFromTemplate={() => void handleOpenTemplatePicker()}
        onOpenDocument={() => void handleOpenDocument()}
        onOpenRecent={(path) => void openDocumentByPath(path)}
      />
    {/if}

    {#if openingDocument}
      <div
        data-testid="document-loading-screen"
        role="status"
        aria-live="polite"
        aria-label={`Opening ${openingDocument.title}`}
        class={`absolute inset-0 z-30 flex flex-col items-center justify-center bg-white/92 backdrop-blur-md transition-opacity dark:bg-zinc-950/92 ${
          openingDocument.progress >= 100 ? "pointer-events-none" : ""
        }`}
      >
        <div class="flex w-full max-w-sm flex-col items-center px-6 text-center">
          <img
            src={jazzIcon}
            alt=""
            aria-hidden="true"
            draggable="false"
            class="h-11 w-11 object-contain opacity-90"
          />
          <p class="mt-3 text-[11px] font-semibold uppercase tracking-widest text-zinc-400 dark:text-zinc-500">
            Opening Document
          </p>
          <p
            title={openingDocument.title}
            class="mt-1 max-w-full truncate text-sm font-semibold text-zinc-900 dark:text-zinc-100"
          >
            {openingDocument.title}
          </p>
          <div
            role="progressbar"
            aria-label="Opening Document progress"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(openingDocument.progress)}
            class="mt-4 h-1.5 w-full overflow-hidden rounded-full bg-zinc-200/90 dark:bg-zinc-800"
          >
            <div
              style={`width: ${Math.round(openingDocument.progress)}%;`}
              class="h-full rounded-full bg-zinc-900 transition-[width] duration-150 ease-out dark:bg-zinc-100"
            ></div>
          </div>
          <span
            data-testid="document-loading-percent"
            class="mt-2 text-xs font-medium tabular-nums text-zinc-500 dark:text-zinc-400"
          >
            {Math.round(openingDocument.progress)}%
          </span>
        </div>
      </div>
    {/if}
  </main>

  <img
    src={jazzIcon}
    alt=""
    aria-hidden="true"
    data-testid="jazz-watermark"
    draggable="false"
    class="pointer-events-none fixed bottom-4 left-4 z-10 h-44 w-44 select-none object-contain grayscale opacity-[0.045] dark:opacity-[0.06]"
  />

  {#if zoomSliderOpen && canViewActive}
    <FloatingZoomSlider
      zoom={activeZoom}
      min={zoomMin}
      max={zoomMax}
      onSetZoom={handleSetZoom}
      onResetZoom={handleResetZoom}
      onClose={() => (zoomSliderOpen = false)}
    />
  {/if}

  {#if pdfFirstTimeTipOpen}
    <div
      transition:floatingPop={{ y: 6 }}
      data-testid="pdf-first-time-tip"
      role="status"
      aria-live="polite"
      class="fixed left-1/2 top-1/2 z-40 flex -translate-x-1/2 -translate-y-1/2 items-center gap-3 rounded-xl border border-zinc-200 bg-white/95 px-5 py-3.5 text-xs text-zinc-800 shadow-xl backdrop-blur-xs dark:border-zinc-700 dark:bg-zinc-900/95 dark:text-zinc-100"
    >
      <span>
        Press <kbd class="rounded border border-zinc-300 bg-zinc-100 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-zinc-900 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100">Ctrl+Shift+A</kbd> to enter PDF annotation &amp; edit mode.
      </span>
      <button
        type="button"
        onclick={dismissPdfFirstTimeTip}
        class="rounded-md bg-zinc-900 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
      >
        Got it
      </button>
    </div>
  {/if}

  {#if shareDialog}
    <div
      transition:modalBackdrop
      role="presentation"
      class="absolute inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-[2px]"
      onclick={(e) => {
        if (e.target === e.currentTarget) shareDialog = null;
      }}
    >
      <div
        transition:modalPop
        role="dialog"
        aria-modal="true"
        aria-label={shareDialog.mode === "confirmGmail"
          ? "Attach File in Gmail"
          : "Paste File into Your Email"}
        tabindex="-1"
        data-testid="share-dialog"
        class="w-full max-w-md overflow-hidden rounded-xl border border-zinc-200 bg-white shadow-2xl dark:border-zinc-800 dark:bg-zinc-900"
      >
        <div class="flex items-center justify-between border-b border-zinc-200 px-5 py-3.5 dark:border-zinc-800">
          <h2 class="text-sm font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
            {shareDialog.mode === "confirmGmail"
              ? "Attach File in Gmail"
              : "Paste File into Your Email"}
          </h2>
          <button
            type="button"
            aria-label="Dismiss Share Dialog"
            onclick={() => (shareDialog = null)}
            class="rounded-md px-2 py-1 text-xs text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
          >
            &#x2715;
          </button>
        </div>

        <div class="space-y-3 px-5 py-4 text-xs leading-relaxed text-zinc-700 dark:text-zinc-300">
          {#if shareDialog.mode === "confirmGmail"}
            <p>
              JazzDocs will copy <strong class="font-semibold text-zinc-900 dark:text-zinc-100">{shareDialog.fileName}</strong> to your clipboard and open Gmail Compose.
            </p>
            <div class="rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-2.5 text-zinc-800 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-200">
              Once Gmail opens, click in the email body and press <kbd class="rounded border border-zinc-300 bg-white px-1.5 py-0.5 font-mono text-[11px] font-semibold dark:border-zinc-700 dark:bg-zinc-900">Ctrl+V</kbd> to attach the file.
            </div>
          {:else}
            <p>
              <strong class="font-semibold text-zinc-900 dark:text-zinc-100">{shareDialog.fileName}</strong> has been copied to your clipboard.
            </p>
            <div class="rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-2.5 text-zinc-800 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-200">
              Click in your email compose window and press <kbd class="rounded border border-zinc-300 bg-white px-1.5 py-0.5 font-mono text-[11px] font-semibold dark:border-zinc-700 dark:bg-zinc-900">Ctrl+V</kbd> to attach the file.
            </div>
          {/if}
        </div>

        <div class="flex items-center justify-between gap-2 border-t border-zinc-200 px-5 py-3 text-xs dark:border-zinc-800">
          <div>
            {#if shareDialog.path}
              <button
                type="button"
                onclick={() => shareDialog?.path && void handleRevealInExplorer(shareDialog.path)}
                class="rounded-md border border-zinc-300 bg-white px-3 py-1.5 font-medium text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-200 dark:hover:bg-zinc-800"
              >
                Show in Folder
              </button>
            {/if}
          </div>
          <div class="flex items-center gap-2">
            {#if shareDialog.mode === "confirmGmail"}
              <button
                type="button"
                onclick={() => (shareDialog = null)}
                class="rounded-md px-3 py-1.5 text-zinc-600 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800"
              >
                Cancel
              </button>
              <button
                type="button"
                onclick={() => void handleConfirmGmailShare()}
                class="rounded-md bg-zinc-900 px-3.5 py-1.5 font-medium text-white hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
              >
                Copy &amp; Open Gmail
              </button>
            {:else}
              <button
                type="button"
                onclick={() => (shareDialog = null)}
                class="rounded-md bg-zinc-900 px-3.5 py-1.5 font-medium text-white hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
              >
                OK
              </button>
            {/if}
          </div>
        </div>
      </div>
    </div>
  {/if}

  {#if helpModalOpen}
    <HelpModal onClose={() => (helpModalOpen = false)} />
  {/if}

  {#if aboutModalOpen}
    <AboutModal
      version={APP_VERSION}
      onOpenExternalUrl={(url) => void handleOpenExternalUrl(url)}
      onClose={() => (aboutModalOpen = false)}
    />
  {/if}

  {#if updateModalOpen}
    <UpdateModal
      currentVersion={APP_VERSION}
      onOpenExternalUrl={(url) => void handleOpenExternalUrl(url)}
      onClose={() => (updateModalOpen = false)}
    />
  {/if}

  {#if unsavedCloseTarget !== null && unsavedCloseTabs.length > 0}
    <UnsavedChangesModal
      tabs={unsavedCloseTabs}
      busy={unsavedCloseBusy}
      onSaveNow={() => void handleUnsavedSaveNow()}
      onSaveCopy={() => void handleUnsavedSaveCopy()}
      onIgnoreChanges={handleUnsavedIgnoreChanges}
      onCancel={handleCancelUnsavedClose}
    />
  {/if}

  {#if templatePickerOpen}
    <TemplatePickerModal
      templates={templateCatalog}
      customDir={templateCustomDir}
      loading={templateLoading}
      creating={templateCreating}
      error={templateError}
      collision={templateCollision}
      onSelectCreate={(tpl, title, date) =>
        void handleSelectCreateTemplate(tpl, title, date)}
      onResolveCollisionCopy={(col) =>
        void executeCreateFromTemplate(
          col.template,
          col.suggestedPath,
          col.title,
          col.date,
          false,
        )}
      onResolveCollisionOverwrite={(col) =>
        void executeCreateFromTemplate(
          col.template,
          col.path,
          col.title,
          col.date,
          true,
        )}
      onClearCollision={() => (templateCollision = null)}
      onOpenCustomFolder={() => void handleOpenCustomTemplatesFolder()}
      onRefresh={() => void loadMarkdownTemplates()}
      onClose={handleCloseTemplatePicker}
    />
  {/if}
</div>
