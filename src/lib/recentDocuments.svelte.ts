import type { JazzDocsIpc, RecentDocument } from "./ipc";

/** How many Documents Open Recent offers. */
const OPEN_RECENT_LIMIT = 5;

/** The recent list. It must not make opening, saving or starting fail. */
export class RecentDocuments {
  private readonly ipc: JazzDocsIpc;

  private documents = $state<RecentDocument[]>([]);

  constructor(ipc: JazzDocsIpc) {
    this.ipc = ipc;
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
      this.use(await this.ipc.listRecentDocuments());
    } catch {
      // The list stays as it was.
    }
  }
}
