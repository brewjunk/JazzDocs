import { onDestroy } from "svelte";
import type { PdfSearchMatch } from "./ipc";
import type { PdfPageView } from "./pdfPageView.svelte";
import type { PdfViewerHost } from "./pdfViewerHost";
import { groupByPage } from "./pdfViewport";

const SEARCH_DEBOUNCE_MS = 120;

/**
 * Searches the text of the whole PDF Document while the Find bar is open. Create it while the
 * viewer component initializes.
 */
export class PdfSearch {
  private readonly host: PdfViewerHost;
  private readonly view: PdfPageView;
  private readonly isOpen: () => boolean;

  query = $state("");
  caseSensitive = $state(false);
  private matches = $state<PdfSearchMatch[]>([]);
  private requestedIndex = $state(0);
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private requestSeq = 0;
  private lastShownSearch = "";

  readonly matchCount = $derived.by(() => this.matches.length);
  readonly activeIndex = $derived.by(() =>
    this.matches.length === 0 ? 0 : this.requestedIndex % this.matches.length,
  );
  private readonly matchesByPage = $derived.by(() =>
    groupByPage(this.isOpen() ? this.matches : []),
  );

  constructor(host: PdfViewerHost, view: PdfPageView, isOpen: () => boolean) {
    this.host = host;
    this.view = view;
    this.isOpen = isOpen;
    $effect(() => this.search());
    onDestroy(() => {
      if (this.debounceTimer) clearTimeout(this.debounceTimer);
    });
  }

  /** Forgets the matches of the previous PDF Document. What the user searches for stays. */
  reset(): void {
    this.matches = [];
    this.requestedIndex = 0;
  }

  onPage(pageIndex: number): PdfSearchMatch[] {
    return this.matchesByPage.get(pageIndex) ?? [];
  }

  setQuery = (query: string): void => {
    this.query = query;
    this.requestedIndex = 0;
  };

  toggleCaseSensitive = (): void => {
    this.caseSensitive = !this.caseSensitive;
    this.requestedIndex = 0;
  };

  next = (): void => this.step(1);
  previous = (): void => this.step(-1);

  private step(by: 1 | -1): void {
    const count = this.matches.length;
    if (count === 0) return;
    this.requestedIndex = (this.activeIndex + by + count) % count;
    this.reveal(this.matches[this.requestedIndex]);
  }

  private reveal(match: PdfSearchMatch): void {
    this.view.reveal(match.pageIndex, match.rects[0]);
  }

  /** Runs again when the Find bar opens and when the query, case or text changes. */
  private search(): void {
    const { docId, locked, pagesVersion } = this.host.session;
    const isOpen = this.isOpen();
    const { query, caseSensitive } = this;
    void pagesVersion;

    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }

    if (!isOpen || locked || !docId || !query) {
      this.requestSeq += 1;
      this.reset();
      this.lastShownSearch = "";
      return;
    }

    const seq = ++this.requestSeq;
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      void this.host.ipc
        .searchPdfDocument(docId, query, caseSensitive)
        .then((results) => {
          if (seq !== this.requestSeq || this.host.session.docId !== docId) return;
          this.matches = results;
          // After an edit the user stays where they are.
          const search = JSON.stringify([docId, query, caseSensitive]);
          if (search === this.lastShownSearch) return;
          this.lastShownSearch = search;
          this.requestedIndex = 0;
          if (results.length > 0) this.reveal(results[0]);
        })
        .catch(() => {
          if (seq !== this.requestSeq) return;
          this.matches = [];
        });
    }, SEARCH_DEBOUNCE_MS);
  }
}
