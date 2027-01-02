import type { AppHost } from "./appHost";
import type { DocumentSaving } from "./documentSaving.svelte";
import type { RecoveryMarkdownTab, RecoveryPdfTab, RecoverySnapshot, RecoveryTab } from "./ipc";
import { acceptDiskVersion, restoreMarkdownTab } from "./markdownTabState";
import type { OpenDocuments, OpenDocumentTab } from "./openDocuments.svelte";
import type { Preferences } from "./preferences.svelte";
import { SteadyDelay } from "./steadyDelay";

const SNAPSHOT_DELAY_MS = 150;
const SNAPSHOT_MAX_DELAY_MS = 1000;

interface RecoveryModules {
  documents: OpenDocuments;
  preferences: Preferences;
  saving: DocumentSaving;
  /** Whether the window has started and is not closing. Snapshots are only taken in between. */
  isRunning: () => boolean;
}

function isRecovered(tab: OpenDocumentTab): boolean {
  if (tab.kind === "markdown") {
    return tab.recovered && tab.content !== tab.diskContent;
  }
  return (
    tab.session.recovered &&
    (tab.session.deferredRecoveryOverlay !== null || tab.session.isDirty)
  );
}

function toRecoveryTab(tab: OpenDocumentTab): RecoveryTab {
  if (tab.kind === "markdown") {
    return {
      kind: "markdown",
      tabId: tab.id,
      path: tab.path,
      title: tab.title,
      content: tab.content,
      diskContent: tab.diskContent,
      hasUnsavedChanges: tab.content !== tab.diskContent,
    };
  }
  const s = tab.session;
  if (s.locked && s.deferredRecoveryOverlay) {
    return {
      kind: "pdf",
      tabId: tab.id,
      path: s.path,
      title: s.title,
      pendingOverlay: s.deferredRecoveryOverlay,
      hasUnsavedChanges: true,
    };
  }
  return {
    kind: "pdf",
    tabId: tab.id,
    path: s.path,
    title: s.title,
    pendingOverlay: s.buildRecoveryOverlay(),
    hasUnsavedChanges: s.isDirty,
    docId: s.docId,
  };
}

/**
 * Keeps the Recovery Cache up to date, and brings its Documents back after an unclean exit.
 * Create it while the app component initializes.
 */
export class DocumentRecovery {
  private readonly host: AppHost;
  private readonly modules: RecoveryModules;
  private readonly snapshotDelay = new SteadyDelay(SNAPSHOT_DELAY_MS, SNAPSHOT_MAX_DELAY_MS);
  /** The last Auto-Save that a snapshot knows about. */
  private knownAutoSave = 0;

  /** The Documents with recovered changes that the user has not saved or discarded yet. */
  readonly recoveredTabs = $derived.by(() =>
    this.modules.documents.all.filter((t) => isRecovered(t)),
  );
  /** The Document that is shown, if it is one of them. */
  readonly shownTab = $derived.by(() => {
    const { active } = this.modules.documents;
    return active && isRecovered(active) ? active : null;
  });

  constructor(host: AppHost, modules: RecoveryModules) {
    this.host = host;
    this.modules = modules;
    $effect(() => this.scheduleSnapshot());
  }

  /** Opens a tab for each Document of the snapshot. Returns the one that was shown last. */
  async restore(
    snapshot: RecoverySnapshot,
    isDisposed: () => boolean,
  ): Promise<string | null> {
    let shownId: string | null = null;
    for (const tab of snapshot.tabs) {
      if (isDisposed()) return null;
      const id =
        tab.kind === "markdown"
          ? await this.restoreMarkdown(tab, isDisposed)
          : await this.restorePdf(tab, isDisposed);
      if (id !== null && snapshot.activeTabId === tab.tabId) shownId = id;
    }
    return shownId;
  }

  /** Saves the recovered Document that is shown, or all of them when none is. */
  save = async (): Promise<void> => {
    const tabs = this.shownTab ? [this.shownTab] : this.recoveredTabs;
    for (const tab of tabs) {
      await this.modules.saving.save(tab);
    }
  };

  /** Drops the recovered changes of the Document that is shown, or all when none is. */
  discard = async (): Promise<void> => {
    if (this.shownTab) {
      await this.discardTab(this.shownTab);
      return;
    }
    for (const tab of this.recoveredTabs) {
      await this.discardTab(tab);
    }
    if (this.modules.documents.all.length === 0) {
      void this.host.ipc.clearRecoveryCache();
    }
  };

  private async discardTab(tab: OpenDocumentTab): Promise<void> {
    if (tab.kind === "pdf") {
      await tab.session.discardRecovered();
    } else if (tab.path === null) {
      this.modules.documents.close(tab.id);
    } else {
      acceptDiskVersion(tab, tab.externalChangeContent ?? tab.diskContent);
      this.host.showError(null);
    }
  }

  private async restoreMarkdown(
    tab: RecoveryMarkdownTab,
    isDisposed: () => boolean,
  ): Promise<string | null> {
    const { ipc } = this.host;
    let diskContent: string | null = null;
    let { title } = tab;
    if (tab.path !== null) {
      try {
        const onDisk = await ipc.openMarkdownDocument(tab.path);
        if (isDisposed()) {
          if (onDisk.path) void ipc.unwatchMarkdownDocument(onDisk.path);
          return null;
        }
        diskContent = onDisk.content;
        title = onDisk.title;
      } catch {
        // The Document may have been moved or deleted. Its recovered changes are kept anyway.
      }
    }
    const state = restoreMarkdownTab(tab, diskContent);
    // Auto-Save goes on with a Document that is still as it was. The user decides about others.
    if (
      this.modules.preferences.autoSave &&
      diskContent !== null &&
      state.externalChangeContent === null
    ) {
      state.recovered = false;
    }
    return this.modules.documents.addMarkdown(
      { path: tab.path, title, content: tab.content },
      state,
    );
  }

  private async restorePdf(
    tab: RecoveryPdfTab,
    isDisposed: () => boolean,
  ): Promise<string | null> {
    const { documents } = this.modules;
    let id: string | null = null;
    try {
      const loaded = await documents.load(tab.path, isDisposed);
      if (!loaded) return null;
      id = loaded.id;
      const opened = documents.find(id);
      if (!tab.hasUnsavedChanges || opened?.kind !== "pdf") return id;
      const { session } = opened;
      if (loaded.opened && session.docId) {
        await session.applyRecoveredOverlay(tab.pendingOverlay, isDisposed, tab.editedVersion);
      } else if (session.locked) {
        session.deferredRecoveryOverlay = tab.pendingOverlay;
        session.recovered = true;
      }
    } catch {
      // PDF Documents that were moved or deleted before recovery are skipped.
    }
    return id;
  }

  /**
   * Runs again with every edit, which starts the delay again. After an Auto-Save there is none,
   * because a snapshot from before it would bring back older changes.
   */
  private scheduleSnapshot(): (() => void) | undefined {
    const { documents, saving, isRunning } = this.modules;
    const { lastAutoSave } = saving;
    if (!isRunning()) return;
    const snapshot: RecoverySnapshot = {
      version: 1,
      activeTabId: documents.activeId,
      tabs: documents.all.map(toRecoveryTab),
    };
    const timer = window.setTimeout(() => {
      this.snapshotDelay.reset();
      this.knownAutoSave = lastAutoSave;
      if (!isRunning()) return;
      this.host.ipc.saveRecoverySnapshot(snapshot).catch(() => {
        // Saved again with the next change.
      });
    }, lastAutoSave === this.knownAutoSave ? this.snapshotDelay.next() : 0);
    return () => window.clearTimeout(timer);
  }
}
