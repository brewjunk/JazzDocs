import type { AppHost } from "./appHost";
import type { DocumentSaving } from "./documentSaving.svelte";
import type { EditCopyQuestion } from "./editCopyQuestion.svelte";
import type { LastPages } from "./lastPages.svelte";
import {
  isTabDirty,
  type OpenDocuments,
  type OpenDocumentTab,
  tabPath,
  tabTitle,
} from "./openDocuments.svelte";
import type { Preferences } from "./preferences.svelte";
import type { RecentDocuments } from "./recentDocuments.svelte";
import {
  type CloseCandidateTab,
  type CloseTarget,
  evaluateCloseRequest,
  selectTargetTabs,
} from "./unsavedCloseGuard";

interface ClosingModules {
  documents: OpenDocuments;
  preferences: Preferences;
  recent: RecentDocuments;
  saving: DocumentSaving;
  copyQuestion: EditCopyQuestion;
  lastPages: LastPages;
  /** Whether something else has unsaved changes, which the user is then asked about. */
  holdsWindowOpen?: () => boolean;
}

/** Closes tabs and the window, and asks first when that would lose unsaved changes. */
export class DocumentClosing {
  private readonly host: AppHost;
  private readonly modules: ClosingModules;
  /** What the user is asked about, because it has unsaved changes. */
  private target = $state<CloseTarget | null>(null);
  private askingToCloseWindow = $state(false);
  private busy = $state(false);
  private closingWindow = $state(false);
  private readyToClose = false;

  /** Whether any question about closing waits for the user. */
  readonly isAsking = $derived.by(() => this.askingToCloseWindow || this.target !== null);
  /** The Documents with unsaved changes that the user is asked about. */
  readonly unsavedTabs = $derived.by<CloseCandidateTab[]>(() => {
    if (!this.target) return [];
    return selectTargetTabs(this.candidates(), this.target).filter((t) => t.isDirty);
  });

  constructor(host: AppHost, modules: ClosingModules) {
    this.host = host;
    this.modules = modules;
    modules.documents.onClosed((id) => {
      if (this.target?.kind === "tab" && this.target.tabId === id) this.target = null;
    });
  }

  /** Whether the user is asked if they really want to close JazzDocs. */
  get isAskingToCloseWindow(): boolean {
    return this.askingToCloseWindow;
  }

  /** Whether the user's answer is being carried out. */
  get isBusy(): boolean {
    return this.busy;
  }

  /** The window takes no input any more, because nothing typed from now on would be saved. */
  get isClosing(): boolean {
    return this.closingWindow;
  }

  /** Asks whether to close JazzDocs, before anything about unsaved changes. */
  askToCloseWindow = (): void => {
    this.host.closeMenu();
    this.askingToCloseWindow = true;
  };

  closeWindowAsConfirmed = (): Promise<void> => {
    this.askingToCloseWindow = false;
    return this.request({ kind: "window" });
  };

  /**
   * Closes a tab or the window, or asks the user about unsaved changes. Where Auto-Save waits for
   * the question about editing a copy, that is asked instead, and everything stays open.
   */
  async request(target: CloseTarget): Promise<void> {
    const { copyQuestion, documents, preferences, saving } = this.modules;
    this.host.closeMenu();
    if (this.busy || this.closingWindow) return;
    if (target.kind === "window" && this.modules.holdsWindowOpen?.()) return;

    const shown = documents.activePdf;
    if (
      shown &&
      !shown.session.locked &&
      (target.kind === "window" || target.tabId === shown.id)
    ) {
      await this.host.commitPendingEdits();
    }

    // A Document that is being saved right now needs no question, but one with an edit that is
    // still being applied does.
    await saving.settled(this.tabsOf(target));

    if (preferences.autoSave) {
      const unsaved = this.tabsOf(target).filter((t) => isTabDirty(t));
      if (unsaved.some((t) => copyQuestion.askIfDue(t))) return;
    }

    const initial = evaluateCloseRequest(this.candidates(), target, preferences.autoSave);
    for (const tabId of initial.tabsToAutoSave) {
      await saving.autoSaveNow(tabId);
    }

    const remaining = evaluateCloseRequest(this.candidates(), target, false);
    if (remaining.tabsRequiringPrompt.length === 0) {
      this.closeNow(target);
    } else {
      this.target = target;
    }
  }

  /** Answers Windows when it wants to close the window: true once everything is saved. */
  onWindowCloseRequested = (): boolean => {
    if (this.readyToClose) return true;
    void this.request({ kind: "window" });
    return false;
  };

  /** Takes back the question on top, and keeps everything open. */
  cancel = (): void => {
    if (this.askingToCloseWindow) this.askingToCloseWindow = false;
    else if (!this.busy) this.target = null;
  };

  ignoreChanges = (): void => {
    if (this.target && !this.busy) this.closeNow(this.target);
  };

  saveNow = (): Promise<void> =>
    this.closeAfter("saving", async (tab) => {
      await this.modules.saving.save(tab);
      return !isTabDirty(tab);
    });

  saveCopy = (): Promise<void> =>
    this.closeAfter("saving a copy", async (tab) => {
      const { saving, recent } = this.modules;
      if (tab.kind === "markdown") return saving.copyMarkdown(tab);
      if (!(await (await saving.committedPdf(tab))?.saveCopy())) return false;
      await recent.refresh();
      return true;
    });

  /** Keeps everything open as soon as one Document could not be saved. */
  private async closeAfter(
    action: string,
    keep: (tab: OpenDocumentTab) => Promise<boolean>,
  ): Promise<void> {
    const { target } = this;
    if (!target || this.busy) return;
    const unsaved = this.tabsOf(target).filter((t) => isTabDirty(t));
    this.busy = true;
    try {
      for (const tab of unsaved) {
        if (!this.modules.documents.find(tab.id)) continue;
        if (tab.kind === "pdf" && (tab.session.locked || !tab.session.docId)) {
          this.host.showError(
            `Unlock ${tab.session.title} before ${action}, or choose Ignore Changes.`,
          );
          this.target = null;
          return;
        }
        if (!(await keep(tab))) {
          this.target = null;
          return;
        }
      }
      this.closeNow(target);
    } finally {
      this.busy = false;
    }
  }

  private closeNow(target: CloseTarget): void {
    this.target = null;
    if (target.kind === "tab") {
      this.modules.documents.close(target.tabId);
    } else {
      void this.closeWindow();
    }
  }

  private async closeWindow(): Promise<void> {
    const { documents, lastPages, saving } = this.modules;
    const { ipc } = this.host;
    if (this.closingWindow) return;
    this.closingWindow = true;
    documents.persistSession();
    lastPages.storeNow();
    documents.releaseAll();
    await saving.settled(documents.all);
    await ipc.writesFinished();
    try {
      await ipc.markCleanShutdown();
    } catch {
      // The app tries once more when it exits.
    }
    this.readyToClose = true;
    void ipc.closeWindow();
  }

  private tabsOf(target: CloseTarget): OpenDocumentTab[] {
    return this.modules.documents.all.filter(
      (t) => target.kind === "window" || t.id === target.tabId,
    );
  }

  private candidates(): CloseCandidateTab[] {
    return this.modules.documents.all.map((tab) => ({
      id: tab.id,
      kind: tab.kind,
      title: tabTitle(tab),
      path: tabPath(tab),
      isDirty: isTabDirty(tab),
      canAutoSave: this.modules.saving.canAutoSave(tab),
    }));
  }
}
