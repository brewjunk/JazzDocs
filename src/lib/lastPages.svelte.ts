import type { AppHost } from "./appHost";
import type { OpenDocuments, OpenDocumentTab } from "./openDocuments.svelte";

const STORE_DELAY_MS = 800;

/**
 * Stores the page that the user is on in each PDF Document, to return to it when the PDF Document
 * is opened again. Create it while the app component initializes.
 */
export class LastPages {
  private readonly host: AppHost;
  private readonly documents: OpenDocuments;
  /**
   * The stored page of each PDF Document, by tab id: null until storing it has worked. Those that
   * were never shown are missing, because the user was not on any page of them.
   */
  private readonly stored = new Map<string, number | null>();

  constructor(host: AppHost, documents: OpenDocuments) {
    this.host = host;
    this.documents = documents;
    documents.onClosed((id, tab) => {
      this.store(tab);
      this.stored.delete(id);
    });
    $effect(() => this.scheduleStore());
  }

  /** Stores the pages that are not stored yet, because the window closes. */
  storeNow(): void {
    for (const tab of this.documents.all) this.store(tab);
  }

  /** Runs again with every page, which starts the delay from the beginning. */
  private scheduleStore(): () => void {
    const shown = this.documents.activePdf;
    if (shown && !shown.session.locked) {
      void shown.session.pageNumber;
      if (!this.stored.has(shown.id)) this.stored.set(shown.id, null);
    }
    const timer = setTimeout(() => this.storeNow(), STORE_DELAY_MS);
    return () => clearTimeout(timer);
  }

  private store(tab: OpenDocumentTab): void {
    if (tab.kind !== "pdf" || tab.session.locked) return;
    const { path, pageNumber } = tab.session;
    const stored = this.stored.get(tab.id);
    if (stored === undefined || stored === pageNumber) return;
    this.stored.set(tab.id, pageNumber);
    this.host.ipc.saveLastPage(path, pageNumber).catch(() => {
      // Stored again when the user moves on or closes the PDF Document.
      if (this.stored.get(tab.id) === pageNumber) this.stored.set(tab.id, null);
    });
  }
}
