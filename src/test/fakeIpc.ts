import type {
  AppPreferences,
  ExternalMarkdownChange,
  JazzDocsIpc,
  MarkdownDocument,
  RecentDocument,
  SessionState,
  Theme,
} from "../lib/ipc";

export interface FakeIpcOptions {
  initialTheme?: Theme;
  initialReopenLastSession?: boolean;
  initialSession?: SessionState;
  initialRecent?: RecentDocument[];
  files?: Record<string, string>;
  nextOpenPath?: string | null;
  nextSavePath?: string | null;
  isSecondaryWindow?: boolean;
}

export interface FakeIpcController {
  ipc: JazzDocsIpc;
  savedFiles: Record<string, string>;
  themeChanges: Theme[];
  reopenLastSessionChanges: boolean[];
  sessionSaves: SessionState[];
  unwatchedPaths: string[];
  newWindowCalls: number;
  triggerFileDrop(paths: string[]): void;
  triggerExternalChange(path: string, content: string): void;
  setNextOpenPath(path: string | null): void;
  setNextSavePath(path: string | null): void;
  windowActions: Array<"minimize" | "toggleMaximize" | "close">;
}

function titleFromPath(path: string): string {
  const normalized = path.replaceAll("\\", "/");
  const idx = normalized.lastIndexOf("/");
  return idx >= 0 ? normalized.slice(idx + 1) : normalized;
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
  let recent: RecentDocument[] = [...(options.initialRecent ?? [])];
  let nextOpenPath: string | null = options.nextOpenPath ?? null;
  let nextSavePath: string | null = options.nextSavePath ?? null;
  const isSecondary = options.isSecondaryWindow ?? false;
  const dropHandlers: Array<(paths: string[]) => void> = [];
  const externalChangeHandlers: Array<(change: ExternalMarkdownChange) => void> = [];
  const themeChanges: Theme[] = [];
  const reopenLastSessionChanges: boolean[] = [];
  const sessionSaves: SessionState[] = [];
  const unwatchedPaths: string[] = [];
  const windowActions: Array<"minimize" | "toggleMaximize" | "close"> = [];

  function recordRecent(path: string) {
    const entry: RecentDocument = {
      path,
      title: titleFromPath(path),
      kind: "markdown",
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
      recordRecent(path);
      return {
        path,
        title: titleFromPath(path),
        content: files[path],
      };
    },
    async saveMarkdownDocument(path: string, content: string): Promise<MarkdownDocument> {
      files[path] = content;
      recordRecent(path);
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
    async pickOpenMarkdownPath(): Promise<string | null> {
      return nextOpenPath;
    },
    async pickSaveMarkdownPath(_defaultFileName: string): Promise<string | null> {
      return nextSavePath;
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
