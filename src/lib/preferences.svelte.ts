import { type AppHost, formatError } from "./appHost";
import type { AppPreferences, Theme } from "./ipc";

/** What the user has chosen for the whole app. It takes effect once it is stored. */
export class Preferences {
  private readonly host: AppHost;

  theme = $state<Theme>("light");
  reopenLastSession = $state(false);
  autoSave = $state(false);

  constructor(host: AppHost) {
    this.host = host;
  }

  /** Applies the stored preferences. */
  use(stored: AppPreferences): void {
    this.useTheme(stored.theme);
    this.reopenLastSession = stored.reopenLastSession;
    this.autoSave = stored.autoSave;
  }

  toggleTheme = (): Promise<void> =>
    this.change(async (ipc) => {
      this.useTheme((await ipc.setTheme(this.theme === "light" ? "dark" : "light")).theme);
    });

  toggleReopenLastSession = (): Promise<void> =>
    this.change(async (ipc) => {
      const stored = await ipc.setReopenLastSession(!this.reopenLastSession);
      this.reopenLastSession = stored.reopenLastSession;
    });

  toggleAutoSave = (): Promise<void> =>
    this.change(async (ipc) => {
      this.autoSave = (await ipc.setAutoSave(!this.autoSave)).autoSave;
    });

  private async change(store: (ipc: AppHost["ipc"]) => Promise<void>): Promise<void> {
    this.host.closeMenu();
    try {
      await store(this.host.ipc);
    } catch (err) {
      this.host.showError(formatError(err));
    }
  }

  private useTheme(theme: Theme): void {
    this.theme = theme;
    document.documentElement.classList.toggle("dark", theme === "dark");
    document.documentElement.style.colorScheme = theme;
  }
}
