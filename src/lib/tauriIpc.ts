import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open, save } from "@tauri-apps/plugin-dialog";
import type {
  ContextMenuItem,
  AppPreferences,
  CreateFromTemplateResult,
  ExternalMarkdownChange,
  EmbedPdfResult,
  ExternalPdfChange,
  JazzDocsIpc,
  MarkdownDocument,
  MarkdownPdfReport,
  PrintPdfResult,
  MarkdownTemplateCatalog,
  MarkdownTemplateDraft,
  OpenPdfResponse,
  PdfDocumentInfo,
  PdfEditedVersion,
  PdfOverlayData,
  PdfOverlaySnapshot,
  PdfPageDimension,
  PdfPageSpec,
  PdfSearchMatch,
  PdfTextBlock,
  PdfTextEdit,
  PdfTextSpan,
  RecentDocument,
  RecoverySnapshot,
  RenderedPdfPage,
  SaveMarkdownResult,
  SaveTemplateResult,
  SessionState,
  ShareDocumentRequest,
  ShareDocumentResponse,
  Theme,
} from "./ipc";

interface E2eDialogQueue {
  saveMarkdown?: Array<string | null>;
  savePdf?: Array<string | null>;
}

function takeE2eDialogResponse(
  key: keyof E2eDialogQueue,
): { handled: true; value: string | null } | { handled: false } {
  const queue = (
    globalThis as { __JAZZDOCS_E2E_DIALOG_QUEUE__?: E2eDialogQueue }
  ).__JAZZDOCS_E2E_DIALOG_QUEUE__;
  const entries = queue?.[key];
  if (!entries || entries.length === 0) {
    return { handled: false };
  }
  return { handled: true, value: entries.shift() ?? null };
}

export function createTauriIpc(): JazzDocsIpc {
  return {
    getPreferences() {
      return invoke<AppPreferences>("get_preferences");
    },
    setTheme(theme: Theme) {
      return invoke<AppPreferences>("set_theme", { theme });
    },
    setReopenLastSession(enabled: boolean) {
      return invoke<AppPreferences>("set_reopen_last_session", { enabled });
    },
    setAutoSave(enabled: boolean) {
      return invoke<AppPreferences>("set_auto_save", { enabled });
    },
    beginRecoverySession() {
      return invoke<RecoverySnapshot | null>("begin_recovery_session");
    },
    saveRecoverySnapshot(snapshot: RecoverySnapshot) {
      return invoke<void>("save_recovery_snapshot", { snapshot });
    },
    clearRecoveryCache() {
      return invoke<void>("clear_recovery_cache");
    },
    markCleanShutdown() {
      return invoke<void>("mark_clean_shutdown");
    },
    getSession() {
      return invoke<SessionState>("get_session");
    },
    saveSession(session: SessionState) {
      return invoke<SessionState>("save_session", { session });
    },
    listRecentDocuments() {
      return invoke<RecentDocument[]>("list_recent_documents");
    },
    clearRecentDocuments() {
      return invoke<void>("clear_recent_documents");
    },
    getLastPage(path: string) {
      return invoke<number | null>("get_last_page", { path });
    },
    saveLastPage(path: string, page: number) {
      return invoke<void>("save_last_page", { path, page });
    },
    createMarkdownDocument() {
      return invoke<MarkdownDocument>("create_markdown_document");
    },
    listMarkdownTemplates() {
      return invoke<MarkdownTemplateCatalog>("list_markdown_templates");
    },
    createMarkdownFromTemplate(
      templateId: string,
      targetPath: string,
      title: string | null,
      date: string | null,
      allowOverwrite: boolean,
    ) {
      return invoke<CreateFromTemplateResult>("create_markdown_from_template", {
        templateId,
        targetPath,
        title,
        date,
        allowOverwrite,
      });
    },
    saveMarkdownTemplate(
      templateId: string | null,
      draft: MarkdownTemplateDraft,
      allowReplace: boolean,
    ) {
      return invoke<SaveTemplateResult>("save_markdown_template", {
        templateId,
        draft,
        allowReplace,
      });
    },
    deleteMarkdownTemplate(templateId: string) {
      return invoke<void>("delete_markdown_template", { templateId });
    },
    openCustomTemplatesDir() {
      return invoke<string>("open_custom_templates_dir");
    },
    openMarkdownDocument(path: string) {
      return invoke<MarkdownDocument>("open_markdown_document", { path });
    },
    saveMarkdownDocument(path: string, content: string, expectedContent: string | null) {
      return invoke<SaveMarkdownResult>("save_markdown_document", {
        path,
        content,
        expectedContent,
      });
    },
    unwatchMarkdownDocument(path: string) {
      return invoke<void>("unwatch_markdown_document", { path });
    },
    async onExternalMarkdownChange(handler: (change: ExternalMarkdownChange) => void) {
      const unlisten = await listen<ExternalMarkdownChange>(
        "markdown-external-change",
        (event) => {
          handler(event.payload);
        },
      );
      return unlisten;
    },
    async onExternalPdfChange(handler: (change: ExternalPdfChange) => void) {
      const unlisten = await listen<ExternalPdfChange>(
        "pdf-external-change",
        (event) => {
          handler(event.payload);
        },
      );
      return unlisten;
    },
    openPdfDocument(path: string, password?: string | null) {
      return invoke<OpenPdfResponse>("open_pdf_document", {
        path,
        password: password ?? null,
      });
    },
    async renderPdfPage(
      docId: string,
      pageIndex: number,
      pixelWidth: number,
    ): Promise<RenderedPdfPage> {
      const raw = await invoke<ArrayBuffer | Uint8Array>("render_pdf_page", {
        docId,
        pageIndex,
        pixelWidth,
      });
      const buf: ArrayBuffer =
        raw instanceof Uint8Array
          ? (raw.buffer.slice(
              raw.byteOffset,
              raw.byteOffset + raw.byteLength,
            ) as ArrayBuffer)
          : raw;
      if (buf.byteLength < 12) {
        throw new Error("Invalid binary PDF render payload");
      }
      const header = new DataView(buf, 0, 12);
      const renderedPageIndex = header.getUint32(0, true);
      const width = header.getUint32(4, true);
      const height = header.getUint32(8, true);
      const blob = new Blob([buf.slice(12)], { type: "image/png" });
      const dataUrl = URL.createObjectURL(blob);
      return {
        pageIndex: renderedPageIndex,
        width,
        height,
        dataUrl,
        blob,
      };
    },
    searchPdfDocument(docId: string, query: string, caseSensitive: boolean) {
      return invoke<PdfSearchMatch[]>("search_pdf_document", {
        docId,
        query,
        caseSensitive,
      });
    },
    getPdfPageText(docId: string, pageIndex: number) {
      return invoke<PdfTextSpan[]>("get_pdf_page_text", {
        docId,
        pageIndex,
      });
    },
    inspectPdfPages(path: string) {
      return invoke<PdfPageDimension[]>("inspect_pdf_pages", { path });
    },
    applyPdfPagePlan(docId: string, specs: PdfPageSpec[]) {
      return invoke<PdfPageDimension[]>("apply_pdf_page_plan", {
        docId,
        specs,
      });
    },
    extractPdfPages(docId: string, pageIndices: number[], outputPath: string) {
      return invoke<void>("extract_pdf_pages", {
        docId,
        pageIndices,
        outputPath,
      });
    },
    getPdfPageTextBlocks(docId: string, pageIndex: number) {
      return invoke<PdfTextBlock[]>("get_pdf_page_text_blocks", {
        docId,
        pageIndex,
      });
    },
    applyPdfTextEdits(docId: string, textEdits: PdfTextEdit[]) {
      return invoke<void>("apply_pdf_text_edits", {
        docId,
        textEdits,
      });
    },
    savePdfOverlay(docId: string, data: PdfOverlayData) {
      return invoke<PdfOverlaySnapshot>("save_pdf_overlay", { docId, data });
    },
    embedPdfDocument(docId: string, data: PdfOverlayData) {
      return invoke<EmbedPdfResult>("embed_pdf_document", { docId, data });
    },
    resumePdfEdits(docId: string, editedVersion: PdfEditedVersion) {
      return invoke<boolean>("resume_pdf_edits", { docId, editedVersion });
    },
    keepPdfOverlay(docId: string, data: PdfOverlayData) {
      return invoke<PdfDocumentInfo>("keep_pdf_overlay", { docId, data });
    },
    savePdfCopy(docId: string, outputPath: string, data: PdfOverlayData) {
      return invoke<void>("save_pdf_copy", { docId, outputPath, data });
    },
    clearPdfOverlay(docId: string) {
      return invoke<PdfDocumentInfo>("clear_pdf_overlay", { docId });
    },
    readImageAsDataUrl(path: string) {
      return invoke<string>("read_image_as_data_url", { path });
    },
    closePdfDocument(docId: string) {
      return invoke<void>("close_pdf_document", { docId });
    },
    printPdfDocument(docId: string, data: PdfOverlayData) {
      return invoke<PrintPdfResult>("print_pdf_document", { docId, data });
    },
    exportMarkdownToPdf(
      content: string,
      sourcePath: string | null,
      outputPath: string,
    ) {
      return invoke<MarkdownPdfReport>("export_markdown_to_pdf", {
        content,
        sourcePath,
        outputPath,
      });
    },
    printMarkdownDocument(
      content: string,
      sourcePath: string | null,
      title: string,
    ) {
      return invoke<MarkdownPdfReport>("print_markdown_document", {
        content,
        sourcePath,
        title,
      });
    },
    shareDocument(request: ShareDocumentRequest) {
      return invoke<ShareDocumentResponse>("share_document", { request });
    },
    revealInExplorer(path: string) {
      return invoke<void>("reveal_in_explorer", { path });
    },
    openExternalUrl(url: string) {
      return invoke<void>("open_external_url", { url });
    },
    openDefaultAppsSettings() {
      return invoke<void>("open_default_apps_settings");
    },
    isDefaultApp() {
      return invoke<boolean>("is_default_app");
    },
    async pickOpenDocumentPath() {
      const selected = await open({
        multiple: false,
        directory: false,
        filters: [
          { name: "Documents", extensions: ["pdf", "md", "markdown"] },
          { name: "PDF Document", extensions: ["pdf"] },
          { name: "Markdown Document", extensions: ["md", "markdown"] },
        ],
      });
      return typeof selected === "string" ? selected : null;
    },
    async pickOpenPdfPath() {
      const selected = await open({
        multiple: false,
        directory: false,
        filters: [{ name: "PDF Document", extensions: ["pdf"] }],
      });
      return typeof selected === "string" ? selected : null;
    },
    async pickOpenImagePath() {
      const selected = await open({
        multiple: false,
        directory: false,
        filters: [
          { name: "Images", extensions: ["png", "jpg", "jpeg", "webp"] },
        ],
      });
      return typeof selected === "string" ? selected : null;
    },
    async pickSaveMarkdownPath(defaultFileName: string) {
      const e2e = takeE2eDialogResponse("saveMarkdown");
      if (e2e.handled) return e2e.value;
      const selected = await save({
        defaultPath: defaultFileName,
        filters: [{ name: "Markdown Document", extensions: ["md"] }],
      });
      return typeof selected === "string" ? selected : null;
    },
    async pickSavePdfPath(defaultFileName: string) {
      const e2e = takeE2eDialogResponse("savePdf");
      if (e2e.handled) return e2e.value;
      const selected = await save({
        defaultPath: defaultFileName,
        filters: [{ name: "PDF Document", extensions: ["pdf"] }],
      });
      return typeof selected === "string" ? selected : null;
    },
    async onFileDrop(handler: (paths: string[]) => void) {
      const unlisten = await getCurrentWebview().onDragDropEvent((event) => {
        if (event.payload.type === "drop" && event.payload.paths.length > 0) {
          handler(event.payload.paths);
        }
      });
      return unlisten;
    },
    takeLaunchPaths() {
      return invoke<string[]>("take_launch_paths");
    },
    async onOpenDocuments(handler: (paths: string[]) => void) {
      const unlisten = await getCurrentWindow().listen<string[]>(
        "open-documents",
        (event) => {
          if (Array.isArray(event.payload) && event.payload.length > 0) {
            handler(event.payload);
          }
        },
      );
      return unlisten;
    },
    setContextMenuItem(item: ContextMenuItem | null) {
      return invoke<void>("set_context_menu_item", { item });
    },
    onContextMenuItem(handler: () => void) {
      return getCurrentWindow().listen("context-menu-item", () => handler());
    },
    openNewWindow() {
      return invoke<void>("open_new_window");
    },
    isSecondaryWindow() {
      return new URLSearchParams(window.location.search).get("newWindow") === "1";
    },
    resolveAssetUrl(path: string) {
      return convertFileSrc(path, "localimage");
    },
    async minimizeWindow() {
      await getCurrentWindow().minimize();
    },
    async toggleMaximizeWindow() {
      await getCurrentWindow().toggleMaximize();
    },
    async setFullscreen(fullscreen: boolean) {
      await getCurrentWindow().setFullscreen(fullscreen);
    },
    async onWindowCloseRequested(handler: () => Promise<boolean> | boolean) {
      const unlisten = await getCurrentWindow().onCloseRequested(
        async (event) => {
          const allowClose = await handler();
          if (!allowClose) {
            event.preventDefault();
          }
        },
      );
      return unlisten;
    },
    async closeWindow() {
      await getCurrentWindow().close();
    },
  };
}
