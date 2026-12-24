export type Theme = "light" | "dark";

export interface AppPreferences {
  theme: Theme;
}

export interface RecentDocument {
  path: string;
  title: string;
  kind: "markdown" | "pdf";
}

export interface MarkdownDocument {
  path: string | null;
  title: string;
  content: string;
}

export interface JazzDocsIpc {
  getPreferences(): Promise<AppPreferences>;
  setTheme(theme: Theme): Promise<AppPreferences>;
  listRecentDocuments(): Promise<RecentDocument[]>;
  createMarkdownDocument(): Promise<MarkdownDocument>;
  openMarkdownDocument(path: string): Promise<MarkdownDocument>;
  saveMarkdownDocument(path: string, content: string): Promise<MarkdownDocument>;
  pickOpenMarkdownPath(): Promise<string | null>;
  pickSaveMarkdownPath(defaultFileName: string): Promise<string | null>;
  onFileDrop(handler: (paths: string[]) => void): Promise<() => void>;
  minimizeWindow(): Promise<void>;
  toggleMaximizeWindow(): Promise<void>;
  closeWindow(): Promise<void>;
}
