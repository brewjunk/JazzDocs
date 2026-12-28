import { untrack } from "svelte";
import type { AppHost } from "./appHost";
import type { OpenDocuments } from "./openDocuments.svelte";
import { PDF_CHANGED_ON_DISK_MESSAGE } from "./pdfSession.svelte";

const HIDDEN_STORAGE_KEY = "jazzdocs.hideReadingModePrompt";
const IN_WINDOW_STORAGE_KEY = "jazzdocs.readInWindow";

/** What Reading Mode can do with the window, as the titlebar is hidden. */
export interface ReadingWindow {
  isFullscreen: boolean;
  toggleFullscreen: () => void;
  minimize: () => void;
  toggleMaximize: () => void;
  close: () => void;
}

interface ReadingModeModules {
  documents: OpenDocuments;
  /** The full screen of the window, which Reading Mode uses. */
  fullscreen: { isOn: () => boolean; set: (next: boolean) => Promise<void> };
  /** Whether a question about closing waits for the user. */
  isAskingToClose: () => boolean;
  /** Whether the app shell shows a message, which Reading Mode would hide. */
  hasMessage: () => boolean;
}

/**
 * Whether the window shows a PDF Document in Reading Mode, and the question about it. A PDF
 * Document always opens in the normal view. Create it while the app initializes.
 */
export class ReadingMode {
  private readonly host: AppHost;
  private readonly modules: ReadingModeModules;
  /** The tab that is being read. */
  private tabId = $state<string | null>(null);
  /** The tab that the user has just opened, until they answer. */
  private offeredTabId = $state<string | null>(null);
  private hidden = $state(false);
  private wasFullscreen = false;

  constructor(host: AppHost, modules: ReadingModeModules) {
    this.host = host;
    this.modules = modules;
    this.readChoice();
    $effect(() => {
      if (this.tabId !== null && !this.isOn) untrack(() => this.leave());
    });
    $effect(() => {
      const shown = this.modules.documents.activeId;
      if (this.offeredTabId !== null && this.offeredTabId !== shown) this.offeredTabId = null;
    });
    $effect(() => {
      if (!this.isAsking) return;
      // A locked PDF Document can be unlocked long after `offer`. The user may have turned the
      // question off in another window since.
      untrack(() => {
        this.readChoice();
        if (this.hidden) this.offeredTabId = null;
      });
    });
  }

  /** The PDF Document that could be read now. */
  private get readableTabId(): string | null {
    const tab = this.modules.documents.activePdf;
    if (!tab || tab.session.locked || tab.session.pageManagerOpen) return null;
    return tab.session.pages.length > 0 ? tab.id : null;
  }

  /** Whether another program changed the PDF Document, and the user has to choose what to do. */
  private get hasChangeOnDisk(): boolean {
    return this.modules.documents.activePdf?.session.changedOnDisk ?? false;
  }

  get canStart(): boolean {
    return this.readableTabId !== null;
  }

  get isOn(): boolean {
    return (
      this.tabId !== null &&
      this.tabId === this.readableTabId &&
      !this.modules.isAskingToClose() &&
      !this.hasChangeOnDisk &&
      !this.modules.hasMessage()
    );
  }

  get isAsking(): boolean {
    return this.offeredTabId !== null && this.offeredTabId === this.readableTabId && !this.isOn;
  }

  /** Whether the question comes with each PDF Document the user opens. */
  get asks(): boolean {
    return !this.hidden;
  }

  /**
   * Call this when the user has opened a PDF Document. The question about a locked one waits
   * until it is unlocked.
   */
  offer(tabId: string): void {
    this.readChoice();
    if (!this.hidden) this.offeredTabId = tabId;
  }

  decline = (): void => {
    this.offeredTabId = null;
  };

  dontAskAgain = (): void => {
    this.offeredTabId = null;
    this.setHidden(true);
  };

  toggleAsks = (): void => {
    this.host.closeMenu();
    if (!this.hidden) this.offeredTabId = null;
    this.setHidden(!this.hidden);
  };

  toggle = (): void => {
    if (this.isOn) this.leave();
    else this.start();
  };

  start = (): void => {
    this.host.closeMenu();
    const tabId = this.readableTabId;
    if (tabId === null || this.isOn || this.modules.isAskingToClose()) return;
    if (this.hasChangeOnDisk) {
      this.host.showError(PDF_CHANGED_ON_DISK_MESSAGE);
      return;
    }
    void this.host.commitPendingEdits();
    this.host.leaveEditMode();
    // An old message must not end Reading Mode right away.
    this.host.showError(null);
    this.offeredTabId = null;
    this.tabId = tabId;
    this.wasFullscreen = this.modules.fullscreen.isOn();
    void this.modules.fullscreen.set(!this.prefersWindow());
  };

  leave = (): void => {
    if (this.tabId === null) return;
    this.tabId = null;
    void this.modules.fullscreen.set(this.wasFullscreen);
  };

  /** Switches between the whole screen and the window, and remembers it for the next time. */
  toggleFullscreen = (): void => {
    const next = !this.modules.fullscreen.isOn();
    void this.modules.fullscreen.set(next);
    try {
      if (next) window.localStorage.removeItem(IN_WINDOW_STORAGE_KEY);
      else window.localStorage.setItem(IN_WINDOW_STORAGE_KEY, "1");
    } catch {
      // Then Reading Mode starts in full screen next time.
    }
  };

  private prefersWindow(): boolean {
    try {
      return window.localStorage.getItem(IN_WINDOW_STORAGE_KEY) === "1";
    } catch {
      return false;
    }
  }

  private setHidden(hidden: boolean): void {
    this.hidden = hidden;
    try {
      if (hidden) window.localStorage.setItem(HIDDEN_STORAGE_KEY, "1");
      else window.localStorage.removeItem(HIDDEN_STORAGE_KEY);
    } catch {
      // The choice then only lasts as long as this window.
    }
  }

  /** Another window may have changed the choice. */
  private readChoice(): void {
    try {
      this.hidden = window.localStorage.getItem(HIDDEN_STORAGE_KEY) === "1";
    } catch {
      // Keep what the user chose in this window.
    }
  }
}
