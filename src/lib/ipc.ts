export type Theme = "light" | "dark";

export interface AppPreferences {
  theme: Theme;
  reopenLastSession: boolean;
  autoSave: boolean;
}

export interface RecoveryMarkdownTab {
  kind: "markdown";
  tabId: string;
  path: string | null;
  title: string;
  content: string;
  diskContent: string;
  hasUnsavedChanges: boolean;
}

export interface RecoveryPdfTab {
  kind: "pdf";
  tabId: string;
  path: string;
  title: string;
  pendingOverlay: PdfOverlayData;
  hasUnsavedChanges: boolean;
  docId?: string | null;
  /** Filled in by the backend when the snapshot is saved. */
  editedVersion?: PdfEditedVersion | null;
}

/** The version of a PDF Document that unsaved edits were made on. Only the backend reads `base`. */
export interface PdfEditedVersion {
  sha256: string;
  base: unknown;
}

export type RecoveryTab = RecoveryMarkdownTab | RecoveryPdfTab;

export interface RecoverySnapshot {
  version: number;
  activeTabId: string | null;
  tabs: RecoveryTab[];
}

export interface SessionState {
  openPaths: string[];
  activePath: string | null;
}

export type DocumentKind = "markdown" | "pdf";

export type ShareChannel = "gmail";

export type ShareBlockedReason =
  | "untitled"
  | "unsavedChanges"
  | "unembeddedPdfOverlay";

export interface ShareDocumentRequest {
  channel: ShareChannel;
  kind: DocumentKind;
  path: string | null;
  hasUnsavedChanges: boolean;
  hasUnembeddedOverlay: boolean;
}

export type ShareDocumentResponse =
  | {
      status: "shared";
      channel: ShareChannel;
      path: string;
      fileName: string;
      hint: string | null;
    }
  | {
      status: "blocked";
      reason: ShareBlockedReason;
      message: string;
    };

export interface RecentDocument {
  path: string;
  title: string;
  kind: DocumentKind;
}

export interface MarkdownDocument {
  path: string | null;
  title: string;
  content: string;
}

export type MarkdownTemplateSource = "builtin" | "custom";

export interface MarkdownTemplateInfo {
  id: string;
  name: string;
  category: string;
  description: string;
  defaultFilename: string;
  source: MarkdownTemplateSource;
  body: string;
}

export interface MarkdownTemplateCatalog {
  templates: MarkdownTemplateInfo[];
  customDir: string;
}

/** What the user fills in to store a template of their own. */
export interface MarkdownTemplateDraft {
  name: string;
  category: string;
  description: string;
  body: string;
}

export type SaveTemplateResult =
  | { status: "saved"; templateId: string }
  | { status: "alreadyExists"; name: string };

export type SaveMarkdownResult =
  | { status: "saved"; document: MarkdownDocument }
  | { status: "conflict"; path: string; content: string };

export type CreateFromTemplateResult =
  | {
      status: "created";
      document: MarkdownDocument;
    }
  | {
      status: "alreadyExists";
      path: string;
      suggestedPath: string;
    };

export interface ExternalMarkdownChange {
  path: string;
  content: string;
}

export interface ExternalPdfChange {
  docId: string;
}

export type EmbedPdfResult =
  | { status: "embedded"; document: PdfDocumentInfo }
  | { status: "conflict" };

export interface PdfOverlayData {
  overlayMode: boolean;
  bookmarks: PdfBookmarkItem[];
  annotations: PdfAnnotation[];
  pageSpecs: PdfPageSpec[] | null;
  textEdits: PdfTextEdit[];
  images: PdfImagePlacement[];
  formFields: PdfFormFieldInfo[];
}

export interface PdfOverlaySnapshot extends PdfOverlayData {
  hashMismatch: boolean;
  sourceSha256: string;
  savedSha256: string;
}

export interface PdfPageDimension {
  pageIndex: number;
  widthPt: number;
  heightPt: number;
  rotationDegrees?: number;
}

export type PdfPageSource =
  | { kind: "original"; pageIndex: number }
  | { kind: "external"; path: string; pageIndex: number }
  | { kind: "blank"; widthPt: number; heightPt: number };

export interface PdfPageSpec {
  source: PdfPageSource;
  rotationDelta: number;
}

export interface PdfBookmarkItem {
  id: string;
  title: string;
  pageIndex: number | null;
  yPt: number | null;
  children: PdfBookmarkItem[];
}

export interface PdfTextSpan {
  text: string;
  rect: PdfNormalizedRect;
  /** How far the text is turned clockwise on the displayed page: 0, 90, 180 or 270 degrees. */
  rotation?: number;
}

export interface PdfTextBlock {
  objectIndex: number;
  pageIndex: number;
  text: string;
  rect: PdfNormalizedRect;
  fontName: string;
  fontSizePt: number;
  isSubsetFont: boolean;
  fallbackFont: string;
  color: string;
}

export interface PdfTextEdit {
  pageIndex: number;
  objectIndex: number;
  text: string;
  /** The text before the edit, to find it again after another program changed the page. */
  originalText?: string;
}

export interface PdfImagePlacement {
  id: string;
  pageIndex: number;
  rect: PdfNormalizedRect;
  /** How far the image is turned clockwise inside `rect` on the displayed page. */
  rotation?: number;
  imageDataUrl: string;
}

export type PdfFormFieldKind = "text" | "checkbox" | "radio" | "select";

export interface PdfFormFieldInfo {
  id: string;
  name: string;
  pageIndex: number;
  kind: PdfFormFieldKind;
  rect: PdfNormalizedRect;
  value: string;
  checked: boolean;
  options: string[];
  exportValue: string;
  multiline: boolean;
  readOnly: boolean;
}

export type PdfAnnotationKind =
  | "highlight"
  | "underline"
  | "strikethrough"
  | "note"
  | "textBox"
  | "ink";

export interface PdfNormalizedPoint {
  x: number;
  y: number;
}

export interface PdfAnnotation {
  id: string;
  kind: PdfAnnotationKind;
  pageIndex: number;
  rects: PdfNormalizedRect[];
  color: string;
  quotedText: string;
  note: string;
  inkStrokes?: PdfNormalizedPoint[][];
  strokeWidth?: number;
  opacity?: number;
  fontSize?: number;
  /** How far marked text is turned clockwise on the displayed page: 0, 90, 180 or 270 degrees. */
  textRotation?: number;
}

export interface PdfDocumentInfo {
  docId: string;
  path: string;
  title: string;
  pageCount: number;
  pages: PdfPageDimension[];
  bookmarks: PdfBookmarkItem[];
  annotations: PdfAnnotation[];
  formFields?: PdfFormFieldInfo[];
  overlay?: PdfOverlaySnapshot | null;
  /** There is a PDF Overlay, but it cannot be read, so its edits are missing here. */
  overlayDamaged?: boolean;
}

export type OpenPdfResponse =
  | {
      status: "opened";
      document: PdfDocumentInfo;
    }
  | {
      status: "passwordRequired";
      path: string;
      title: string;
      incorrectPassword: boolean;
    };

export interface RenderedPdfPage {
  pageIndex: number;
  width: number;
  height: number;
  dataUrl: string;
  /** The picture itself, to decode it without holding up the app. */
  blob?: Blob;
}

export interface PdfNormalizedRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface PdfSearchMatch {
  matchIndex: number;
  pageIndex: number;
  text: string;
  rects: PdfNormalizedRect[];
}

/** `conflict` means that the PDF Document on disk is not the one on screen. Nothing was printed. */
export type PrintPdfResult =
  | { status: "printed"; unsupportedCharacters: string[] }
  | { status: "cancelled" }
  | { status: "conflict" };

export interface MarkdownPdfReport {
  /** The characters that could not be shown and were replaced with a question mark. */
  unsupportedCharacters: string[];
}

/** The app's own entry in the right-click menu. */
export interface ContextMenuItem {
  label: string;
  checked: boolean;
}

export interface JazzDocsIpc {
  getPreferences(): Promise<AppPreferences>;
  setTheme(theme: Theme): Promise<AppPreferences>;
  setReopenLastSession(enabled: boolean): Promise<AppPreferences>;
  setAutoSave(enabled: boolean): Promise<AppPreferences>;
  beginRecoverySession(): Promise<RecoverySnapshot | null>;
  saveRecoverySnapshot(snapshot: RecoverySnapshot): Promise<void>;
  clearRecoveryCache(): Promise<void>;
  markCleanShutdown(): Promise<void>;
  getSession(): Promise<SessionState>;
  saveSession(session: SessionState): Promise<SessionState>;
  listRecentDocuments(): Promise<RecentDocument[]>;
  clearRecentDocuments(): Promise<void>;
  /** The page of a PDF Document that the user was on last, from 1, or null if it is not known. */
  getLastPage(path: string): Promise<number | null>;
  saveLastPage(path: string, page: number): Promise<void>;
  createMarkdownDocument(): Promise<MarkdownDocument>;
  listMarkdownTemplates(): Promise<MarkdownTemplateCatalog>;
  createMarkdownFromTemplate(
    templateId: string,
    targetPath: string,
    title: string | null,
    date: string | null,
    allowOverwrite: boolean,
  ): Promise<CreateFromTemplateResult>;
  /**
   * Stores a template of the user's own. `templateId` names the one that is edited, and is null
   * for a new one. Another with the same name is only replaced with `allowReplace`.
   */
  saveMarkdownTemplate(
    templateId: string | null,
    draft: MarkdownTemplateDraft,
    allowReplace: boolean,
  ): Promise<SaveTemplateResult>;
  /** Moves a template of the user's own to the Recycle Bin, or to the trash on Linux. */
  deleteMarkdownTemplate(templateId: string): Promise<void>;
  openCustomTemplatesDir(): Promise<string>;
  openMarkdownDocument(path: string): Promise<MarkdownDocument>;
  /**
   * `expectedContent` is the version on disk that the changes are based on. If the Document
   * holds something else, nothing is saved. Null replaces whatever is there, which is only
   * right for a path the author has just picked.
   */
  saveMarkdownDocument(
    path: string,
    content: string,
    expectedContent: string | null,
  ): Promise<SaveMarkdownResult>;
  unwatchMarkdownDocument(path: string): Promise<void>;
  onExternalMarkdownChange(
    handler: (change: ExternalMarkdownChange) => void,
  ): Promise<() => void>;
  onExternalPdfChange(
    handler: (change: ExternalPdfChange) => void,
  ): Promise<() => void>;
  openPdfDocument(
    path: string,
    password?: string | null,
  ): Promise<OpenPdfResponse>;
  renderPdfPage(
    docId: string,
    pageIndex: number,
    pixelWidth: number,
  ): Promise<RenderedPdfPage>;
  searchPdfDocument(
    docId: string,
    query: string,
    caseSensitive: boolean,
  ): Promise<PdfSearchMatch[]>;
  getPdfPageText(docId: string, pageIndex: number): Promise<PdfTextSpan[]>;
  inspectPdfPages(path: string): Promise<PdfPageDimension[]>;
  applyPdfPagePlan(
    docId: string,
    specs: PdfPageSpec[],
  ): Promise<PdfPageDimension[]>;
  extractPdfPages(
    docId: string,
    pageIndices: number[],
    outputPath: string,
  ): Promise<void>;
  getPdfPageTextBlocks(
    docId: string,
    pageIndex: number,
  ): Promise<PdfTextBlock[]>;
  applyPdfTextEdits(docId: string, textEdits: PdfTextEdit[]): Promise<void>;
  savePdfOverlay(
    docId: string,
    data: PdfOverlayData,
  ): Promise<PdfOverlaySnapshot>;
  embedPdfDocument(
    docId: string,
    data: PdfOverlayData,
  ): Promise<EmbedPdfResult>;
  /** Resolves to whether the PDF Document has changed since the recovered edits were made. */
  resumePdfEdits(
    docId: string,
    editedVersion: PdfEditedVersion,
  ): Promise<boolean>;
  keepPdfOverlay(
    docId: string,
    data: PdfOverlayData,
  ): Promise<PdfDocumentInfo>;
  savePdfCopy(
    docId: string,
    outputPath: string,
    data: PdfOverlayData,
  ): Promise<void>;
  clearPdfOverlay(docId: string): Promise<PdfDocumentInfo>;
  readImageAsDataUrl(path: string): Promise<string>;
  closePdfDocument(docId: string): Promise<void>;
  /** Prints the edits in `data`, saved or not. The PDF Document itself does not change. */
  printPdfDocument(docId: string, data: PdfOverlayData): Promise<PrintPdfResult>;
  exportMarkdownToPdf(
    content: string,
    sourcePath: string | null,
    outputPath: string,
  ): Promise<MarkdownPdfReport>;
  printMarkdownDocument(
    content: string,
    sourcePath: string | null,
    title: string,
  ): Promise<MarkdownPdfReport>;
  shareDocument(request: ShareDocumentRequest): Promise<ShareDocumentResponse>;
  revealInExplorer(path: string): Promise<void>;
  openExternalUrl(url: string): Promise<void>;
  /** Opens Default apps in Windows Settings, at JazzDocs if it was installed as a package. On Linux, JazzDocs becomes the default app at once. */
  openDefaultAppsSettings(): Promise<void>;
  /** Whether the system opens both .pdf and .md Documents with JazzDocs. */
  isDefaultApp(): Promise<boolean>;
  pickOpenDocumentPath(): Promise<string | null>;
  pickOpenPdfPath(): Promise<string | null>;
  pickOpenImagePath(): Promise<string | null>;
  pickSaveMarkdownPath(defaultFileName: string): Promise<string | null>;
  pickSavePdfPath(defaultFileName: string): Promise<string | null>;
  onFileDrop(handler: (paths: string[]) => void): Promise<() => void>;
  takeLaunchPaths(): Promise<string[]>;
  onOpenDocuments(handler: (paths: string[]) => void): Promise<() => void>;
  /** Shows the entry in the right-click menu of this window. Null removes it. */
  setContextMenuItem(item: ContextMenuItem | null): Promise<void>;
  onContextMenuItem(handler: () => void): Promise<() => void>;
  openNewWindow(): Promise<void>;
  isSecondaryWindow(): boolean;
  resolveAssetUrl(path: string): string;
  minimizeWindow(): Promise<void>;
  toggleMaximizeWindow(): Promise<void>;
  setFullscreen(fullscreen: boolean): Promise<void>;
  onWindowCloseRequested(
    handler: () => Promise<boolean> | boolean,
  ): Promise<() => void>;
  closeWindow(): Promise<void>;
}
