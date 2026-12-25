import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open, save } from "@tauri-apps/plugin-dialog";
import type {
  AppPreferences,
  ExternalMarkdownChange,
  ExternalPdfChange,
  JazzDocsIpc,
  MarkdownDocument,
  OpenPdfResponse,
  PdfAnnotation,
  PdfBookmarkItem,
  PdfDocumentInfo,
  PdfFormFieldInfo,
  PdfImagePlacement,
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
  SessionState,
  ShareDocumentRequest,
  ShareDocumentResponse,
  Theme,
} from "./ipc";

interface E2eDialogQueue {
  openDocument?: Array<string | null>;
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
    createMarkdownDocument() {
      return invoke<MarkdownDocument>("create_markdown_document");
    },
    openMarkdownDocument(path: string) {
      return invoke<MarkdownDocument>("open_markdown_document", { path });
    },
    saveMarkdownDocument(path: string, content: string) {
      return invoke<MarkdownDocument>("save_markdown_document", { path, content });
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
    renderPdfPage(docId: string, pageIndex: number, pixelWidth: number) {
      return invoke<RenderedPdfPage>("render_pdf_page", {
        docId,
        pageIndex,
        pixelWidth,
      });
    },
    searchPdfDocument(docId: string, query: string, caseSensitive: boolean) {
      return invoke<PdfSearchMatch[]>("search_pdf_document", {
        docId,
        query,
        caseSensitive,
      });
    },
    savePdfBookmarks(docId: string, bookmarks: PdfBookmarkItem[]) {
      return invoke<PdfBookmarkItem[]>("save_pdf_bookmarks", {
        docId,
        bookmarks,
      });
    },
    getPdfPageText(docId: string, pageIndex: number) {
      return invoke<PdfTextSpan[]>("get_pdf_page_text", {
        docId,
        pageIndex,
      });
    },
    savePdfAnnotations(docId: string, annotations: PdfAnnotation[]) {
      return invoke<PdfAnnotation[]>("save_pdf_annotations", {
        docId,
        annotations,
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
    savePdfPages(docId: string) {
      return invoke<PdfPageDimension[]>("save_pdf_pages", { docId });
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
    savePdfContentEdits(
      docId: string,
      textEdits: PdfTextEdit[],
      images: PdfImagePlacement[],
      formFields: PdfFormFieldInfo[],
    ) {
      return invoke<PdfFormFieldInfo[]>("save_pdf_content_edits", {
        docId,
        textEdits,
        images,
        formFields,
      });
    },
    savePdfOverlay(docId: string, data: PdfOverlayData) {
      return invoke<PdfOverlaySnapshot>("save_pdf_overlay", { docId, data });
    },
    embedPdfOverlay(docId: string, data: PdfOverlayData) {
      return invoke<PdfDocumentInfo>("embed_pdf_overlay", { docId, data });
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
    printPdfDocument(docId: string) {
      return invoke<void>("print_pdf_document", { docId });
    },
    exportMarkdownToPdf(
      content: string,
      sourcePath: string | null,
      outputPath: string,
    ) {
      return invoke<void>("export_markdown_to_pdf", {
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
      return invoke<void>("print_markdown_document", {
        content,
        sourcePath,
        title,
      });
    },
    shareDocument(request: ShareDocumentRequest) {
      return invoke<ShareDocumentResponse>("share_document", { request });
    },
    async pickOpenDocumentPath() {
      const e2e = takeE2eDialogResponse("openDocument");
      if (e2e.handled) return e2e.value;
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
    openNewWindow() {
      return invoke<void>("open_new_window");
    },
    isSecondaryWindow() {
      return new URLSearchParams(window.location.search).get("newWindow") === "1";
    },
    resolveAssetUrl(path: string) {
      return convertFileSrc(path);
    },
    async minimizeWindow() {
      await getCurrentWindow().minimize();
    },
    async toggleMaximizeWindow() {
      await getCurrentWindow().toggleMaximize();
    },
    async closeWindow() {
      await getCurrentWindow().close();
    },
  };
}
