<script lang="ts">
  import { onMount, untrack } from "svelte";
  import AboutModal from "./components/AboutModal.svelte";
  import DefaultAppBanner from "./components/DefaultAppBanner.svelte";
  import FloatingZoomSlider from "./components/FloatingZoomSlider.svelte";
  import EditModeGuideModal from "./components/EditModeGuideModal.svelte";
  import HelpModal from "./components/HelpModal.svelte";
  import MarkdownEditor, {
    MARKDOWN_MAX_ZOOM,
    MARKDOWN_MIN_ZOOM,
    type FindBarMode,
  } from "./components/MarkdownEditor.svelte";
  import PdfViewer from "./components/PdfViewer.svelte";
  import ReadingModeBanner from "./components/ReadingModeBanner.svelte";
  import StartView from "./components/StartView.svelte";
  import TemplatePickerModal, {
    type TemplateCollisionState,
  } from "./components/TemplatePickerModal.svelte";
  import Titlebar, { type MenuId, type TitlebarTab } from "./components/Titlebar.svelte";
  import CloseAppModal from "./components/CloseAppModal.svelte";
  import UnsavedChangesModal from "./components/UnsavedChangesModal.svelte";
  import jazzIcon from "./assets/jazz.png";
  import { type AppHost, formatError } from "./lib/appHost";
  import { AppStartup } from "./lib/appStartup.svelte";
  import { DefaultAppPrompt } from "./lib/defaultAppPrompt.svelte";
  import { DocumentClosing } from "./lib/documentClosing.svelte";
  import { DocumentOpening } from "./lib/documentOpening.svelte";
  import { DocumentRecovery } from "./lib/documentRecovery.svelte";
  import { DocumentSaving } from "./lib/documentSaving.svelte";
  import { EditModeGuide } from "./lib/editModeGuide.svelte";
  import { LastPages } from "./lib/lastPages.svelte";
  import { acceptDiskVersion, keepOwnVersion } from "./lib/markdownTabState";
  import { unsupportedCharactersMessage } from "./lib/markdownPdfReport";
  import { buildDefaultTemplateSavePath } from "./lib/markdownTemplates";
  import { floatingPop, modalBackdrop, modalPop } from "./lib/motion";
  import {
    isTabDirty,
    type OpenDocumentTab,
    OpenDocuments,
    tabPath,
    tabTitle,
  } from "./lib/openDocuments.svelte";
  import { withOrderedWrites } from "./lib/orderedWrites";
  import { PDF_MAX_ZOOM, PDF_MIN_ZOOM } from "./lib/pdfViewport";
  import { Preferences } from "./lib/preferences.svelte";
  import type {
    JazzDocsIpc,
    MarkdownTemplateInfo,
    ShareBlockedReason,
    ShareChannel,
  } from "./lib/ipc";
  import { ReadingMode } from "./lib/readingMode.svelte";
  import { RecentDocuments } from "./lib/recentDocuments.svelte";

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

  const APP_VERSION = "1.0.0";
  const PDF_TIP_STORAGE_KEY = "jazzdocs.seenPdfAnnotateTip";

  let openMenu = $state<MenuId>(null);
  let helpModalOpen = $state(false);
  const editModeGuide = new EditModeGuide();
  let aboutModalOpen = $state(false);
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
  let closeAppModalOpen = $state(false);
  let fullscreenTopHover = $state(false);
  let pdfFirstTimeTipOpen = $state(false);
  let pdfFirstTimeTipTimer: ReturnType<typeof setTimeout> | null = null;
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
  /** The editor of each open Markdown Document, by tab id. */
  const markdownEditors = $state<Record<string, MarkdownEditor | null>>({});
  let pdfViewerRef = $state<PdfViewer | null>(null);

  const host: AppHost = {
    ipc,
    showError: (message) => {
      errorMessage = message;
    },
    closeMenu: () => {
      openMenu = null;
    },
    commitPendingEdits: async () => {
      await pdfViewerRef?.commitPendingEdits();
    },
  };
  const defaultAppPrompt = new DefaultAppPrompt(host);
  const recent = new RecentDocuments(ipc);
  const preferences = new Preferences(host);
  const documents = new OpenDocuments(host);
  const lastPages = new LastPages(host, documents);
  const isRunning = () => startup.isReady && !closing.isClosing;
  const saving = new DocumentSaving(host, {
    documents,
    preferences,
    recent,
    isRunning,
  });
  const closing: DocumentClosing = new DocumentClosing(host, {
    documents,
    preferences,
    recent,
    saving,
    lastPages,
  });
  const recovery = new DocumentRecovery(host, { documents, saving, isRunning });
  const reading = new ReadingMode(host, {
    documents,
    fullscreen: { isOn: () => isFullscreen, set: setFullscreenState },
    needsAttention: () =>
      closing.isAsking ||
      errorMessage !== null ||
      (documents.activePdf?.session.changedOnDisk ?? false),
  });
  const opening = new DocumentOpening(host, {
    documents,
    recent,
    onPdfOpened: (tabId) => reading.offer(tabId),
  });
  const startup: AppStartup = new AppStartup(host, {
    documents,
    preferences,
    recent,
    opening,
    recovery,
    closing,
  });
  documents.onClosed((id) => {
    delete pdfEditChoiceByTab[id];
    delete markdownEditors[id];
    if (documents.all.length === 0) {
      errorMessage = null;
      findBarMode = "closed";
    }
  });

  const activeTab = $derived(documents.active);
  const activeMarkdownTab = $derived(documents.activeMarkdown);
  const activePdfTab = $derived(documents.activePdf);
  const activePdfSession = $derived(activePdfTab?.session ?? null);

  const canViewActive = $derived(
    activeMarkdownTab !== null ||
      (activePdfSession !== null && !activePdfSession.locked),
  );

  const activeMarkdownEditor = $derived(
    activeMarkdownTab ? (markdownEditors[activeMarkdownTab.id] ?? null) : null,
  );

  const activeViewport = $derived<DocumentViewportHandle | null>(
    activeMarkdownTab
      ? activeMarkdownEditor
      : activePdfSession && !activePdfSession.locked
        ? pdfViewerRef
        : null,
  );

  const isMarkdownActive = $derived(activeMarkdownTab !== null);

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

  const titlebarTabs = $derived<TitlebarTab[]>(
    documents.all.map((t) => ({
      id: t.id,
      title: tabTitle(t),
      kind: t.kind,
      isDirty: isTabDirty(t),
    })),
  );

  function defaultPdfFileName(title: string): string {
    const stripped = title.replace(/\.(md|markdown)$/i, "");
    return `${stripped || "Document"}.pdf`;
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
    documents.activate(documents.addMarkdown(doc));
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
      documents.showCreated(result.document);
      await recent.refresh();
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
      activeTab ? tabPath(activeTab) : null,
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

  async function handleOpenDocument() {
    openMenu = null;
    const selected = await ipc.pickOpenDocumentPath();
    if (selected) {
      await opening.open(selected);
    }
  }

  async function handleSaveToPdfOverlay() {
    openMenu = null;
    await (await saving.committedPdf())?.saveToOverlay();
  }

  async function handleTogglePdfOverlayMode() {
    openMenu = null;
    await (await saving.committedPdf())?.toggleOverlayMode();
  }

  async function handleEmbedPdfOverlay() {
    openMenu = null;
    await (await saving.committedPdf())?.embed();
  }

  async function handleSavePdfCopy() {
    openMenu = null;
    await (await saving.committedPdf())?.saveCopy();
  }

  async function handleSaveAndEditPdfCopy() {
    const tab = activePdfCopyPrompt;
    if (!tab || tab.session.locked || !tab.session.docId) return;
    await pdfViewerRef?.commitPendingEdits();
    const copyPath = await tab.session.saveCopy();
    if (!copyPath) return;
    const originalTabId = tab.id;
    await opening.open(copyPath);
    const openedCopyTab = documents.findByPath(copyPath);
    if (openedCopyTab) {
      pdfEditChoiceByTab[openedCopyTab.id] = "copy";
    }
    if (openedCopyTab && openedCopyTab.id !== originalTabId) {
      documents.close(originalTabId);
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
    await (await saving.committedPdf())?.keepOverlay();
  }

  async function handleClearPdfOverlay() {
    if (!activePdfSession || activePdfSession.locked || !activePdfSession.docId) return;
    await activePdfSession.clearOverlay();
  }

  async function handleSave() {
    openMenu = null;
    if (activeTab) await saving.save(activeTab);
  }

  async function handleSaveAs() {
    openMenu = null;
    if (activeMarkdownTab) await saving.saveAs(activeMarkdownTab);
  }

  async function handleSaveAsPdf() {
    openMenu = null;
    if (!activeMarkdownTab) return;
    // Another Document may be shown by the time the user has picked a path.
    const { content, path, title } = activeMarkdownTab;
    const targetPath = await ipc.pickSavePdfPath(defaultPdfFileName(title));
    if (!targetPath) return;
    try {
      errorMessage = null;
      const report = await ipc.exportMarkdownToPdf(content, path, targetPath);
      errorMessage = unsupportedCharactersMessage(report, "shown in the PDF") ?? errorMessage;
    } catch (err) {
      errorMessage = formatError(err);
    }
  }

  async function handlePrint() {
    openMenu = null;
    if (activeMarkdownTab) {
      try {
        errorMessage = null;
        const report = await ipc.printMarkdownDocument(
          activeMarkdownTab.content,
          activeMarkdownTab.path,
          activeMarkdownTab.title,
        );
        errorMessage = unsupportedCharactersMessage(report, "printed") ?? errorMessage;
      } catch (err) {
        errorMessage = formatError(err);
      }
      return;
    }
    await (await saving.committedPdf())?.print();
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
      if (!documents.find(tab.id)) return;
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
    const tab = documents.find(dialog.tabId);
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
      if (!documents.find(tab.id)) return;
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

  function handleSelectTab(id: string) {
    openMenu = null;
    documents.activate(id);
    if (findBarMode === "replace") {
      const next = documents.find(id);
      if (next?.kind === "pdf") {
        findBarMode = "find";
      }
    }
    documents.persistSession();
  }

  function handleCloseTab(id: string) {
    void closing.request({ kind: "tab", tabId: id });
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

  function handleCloseDocument() {
    if (documents.activeId) {
      handleCloseTab(documents.activeId);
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
    if (activePdfSession.annotationStripOpen) {
      pdfViewerRef?.leaveEditMode();
      editModeGuide.close();
    } else {
      activePdfSession.annotationStripOpen = true;
      dismissPdfFirstTimeTip();
      // The guide shows tools that Reading Mode does not have.
      if (!reading.isOn) editModeGuide.showWithEditMode();
    }
  }

  function handleToggleReadingMode() {
    if (!reading.isOn && reading.canStart) {
      void pdfViewerRef?.commitPendingEdits();
      pdfViewerRef?.leaveEditMode();
    }
    reading.toggle();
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

  function setActiveZoom(percent: number) {
    activeZoom = percent;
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
    // One question at a time.
    if (reading.isAsking || reading.isOn) return;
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
    await (await saving.committedPdf())?.applyHistoryStep(direction);
  }

  function handleUndo() {
    openMenu = null;
    if (activeMarkdownTab) {
      activeMarkdownEditor?.undo();
      return;
    }
    void applyPdfHistoryStep("undo");
  }

  function handleRedo() {
    openMenu = null;
    if (activeMarkdownTab) {
      activeMarkdownEditor?.redo();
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
    if (event.defaultPrevented || closing.isClosing) return;
    if (event.key === "F1") {
      event.preventDefault();
      openMenu = null;
      helpModalOpen = !helpModalOpen;
      return;
    }
    // Reloading would throw away everything that is open.
    if (event.key === "F5") {
      event.preventDefault();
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
      if (closeAppModalOpen) {
        closeAppModalOpen = false;
        return;
      }
      if (closing.isAsking) {
        closing.cancel();
        return;
      }
      if (shareDialog) {
        shareDialog = null;
        return;
      }
      if (editModeGuide.isOpen) {
        editModeGuide.close();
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
    if (key === "r") {
      event.preventDefault();
      if (event.shiftKey) handleToggleReadingMode();
    } else if (key === "s" && canSaveActive) {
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
    } else if (key === "w" && documents.activeId) {
      event.preventDefault();
      handleCloseTab(documents.activeId);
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

  // The right-click menu offers the same switch as the titlebar. Label and state are separate, so
  // that typing in a Document does not set the entry again.
  const contextMenuLabel = $derived(
    isMarkdownActive ? "Split View" : canEditPdf ? "Edit Mode" : null,
  );
  const contextMenuChecked = $derived(
    isMarkdownActive ? splitPaneOpen : (activePdfSession?.annotationStripOpen ?? false),
  );
  $effect(() => {
    const item = contextMenuLabel && { label: contextMenuLabel, checked: contextMenuChecked };
    ipc.setContextMenuItem(item || null).catch(() => {
      // The titlebar and the View menu have the switch, too.
    });
  });

  $effect(() => {
    if (startup.isReady) void defaultAppPrompt.offer();
  });

  function handleContextMenuItem() {
    if (isMarkdownActive) handleToggleSplitPane();
    else handleToggleAnnotationStrip();
  }

  onMount(() => {
    const stop = startup.start();
    const contextMenuListener = ipc.onContextMenuItem(handleContextMenuItem);
    return () => {
      stop();
      void contextMenuListener.then((unlisten) => unlisten());
      if (pdfFirstTimeTipTimer !== null) {
        clearTimeout(pdfFirstTimeTipTimer);
        pdfFirstTimeTipTimer = null;
      }
    };
  });
</script>

<svelte:window onkeydown={handleKeydown} />

{#if closing.isClosing}
  <div
    role="status"
    class="fixed bottom-4 left-1/2 z-50 -translate-x-1/2 rounded-md bg-zinc-900 px-3 py-1.5 text-xs text-white dark:bg-zinc-100 dark:text-zinc-900"
  >
    Finishing saves before closing…
  </div>
{/if}

<div
  inert={closing.isClosing}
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
  {#if isFullscreen && !reading.isOn}
    <div
      data-testid="fullscreen-top-hover-zone"
      role="presentation"
      onmouseenter={() => (fullscreenTopHover = true)}
      class="fixed inset-x-0 top-0 z-40 h-3"
    ></div>
  {/if}

  {#if !reading.isOn && (!isFullscreen || fullscreenTopHover || openMenu !== null)}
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
        theme={preferences.theme}
        reopenLastSession={preferences.reopenLastSession}
        autoSave={preferences.autoSave}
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
        activeTabId={documents.activeId}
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
        onOpenEditModeGuide={() => {
          openMenu = null;
          editModeGuide.show();
        }}
        onSetDefaultApp={() => void defaultAppPrompt.openSettings()}
        onOpenAbout={() => {
          openMenu = null;
          aboutModalOpen = true;
        }}
        onCloseDocument={handleCloseDocument}
        onCloseApp={() => {
          openMenu = null;
          closeAppModalOpen = true;
        }}
        onToggleAutoSave={() => void preferences.toggleAutoSave()}
        onToggleReopenLastSession={() => void preferences.toggleReopenLastSession()}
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
        canUseReadingMode={reading.canStart}
        asksForReadingMode={reading.asks}
        onStartReadingMode={handleToggleReadingMode}
        onToggleAsksForReadingMode={reading.toggleAsks}
        onSelectTab={handleSelectTab}
        onCloseTab={handleCloseTab}
        onToggleTheme={() => void preferences.toggleTheme()}
        onMinimize={() => void ipc.minimizeWindow()}
        onToggleMaximize={() => void ipc.toggleMaximizeWindow()}
        onCloseWindow={() => void closing.request({ kind: "window" })}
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

  {#if recovery.recoveredTabs.length > 0}
    <div
      data-testid="recovery-banner"
      role="status"
      class="flex items-center justify-between gap-4 border-b border-emerald-200 bg-emerald-50/80 px-4 py-1.5 text-xs text-emerald-900 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-200"
    >
      <span>
        {#if recovery.shownTab}
          Recovered unsaved changes for {tabTitle(recovery.shownTab)} after an unexpected exit.
        {:else}
          Recovered unsaved changes in {recovery.recoveredTabs.length} {recovery.recoveredTabs.length === 1 ? "Document" : "Documents"} after an unexpected exit.
        {/if}
      </span>
      <div class="flex shrink-0 items-center gap-2">
        <button
          type="button"
          onclick={() => void recovery.save()}
          class="rounded bg-emerald-900 px-2.5 py-1 font-medium text-white hover:bg-emerald-800 dark:bg-emerald-200 dark:text-emerald-950 dark:hover:bg-emerald-100"
        >
          Save
        </button>
        <button
          type="button"
          onclick={() => void recovery.discard()}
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

  {#if activePdfSession && !activePdfSession.locked && activePdfSession.overlayDamaged}
    <div
      role="alert"
      data-testid="overlay-damaged-banner"
      class="flex items-center justify-between gap-4 border-b border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/50 dark:text-amber-200"
    >
      <span>
        The PDF Overlay of {activePdfSession.title} is damaged, so the edits in it can't be shown. The PDF Document itself is fine.
      </span>
      <button
        type="button"
        onclick={() => activePdfSession && (activePdfSession.overlayDamaged = false)}
        class="shrink-0 font-medium underline"
      >
        Dismiss
      </button>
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

  {#if reading.isAsking}
    <ReadingModeBanner
      onRead={handleToggleReadingMode}
      onDismiss={reading.decline}
      onDontAskAgain={reading.dontAskAgain}
    />
  {:else if defaultAppPrompt.isShown && !isFullscreen}
    <DefaultAppBanner
      onSetDefault={() => void defaultAppPrompt.openSettings()}
      onDismiss={defaultAppPrompt.dismiss}
      onDontShowAgain={defaultAppPrompt.dontShowAgain}
    />
  {/if}

  <main class="relative flex flex-1 flex-col overflow-hidden">
    <!-- Each Markdown Document keeps its editor, and with it its undo steps, until it closes. -->
    {#each documents.all as tab (tab.id)}
      {#if tab.kind === "markdown"}
        {const isShown = $derived(tab.id === documents.activeId)}
        <div class="contents" hidden={!isShown} inert={!isShown}>
          <MarkdownEditor
            bind:this={markdownEditors[tab.id]}
            documentPath={tab.path}
            bind:content={tab.content}
            theme={preferences.theme}
            {splitPaneOpen}
            findBarMode={isShown ? findBarMode : "closed"}
            resolveAssetUrl={(path) => ipc.resolveAssetUrl(path)}
            onCloseFindBar={() => (findBarMode = "closed")}
            onZoomChange={isShown ? setActiveZoom : undefined}
          />
        </div>
      {/if}
    {/each}

    {#if activePdfTab}
      <PdfViewer
        bind:this={pdfViewerRef}
        {ipc}
        session={activePdfTab.session}
        findBarOpen={findBarMode !== "closed"}
        {bookmarksDrawerOpen}
        isReading={reading.isOn}
        onToggleEditMode={handleToggleAnnotationStrip}
        onLeaveReading={reading.leave}
        readingWindow={{
          isFullscreen,
          toggleFullscreen: reading.toggleFullscreen,
          minimize: () => void ipc.minimizeWindow(),
          toggleMaximize: () => void ipc.toggleMaximizeWindow(),
          close: () => void closing.request({ kind: "window" }),
        }}
        onUnlock={(password) => opening.unlock(activePdfTab, password)}
        onCancelUnlock={() => handleCloseTab(activePdfTab.id)}
        onCloseFindBar={() => (findBarMode = "closed")}
        onCloseBookmarksDrawer={() => (bookmarksDrawerOpen = false)}
        onError={(msg) => {
          errorMessage = msg;
        }}
        onZoomChange={setActiveZoom}
      />
    {:else if !activeMarkdownTab}
      <StartView
        recentDocuments={recent.list}
        openingPath={opening.current?.path ?? null}
        onNewMarkdown={() => void handleNewMarkdown()}
        onNewFromTemplate={() => void handleOpenTemplatePicker()}
        onOpenDocument={() => void handleOpenDocument()}
        onOpenRecent={(path) => void opening.open(path)}
      />
    {/if}

    {#if opening.current}
      <div
        data-testid="document-loading-screen"
        role="status"
        aria-live="polite"
        aria-label={`Opening ${opening.current.title}`}
        class={`absolute inset-0 z-30 flex flex-col items-center justify-center bg-white/92 backdrop-blur-md transition-opacity dark:bg-zinc-950/92 ${
          opening.current.progress >= 100 ? "pointer-events-none" : ""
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
            title={opening.current.title}
            class="mt-1 max-w-full truncate text-sm font-semibold text-zinc-900 dark:text-zinc-100"
          >
            {opening.current.title}
          </p>
          <div
            role="progressbar"
            aria-label="Opening Document progress"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(opening.current.progress)}
            class="mt-4 h-1.5 w-full overflow-hidden rounded-full bg-zinc-200/90 dark:bg-zinc-800"
          >
            <div
              style={`width: ${Math.round(opening.current.progress)}%;`}
              class="h-full rounded-full bg-zinc-900 transition-[width] duration-150 ease-out dark:bg-zinc-100"
            ></div>
          </div>
          <span
            data-testid="document-loading-percent"
            class="mt-2 text-xs font-medium tabular-nums text-zinc-500 dark:text-zinc-400"
          >
            {Math.round(opening.current.progress)}%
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

  {#if zoomSliderOpen && canViewActive && !reading.isOn}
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
        Press <kbd class="rounded border border-zinc-300 bg-zinc-100 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-zinc-900 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100">Ctrl+Shift+A</kbd> to turn on Edit Mode.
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

  {#if editModeGuide.isOpen}
    <EditModeGuideModal
      hidden={editModeGuide.isHidden}
      onSetHidden={editModeGuide.setHidden}
      onClose={editModeGuide.close}
    />
  {/if}

  {#if aboutModalOpen}
    <AboutModal
      version={APP_VERSION}
      onOpenExternalUrl={(url) => void handleOpenExternalUrl(url)}
      onClose={() => (aboutModalOpen = false)}
    />
  {/if}

  {#if closing.unsavedTabs.length > 0}
    <UnsavedChangesModal
      tabs={closing.unsavedTabs}
      busy={closing.isBusy}
      onSaveNow={() => void closing.saveNow()}
      onSaveCopy={() => void closing.saveCopy()}
      onIgnoreChanges={closing.ignoreChanges}
      onCancel={closing.cancel}
    />
  {/if}

  {#if closeAppModalOpen}
    <CloseAppModal
      onYes={() => {
        closeAppModalOpen = false;
        void closing.request({ kind: "window" });
      }}
      onNo={() => (closeAppModalOpen = false)}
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
