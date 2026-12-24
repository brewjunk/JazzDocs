import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open, save } from "@tauri-apps/plugin-dialog";
import type {
  AppPreferences,
  JazzDocsIpc,
  MarkdownDocument,
  RecentDocument,
  Theme,
} from "./ipc";

export function createTauriIpc(): JazzDocsIpc {
  return {
    getPreferences() {
      return invoke<AppPreferences>("get_preferences");
    },
    setTheme(theme: Theme) {
      return invoke<AppPreferences>("set_theme", { theme });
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
    async pickOpenMarkdownPath() {
      const selected = await open({
        multiple: false,
        directory: false,
        filters: [{ name: "Markdown Document", extensions: ["md", "markdown"] }],
      });
      return typeof selected === "string" ? selected : null;
    },
    async pickSaveMarkdownPath(defaultFileName: string) {
      const selected = await save({
        defaultPath: defaultFileName,
        filters: [{ name: "Markdown Document", extensions: ["md"] }],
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
