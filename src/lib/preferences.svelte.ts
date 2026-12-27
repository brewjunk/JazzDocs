import { type AppHost, formatError } from "./appHost";
import type { AppPreferences, Theme } from "./ipc";

/** What the user has chosen for the whole app. It takes effect once it is stored. */
export class Preferences {
  private readonly host: AppHost;

  private stored = $state<AppPreferences>({
    theme: "light",
    reopenLastSession: false,
    autoSave: false,
  });

  constructor(host: AppHost) {
    this.host = host;
  }

  get theme(): Theme {
    return this.stored.theme;
  }

  get reopenLastSession(): boolean {
    return this.stored.reopenLastSession;
  }

  get autoSave(): boolean {
    return this.stored.autoSave;
  }

  /** Applies the stored preferences. */
  use(stored: AppPreferences): void {
    this.useTheme(stored.theme);
    this.stored.reopenLastSession = stored.reopenLastSession;
    this.stored.autoSave = stored.autoSave;
  }

  toggleTheme = (): Promise<void> =>
    this.change(async (ipc) => {
      this.useTheme((await ipc.setTheme(this.theme === "light" ? "dark" : "light")).theme);
    });

  toggleReopenLastSession = (): Promise<void> =>
    this.change(async (ipc) => {
      const stored = await ipc.setReopenLastSession(!this.reopenLastSession);
      this.stored.reopenLastSession = stored.reopenLastSession;
    });

  toggleAutoSave = (): Promise<void> =>
    this.change(async (ipc) => {
      this.stored.autoSave = (await ipc.setAutoSave(!this.autoSave)).autoSave;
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
    this.stored.theme = theme;
    document.documentElement.classList.toggle("dark", theme === "dark");
    document.documentElement.style.colorScheme = theme;
  }
}
