import type {
  AppPreferences,
  DocumentKind,
  ExternalMarkdownChange,
  JazzDocsIpc,
  MarkdownDocument,
  OpenPdfResponse,
  PdfAnnotation,
  PdfBookmarkItem,
  PdfSearchMatch,
  PdfTextSpan,
  RecentDocument,
  RenderedPdfPage,
  SessionState,
  Theme,
} from "../lib/ipc";
import { cloneBookmarkTree } from "../lib/pdfBookmarks";

export interface FakePdfPage {
  widthPt?: number;
  heightPt?: number;
  text: string;
  textSpans?: PdfTextSpan[];
}

export interface FakePdfFixture {
  password?: string;
  pages: FakePdfPage[];
  bookmarks?: PdfBookmarkItem[];
  annotations?: PdfAnnotation[];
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
  initialSession?: SessionState;
  initialRecent?: RecentDocument[];
  files?: Record<string, string>;
  pdfs?: Record<string, FakePdfFixture>;
  nextOpenPath?: string | null;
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
  sessionSaves: SessionState[];
  unwatchedPaths: string[];
  renderedPdfPages: FakePdfRenderCall[];
  savedPdfBookmarks: FakePdfBookmarksSaveCall[];
  savedPdfAnnotations: FakePdfAnnotationsSaveCall[];
  closedPdfDocIds: string[];
  printedPdfDocIds: string[];
  exportedMarkdownPdfs: FakeMarkdownPdfExportCall[];
  printedMarkdownDocuments: FakeMarkdownPrintCall[];
  lastSavePdfDefaultName: string | null;
  newWindowCalls: number;
  triggerFileDrop(paths: string[]): void;
  triggerExternalChange(path: string, content: string): void;
  setNextOpenPath(path: string | null): void;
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

function cloneAnnotations(annotations: PdfAnnotation[]): PdfAnnotation[] {
  return annotations.map((a) => ({
    ...a,
    rects: a.rects.map((r) => ({ ...r })),
  }));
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

export function createFakeIpc(options: FakeIpcOptions = {}): FakeIpcController {
  let theme: Theme = options.initialTheme ?? "light";
  let reopenLastSession: boolean = options.initialReopenLastSession ?? false;
  let session: SessionState = options.initialSession
    ? {
        openPaths: [...options.initialSession.openPaths],
        activePath: options.initialSession.activePath,
      }
    : { openPaths: [], activePath: null };
  const files: Record<string, string> = { ...(options.files ?? {}) };
  const pdfs: Record<string, FakePdfFixture> = { ...(options.pdfs ?? {}) };
  let recent: RecentDocument[] = [...(options.initialRecent ?? [])];
  let nextOpenPath: string | null = options.nextOpenPath ?? null;
  let nextSavePath: string | null = options.nextSavePath ?? null;
  let nextSavePdfPath: string | null = options.nextSavePdfPath ?? null;
  const isSecondary = options.isSecondaryWindow ?? false;
  const dropHandlers: Array<(paths: string[]) => void> = [];
  const externalChangeHandlers: Array<(change: ExternalMarkdownChange) => void> = [];
  const themeChanges: Theme[] = [];
  const reopenLastSessionChanges: boolean[] = [];
  const sessionSaves: SessionState[] = [];
  const unwatchedPaths: string[] = [];
  const renderedPdfPages: FakePdfRenderCall[] = [];
  const savedPdfBookmarks: FakePdfBookmarksSaveCall[] = [];
  const savedPdfAnnotations: FakePdfAnnotationsSaveCall[] = [];
  const closedPdfDocIds: string[] = [];
  const printedPdfDocIds: string[] = [];
  const exportedMarkdownPdfs: FakeMarkdownPdfExportCall[] = [];
  const printedMarkdownDocuments: FakeMarkdownPrintCall[] = [];
  const windowActions: Array<"minimize" | "toggleMaximize" | "close"> = [];

  let nextPdfId = 1;
  const openPdfMap = new Map<string, { path: string; fixture: FakePdfFixture }>();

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
    sessionSaves,
    unwatchedPaths,
    renderedPdfPages,
    savedPdfBookmarks,
    savedPdfAnnotations,
    closedPdfDocIds,
    printedPdfDocIds,
    exportedMarkdownPdfs,
    printedMarkdownDocuments,
    lastSavePdfDefaultName: null,
    newWindowCalls: 0,
    windowActions,
    triggerFileDrop(paths: string[]) {
      for (const h of dropHandlers) h(paths);
    },
    triggerExternalChange(path: string, content: string) {
      files[path] = content;
      for (const h of externalChangeHandlers) h({ path, content });
    },
    setNextOpenPath(path: string | null) {
      nextOpenPath = path;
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
      return { theme, reopenLastSession };
    },
    async setTheme(next: Theme): Promise<AppPreferences> {
      theme = next;
      themeChanges.push(next);
      return { theme, reopenLastSession };
    },
    async setReopenLastSession(enabled: boolean): Promise<AppPreferences> {
      reopenLastSession = enabled;
      reopenLastSessionChanges.push(enabled);
      return { theme, reopenLastSession };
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
      openPdfMap.set(docId, { path, fixture });
      recordRecent(path, "pdf");
      return {
        status: "opened",
        document: {
          docId,
          path,
          title,
          pageCount: fixture.pages.length,
          pages: fixture.pages.map((p, pageIndex) => ({
            pageIndex,
            widthPt: p.widthPt ?? 612,
            heightPt: p.heightPt ?? 792,
          })),
          bookmarks: cloneBookmarkTree(fixture.bookmarks ?? []),
          annotations: cloneAnnotations(fixture.annotations ?? []),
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
      const page = entry.fixture.pages[pageIndex];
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
      entry.fixture.pages.forEach((page, pageIndex) => {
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
      const page = entry.fixture.pages[pageIndex];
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
    async pickOpenDocumentPath(): Promise<string | null> {
      return nextOpenPath;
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
