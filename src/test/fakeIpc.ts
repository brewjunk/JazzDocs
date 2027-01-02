import type {
  ContextMenuItem,
  AppPreferences,
  CreateFromTemplateResult,
  DocumentKind,
  ExternalMarkdownChange,
  EmbedPdfResult,
  ExternalPdfChange,
  JazzDocsIpc,
  MarkdownDocument,
  MarkdownPdfReport,
  PrintPdfResult,
  MarkdownTemplateCatalog,
  MarkdownTemplateDraft,
  MarkdownTemplateInfo,
  OpenPdfResponse,
  PdfAnnotation,
  PdfBookmarkItem,
  PdfDocumentInfo,
  PdfEditedVersion,
  PdfFormFieldInfo,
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
} from "../lib/ipc";
import { pathsEqual } from "../lib/paths";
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
  overlayDamaged?: boolean;
}

export interface FakePdfOverlaySaveCall {
  docId: string;
  path: string;
  data: PdfOverlayData;
}

export interface FakePdfEmbedCall {
  docId: string;
  path: string;
  data: PdfOverlayData;
  pages: FakePdfPage[];
}

export interface FakePdfCopySaveCall {
  docId: string;
  sourcePath: string;
  outputPath: string;
  data: PdfOverlayData;
}

export interface FakeIpcOptions {
  initialTheme?: Theme;
  initialReopenLastSession?: boolean;
  initialAutoSave?: boolean;
  initialRecoverySnapshot?: RecoverySnapshot | null;
  initialUncleanExit?: boolean;
  initialSession?: SessionState;
  initialRecent?: RecentDocument[];
  /** The stored last pages by the path of the PDF Document. */
  initialLastPages?: Record<string, number>;
  initialLaunchPaths?: string[];
  files?: Record<string, string>;
  pdfs?: Record<string, FakePdfFixture>;
  images?: Record<string, string>;
  nextOpenPath?: string | null;
  nextOpenPdfPath?: string | null;
  nextOpenImagePath?: string | null;
  nextSavePath?: string | null;
  nextSavePdfPath?: string | null;
  /** What exporting and printing a Document reports. */
  unsupportedCharacters?: string[];
  /** Another program has just changed the PDF Document that is printed. */
  printPdfConflict?: boolean;
  isSecondaryWindow?: boolean;
  isDefaultApp?: boolean;
  markdownTemplates?: MarkdownTemplateInfo[];
  customTemplatesDir?: string;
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
  lastPageSaves: Array<{ path: string; page: number }>;
  unwatchedPaths: string[];
  renderedPdfPages: FakePdfRenderCall[];
  savedPdfOverlays: FakePdfOverlaySaveCall[];
  embeddedPdfDocuments: FakePdfEmbedCall[];
  keptPdfOverlays: FakePdfOverlaySaveCall[];
  savedPdfCopies: FakePdfCopySaveCall[];
  clearedPdfOverlays: string[];
  appliedPdfTextEdits: Array<{ docId: string; textEdits: PdfTextEdit[] }>;
  extractedPdfs: FakePdfExtractCall[];
  closedPdfDocIds: string[];
  printedPdfDocuments: Array<{ docId: string; data: PdfOverlayData }>;
  exportedMarkdownPdfs: FakeMarkdownPdfExportCall[];
  printedMarkdownDocuments: FakeMarkdownPrintCall[];
  sharedDocuments: FakeShareCall[];
  revealedPaths: string[];
  openedExternalUrls: string[];
  /** How often Default apps was opened in Windows Settings. */
  defaultAppsSettingsCalls: number;
  openedCustomTemplatesDirs: string[];
  lastSaveMarkdownDefaultName: string | null;
  lastSavePdfDefaultName: string | null;
  newWindowCalls: number;
  setMarkdownTemplates(templates: MarkdownTemplateInfo[]): void;
  triggerFileDrop(paths: string[]): void;
  triggerOpenDocuments(paths: string[]): void;
  /** The app's entry in the right-click menu, and picking it. */
  contextMenuItem: ContextMenuItem | null;
  pickContextMenuItem(): void;
  triggerExternalChange(path: string, content: string): void;
  triggerExternalPdfChange(path: string, newSha256?: string): void;
  /** Makes the next Reload PDF, Clear Overlay or Keep Overlay fail. */
  failNextPdfReload(message: string): void;
  setNextOpenPath(path: string | null): void;
  setNextOpenPdfPath(path: string | null): void;
  setNextOpenImagePath(path: string | null): void;
  setNextSavePath(path: string | null): void;
  setNextSavePdfPath(path: string | null): void;
  triggerWindowCloseRequest(): Promise<boolean>;
  windowActions: Array<"minimize" | "toggleMaximize" | "close">;
  fullscreenStates: boolean[];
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
    return page.textSpans.map((s) => ({ ...s, rect: { ...s.rect } }));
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

/** The page as it looks with the text edits on it, which is what search and Extract Pages use. */
function withTextEdits(
  page: FakePdfPage,
  pageIndex: number,
  textEdits: PdfTextEdit[],
): FakePdfPage {
  const edits = textEdits.filter((edit) => edit.pageIndex === pageIndex);
  if (edits.length === 0) return page;
  const textBlocks = defaultTextBlocksForPage(page, pageIndex);
  for (const edit of edits) {
    const target = textBlocks.find((b) => b.objectIndex === edit.objectIndex);
    if (target) target.text = edit.text;
  }
  return {
    ...page,
    textBlocks,
    textSpans: undefined,
    text: textBlocks.map((b) => b.text).join("\n"),
  };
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
  const contextMenuHandlers = new Set<() => void>();
  const openDocumentHandlers: Array<(paths: string[]) => void> = [];
  const externalChangeHandlers: Array<(change: ExternalMarkdownChange) => void> = [];
  const externalPdfChangeHandlers: Array<(change: ExternalPdfChange) => void> = [];
  const windowCloseRequestHandlers: Array<() => Promise<boolean> | boolean> = [];
  const themeChanges: Theme[] = [];
  const reopenLastSessionChanges: boolean[] = [];
  const autoSaveChanges: boolean[] = [];
  const recoverySnapshots: RecoverySnapshot[] = [];
  const sessionSaves: SessionState[] = [];
  const lastPages: Record<string, number> = { ...options.initialLastPages };
  const lastPageSaves: FakeIpcController["lastPageSaves"] = [];
  const unwatchedPaths: string[] = [];
  const renderedPdfPages: FakePdfRenderCall[] = [];
  const savedPdfOverlays: FakePdfOverlaySaveCall[] = [];
  const embeddedPdfDocuments: FakePdfEmbedCall[] = [];
  const keptPdfOverlays: FakePdfOverlaySaveCall[] = [];
  const savedPdfCopies: FakePdfCopySaveCall[] = [];
  const clearedPdfOverlays: string[] = [];
  const pdfOverlays = new Map<
    string,
    { savedSha256: string; data: PdfOverlayData }
  >();
  let shaSeq = 1;
  let nextPdfReloadError: string | null = null;
  function throwPdfReloadError(): void {
    const message = nextPdfReloadError;
    nextPdfReloadError = null;
    if (message !== null) throw new Error(message);
  }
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
  const printedPdfDocuments: FakeIpcController["printedPdfDocuments"] = [];
  const exportedMarkdownPdfs: FakeMarkdownPdfExportCall[] = [];
  const printedMarkdownDocuments: FakeMarkdownPrintCall[] = [];
  const sharedDocuments: FakeShareCall[] = [];
  const revealedPaths: string[] = [];
  const openedExternalUrls: string[] = [];
  const openedCustomTemplatesDirs: string[] = [];
  const customTemplatesDir =
    options.customTemplatesDir ?? "C:\\Users\\Test\\AppData\\Roaming\\JazzDocs\\templates";
  let markdownTemplates: MarkdownTemplateInfo[] = options.markdownTemplates
    ? options.markdownTemplates.map((t) => ({ ...t }))
    : [
        {
          id: "builtin:ai-agents/agents.md",
          name: "AGENTS.md (Project Rules)",
          category: "AI & Agent Workflows",
          description:
            "Repo overview, tech stack, build/test commands, coding conventions, and boundaries.",
          defaultFilename: "AGENTS.md",
          source: "builtin",
          body: "# AGENTS.md — {{title}}\n\n_Last updated: {{date}}_\n\n## Overview\n",
        },
        {
          id: "builtin:specs-planning/feature-spec-prd.md",
          name: "Feature Spec / PRD",
          category: "Specs & Planning",
          description:
            "Context, user-visible behavior, Out of Scope fence, acceptance criteria, and approval status.",
          defaultFilename: "feature-spec.md",
          source: "builtin",
          body: "# Feature Spec: {{title}}\n\n- **Date:** {{date}}\n",
        },
        {
          id: "builtin:everyday-notes/meeting-notes.md",
          name: "Meeting Notes",
          category: "Everyday & General Notes",
          description:
            "Date, attendees, agenda, key decisions, and action items with owners and due dates.",
          defaultFilename: "meeting-notes.md",
          source: "builtin",
          body: "# {{title}}\n\n- **Date:** {{date}}\n\n## Action Items\n- [ ] Follow up\n",
        },
      ];
  const windowActions: Array<"minimize" | "toggleMaximize" | "close"> = [];
  const fullscreenStates: boolean[] = [];

  let nextPdfId = 1;
  const openPdfMap = new Map<
    string,
    {
      path: string;
      fixture: FakePdfFixture;
      basePages: FakePdfPage[];
      livePages: FakePdfPage[];
      textEdits: PdfTextEdit[];
      /** The version on disk that the open PDF Document was loaded from. */
      editedSha: string;
    }
  >();

  function cloneFakePages(pages: FakePdfPage[]): FakePdfPage[] {
    return pages.map((p) => ({
      ...p,
      ...(p.textSpans
        ? { textSpans: p.textSpans.map((s) => ({ ...s, rect: { ...s.rect } })) }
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
    lastPageSaves,
    unwatchedPaths,
    renderedPdfPages,
    savedPdfOverlays,
    embeddedPdfDocuments,
    keptPdfOverlays,
    savedPdfCopies,
    clearedPdfOverlays,
    appliedPdfTextEdits,
    extractedPdfs,
    closedPdfDocIds,
    printedPdfDocuments,
    exportedMarkdownPdfs,
    printedMarkdownDocuments,
    sharedDocuments,
    revealedPaths,
    openedExternalUrls,
    openedCustomTemplatesDirs,
    lastSaveMarkdownDefaultName: null,
    lastSavePdfDefaultName: null,
    newWindowCalls: 0,
    defaultAppsSettingsCalls: 0,
    setMarkdownTemplates(next: MarkdownTemplateInfo[]) {
      markdownTemplates = next.map((t) => ({ ...t }));
    },
    windowActions,
    fullscreenStates,
    triggerFileDrop(paths: string[]) {
      for (const h of dropHandlers) h(paths);
    },
    contextMenuItem: null,
    pickContextMenuItem() {
      for (const h of contextMenuHandlers) h();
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
      for (const [docId, entry] of openPdfMap) {
        if (entry.path !== path) continue;
        for (const h of externalPdfChangeHandlers) h({ docId });
      }
    },
    failNextPdfReload(message: string) {
      nextPdfReloadError = message;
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
    async triggerWindowCloseRequest(): Promise<boolean> {
      for (const handler of windowCloseRequestHandlers) {
        const allow = await handler();
        if (!allow) {
          return false;
        }
      }
      windowActions.push("close");
      return true;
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
      for (const tab of cloned.tabs) {
        const entry = tab.kind === "pdf" && tab.docId ? openPdfMap.get(tab.docId) : null;
        if (tab.kind === "pdf" && entry) {
          tab.editedVersion = { sha256: entry.editedSha, base: null };
        }
      }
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
    async clearRecentDocuments(): Promise<void> {
      recent = [];
    },
    async getLastPage(path: string): Promise<number | null> {
      return lastPages[path] ?? null;
    },
    async saveLastPage(path: string, page: number): Promise<void> {
      lastPages[path] = page;
      lastPageSaves.push({ path, page });
    },
    async createMarkdownDocument(): Promise<MarkdownDocument> {
      return {
        path: null,
        title: "Untitled.md",
        content: "",
      };
    },
    async listMarkdownTemplates(): Promise<MarkdownTemplateCatalog> {
      return {
        templates: markdownTemplates.map((t) => ({ ...t })),
        customDir: customTemplatesDir,
      };
    },
    async createMarkdownFromTemplate(
      templateId: string,
      targetPath: string,
      title: string | null,
      date: string | null,
      allowOverwrite: boolean,
    ): Promise<CreateFromTemplateResult> {
      const tpl = markdownTemplates.find((t) => t.id === templateId);
      if (!tpl) {
        throw new Error(`Markdown template not found: ${templateId}`);
      }
      if (!allowOverwrite && targetPath in files) {
        const dotIdx = targetPath.lastIndexOf(".");
        const stem = dotIdx > 0 ? targetPath.slice(0, dotIdx) : targetPath;
        const ext = dotIdx > 0 ? targetPath.slice(dotIdx) : ".md";
        let n = 2;
        let suggestedPath = `${stem}-${n}${ext}`;
        while (suggestedPath in files) {
          n += 1;
          suggestedPath = `${stem}-${n}${ext}`;
        }
        return {
          status: "alreadyExists",
          path: targetPath,
          suggestedPath,
        };
      }
      const resolvedTitle =
        title?.trim() ||
        titleFromPath(targetPath).replace(/\.(md|markdown)$/i, "");
      const resolvedDate = date?.trim() || "2026-01-01";
      const content = tpl.body
        .replaceAll("{{title}}", resolvedTitle)
        .replaceAll("{{date}}", resolvedDate);
      files[targetPath] = content;
      recordRecent(targetPath, "markdown");
      return {
        status: "created",
        document: {
          path: targetPath,
          title: titleFromPath(targetPath),
          content,
        },
      };
    },
    async saveMarkdownTemplate(
      templateId: string | null,
      draft: MarkdownTemplateDraft,
      allowReplace: boolean,
    ): Promise<SaveTemplateResult> {
      const edited = markdownTemplates.find((t) => t.id === templateId);
      if (templateId !== null && edited?.source !== "custom") {
        throw new Error(`Custom template not found: ${templateId}`);
      }
      const other = markdownTemplates.find(
        (t) =>
          t.source === "custom" &&
          t.id !== templateId &&
          t.name.toLowerCase() === draft.name.toLowerCase(),
      );
      if (other && !allowReplace) return { status: "alreadyExists", name: other.name };
      const saved: MarkdownTemplateInfo = {
        ...draft,
        id: `custom:${draft.name}.md`,
        defaultFilename: `${draft.name}.md`,
        source: "custom",
      };
      markdownTemplates = [
        ...markdownTemplates.filter((t) => t !== edited && t !== other),
        saved,
      ];
      return { status: "saved", templateId: saved.id };
    },
    async deleteMarkdownTemplate(templateId: string): Promise<void> {
      markdownTemplates = markdownTemplates.filter((t) => t.id !== templateId);
    },
    async openCustomTemplatesDir(): Promise<string> {
      openedCustomTemplatesDirs.push(customTemplatesDir);
      return customTemplatesDir;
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
    async saveMarkdownDocument(
      path: string,
      content: string,
      expectedContent: string | null,
    ): Promise<SaveMarkdownResult> {
      const current = files[path];
      if (
        expectedContent !== null &&
        current !== undefined &&
        current !== expectedContent &&
        current !== content
      ) {
        return { status: "conflict", path, content: current };
      }
      files[path] = content;
      recordRecent(path, "markdown");
      return {
        status: "saved",
        document: { path, title: titleFromPath(path), content },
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
        editedSha: pdfOverlays.get(path)?.savedSha256 ?? getPdfSha256(path),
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
          overlayDamaged: fixture.overlayDamaged ?? false,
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
      entry.livePages.forEach((sourcePage, pageIndex) => {
        const page = withTextEdits(sourcePage, pageIndex, entry.textEdits);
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
    async getPdfPageText(docId: string, pageIndex: number): Promise<PdfTextSpan[]> {
      const entry = openPdfMap.get(docId);
      if (!entry) {
        throw new Error(`PDF Document '${docId}' is not open`);
      }
      const page = entry.livePages[pageIndex];
      if (!page) {
        throw new Error(`Page index ${pageIndex} out of bounds`);
      }
      return defaultTextSpansForPage(withTextEdits(page, pageIndex, entry.textEdits));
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
      // Mirror Rust pages.rs: the document is put together again from pages without text edits.
      entry.textEdits = [];
      return toPageDimensions(nextPages);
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
        return { ...withTextEdits(page, idx, entry.textEdits) };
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
      return defaultTextBlocksForPage(
        withTextEdits(page, pageIndex, entry.textEdits),
        pageIndex,
      );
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
      pdfOverlays.set(entry.path, { savedSha256: entry.editedSha, data: cloned });
      savedPdfOverlays.push({
        docId,
        path: entry.path,
        data: cloneOverlayData(cloned),
      });
      return makeOverlaySnapshot(cloned, currentSha, entry.editedSha);
    },
    async embedPdfDocument(
      docId: string,
      data: PdfOverlayData,
    ): Promise<EmbedPdfResult> {
      const entry = openPdfMap.get(docId);
      if (!entry) {
        throw new Error(`PDF Document '${docId}' is not open`);
      }
      if (getPdfSha256(entry.path) !== entry.editedSha) {
        return { status: "conflict" };
      }
      const cloned = cloneOverlayData(data);
      if (cloned.pageSpecs && cloned.pageSpecs.length > 0) {
        await controller.ipc.applyPdfPagePlan(docId, cloned.pageSpecs);
      } else {
        // Mirror Rust worker.rs: when pageSpecs is null, embed starts from the on-disk base pages.
        entry.livePages = cloneFakePages(entry.basePages);
      }
      entry.livePages = entry.livePages.map((page, pageIndex) =>
        withTextEdits(page, pageIndex, cloned.textEdits),
      );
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
      entry.editedSha = nextSha;
      pdfOverlays.delete(entry.path);
      embeddedPdfDocuments.push({
        docId,
        path: entry.path,
        data: cloneOverlayData(cloned),
        pages: cloneFakePages(entry.livePages),
      });
      return {
        status: "embedded",
        document: makePdfDocumentInfo(docId, entry, null),
      };
    },
    async resumePdfEdits(
      docId: string,
      editedVersion: PdfEditedVersion,
    ): Promise<boolean> {
      const entry = openPdfMap.get(docId);
      if (!entry) {
        throw new Error(`PDF Document '${docId}' is not open`);
      }
      entry.editedSha = editedVersion.sha256;
      return getPdfSha256(entry.path) !== editedVersion.sha256;
    },
    async keepPdfOverlay(
      docId: string,
      data: PdfOverlayData,
    ): Promise<PdfDocumentInfo> {
      const entry = openPdfMap.get(docId);
      if (!entry) {
        throw new Error(`PDF Document '${docId}' is not open`);
      }
      throwPdfReloadError();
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
      entry.editedSha = currentSha;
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
      if (pathsEqual(entry.path, outputPath)) {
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
      throwPdfReloadError();
      entry.editedSha = getPdfSha256(entry.path);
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
    async printPdfDocument(docId: string, data: PdfOverlayData): Promise<PrintPdfResult> {
      if (!openPdfMap.has(docId)) {
        throw new Error(`PDF Document '${docId}' is not open`);
      }
      if (options.printPdfConflict) return { status: "conflict" };
      printedPdfDocuments.push({ docId, data });
      return {
        status: "printed",
        unsupportedCharacters: options.unsupportedCharacters ?? [],
      };
    },
    async exportMarkdownToPdf(
      content: string,
      sourcePath: string | null,
      outputPath: string,
    ): Promise<MarkdownPdfReport> {
      exportedMarkdownPdfs.push({ content, sourcePath, outputPath });
      return { unsupportedCharacters: options.unsupportedCharacters ?? [] };
    },
    async printMarkdownDocument(
      content: string,
      sourcePath: string | null,
      title: string,
    ): Promise<MarkdownPdfReport> {
      printedMarkdownDocuments.push({ content, sourcePath, title });
      return { unsupportedCharacters: options.unsupportedCharacters ?? [] };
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
          hint: "Document copied. Press Ctrl+V in Gmail to attach.",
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
    async revealInExplorer(path: string): Promise<void> {
      revealedPaths.push(path);
    },
    async openExternalUrl(url: string): Promise<void> {
      openedExternalUrls.push(url);
    },
    async openDefaultAppsSettings(): Promise<void> {
      controller.defaultAppsSettingsCalls += 1;
    },
    async isDefaultApp(): Promise<boolean> {
      return options.isDefaultApp ?? false;
    },
    async pickOpenPdfPath(): Promise<string | null> {
      return nextOpenPdfPath;
    },
    async pickOpenImagePath(): Promise<string | null> {
      return nextOpenImagePath;
    },
    async pickSaveMarkdownPath(defaultFileName: string): Promise<string | null> {
      controller.lastSaveMarkdownDefaultName = defaultFileName;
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
    async setContextMenuItem(item: ContextMenuItem | null): Promise<void> {
      controller.contextMenuItem = item;
    },
    async onContextMenuItem(handler: () => void): Promise<() => void> {
      contextMenuHandlers.add(handler);
      return () => contextMenuHandlers.delete(handler);
    },
    async openNewWindow(): Promise<void> {
      controller.newWindowCalls += 1;
    },
    isSecondaryWindow(): boolean {
      return isSecondary;
    },
    resolveAssetUrl(path: string): string {
      return `http://localimage.localhost/${encodeURIComponent(path)}`;
    },
    async minimizeWindow(): Promise<void> {
      windowActions.push("minimize");
    },
    async toggleMaximizeWindow(): Promise<void> {
      windowActions.push("toggleMaximize");
    },
    async setFullscreen(fullscreen: boolean): Promise<void> {
      fullscreenStates.push(fullscreen);
    },
    async onWindowCloseRequested(
      handler: () => Promise<boolean> | boolean,
    ): Promise<() => void> {
      windowCloseRequestHandlers.push(handler);
      return () => {
        const idx = windowCloseRequestHandlers.indexOf(handler);
        if (idx >= 0) windowCloseRequestHandlers.splice(idx, 1);
      };
    },
    async closeWindow(): Promise<void> {
      windowActions.push("close");
    },
  };

  return controller;
}
