import type { JazzDocsIpc, RecentDocument } from "./ipc";

/** The recent list. It must not make opening, saving or starting fail. */
export class RecentDocuments {
  private readonly ipc: JazzDocsIpc;

  list = $state<RecentDocument[]>([]);

  constructor(ipc: JazzDocsIpc) {
    this.ipc = ipc;
  }

  async refresh(): Promise<void> {
    try {
      this.list = await this.ipc.listRecentDocuments();
    } catch {
      // The list stays as it was.
    }
  }
}
