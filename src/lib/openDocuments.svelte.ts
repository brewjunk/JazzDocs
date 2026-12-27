import type { AppHost } from "./appHost";
import type {
  ExternalMarkdownChange,
  ExternalPdfChange,
  MarkdownDocument,
  PdfDocumentInfo,
} from "./ipc";
import { applyDiskChange, type MarkdownTabState } from "./markdownTabState";
import { pathsEqual } from "./paths";
import { PdfDocumentSession } from "./pdfSession.svelte";

export interface MarkdownTab extends MarkdownTabState {
  kind: "markdown";
  id: string;
  path: string | null;
  title: string;
}

export interface PdfTab {
  kind: "pdf";
  id: string;
  session: PdfDocumentSession;
}

export type OpenDocumentTab = MarkdownTab | PdfTab;

export interface LoadedDocument {
  id: string;
  path: string | null;
  /** False for a PDF Document that still needs its password. */
  opened: boolean;
}

export function tabPath(tab: OpenDocumentTab): string | null {
  return tab.kind === "markdown" ? tab.path : tab.session.path;
}

export function tabTitle(tab: OpenDocumentTab): string {
  return tab.kind === "markdown" ? tab.title : tab.session.title;
}

export function isTabDirty(tab: OpenDocumentTab): boolean {
  if (tab.kind === "markdown") {
    return tab.content !== tab.diskContent;
  }
  return (
    tab.session.isDirty ||
    (tab.session.locked && tab.session.deferredRecoveryOverlay !== null)
  );
}

export function isPdfPath(path: string): boolean {
  return path.toLowerCase().endsWith(".pdf");
}

/** The Documents that are open in this window, and which one is shown. */
export class OpenDocuments {
  private readonly host: AppHost;
  private readonly closedListeners: Array<(id: string) => void> = [];
  private nextTabSeq = 1;

  private tabs = $state<OpenDocumentTab[]>([]);
  private shownId = $state<string | null>(null);

  readonly active = $derived.by(() => this.tabs.find((t) => t.id === this.shownId) ?? null);
  readonly activeMarkdown = $derived.by(() =>
    this.active?.kind === "markdown" ? this.active : null,
  );
  readonly activePdf = $derived.by(() => (this.active?.kind === "pdf" ? this.active : null));

  constructor(host: AppHost) {
    this.host = host;
  }

  get all(): readonly OpenDocumentTab[] {
    return this.tabs;
  }

  get activeId(): string | null {
    return this.shownId;
  }

  find(id: string): OpenDocumentTab | undefined {
    return this.tabs.find((t) => t.id === id);
  }

  findByPath(path: string): OpenDocumentTab | undefined {
    return this.tabs.find((t) => {
      const p = tabPath(t);
      return p !== null && pathsEqual(p, path);
    });
  }

  /** Shows a tab. Text the user is typing belongs to the tab they leave, so it is kept first. */
  activate(id: string): void {
    if (id !== this.shownId) void this.host.commitPendingEdits();
    this.shownId = id;
  }

  /** Adds a tab for a Markdown Document without showing it. */
  addMarkdown(doc: MarkdownDocument, restored?: MarkdownTabState): string {
    const id = this.newId();
    this.tabs.push({
      kind: "markdown",
      id,
      path: doc.path,
      title: doc.title,
      content: doc.content,
      diskContent: doc.content,
      externalChangeContent: null,
      recovered: false,
      ...restored,
    });
    return id;
  }

  /**
   * Reads a Document and adds a tab for it without showing it. Returns null when the window is
   * gone by the time it is read.
   */
  async load(path: string, isDisposed?: () => boolean): Promise<LoadedDocument | null> {
    const { ipc } = this.host;
    if (isPdfPath(path)) {
      const result = await ipc.openPdfDocument(path);
      if (isDisposed?.()) {
        if (result.status === "opened") {
          void ipc.closePdfDocument(result.document.docId);
        }
        return null;
      }
      if (result.status === "opened") {
        return {
          id: this.addPdf(this.openedSession(result.document)),
          path: result.document.path,
          opened: true,
        };
      }
      const locked = PdfDocumentSession.fromLocked(
        result.path,
        result.title,
        result.incorrectPassword,
        this.sessionOptions(),
      );
      return { id: this.addPdf(locked), path: result.path, opened: false };
    }

    const doc = await ipc.openMarkdownDocument(path);
    if (isDisposed?.()) {
      if (doc.path) {
        void ipc.unwatchMarkdownDocument(doc.path);
      }
      return null;
    }
    return { id: this.addMarkdown(doc), path: doc.path, opened: true };
  }

  /** Shows a Markdown Document that was just created, which may replace one that is open. */
  showCreated(doc: MarkdownDocument): void {
    const existing = this.tabs.find(
      (t): t is MarkdownTab =>
        t.kind === "markdown" &&
        t.path !== null &&
        doc.path !== null &&
        pathsEqual(t.path, doc.path),
    );
    if (existing) {
      existing.title = doc.title;
      existing.content = doc.content;
      existing.diskContent = doc.content;
      existing.externalChangeContent = null;
      existing.recovered = false;
      this.activate(existing.id);
    } else {
      this.activate(this.addMarkdown(doc));
    }
    this.persistSession();
  }

  /** Closes a tab at once, whether or not it has unsaved changes. */
  close(id: string): void {
    this.host.closeMenu();
    const idx = this.tabs.findIndex((t) => t.id === id);
    if (idx < 0) return;
    const [closed] = this.tabs.splice(idx, 1);
    if (closed.kind === "markdown") {
      this.unwatchIfUnused(closed.path);
    } else {
      this.releasePdf(closed);
    }
    if (this.shownId === id) {
      const next = this.tabs[Math.min(idx, this.tabs.length - 1)] ?? null;
      this.shownId = next ? next.id : null;
    }
    for (const listener of this.closedListeners) listener(id);
    this.persistSession();
  }

  /** Calls `listener` with the id of each tab that has closed. */
  onClosed(listener: (id: string) => void): void {
    this.closedListeners.push(listener);
  }

  /** Lets go of every Document because the window closes. The tabs stay in view until then. */
  releaseAll(): void {
    for (const tab of this.tabs) {
      if (tab.kind === "pdf") {
        this.releasePdf(tab);
      } else if (tab.path) {
        void this.host.ipc.unwatchMarkdownDocument(tab.path);
      }
    }
  }

  unwatchIfUnused(path: string | null): void {
    if (
      path &&
      !this.tabs.some((t) => t.kind === "markdown" && t.path !== null && pathsEqual(t.path, path))
    ) {
      void this.host.ipc.unwatchMarkdownDocument(path);
    }
  }

  /** Remembers what is open for Reopen Last Session. */
  persistSession(): void {
    const { ipc } = this.host;
    const openPaths = this.tabs.map((t) => tabPath(t)).filter((p): p is string => p !== null);
    if (ipc.isSecondaryWindow() && openPaths.length === 0) return;
    const current = this.shownId === null ? undefined : this.find(this.shownId);
    const activePath = current ? tabPath(current) : null;
    ipc.saveSession({ openPaths, activePath }).catch(() => {
      // Saved again with the next change.
    });
  }

  /** Takes in a new version on disk, except in the tab that has just saved it. */
  takeInMarkdownChange(change: ExternalMarkdownChange, savedTab?: MarkdownTab): void {
    for (const tab of this.tabs) {
      if (tab.kind !== "markdown" || tab.id === savedTab?.id) continue;
      if (tab.path === null || !pathsEqual(tab.path, change.path)) continue;
      applyDiskChange(tab, change.content);
    }
  }

  takeInPdfChange(change: ExternalPdfChange): void {
    for (const tab of this.tabs) {
      if (tab.kind === "pdf" && tab.session.docId === change.docId) {
        tab.session.markExternalChange();
      }
    }
  }

  private newId(): string {
    return `tab-${this.nextTabSeq++}`;
  }

  private addPdf(session: PdfDocumentSession): string {
    const id = this.newId();
    this.tabs.push({ kind: "pdf", id, session });
    return id;
  }

  private openedSession(doc: PdfDocumentInfo): PdfDocumentSession {
    return PdfDocumentSession.fromOpened(doc, this.sessionOptions());
  }

  private sessionOptions() {
    return { ipc: this.host.ipc, onError: this.host.showError };
  }

  private releasePdf(tab: PdfTab): void {
    tab.session.dispose();
    if (tab.session.docId) {
      void this.host.ipc.closePdfDocument(tab.session.docId);
    }
  }
}
