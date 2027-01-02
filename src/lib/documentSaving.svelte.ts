import { type AppHost, formatError } from "./appHost";
import type { EditCopyQuestion } from "./editCopyQuestion.svelte";
import { applyDiskChange, applySave } from "./markdownTabState";
import type {
  MarkdownTab,
  OpenDocuments,
  OpenDocumentTab,
  PdfTab,
} from "./openDocuments.svelte";
import { pathsEqual } from "./paths";
import type { PdfDocumentSession } from "./pdfSession.svelte";
import type { Preferences } from "./preferences.svelte";
import type { RecentDocuments } from "./recentDocuments.svelte";
import { SteadyDelay } from "./steadyDelay";
import { defaultCopyMarkdownFileName } from "./unsavedCloseGuard";

const AUTO_SAVE_DELAY_MS = 450;
const AUTO_SAVE_MAX_DELAY_MS = 2000;

interface SavingModules {
  documents: OpenDocuments;
  preferences: Preferences;
  recent: RecentDocuments;
  copyQuestion: EditCopyQuestion;
  /** Whether the window has started and is not closing. Auto-Save only works in between. */
  isRunning: () => boolean;
}

/**
 * Saves open Documents, on request and through Auto-Save. Create it while the app component
 * initializes.
 */
export class DocumentSaving {
  private readonly host: AppHost;
  private readonly modules: SavingModules;
  /** The last save of each Markdown Document. */
  private readonly markdownSaves = new Map<string, Promise<void>>();
  private readonly autoSaves = new Map<string, Promise<void>>();
  /** Counts finished Auto-Saves, so that what the user typed meanwhile is saved next. */
  private autoSaveRevision = $state(0);
  private readonly autoSaveDelay = new SteadyDelay(AUTO_SAVE_DELAY_MS, AUTO_SAVE_MAX_DELAY_MS);

  constructor(host: AppHost, modules: SavingModules) {
    this.host = host;
    this.modules = modules;
    modules.documents.onClosed((id) => this.markdownSaves.delete(id));
    $effect(() => this.scheduleAutoSave());
  }

  /**
   * Saves a Document. Asks for a path first when it has none, which the user may cancel, and
   * leaves it unsaved while the question about editing a copy has to be answered first.
   */
  async save(tab: OpenDocumentTab): Promise<void> {
    if (tab.kind === "pdf") {
      const session = await this.committedPdf(tab);
      if (!session) return;
      if (!this.modules.copyQuestion.askIfDue(tab)) await session.save();
    } else if (tab.path) {
      await this.saveMarkdown(tab);
    } else {
      await this.saveAs(tab);
    }
  }

  /** Saves a Markdown Document to the path that the user picks, and goes on with it there. */
  async saveAs(tab: MarkdownTab): Promise<void> {
    const targetPath = await this.host.ipc.pickSaveMarkdownPath(tab.title);
    if (targetPath) await this.saveMarkdown(tab, targetPath);
  }

  /** Writes a Markdown Document to another path that the user picks. Returns whether it did. */
  async copyMarkdown(tab: MarkdownTab): Promise<boolean> {
    const { ipc, showError } = this.host;
    const { documents, recent } = this.modules;
    const copyPath = await ipc.pickSaveMarkdownPath(
      defaultCopyMarkdownFileName(tab.title, tab.path !== null),
    );
    if (!copyPath) return false;
    if (tab.path !== null && pathsEqual(tab.path, copyPath)) {
      showError(
        "Choose a different path for Save a Copy, or use Save Now to update the original Document.",
      );
      return false;
    }
    try {
      showError(null);
      const savedCopy = await ipc.saveMarkdownDocument(copyPath, tab.content, null);
      if (savedCopy.status === "saved" && savedCopy.document.path) {
        const { path, content } = savedCopy.document;
        documents.takeInMarkdownChange({ path, content });
        documents.unwatch(path);
      }
      await recent.refresh();
      return true;
    } catch (err) {
      showError(formatError(err));
      return false;
    }
  }

  /**
   * A PDF Document, once it has everything the user is typing. The user may show another tab in
   * the meantime, so actions must go on with the result.
   */
  async committedPdf(
    tab: PdfTab | null = this.modules.documents.activePdf,
  ): Promise<PdfDocumentSession | null> {
    const { documents } = this.modules;
    if (!tab || tab.session.locked || !tab.session.docId) return null;
    if (documents.activeId === tab.id) await this.host.commitPendingEdits();
    return documents.find(tab.id) ? tab.session : null;
  }

  /**
   * Whether Auto-Save can save a Document without a decision by the user. That includes changes
   * recovered after an unclean exit, unless the Document on disk is a newer one.
   */
  canAutoSave(tab: OpenDocumentTab): boolean {
    if (tab.kind === "markdown") {
      return (
        tab.path !== null &&
        tab.content !== tab.diskContent &&
        tab.externalChangeContent === null
      );
    }
    const s = tab.session;
    return (
      !s.locked &&
      s.docId !== null &&
      !s.pageOperationBusy &&
      !s.changedOnDisk &&
      s.isDirty &&
      !this.modules.copyQuestion.isDue(tab)
    );
  }

  /** Whether Auto-Save is on and about to save this Document. */
  willAutoSave(tab: OpenDocumentTab): boolean {
    return this.modules.preferences.autoSave && this.canAutoSave(tab);
  }

  /** Auto-Saves a Document now instead of after the usual delay. */
  async autoSaveNow(tabId: string): Promise<void> {
    await this.autoSaves.get(tabId);
    const tab = this.modules.documents.find(tabId);
    if (tab && this.canAutoSave(tab)) await this.writeAutoSave(tab);
  }

  /** Waits for saves and for PDF edits that are not in their Document yet. */
  async settled(tabs: readonly OpenDocumentTab[]): Promise<void> {
    await Promise.all(
      tabs.map((t) =>
        t.kind === "pdf" ? t.session.changesApplied() : this.markdownSaves.get(t.id),
      ),
    );
  }

  /** Saves one after the other, so that a tab never takes its own save for a newer version. */
  private saveMarkdown(tab: MarkdownTab, newPath?: string): Promise<void> {
    const previous = this.markdownSaves.get(tab.id) ?? Promise.resolve();
    const save = previous.then(async () => {
      const targetPath = newPath ?? tab.path;
      if (targetPath) await this.writeMarkdown(tab, targetPath);
    });
    this.markdownSaves.set(tab.id, save);
    return save;
  }

  private async writeMarkdown(tab: MarkdownTab, targetPath: string): Promise<void> {
    const { ipc, showError } = this.host;
    const { documents, recent } = this.modules;
    try {
      showError(null);
      const previousPath = tab.path;
      const isNewPath = previousPath === null || !pathsEqual(previousPath, targetPath);
      const before = { ...tab };
      const result = await ipc.saveMarkdownDocument(
        targetPath,
        before.content,
        isNewPath ? null : before.diskContent,
      );
      if (result.status === "conflict") {
        applyDiskChange(tab, result.content);
        showError(
          `${tab.title} has newer changes on disk. Choose Reload, Keep mine or Save As first.`,
        );
        return;
      }
      const saved = result.document;
      tab.path = saved.path;
      tab.title = saved.title;
      applySave(tab, before, isNewPath);
      if (saved.path) {
        documents.takeInMarkdownChange({ path: saved.path, content: saved.content }, tab);
      }
      if (previousPath && isNewPath) {
        documents.unwatch(previousPath);
      }
      documents.persistSession();
      await recent.refresh();
    } catch (err) {
      showError(formatError(err));
    }
  }

  private writeAutoSave(tab: OpenDocumentTab): Promise<void> {
    return tab.kind === "markdown" ? this.saveMarkdown(tab) : tab.session.saveToOverlay();
  }

  /** Runs again with every edit, which starts the delay again. */
  private scheduleAutoSave(): (() => void) | undefined {
    const { documents, preferences, isRunning } = this.modules;
    if (!isRunning() || !preferences.autoSave) return;
    void this.autoSaveRevision;
    const dirtyTabs = documents.all.filter((tab) => this.canAutoSave(tab));
    // Read these so that Svelte tracks further edits of tabs that are dirty already.
    for (const tab of dirtyTabs) {
      void (tab.kind === "markdown" ? tab.content : tab.session.editRevision);
    }
    if (dirtyTabs.length === 0) {
      this.autoSaveDelay.reset();
      return;
    }

    const timer = window.setTimeout(() => {
      this.autoSaveDelay.reset();
      if (!isRunning() || !preferences.autoSave) return;
      for (const tab of dirtyTabs) {
        if (!this.canAutoSave(tab) || this.autoSaves.has(tab.id)) continue;
        const save = this.writeAutoSave(tab).finally(() => {
          this.autoSaves.delete(tab.id);
          this.autoSaveRevision += 1;
        });
        this.autoSaves.set(tab.id, save);
      }
    }, this.autoSaveDelay.next());
    return () => window.clearTimeout(timer);
  }
}
