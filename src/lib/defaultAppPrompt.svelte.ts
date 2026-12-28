import { type AppHost, formatError } from "./appHost";
import { isLinux } from "./platform";

const HIDDEN_STORAGE_KEY = "jazzdocs.hideDefaultAppPrompt";

/**
 * Tells the user that JazzDocs can be their default app. It comes back with each start until
 * JazzDocs is the default app, or they have opened the setting or turned the prompt off.
 */
export class DefaultAppPrompt {
  private readonly host: AppHost;
  private shown = $state(false);
  private confirmed = $state(false);
  private turnedOff = false;

  constructor(host: AppHost) {
    this.host = host;
  }

  get isShown(): boolean {
    return this.shown;
  }

  /** Whether the prompt now says that JazzDocs has become the default app. */
  get isDefault(): boolean {
    return this.confirmed;
  }

  /** Call this once the window has started. Only the primary window asks. */
  async offer(): Promise<void> {
    if (this.host.ipc.isSecondaryWindow()) return;
    try {
      if (window.localStorage.getItem(HIDDEN_STORAGE_KEY) === "1") return;
    } catch {
      // Without a stored choice, the prompt could never be turned off.
      return;
    }
    let isDefault = false;
    try {
      isDefault = await this.host.ipc.isDefaultApp();
    } catch {
      // The user can still answer the prompt when Windows cannot.
    }
    // The user may have opened the setting from the Help menu in the meantime.
    this.shown = !isDefault && !this.turnedOff;
  }

  dismiss = (): void => {
    this.shown = false;
  };

  dontShowAgain = (): void => {
    this.shown = false;
    this.turnedOff = true;
    try {
      window.localStorage.setItem(HIDDEN_STORAGE_KEY, "1");
    } catch {
      // The choice then only lasts as long as this window.
    }
  };

  /**
   * Windows only lets the user change the default app, so this opens the setting for it. On Linux
   * it makes JazzDocs the default app at once, and the prompt says so.
   */
  openSettings = async (): Promise<void> => {
    this.host.closeMenu();
    try {
      await this.host.ipc.openDefaultAppsSettings();
      this.dontShowAgain();
      if (isLinux()) this.confirmed = this.shown = true;
    } catch (err) {
      this.host.showError(formatError(err));
    }
  };
}
