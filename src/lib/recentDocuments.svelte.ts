import { type AppHost, formatError } from "./appHost";
import type { RecentDocument } from "./ipc";

/** How many Documents Open Recent offers. */
const OPEN_RECENT_LIMIT = 5;

/** The recent list. It must not make opening, saving or starting fail. */
export class RecentDocuments {
  private readonly host: AppHost;

  private documents = $state<RecentDocument[]>([]);

  constructor(host: AppHost) {
    this.host = host;
  }

  get list(): RecentDocument[] {
    return this.documents;
  }

  /** The latest Documents that are not open, for Open Recent. */
  notOpen(isOpen: (path: string) => boolean): RecentDocument[] {
    return this.documents.filter((doc) => !isOpen(doc.path)).slice(0, OPEN_RECENT_LIMIT);
  }

  /** Shows a list that was read already. */
  use(stored: RecentDocument[]): void {
    this.documents = stored;
  }

  async refresh(): Promise<void> {
    try {
      this.use(await this.host.ipc.listRecentDocuments());
    } catch {
      // The list stays as it was.
    }
  }

  /** Forgets all of them, also those that are open. The Documents themselves stay. */
  async clear(): Promise<void> {
    this.host.closeMenu();
    try {
      await this.host.ipc.clearRecentDocuments();
      this.use([]);
    } catch (err) {
      this.host.showError(formatError(err));
    }
  }
}
