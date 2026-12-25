import type {
  AppPreferences,
  DocumentKind,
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
} from "../lib/ipc";
import { cloneAnnotations } from "../lib/pdfAnnotations";
import { cloneBookmarkTree } from "../lib/pdfBookmarks";
import {
  cloneFormFields,
  cloneImagePlacements,
  cloneTextEdits,
} from "../lib/pdfContentEdits";
import { clonePageSpecs } from "../lib/pdfPages";

export interface FakePdfPage {
  widthPt?: number;
  heightPt?: number;
  rotationDegrees?: number;
  text: string;
  textSpans?: PdfTextSpan[];
  textBlocks?: PdfTextBlock[];
}

export interface FakePdfContentEditsSaveCall {
  docId: string;
  path: string;
  textEdits: PdfTextEdit[];
  images: PdfImagePlacement[];
  formFields: PdfFormFieldInfo[];
}

export interface FakePdfPagesSaveCall {
  docId: string;
  path: string;
  pages: FakePdfPage[];
}

export interface FakePdfExtractCall {
  docId: string;
  pageIndices: number[];
  outputPath: string;
  pages: FakePdfPage[];
}

export interface FakePdfFixture {
  password?: string;
  pages: FakePdfPage[];
  bookmarks?: PdfBookmarkItem[];
  annotations?: PdfAnnotation[];
  formFields?: PdfFormFieldInfo[];
  sourceSha256?: string;
}

export interface FakePdfOverlaySaveCall {
  docId: string;
  path: string;
  data: PdfOverlayData;
}

export interface FakePdfOverlayEmbedCall {
  docId: string;
  path: string;
  data: PdfOverlayData;
}

export interface FakePdfCopySaveCall {
  docId: string;
  sourcePath: string;
  outputPath: string;
  data: PdfOverlayData;
}

export interface FakePdfBookmarksSaveCall {
  docId: string;
  path: string;
  bookmarks: PdfBookmarkItem[];
}

export interface FakePdfAnnotationsSaveCall {
  docId: string;
  path: string;
  annotations: PdfAnnotation[];
}

export interface FakeIpcOptions {
  initialTheme?: Theme;
  initialReopenLastSession?: boolean;
  initialAutoSave?: boolean;
  initialRecoverySnapshot?: RecoverySnapshot | null;
  initialUncleanExit?: boolean;
  initialSession?: SessionState;
  initialRecent?: RecentDocument[];
  initialLaunchPaths?: string[];
  files?: Record<string, string>;
  pdfs?: Record<string, FakePdfFixture>;
  images?: Record<string, string>;
  nextOpenPath?: string | null;
  nextOpenPdfPath?: string | null;
  nextOpenImagePath?: string | null;
  nextSavePath?: string | null;
  nextSavePdfPath?: string | null;
  isSecondaryWindow?: boolean;
}

export interface FakeMarkdownPdfExportCall {
  content: string;
  sourcePath: string | null;
  outputPath: string;
}

export interface FakeMarkdownPrintCall {
  content: string;
  sourcePath: string | null;
  title: string;
}

export interface FakeShareCall {
  request: ShareDocumentRequest;
  response: ShareDocumentResponse;
}

export interface FakePdfRenderCall {
  docId: string;
  pageIndex: number;
  pixelWidth: number;
}

export interface FakeIpcController {
  ipc: JazzDocsIpc;
  savedFiles: Record<string, string>;
  themeChanges: Theme[];
  reopenLastSessionChanges: boolean[];
  autoSaveChanges: boolean[];
  recoverySnapshots: RecoverySnapshot[];
  recoveryClears: number;
  cleanShutdowns: number;
  sessionSaves: SessionState[];
  unwatchedPaths: string[];
  renderedPdfPages: FakePdfRenderCall[];
  savedPdfBookmarks: FakePdfBookmarksSaveCall[];
  savedPdfAnnotations: FakePdfAnnotationsSaveCall[];
  savedPdfPages: FakePdfPagesSaveCall[];
  savedPdfContentEdits: FakePdfContentEditsSaveCall[];
  savedPdfOverlays: FakePdfOverlaySaveCall[];
  embeddedPdfOverlays: FakePdfOverlayEmbedCall[];
  keptPdfOverlays: FakePdfOverlaySaveCall[];
  savedPdfCopies: FakePdfCopySaveCall[];
  clearedPdfOverlays: string[];
  appliedPdfTextEdits: Array<{ docId: string; textEdits: PdfTextEdit[] }>;
  extractedPdfs: FakePdfExtractCall[];
  closedPdfDocIds: string[];
  printedPdfDocIds: string[];
  exportedMarkdownPdfs: FakeMarkdownPdfExportCall[];
  printedMarkdownDocuments: FakeMarkdownPrintCall[];
  sharedDocuments: FakeShareCall[];
  lastSavePdfDefaultName: string | null;
  newWindowCalls: number;
  triggerFileDrop(paths: string[]): void;
  triggerOpenDocuments(paths: string[]): void;
  triggerExternalChange(path: string, content: string): void;
  triggerExternalPdfChange(path: string, newSha256?: string): void;
  setNextOpenPath(path: string | null): void;
  setNextOpenPdfPath(path: string | null): void;
  setNextOpenImagePath(path: string | null): void;
  setNextSavePath(path: string | null): void;
  setNextSavePdfPath(path: string | null): void;
  windowActions: Array<"minimize" | "toggleMaximize" | "close">;
}

// 1x1 opaque white PNG
const WHITE_PNG_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==";

function titleFromPath(path: string): string {
  const normalized = path.replaceAll("\\", "/");
  const idx = normalized.lastIndexOf("/");
  return idx >= 0 ? normalized.slice(idx + 1) : normalized;
}

function defaultTextSpansForPage(page: FakePdfPage): PdfTextSpan[] {
  if (page.textSpans) {
    return page.textSpans.map((s) => ({ text: s.text, rect: { ...s.rect } }));
  }
  const lines = page.text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  return lines.map((line, idx) => ({
    text: line,
    rect: {
      left: 0.1,
      top: Math.min(0.85, 0.12 + idx * 0.06),
      width: Math.min(0.8, Math.max(0.12, line.length * 0.012)),
      height: 0.03,
    },
  }));
}

function defaultTextBlocksForPage(
  page: FakePdfPage,
  pageIndex: number,
): PdfTextBlock[] {
  if (page.textBlocks) {
    return page.textBlocks.map((b) => ({ ...b, rect: { ...b.rect } }));
  }
  return defaultTextSpansForPage(page).map((span, idx) => ({
    objectIndex: idx,
    pageIndex,
    text: span.text,
    rect: { ...span.rect },
    fontName: "Helvetica",
    fontSizePt: 14,
    isSubsetFont: false,
    fallbackFont: "Helvetica",
    color: "#000000",
  }));
}

export function createFakeIpc(options: FakeIpcOptions = {}): FakeIpcController {
  let theme: Theme = options.initialTheme ?? "light";
  let reopenLastSession: boolean = options.initialReopenLastSession ?? false;
  let autoSave: boolean = options.initialAutoSave ?? false;
  let runningMarker: boolean =
    options.initialUncleanExit ?? Boolean(options.initialRecoverySnapshot);
  let storedRecoverySnapshot: RecoverySnapshot | null = options.initialRecoverySnapshot
    ? structuredClone(options.initialRecoverySnapshot)
    : null;
  let session: SessionState = options.initialSession
    ? {
        openPaths: [...options.initialSession.openPaths],
        activePath: options.initialSession.activePath,
      }
    : { openPaths: [], activePath: null };
  const files: Record<string, string> = { ...(options.files ?? {}) };
  const pdfs: Record<string, FakePdfFixture> = { ...(options.pdfs ?? {}) };
  const images: Record<string, string> = { ...(options.images ?? {}) };
  let recent: RecentDocument[] = [...(options.initialRecent ?? [])];
  let nextOpenPath: string | null = options.nextOpenPath ?? null;
  let nextOpenPdfPath: string | null = options.nextOpenPdfPath ?? null;
  let nextOpenImagePath: string | null = options.nextOpenImagePath ?? null;
  let nextSavePath: string | null = options.nextSavePath ?? null;
  let nextSavePdfPath: string | null = options.nextSavePdfPath ?? null;
  const isSecondary = options.isSecondaryWindow ?? false;
  let pendingLaunchPaths: string[] = [...(options.initialLaunchPaths ?? [])];
  const dropHandlers: Array<(paths: string[]) => void> = [];
  const openDocumentHandlers: Array<(paths: string[]) => void> = [];
  const externalChangeHandlers: Array<(change: ExternalMarkdownChange) => void> = [];
  const externalPdfChangeHandlers: Array<(change: ExternalPdfChange) => void> = [];
  const themeChanges: Theme[] = [];
  const reopenLastSessionChanges: boolean[] = [];
  const autoSaveChanges: boolean[] = [];
  const recoverySnapshots: RecoverySnapshot[] = [];
  const sessionSaves: SessionState[] = [];
  const unwatchedPaths: string[] = [];
  const renderedPdfPages: FakePdfRenderCall[] = [];
  const savedPdfBookmarks: FakePdfBookmarksSaveCall[] = [];
  const savedPdfAnnotations: FakePdfAnnotationsSaveCall[] = [];
  const savedPdfPages: FakePdfPagesSaveCall[] = [];
  const savedPdfContentEdits: FakePdfContentEditsSaveCall[] = [];
  const savedPdfOverlays: FakePdfOverlaySaveCall[] = [];
  const embeddedPdfOverlays: FakePdfOverlayEmbedCall[] = [];
  const keptPdfOverlays: FakePdfOverlaySaveCall[] = [];
  const savedPdfCopies: FakePdfCopySaveCall[] = [];
  const clearedPdfOverlays: string[] = [];
  const pdfOverlays = new Map<
    string,
    { savedSha256: string; data: PdfOverlayData }
  >();
  let shaSeq = 1;
  const pdfSha256Map = new Map<string, string>();
  function getPdfSha256(path: string): string {
    const fixture = pdfs[path];
    if (fixture?.sourceSha256) {
      pdfSha256Map.set(path, fixture.sourceSha256);
      return fixture.sourceSha256;
    }
    let sha = pdfSha256Map.get(path);
    if (!sha) {
      sha = `sha256-${String(shaSeq++).padStart(8, "0")}`;
      pdfSha256Map.set(path, sha);
    }
    return sha;
  }
  function cloneOverlayData(data: PdfOverlayData): PdfOverlayData {
    return {
      overlayMode: data.overlayMode,
      bookmarks: cloneBookmarkTree(data.bookmarks),
      annotations: cloneAnnotations(data.annotations),
      pageSpecs: data.pageSpecs ? clonePageSpecs(data.pageSpecs) : null,
      textEdits: cloneTextEdits(data.textEdits),
      images: cloneImagePlacements(data.images),
      formFields: cloneFormFields(data.formFields),
    };
  }
  const appliedPdfTextEdits: Array<{ docId: string; textEdits: PdfTextEdit[] }> = [];
  const extractedPdfs: FakePdfExtractCall[] = [];
  const closedPdfDocIds: string[] = [];
  const printedPdfDocIds: string[] = [];
  const exportedMarkdownPdfs: FakeMarkdownPdfExportCall[] = [];
  const printedMarkdownDocuments: FakeMarkdownPrintCall[] = [];
  const sharedDocuments: FakeShareCall[] = [];
  const windowActions: Array<"minimize" | "toggleMaximize" | "close"> = [];

  let nextPdfId = 1;
  const openPdfMap = new Map<
    string,
    {
      path: string;
      fixture: FakePdfFixture;
      basePages: FakePdfPage[];
      livePages: FakePdfPage[];
      textEdits: PdfTextEdit[];
    }
  >();

  function cloneFakePages(pages: FakePdfPage[]): FakePdfPage[] {
    return pages.map((p) => ({
      ...p,
      ...(p.textSpans
        ? { textSpans: p.textSpans.map((s) => ({ text: s.text, rect: { ...s.rect } })) }
        : {}),
      ...(p.textBlocks
        ? { textBlocks: p.textBlocks.map((b) => ({ ...b, rect: { ...b.rect } })) }
        : {}),
    }));
  }

  function toPageDimensions(pages: FakePdfPage[]): PdfPageDimension[] {
    return pages.map((p, pageIndex) => ({
      pageIndex,
      widthPt: p.widthPt ?? 612,
      heightPt: p.heightPt ?? 792,
      rotationDegrees: p.rotationDegrees ?? 0,
    }));
  }

  function makeOverlaySnapshot(
    data: PdfOverlayData,
    currentSha: string,
    savedSha: string,
  ): PdfOverlaySnapshot {
    return {
      ...cloneOverlayData(data),
      hashMismatch: savedSha !== currentSha,
      sourceSha256: currentSha,
      savedSha256: savedSha,
    };
  }

  function makePdfDocumentInfo(
    docId: string,
    entry: { path: string; fixture: FakePdfFixture; livePages: FakePdfPage[] },
    overlay: PdfOverlaySnapshot | null = null,
  ): PdfDocumentInfo {
    return {
      docId,
      path: entry.path,
      title: titleFromPath(entry.path),
      pageCount: entry.livePages.length,
      pages: toPageDimensions(entry.livePages),
      bookmarks: cloneBookmarkTree(entry.fixture.bookmarks ?? []),
      annotations: cloneAnnotations(entry.fixture.annotations ?? []),
      formFields: cloneFormFields(entry.fixture.formFields ?? []),
      overlay,
    };
  }

  function recordRecent(path: string, kind: DocumentKind) {
    const entry: RecentDocument = {
      path,
      title: titleFromPath(path),
      kind,
    };
    recent = [entry, ...recent.filter((r) => r.path !== path)].slice(0, 10);
  }

  const controller: FakeIpcController = {
    ipc: null as unknown as JazzDocsIpc,
    savedFiles: files,
    themeChanges,
    reopenLastSessionChanges,
    autoSaveChanges,
    recoverySnapshots,
    recoveryClears: 0,
    cleanShutdowns: 0,
    sessionSaves,
    unwatchedPaths,
    renderedPdfPages,
    savedPdfBookmarks,
    savedPdfAnnotations,
    savedPdfPages,
    savedPdfContentEdits,
    savedPdfOverlays,
    embeddedPdfOverlays,
    keptPdfOverlays,
    savedPdfCopies,
    clearedPdfOverlays,
    appliedPdfTextEdits,
    extractedPdfs,
    closedPdfDocIds,
    printedPdfDocIds,
    exportedMarkdownPdfs,
    printedMarkdownDocuments,
    sharedDocuments,
    lastSavePdfDefaultName: null,
    newWindowCalls: 0,
    windowActions,
    triggerFileDrop(paths: string[]) {
      for (const h of dropHandlers) h(paths);
    },
    triggerOpenDocuments(paths: string[]) {
      for (const h of openDocumentHandlers) h(paths);
    },
    triggerExternalChange(path: string, content: string) {
      files[path] = content;
      for (const h of externalChangeHandlers) h({ path, content });
    },
    triggerExternalPdfChange(path: string, newSha256?: string) {
      const nextSha = newSha256 ?? `sha256-ext-${String(shaSeq++).padStart(4, "0")}`;
      pdfSha256Map.set(path, nextSha);
      if (pdfs[path]) {
        pdfs[path].sourceSha256 = nextSha;
      }
      const saved = pdfOverlays.get(path);
      if (saved && saved.savedSha256 !== nextSha) {
        const change: ExternalPdfChange = {
          path,
          sourceSha256: nextSha,
          savedSha256: saved.savedSha256,
        };
        for (const h of externalPdfChangeHandlers) h(change);
      }
    },
    setNextOpenPath(path: string | null) {
      nextOpenPath = path;
    },
    setNextOpenPdfPath(path: string | null) {
      nextOpenPdfPath = path;
    },
    setNextOpenImagePath(path: string | null) {
      nextOpenImagePath = path;
    },
    setNextSavePath(path: string | null) {
      nextSavePath = path;
    },
    setNextSavePdfPath(path: string | null) {
      nextSavePdfPath = path;
    },
  };

  controller.ipc = {
    async getPreferences(): Promise<AppPreferences> {
      return { theme, reopenLastSession, autoSave };
    },
    async setTheme(next: Theme): Promise<AppPreferences> {
      theme = next;
      themeChanges.push(next);
      return { theme, reopenLastSession, autoSave };
    },
    async setReopenLastSession(enabled: boolean): Promise<AppPreferences> {
      reopenLastSession = enabled;
      reopenLastSessionChanges.push(enabled);
      return { theme, reopenLastSession, autoSave };
    },
    async setAutoSave(enabled: boolean): Promise<AppPreferences> {
      autoSave = enabled;
      autoSaveChanges.push(enabled);
      return { theme, reopenLastSession, autoSave };
    },
    async beginRecoverySession(): Promise<RecoverySnapshot | null> {
      const hadUncleanExit = runningMarker;
      let recovered: RecoverySnapshot | null = null;
      if (hadUncleanExit && storedRecoverySnapshot && storedRecoverySnapshot.tabs.length > 0) {
        recovered = structuredClone(storedRecoverySnapshot);
      } else if (!hadUncleanExit) {
        storedRecoverySnapshot = null;
      }
      runningMarker = true;
      return recovered;
    },
    async saveRecoverySnapshot(snapshot: RecoverySnapshot): Promise<void> {
      runningMarker = true;
      const cloned = structuredClone(snapshot);
      recoverySnapshots.push(cloned);
      storedRecoverySnapshot = cloned.tabs.length > 0 ? cloned : null;
    },
    async clearRecoveryCache(): Promise<void> {
      controller.recoveryClears += 1;
      storedRecoverySnapshot = null;
    },
    async markCleanShutdown(): Promise<void> {
      if (isSecondary) {
        storedRecoverySnapshot = null;
        return;
      }
      controller.cleanShutdowns += 1;
      runningMarker = false;
      storedRecoverySnapshot = null;
    },
    async getSession(): Promise<SessionState> {
      return {
        openPaths: [...session.openPaths],
        activePath: session.activePath,
      };
    },
    async saveSession(nextSession: SessionState): Promise<SessionState> {
      session = {
        openPaths: [...nextSession.openPaths],
        activePath: nextSession.activePath,
      };
      sessionSaves.push({
        openPaths: [...nextSession.openPaths],
        activePath: nextSession.activePath,
      });
      return {
        openPaths: [...nextSession.openPaths],
        activePath: nextSession.activePath,
      };
    },
    async listRecentDocuments(): Promise<RecentDocument[]> {
      return [...recent];
    },
    async createMarkdownDocument(): Promise<MarkdownDocument> {
      return {
        path: null,
        title: "Untitled.md",
        content: "",
      };
    },
    async openMarkdownDocument(path: string): Promise<MarkdownDocument> {
      if (!(path in files)) {
        throw new Error(`Document not found: ${path}`);
      }
      recordRecent(path, "markdown");
      return {
        path,
        title: titleFromPath(path),
        content: files[path],
      };
    },
    async saveMarkdownDocument(path: string, content: string): Promise<MarkdownDocument> {
      files[path] = content;
      recordRecent(path, "markdown");
      return {
        path,
        title: titleFromPath(path),
        content,
      };
    },
    async unwatchMarkdownDocument(path: string): Promise<void> {
      unwatchedPaths.push(path);
    },
    async onExternalMarkdownChange(
      handler: (change: ExternalMarkdownChange) => void,
    ): Promise<() => void> {
      externalChangeHandlers.push(handler);
      return () => {
        const idx = externalChangeHandlers.indexOf(handler);
        if (idx >= 0) externalChangeHandlers.splice(idx, 1);
      };
    },
    async onExternalPdfChange(
      handler: (change: ExternalPdfChange) => void,
    ): Promise<() => void> {
      externalPdfChangeHandlers.push(handler);
      return () => {
        const idx = externalPdfChangeHandlers.indexOf(handler);
        if (idx >= 0) externalPdfChangeHandlers.splice(idx, 1);
      };
    },
    async openPdfDocument(
      path: string,
      password?: string | null,
    ): Promise<OpenPdfResponse> {
      const fixture = pdfs[path];
      if (!fixture) {
        throw new Error(`PDF Document not found: ${path}`);
      }
      const title = titleFromPath(path);
      if (fixture.password && password !== fixture.password) {
        return {
          status: "passwordRequired",
          path,
          title,
          incorrectPassword: password !== undefined && password !== null,
        };
      }
      const docId = `pdf-${nextPdfId++}`;
      const basePages = cloneFakePages(fixture.pages);
      const livePages = cloneFakePages(fixture.pages);
      openPdfMap.set(docId, {
        path,
        fixture,
        basePages,
        livePages,
        textEdits: [],
      });
      recordRecent(path, "pdf");

      const currentSha = getPdfSha256(path);
      const savedOverlay = pdfOverlays.get(path);
      let overlaySnapshot: PdfOverlaySnapshot | null = null;
      let bookmarks = cloneBookmarkTree(fixture.bookmarks ?? []);
      let annotations = cloneAnnotations(fixture.annotations ?? []);
      let formFields = cloneFormFields(fixture.formFields ?? []);
      let pagesDim = toPageDimensions(livePages);

      if (savedOverlay) {
        const cloned = cloneOverlayData(savedOverlay.data);
        if (cloned.pageSpecs && cloned.pageSpecs.length > 0) {
          try {
            pagesDim = await controller.ipc.applyPdfPagePlan(docId, cloned.pageSpecs);
          } catch {
            // Keep source pages if external modification invalidated page indices
          }
        }
        if (cloned.textEdits.length > 0) {
          const entry = openPdfMap.get(docId);
          if (entry) entry.textEdits = cloneTextEdits(cloned.textEdits);
        }
        bookmarks = cloned.bookmarks;
        annotations = cloned.annotations;
        if (cloned.formFields.length > 0) {
          formFields = cloned.formFields;
        }
        overlaySnapshot = makeOverlaySnapshot(
          cloned,
          currentSha,
          savedOverlay.savedSha256,
        );
      }

      return {
        status: "opened",
        document: {
          docId,
          path,
          title,
          pageCount: pagesDim.length,
          pages: pagesDim,
          bookmarks,
          annotations,
          formFields,
          overlay: overlaySnapshot,
        },
      };
    },
    async renderPdfPage(
      docId: string,
      pageIndex: number,
      pixelWidth: number,
    ): Promise<RenderedPdfPage> {
      const entry = openPdfMap.get(docId);
      if (!entry) {
        throw new Error(`PDF Document '${docId}' is not open`);
      }
      const page = entry.livePages[pageIndex];
      if (!page) {
        throw new Error(`Page index ${pageIndex} out of bounds`);
      }
      renderedPdfPages.push({ docId, pageIndex, pixelWidth });
      const widthPt = page.widthPt ?? 612;
      const heightPt = page.heightPt ?? 792;
      const width = Math.max(64, Math.min(4096, Math.round(pixelWidth)));
      const height = Math.max(1, Math.round((width * heightPt) / widthPt));
      return {
        pageIndex,
        width,
        height,
        dataUrl: WHITE_PNG_DATA_URL,
      };
    },
    async searchPdfDocument(
      docId: string,
      query: string,
      caseSensitive: boolean,
    ): Promise<PdfSearchMatch[]> {
      const entry = openPdfMap.get(docId);
      if (!entry) {
        throw new Error(`PDF Document '${docId}' is not open`);
      }
      if (!query) return [];
      const needle = caseSensitive ? query : query.toLowerCase();
      const matches: PdfSearchMatch[] = [];
      entry.livePages.forEach((page, pageIndex) => {
        const haystack = caseSensitive ? page.text : page.text.toLowerCase();
        let start = 0;
        let occurrenceOnPage = 0;
        while (start < haystack.length) {
          const found = haystack.indexOf(needle, start);
          if (found < 0) break;
          const matchText = page.text.slice(found, found + query.length);
          const left = Math.min(0.85, 0.1 + (found % 40) * 0.015);
          const top = Math.min(0.85, 0.15 + occurrenceOnPage * 0.08);
          matches.push({
            matchIndex: matches.length,
            pageIndex,
            text: matchText,
            rects: [{ left, top, width: 0.12, height: 0.03 }],
          });
          occurrenceOnPage += 1;
          start = found + needle.length;
        }
      });
      return matches;
    },
    async savePdfBookmarks(
      docId: string,
      bookmarks: PdfBookmarkItem[],
    ): Promise<PdfBookmarkItem[]> {
      const entry = openPdfMap.get(docId);
      if (!entry) {
        throw new Error(`PDF Document '${docId}' is not open`);
      }
      const persisted = cloneBookmarkTree(bookmarks);
      entry.fixture.bookmarks = persisted;
      savedPdfBookmarks.push({
        docId,
        path: entry.path,
        bookmarks: cloneBookmarkTree(persisted),
      });
      return cloneBookmarkTree(persisted);
    },
    async getPdfPageText(docId: string, pageIndex: number): Promise<PdfTextSpan[]> {
      const entry = openPdfMap.get(docId);
      if (!entry) {
        throw new Error(`PDF Document '${docId}' is not open`);
      }
      const page = entry.livePages[pageIndex];
      if (!page) {
        throw new Error(`Page index ${pageIndex} out of bounds`);
      }
      return defaultTextSpansForPage(page);
    },
    async savePdfAnnotations(
      docId: string,
      annotations: PdfAnnotation[],
    ): Promise<PdfAnnotation[]> {
      const entry = openPdfMap.get(docId);
      if (!entry) {
        throw new Error(`PDF Document '${docId}' is not open`);
      }
      const persisted = cloneAnnotations(annotations);
      entry.fixture.annotations = persisted;
      savedPdfAnnotations.push({
        docId,
        path: entry.path,
        annotations: cloneAnnotations(persisted),
      });
      return cloneAnnotations(persisted);
    },
    async inspectPdfPages(path: string): Promise<PdfPageDimension[]> {
      const fixture = pdfs[path];
      if (!fixture) {
        throw new Error(`PDF Document not found: ${path}`);
      }
      return toPageDimensions(fixture.pages);
    },
    async applyPdfPagePlan(
      docId: string,
      specs: PdfPageSpec[],
    ): Promise<PdfPageDimension[]> {
      const entry = openPdfMap.get(docId);
      if (!entry) {
        throw new Error(`PDF Document '${docId}' is not open`);
      }
      if (specs.length === 0) {
        throw new Error("A PDF Document must contain at least one page.");
      }
      const nextPages: FakePdfPage[] = specs.map((spec) => {
        let base: FakePdfPage;
        if (spec.source.kind === "original") {
          const src = entry.basePages[spec.source.pageIndex];
          if (!src) {
            throw new Error(`Source page index ${spec.source.pageIndex} out of bounds`);
          }
          base = { ...src };
        } else if (spec.source.kind === "external") {
          const ext = pdfs[spec.source.path];
          if (!ext) {
            throw new Error(`Merged PDF Document not found: ${spec.source.path}`);
          }
          const src = ext.pages[spec.source.pageIndex];
          if (!src) {
            throw new Error(
              `Merged page index ${spec.source.pageIndex} out of bounds`,
            );
          }
          base = { ...src };
        } else {
          base = {
            widthPt: spec.source.widthPt,
            heightPt: spec.source.heightPt,
            rotationDegrees: 0,
            text: "",
          };
        }
        const delta = ((spec.rotationDelta % 360) + 360) % 360;
        const origRot = base.rotationDegrees ?? 0;
        const nextRot = (origRot + delta) % 360;
        const origW = base.widthPt ?? 612;
        const origH = base.heightPt ?? 792;
        const swap = delta === 90 || delta === 270;
        return {
          ...base,
          widthPt: swap ? origH : origW,
          heightPt: swap ? origW : origH,
          rotationDegrees: nextRot,
        };
      });
      entry.livePages = nextPages;
      return toPageDimensions(nextPages);
    },
    async savePdfPages(docId: string): Promise<PdfPageDimension[]> {
      const entry = openPdfMap.get(docId);
      if (!entry) {
        throw new Error(`PDF Document '${docId}' is not open`);
      }
      entry.fixture.pages = cloneFakePages(entry.livePages);
      entry.basePages = cloneFakePages(entry.livePages);
      savedPdfPages.push({
        docId,
        path: entry.path,
        pages: cloneFakePages(entry.livePages),
      });
      return toPageDimensions(entry.livePages);
    },
    async extractPdfPages(
      docId: string,
      pageIndices: number[],
      outputPath: string,
    ): Promise<void> {
      const entry = openPdfMap.get(docId);
      if (!entry) {
        throw new Error(`PDF Document '${docId}' is not open`);
      }
      if (pageIndices.length === 0) {
        throw new Error("Select at least one page to extract.");
      }
      const chosen = pageIndices.map((idx) => {
        const page = entry.livePages[idx];
        if (!page) throw new Error(`Extract page index ${idx} out of bounds`);
        return { ...page };
      });
      pdfs[outputPath] = { pages: cloneFakePages(chosen) };
      extractedPdfs.push({
        docId,
        pageIndices: [...pageIndices],
        outputPath,
        pages: cloneFakePages(chosen),
      });
    },
    async getPdfPageTextBlocks(
      docId: string,
      pageIndex: number,
    ): Promise<PdfTextBlock[]> {
      const entry = openPdfMap.get(docId);
      if (!entry) {
        throw new Error(`PDF Document '${docId}' is not open`);
      }
      const page = entry.livePages[pageIndex];
      if (!page) {
        throw new Error(`Page index ${pageIndex} out of bounds`);
      }
      const blocks = defaultTextBlocksForPage(page, pageIndex);
      for (const edit of entry.textEdits) {
        if (edit.pageIndex !== pageIndex) continue;
        const target = blocks.find((b) => b.objectIndex === edit.objectIndex);
        if (target) {
          target.text = edit.text;
        }
      }
      return blocks;
    },
    async applyPdfTextEdits(
      docId: string,
      textEdits: PdfTextEdit[],
    ): Promise<void> {
      const entry = openPdfMap.get(docId);
      if (!entry) {
        throw new Error(`PDF Document '${docId}' is not open`);
      }
      entry.textEdits = cloneTextEdits(textEdits);
      appliedPdfTextEdits.push({
        docId,
        textEdits: cloneTextEdits(textEdits),
      });
    },
    async savePdfContentEdits(
      docId: string,
      textEdits: PdfTextEdit[],
      imagesToSave: PdfImagePlacement[],
      formFields: PdfFormFieldInfo[],
    ): Promise<PdfFormFieldInfo[]> {
      const entry = openPdfMap.get(docId);
      if (!entry) {
        throw new Error(`PDF Document '${docId}' is not open`);
      }
      for (const edit of textEdits) {
        const page = entry.livePages[edit.pageIndex];
        if (!page) continue;
        const blocks = defaultTextBlocksForPage(page, edit.pageIndex);
        const target = blocks.find((b) => b.objectIndex === edit.objectIndex);
        if (target) {
          target.text = edit.text;
        }
        page.textBlocks = blocks;
        page.text = blocks.map((b) => b.text).join("\n");
      }
      entry.textEdits = [];
      entry.fixture.pages = cloneFakePages(entry.livePages);
      entry.basePages = cloneFakePages(entry.livePages);
      const persistedFields = cloneFormFields(
        formFields.length > 0 ? formFields : (entry.fixture.formFields ?? []),
      );
      entry.fixture.formFields = persistedFields;
      savedPdfContentEdits.push({
        docId,
        path: entry.path,
        textEdits: cloneTextEdits(textEdits),
        images: cloneImagePlacements(imagesToSave),
        formFields: cloneFormFields(persistedFields),
      });
      return cloneFormFields(persistedFields);
    },
    async savePdfOverlay(
      docId: string,
      data: PdfOverlayData,
    ): Promise<PdfOverlaySnapshot> {
      const entry = openPdfMap.get(docId);
      if (!entry) {
        throw new Error(`PDF Document '${docId}' is not open`);
      }
      const cloned = cloneOverlayData(data);
      const currentSha = getPdfSha256(entry.path);
      pdfOverlays.set(entry.path, { savedSha256: currentSha, data: cloned });
      savedPdfOverlays.push({
        docId,
        path: entry.path,
        data: cloneOverlayData(cloned),
      });
      return makeOverlaySnapshot(cloned, currentSha, currentSha);
    },
    async embedPdfOverlay(
      docId: string,
      data: PdfOverlayData,
    ): Promise<PdfDocumentInfo> {
      const entry = openPdfMap.get(docId);
      if (!entry) {
        throw new Error(`PDF Document '${docId}' is not open`);
      }
      const cloned = cloneOverlayData(data);
      if (cloned.pageSpecs && cloned.pageSpecs.length > 0) {
        await controller.ipc.applyPdfPagePlan(docId, cloned.pageSpecs);
      }
      for (const edit of cloned.textEdits) {
        const page = entry.livePages[edit.pageIndex];
        if (!page) continue;
        const blocks = defaultTextBlocksForPage(page, edit.pageIndex);
        const target = blocks.find((b) => b.objectIndex === edit.objectIndex);
        if (target) target.text = edit.text;
        page.textBlocks = blocks;
        page.text = blocks.map((b) => b.text).join("\n");
      }
      entry.textEdits = [];
      entry.fixture.pages = cloneFakePages(entry.livePages);
      entry.basePages = cloneFakePages(entry.livePages);
      entry.fixture.bookmarks = cloneBookmarkTree(cloned.bookmarks);
      entry.fixture.annotations = cloneAnnotations(cloned.annotations);
      if (cloned.formFields.length > 0) {
        entry.fixture.formFields = cloneFormFields(cloned.formFields);
      }
      const nextSha = `sha256-embedded-${String(shaSeq++).padStart(4, "0")}`;
      pdfSha256Map.set(entry.path, nextSha);
      entry.fixture.sourceSha256 = nextSha;
      pdfOverlays.delete(entry.path);
      embeddedPdfOverlays.push({
        docId,
        path: entry.path,
        data: cloneOverlayData(cloned),
      });
      return makePdfDocumentInfo(docId, entry, null);
    },
    async keepPdfOverlay(
      docId: string,
      data: PdfOverlayData,
    ): Promise<PdfDocumentInfo> {
      const entry = openPdfMap.get(docId);
      if (!entry) {
        throw new Error(`PDF Document '${docId}' is not open`);
      }
      const cloned = cloneOverlayData(data);
      entry.basePages = cloneFakePages(entry.fixture.pages);
      entry.livePages = cloneFakePages(entry.fixture.pages);
      if (cloned.pageSpecs && cloned.pageSpecs.length > 0) {
        try {
          await controller.ipc.applyPdfPagePlan(docId, cloned.pageSpecs);
        } catch {
          cloned.pageSpecs = null;
        }
      }
      entry.textEdits = cloneTextEdits(cloned.textEdits);
      const currentSha = getPdfSha256(entry.path);
      pdfOverlays.set(entry.path, { savedSha256: currentSha, data: cloned });
      keptPdfOverlays.push({
        docId,
        path: entry.path,
        data: cloneOverlayData(cloned),
      });
      const snapshot = makeOverlaySnapshot(cloned, currentSha, currentSha);
      return {
        ...makePdfDocumentInfo(docId, entry, snapshot),
        bookmarks: cloneBookmarkTree(cloned.bookmarks),
        annotations: cloneAnnotations(cloned.annotations),
        formFields: cloneFormFields(
          cloned.formFields.length > 0
            ? cloned.formFields
            : (entry.fixture.formFields ?? []),
        ),
      };
    },
    async savePdfCopy(
      docId: string,
      outputPath: string,
      data: PdfOverlayData,
    ): Promise<void> {
      const entry = openPdfMap.get(docId);
      if (!entry) {
        throw new Error(`PDF Document '${docId}' is not open`);
      }
      if (entry.path.toLowerCase() === outputPath.toLowerCase()) {
        throw new Error(
          "Choose a different path for Save a Copy, or use Embed into PDF to update the original PDF Document.",
        );
      }
      const cloned = cloneOverlayData(data);
      const copyPages = cloneFakePages(entry.livePages);
      pdfs[outputPath] = {
        pages: copyPages,
        bookmarks: cloneBookmarkTree(cloned.bookmarks),
        annotations: cloneAnnotations(cloned.annotations),
        formFields: cloneFormFields(
          cloned.formFields.length > 0
            ? cloned.formFields
            : (entry.fixture.formFields ?? []),
        ),
      };
      savedPdfCopies.push({
        docId,
        sourcePath: entry.path,
        outputPath,
        data: cloneOverlayData(cloned),
      });
    },
    async clearPdfOverlay(docId: string): Promise<PdfDocumentInfo> {
      const entry = openPdfMap.get(docId);
      if (!entry) {
        throw new Error(`PDF Document '${docId}' is not open`);
      }
      pdfOverlays.delete(entry.path);
      clearedPdfOverlays.push(entry.path);
      entry.basePages = cloneFakePages(entry.fixture.pages);
      entry.livePages = cloneFakePages(entry.fixture.pages);
      entry.textEdits = [];
      return makePdfDocumentInfo(docId, entry, null);
    },
    async readImageAsDataUrl(path: string): Promise<string> {
      return images[path] ?? WHITE_PNG_DATA_URL;
    },
    async closePdfDocument(docId: string): Promise<void> {
      openPdfMap.delete(docId);
      closedPdfDocIds.push(docId);
    },
    async printPdfDocument(docId: string): Promise<void> {
      if (!openPdfMap.has(docId)) {
        throw new Error(`PDF Document '${docId}' is not open`);
      }
      printedPdfDocIds.push(docId);
    },
    async exportMarkdownToPdf(
      content: string,
      sourcePath: string | null,
      outputPath: string,
    ): Promise<void> {
      exportedMarkdownPdfs.push({ content, sourcePath, outputPath });
    },
    async printMarkdownDocument(
      content: string,
      sourcePath: string | null,
      title: string,
    ): Promise<void> {
      printedMarkdownDocuments.push({ content, sourcePath, title });
    },
    async shareDocument(
      request: ShareDocumentRequest,
    ): Promise<ShareDocumentResponse> {
      let response: ShareDocumentResponse;
      const trimmedPath = request.path?.trim() ?? "";
      if (!trimmedPath) {
        response = {
          status: "blocked",
          reason: "untitled",
          message: "Save this Document before sharing.",
        };
      } else if (
        request.kind === "pdf" &&
        (request.hasUnembeddedOverlay || pdfOverlays.has(trimmedPath))
      ) {
        response = {
          status: "blocked",
          reason: "unembeddedPdfOverlay",
          message: "Embed your PDF Overlay into the PDF Document before sharing.",
        };
      } else if (request.hasUnsavedChanges) {
        response = {
          status: "blocked",
          reason: "unsavedChanges",
          message: "Save your changes before sharing.",
        };
      } else {
        const fileName = titleFromPath(trimmedPath);
        response = {
          status: "shared",
          channel: request.channel,
          path: trimmedPath,
          fileName,
          hint:
            request.channel === "gmail"
              ? "Document copied — press Ctrl+V in Gmail to attach"
              : null,
        };
      }
      sharedDocuments.push({
        request: { ...request },
        response,
      });
      return response;
    },
    async pickOpenDocumentPath(): Promise<string | null> {
      return nextOpenPath;
    },
    async pickOpenPdfPath(): Promise<string | null> {
      return nextOpenPdfPath;
    },
    async pickOpenImagePath(): Promise<string | null> {
      return nextOpenImagePath;
    },
    async pickSaveMarkdownPath(_defaultFileName: string): Promise<string | null> {
      return nextSavePath;
    },
    async pickSavePdfPath(defaultFileName: string): Promise<string | null> {
      controller.lastSavePdfDefaultName = defaultFileName;
      return nextSavePdfPath;
    },
    async onFileDrop(handler: (paths: string[]) => void): Promise<() => void> {
      dropHandlers.push(handler);
      return () => {
        const idx = dropHandlers.indexOf(handler);
        if (idx >= 0) dropHandlers.splice(idx, 1);
      };
    },
    async takeLaunchPaths(): Promise<string[]> {
      const drained = pendingLaunchPaths;
      pendingLaunchPaths = [];
      return drained;
    },
    async onOpenDocuments(handler: (paths: string[]) => void): Promise<() => void> {
      openDocumentHandlers.push(handler);
      return () => {
        const idx = openDocumentHandlers.indexOf(handler);
        if (idx >= 0) openDocumentHandlers.splice(idx, 1);
      };
    },
    async openNewWindow(): Promise<void> {
      controller.newWindowCalls += 1;
    },
    isSecondaryWindow(): boolean {
      return isSecondary;
    },
    resolveAssetUrl(path: string): string {
      return `asset://localhost/${encodeURIComponent(path)}`;
    },
    async minimizeWindow(): Promise<void> {
      windowActions.push("minimize");
    },
    async toggleMaximizeWindow(): Promise<void> {
      windowActions.push("toggleMaximize");
    },
    async closeWindow(): Promise<void> {
      windowActions.push("close");
    },
  };

  return controller;
}
