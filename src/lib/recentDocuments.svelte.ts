import type { JazzDocsIpc, RecentDocument } from "./ipc";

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
