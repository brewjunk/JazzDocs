import { type AppHost, formatError } from "./appHost";
import { isPdfPath, type OpenDocuments, type PdfTab } from "./openDocuments.svelte";
import type { RecentDocuments } from "./recentDocuments.svelte";

/** The Document that is being opened, for the loading screen. */
export interface OpeningDocument {
  title: string;
  path: string;
  /** From 0 to 100. */
  progress: number;
}

interface OpeningModules {
  documents: OpenDocuments;
  recent: RecentDocuments;
  /** The user has opened a PDF Document that was not open yet. It may still be locked. */
  onPdfOpened?: (tabId: string) => void;
}

function fileNameFromPath(path: string): string {
  const normalized = path.replaceAll("\\", "/");
  return normalized.split("/").pop() || path;
}

function isJsdomEnvironment(): boolean {
  return (
    typeof navigator !== "undefined" && navigator.userAgent.toLowerCase().includes("jsdom")
  );
}

/** Opens Documents that the user asks for, and shows how far that is. */
export class DocumentOpening {
  private readonly host: AppHost;
  private readonly modules: OpeningModules;
  private opening = $state<OpeningDocument | null>(null);
  private progressTimer: ReturnType<typeof setInterval> | null = null;
  private requestSeq = 0;

  constructor(host: AppHost, modules: OpeningModules) {
    this.host = host;
    this.modules = modules;
  }

  get current(): OpeningDocument | null {
    return this.opening;
  }

  /** Shows a Document, and opens it first unless a tab has it already. */
  async open(path: string): Promise<void> {
    const { closeMenu, showError } = this.host;
    const { documents, recent } = this.modules;
    closeMenu();
    showError(null);
    const existing = documents.findByPath(path);
    if (existing) {
      documents.activate(existing.id);
      documents.persistSession();
      return;
    }

    const requestSeq = ++this.requestSeq;
    const openStartedAt = Date.now();
    this.showProgress(path, requestSeq);

    try {
      // Yield one frame in the real browser so the loading overlay paints immediately
      // before IPC work saturates the UI thread.
      if (!isJsdomEnvironment() && typeof requestAnimationFrame !== "undefined") {
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      }

      const loaded = await documents.load(path);
      if (!loaded) return;
      documents.activate(loaded.id);
      documents.persistSession();
      if (isPdfPath(path)) this.modules.onPdfOpened?.(loaded.id);
      if (loaded.opened) await recent.refresh();
      if (requestSeq === this.requestSeq && this.opening) {
        this.stopTimer();
        this.opening = { ...this.opening, progress: 100 };
        const elapsedMs = Date.now() - openStartedAt;
        if (!isJsdomEnvironment() && (isPdfPath(path) || elapsedMs >= 80)) {
          await new Promise<void>((resolve) => setTimeout(resolve, 140));
        }
      }
    } catch (err) {
      showError(formatError(err));
    } finally {
      if (requestSeq === this.requestSeq) {
        this.stopTimer();
        this.opening = null;
      }
    }
  }

  /** Opens a PDF Document that is locked with the password that the user typed. */
  async unlock(tab: PdfTab, password: string): Promise<void> {
    const { ipc, showError } = this.host;
    try {
      showError(null);
      const result = await ipc.openPdfDocument(tab.session.path, password);
      if (!this.modules.documents.find(tab.id)) {
        if (result.status === "opened") {
          void ipc.closePdfDocument(result.document.docId);
        }
        return;
      }
      if (result.status === "opened") {
        await tab.session.unlockWithDocument(result.document);
        await this.modules.recent.refresh();
      } else {
        tab.session.markIncorrectPassword();
      }
    } catch (err) {
      showError(formatError(err));
    }
  }

  dispose(): void {
    this.stopTimer();
  }

  /** Eases smoothly toward 92% while the backend opens PDFium or parses the Document. */
  private showProgress(path: string, requestSeq: number): void {
    this.stopTimer();
    this.opening = { title: fileNameFromPath(path), path, progress: 14 };
    this.progressTimer = setInterval(() => {
      if (!this.opening || requestSeq !== this.requestSeq) {
        this.stopTimer();
        return;
      }
      const { progress } = this.opening;
      const remaining = 92 - progress;
      if (remaining > 0.5) {
        this.opening = {
          ...this.opening,
          progress: Math.min(92, progress + Math.max(1.5, remaining * 0.22)),
        };
      }
    }, 80);
  }

  private stopTimer(): void {
    if (this.progressTimer !== null) {
      clearInterval(this.progressTimer);
      this.progressTimer = null;
    }
  }
}
