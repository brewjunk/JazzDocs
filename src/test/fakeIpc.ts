import type {
  AppPreferences,
  JazzDocsIpc,
  MarkdownDocument,
  RecentDocument,
  Theme,
} from "../lib/ipc";

export interface FakeIpcOptions {
  initialTheme?: Theme;
  initialRecent?: RecentDocument[];
  files?: Record<string, string>;
  nextOpenPath?: string | null;
  nextSavePath?: string | null;
}

export interface FakeIpcController {
  ipc: JazzDocsIpc;
  savedFiles: Record<string, string>;
  themeChanges: Theme[];
  triggerFileDrop(paths: string[]): void;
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
  const files: Record<string, string> = { ...(options.files ?? {}) };
  let recent: RecentDocument[] = [...(options.initialRecent ?? [])];
  let nextOpenPath: string | null = options.nextOpenPath ?? null;
  let nextSavePath: string | null = options.nextSavePath ?? null;
  const dropHandlers: Array<(paths: string[]) => void> = [];
  const themeChanges: Theme[] = [];
  const windowActions: Array<"minimize" | "toggleMaximize" | "close"> = [];

  function recordRecent(path: string) {
    const entry: RecentDocument = {
      path,
      title: titleFromPath(path),
      kind: path.toLowerCase().endsWith(".pdf") ? "pdf" : "markdown",
    };
    recent = [entry, ...recent.filter((r) => r.path !== path)].slice(0, 10);
  }

  const ipc: JazzDocsIpc = {
    async getPreferences(): Promise<AppPreferences> {
      return { theme };
    },
    async setTheme(next: Theme): Promise<AppPreferences> {
      theme = next;
      themeChanges.push(next);
      return { theme };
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

  return {
    ipc,
    savedFiles: files,
    themeChanges,
    windowActions,
    triggerFileDrop(paths: string[]) {
      for (const h of dropHandlers) h(paths);
    },
    setNextOpenPath(path: string | null) {
      nextOpenPath = path;
    },
    setNextSavePath(path: string | null) {
      nextSavePath = path;
    },
  };
}
