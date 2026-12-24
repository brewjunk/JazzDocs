export type Theme = "light" | "dark";

export interface AppPreferences {
  theme: Theme;
  reopenLastSession: boolean;
}

export interface SessionState {
  openPaths: string[];
  activePath: string | null;
}

export interface RecentDocument {
  path: string;
  title: string;
  kind: "markdown";
}

export interface MarkdownDocument {
  path: string | null;
  title: string;
  content: string;
}

export interface ExternalMarkdownChange {
  path: string;
  content: string;
}

export interface JazzDocsIpc {
  getPreferences(): Promise<AppPreferences>;
  setTheme(theme: Theme): Promise<AppPreferences>;
  setReopenLastSession(enabled: boolean): Promise<AppPreferences>;
  getSession(): Promise<SessionState>;
  saveSession(session: SessionState): Promise<SessionState>;
  listRecentDocuments(): Promise<RecentDocument[]>;
  createMarkdownDocument(): Promise<MarkdownDocument>;
  openMarkdownDocument(path: string): Promise<MarkdownDocument>;
  saveMarkdownDocument(path: string, content: string): Promise<MarkdownDocument>;
  unwatchMarkdownDocument(path: string): Promise<void>;
  onExternalMarkdownChange(
    handler: (change: ExternalMarkdownChange) => void,
  ): Promise<() => void>;
  pickOpenMarkdownPath(): Promise<string | null>;
  pickSaveMarkdownPath(defaultFileName: string): Promise<string | null>;
  onFileDrop(handler: (paths: string[]) => void): Promise<() => void>;
  openNewWindow(): Promise<void>;
  isSecondaryWindow(): boolean;
  resolveAssetUrl(path: string): string;
  minimizeWindow(): Promise<void>;
  toggleMaximizeWindow(): Promise<void>;
  closeWindow(): Promise<void>;
}
