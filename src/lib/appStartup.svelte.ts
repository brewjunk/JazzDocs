import type { AppHost } from "./appHost";
import type { DocumentClosing } from "./documentClosing.svelte";
import type { DocumentOpening } from "./documentOpening.svelte";
import type { DocumentRecovery } from "./documentRecovery.svelte";
import type { AppPreferences, RecoverySnapshot, SessionState } from "./ipc";
import type { OpenDocuments } from "./openDocuments.svelte";
import { pathsEqual } from "./paths";
import type { Preferences } from "./preferences.svelte";
import type { RecentDocuments } from "./recentDocuments.svelte";

const DEFAULT_PREFERENCES: AppPreferences = {
  theme: "light",
  reopenLastSession: false,
  autoSave: false,
};

interface StartupModules {
  documents: OpenDocuments;
  preferences: Preferences;
  recent: RecentDocuments;
  opening: DocumentOpening;
  recovery: DocumentRecovery;
  closing: DocumentClosing;
}

/** Lets each startup read fail on its own, so that one bad file never stops the others. */
async function orDefault<T>(read: Promise<T>, fallback: T): Promise<T> {
  try {
    return await read;
  } catch {
    return fallback;
  }
}

/**
 * Starts the window: applies the preferences, brings back what was open, and then opens the
 * Documents that Windows, a drop or another JazzDocs passes on, in the order they arrive.
 */
export class AppStartup {
  private readonly host: AppHost;
  private readonly modules: StartupModules;
  private ready = $state(false);
  private disposed = false;
  private readonly unlisteners: Array<() => void> = [];
  /** Documents that arrive during the start wait until what was open before is back. */
  private openQueue: Promise<void>;
  private releaseOpenQueue!: () => void;

  constructor(host: AppHost, modules: StartupModules) {
    this.host = host;
    this.modules = modules;
    this.openQueue = new Promise<void>((resolve) => {
      this.releaseOpenQueue = resolve;
    });
  }

  /** Whether everything from before is back. Until then, nothing may replace what is stored. */
  get isReady(): boolean {
    return this.ready;
  }

  /** Call this once the window is shown. The result stops it when the window goes away. */
  start(): () => void {
    const { ipc } = this.host;
    const { closing, documents, opening } = this.modules;
    void this.keep(ipc.onWindowCloseRequested(closing.onWindowCloseRequested));
    void this.keep(ipc.onFileDrop((paths) => this.enqueue(paths)));
    const listensForDocuments = this.keep(ipc.onOpenDocuments((paths) => this.enqueue(paths)));
    void this.keep(
      ipc.onExternalMarkdownChange((change) => documents.takeInMarkdownChange(change)),
    );
    void this.keep(ipc.onExternalPdfChange((change) => documents.takeInPdfChange(change)));
    void this.run(listensForDocuments);

    return () => {
      this.disposed = true;
      opening.dispose();
      for (const unlisten of this.unlisteners) unlisten();
    };
  }

  private async keep(listening: Promise<() => void>): Promise<void> {
    const unlisten = await listening;
    if (this.disposed) {
      unlisten();
    } else {
      this.unlisteners.push(unlisten);
    }
  }

  private enqueue(paths: string[]): void {
    this.openQueue = this.openQueue.then(() => this.openAll(paths));
  }

  private async openAll(paths: string[]): Promise<void> {
    for (const path of paths) {
      if (this.disposed) return;
      await this.modules.opening.open(path);
    }
  }

  private async run(listensForDocuments: Promise<void>): Promise<void> {
    const { ipc } = this.host;
    const { preferences, recent } = this.modules;
    try {
      await listensForDocuments;
      if (this.disposed) return;

      // Only the primary window brings back Documents and opens those that JazzDocs starts with.
      const isPrimary = !ipc.isSecondaryWindow();
      const [stored, recentDocuments, snapshot, launchPaths] = await Promise.all([
        orDefault(ipc.getPreferences(), DEFAULT_PREFERENCES),
        orDefault(ipc.listRecentDocuments(), []),
        isPrimary ? orDefault(ipc.beginRecoverySession(), null) : null,
        isPrimary ? orDefault(ipc.takeLaunchPaths(), []) : [],
      ]);
      if (this.disposed) return;
      preferences.use(stored);
      recent.list = recentDocuments;

      if (isPrimary) await this.bringBack(snapshot);
      await this.openAll(launchPaths);
      if (!this.disposed) this.ready = true;
    } finally {
      this.releaseOpenQueue();
    }
  }

  /** The Recovery Cache comes before Reopen Last Session, because it holds unsaved changes. */
  private async bringBack(snapshot: RecoverySnapshot | null): Promise<void> {
    const { documents, preferences, recent, recovery } = this.modules;
    let shownId: string | null = null;
    if (snapshot && snapshot.tabs.length > 0) {
      shownId = await recovery.restore(snapshot, () => this.disposed);
    } else if (preferences.reopenLastSession) {
      shownId = await this.reopenLastSession();
    }
    if (this.disposed || documents.all.length === 0) return;
    documents.activate(shownId ?? documents.all[0].id);
    await recent.refresh();
  }

  /** Returns the tab that was shown last. */
  private async reopenLastSession(): Promise<string | null> {
    const session = await orDefault<SessionState>(this.host.ipc.getSession(), {
      openPaths: [],
      activePath: null,
    });
    let shownId: string | null = null;
    for (const path of session.openPaths) {
      if (this.disposed) return null;
      try {
        const loaded = await this.modules.documents.load(path, () => this.disposed);
        if (loaded?.path && session.activePath && pathsEqual(loaded.path, session.activePath)) {
          shownId = loaded.id;
        }
      } catch {
        // Documents that were moved or deleted since the last Session are skipped.
      }
    }
    return shownId;
  }
}
