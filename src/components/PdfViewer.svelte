<script lang="ts">
  import { flushSync, onDestroy, tick } from "svelte";
  import type {
    JazzDocsIpc,
    PdfBookmarkItem,
    PdfPageDimension,
    PdfSearchMatch,
  } from "../lib/ipc";
  import {
    addBookmarkToTree,
    deleteBookmarkInTree,
    renameBookmarkInTree,
    reorderBookmarkInTree,
  } from "../lib/pdfBookmarks";
  import {
    BoundedPageCache,
    clampPdfZoom,
    computeCursorCenteredScroll,
    computeFitWidthZoom,
    computeHiDpiPixelWidth,
    computePageLayout,
    computeStageWidth,
    computeVisiblePageRange,
    type PdfPageLayout,
  } from "../lib/pdfViewport";
  import BookmarksDrawer from "./BookmarksDrawer.svelte";
  import FindReplaceBar from "./FindReplaceBar.svelte";
  import ZoomPill from "./ZoomPill.svelte";

  const ZOOM_PILL_HIDE_MS = 1500;
  const ZOOM_RENDER_DEBOUNCE_MS = 90;
  const SEARCH_DEBOUNCE_MS = 120;

  interface Props {
    ipc: JazzDocsIpc;
    docId: string | null;
    path: string;
    title: string;
    pages: PdfPageDimension[];
    bookmarks: PdfBookmarkItem[];
    locked: boolean;
    incorrectPassword: boolean;
    passwordAttemptSeq: number;
    findBarOpen: boolean;
    bookmarksDrawerOpen: boolean;
    onUnlock: (password: string) => Promise<void>;
    onCancelUnlock: () => void;
    onCloseFindBar: () => void;
    onCloseBookmarksDrawer: () => void;
    onBookmarksChange: (next: PdfBookmarkItem[]) => void;
  }

  let {
    ipc,
    docId,
    path,
    title,
    pages,
    bookmarks,
    locked,
    incorrectPassword,
    passwordAttemptSeq,
    findBarOpen,
    bookmarksDrawerOpen,
    onUnlock,
    onCancelUnlock,
    onCloseFindBar,
    onCloseBookmarksDrawer,
    onBookmarksChange,
  }: Props = $props();

  let scrollContainer = $state<HTMLDivElement | null>(null);
  let findBarRef = $state<FindReplaceBar | null>(null);
  let passwordInputEl = $state<HTMLInputElement | null>(null);
  let passwordValue = $state("");
  let unlocking = $state(false);

  let zoom = $state(100);
  let zoomPillVisible = $state(false);
  let zoomPillTimer: ReturnType<typeof setTimeout> | null = null;
  let renderDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  let searchDebounceTimer: ReturnType<typeof setTimeout> | null = null;

  let scrollTop = $state(0);
  let viewportHeight = $state(0);
  let viewportWidth = $state(0);
  let renderRevision = $state(0);

  let searchQuery = $state("");
  let caseSensitive = $state(false);
  let searchMatches = $state<PdfSearchMatch[]>([]);
  let activeMatchIndex = $state(0);
  let searchRequestSeq = 0;

  const pageCache = new BoundedPageCache();
  const inFlightRenders = new Set<string>();
  let lastDocId: string | null = null;
  let lastLockedPath: string | null = null;
  let nextUserBookmarkSeq = 1;

  const docLayout = $derived(computePageLayout(pages, zoom));
  const stageWidth = $derived(
    computeStageWidth(docLayout.maxPageWidth, viewportWidth),
  );

  const visibleRange = $derived(
    computeVisiblePageRange(docLayout.layouts, scrollTop, viewportHeight, 2),
  );

  const visibleLayouts = $derived<PdfPageLayout[]>(
    visibleRange.endIndex >= visibleRange.startIndex
      ? docLayout.layouts.slice(visibleRange.startIndex, visibleRange.endIndex + 1)
      : [],
  );

  const clampedMatchIndex = $derived(
    searchMatches.length === 0 ? 0 : activeMatchIndex % searchMatches.length,
  );

  const matchesByPage = $derived.by(() => {
    const map = new Map<number, PdfSearchMatch[]>();
    if (!findBarOpen) return map;
    for (const match of searchMatches) {
      let bucket = map.get(match.pageIndex);
      if (!bucket) {
        bucket = [];
        map.set(match.pageIndex, bucket);
      }
      bucket.push(match);
    }
    return map;
  });

  const renderedVisiblePages = $derived.by(() => {
    void renderRevision;
    const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
    return visibleLayouts.map((layout) => {
      const targetPixelWidth = computeHiDpiPixelWidth(layout.width, dpr);
      return {
        layout,
        rendered: pageCache.getBestForPage(layout.pageIndex, targetPixelWidth),
        matches: matchesByPage.get(layout.pageIndex) ?? [],
      };
    });
  });

  function showZoomPill() {
    zoomPillVisible = true;
    if (zoomPillTimer) clearTimeout(zoomPillTimer);
    zoomPillTimer = setTimeout(() => {
      zoomPillVisible = false;
      zoomPillTimer = null;
    }, ZOOM_PILL_HIDE_MS);
  }

  function applyZoom(
    nextZoomRaw: number,
    anchor?: { cursorX: number; cursorY: number },
  ) {
    const prevZoom = zoom;
    const nextZoom = clampPdfZoom(nextZoomRaw);
    const prevLayout = docLayout;
    const container = scrollContainer;
    const currentViewportWidth = container?.clientWidth ?? viewportWidth;
    const currentScrollLeft = container?.scrollLeft ?? 0;
    const currentScrollTop = container?.scrollTop ?? scrollTop;

    const effectiveAnchor =
      anchor ??
      (container
        ? {
            cursorX: currentViewportWidth / 2,
            cursorY: (container.clientHeight || viewportHeight) / 2,
          }
        : undefined);

    // Flush the resized inner stage DOM synchronously before updating scroll offsets
    // so WebView2 does not clamp scrollLeft/scrollTop against pre-zoom dimensions.
    flushSync(() => {
      zoom = nextZoom;
      showZoomPill();
    });

    if (effectiveAnchor && container && nextZoom !== prevZoom) {
      const nextLayout = computePageLayout(pages, nextZoom);
      const nextScroll = computeCursorCenteredScroll({
        prevLayout,
        nextLayout,
        viewportWidth: currentViewportWidth,
        scrollLeft: currentScrollLeft,
        scrollTop: currentScrollTop,
        cursorX: effectiveAnchor.cursorX,
        cursorY: effectiveAnchor.cursorY,
      });
      container.scrollLeft = nextScroll.scrollLeft;
      container.scrollTop = nextScroll.scrollTop;
      scrollTop = nextScroll.scrollTop;
    }
  }

  export function zoomIn() {
    if (locked) return;
    applyZoom(zoom + 15);
  }

  export function zoomOut() {
    if (locked) return;
    applyZoom(zoom - 15);
  }

  export function resetZoom() {
    if (locked) return;
    const width = scrollContainer?.clientWidth ?? viewportWidth;
    const fitZoom = computeFitWidthZoom(pages, width);
    applyZoom(fitZoom);
  }

  export function focusFind() {
    findBarRef?.focusFind();
  }

  function handleWheel(event: WheelEvent) {
    if (locked || (!event.ctrlKey && !event.metaKey)) return;
    event.preventDefault();
    if (event.deltaY === 0) return;
    let delta = Math.round(-event.deltaY * 0.12);
    if (delta === 0) {
      delta = event.deltaY < 0 ? 1 : -1;
    }
    const container = scrollContainer;
    if (container) {
      const rect = container.getBoundingClientRect();
      applyZoom(zoom + delta, {
        cursorX: event.clientX - rect.left,
        cursorY: event.clientY - rect.top,
      });
    } else {
      applyZoom(zoom + delta);
    }
  }

  function handleScroll() {
    if (!scrollContainer) return;
    scrollTop = scrollContainer.scrollTop;
    viewportHeight = scrollContainer.clientHeight;
    viewportWidth = scrollContainer.clientWidth;
  }

  function handleNavigateBookmark(bookmark: PdfBookmarkItem) {
    if (bookmark.pageIndex === null || !scrollContainer) return;
    const pageLayout = docLayout.layouts[bookmark.pageIndex];
    const pageDim = pages[bookmark.pageIndex];
    if (!pageLayout || !pageDim) return;

    let offsetPx = 0;
    if (bookmark.yPt !== null && Number.isFinite(bookmark.yPt) && pageDim.heightPt > 0) {
      const fractionFromTop = Math.max(
        0,
        Math.min(1, (pageDim.heightPt - bookmark.yPt) / pageDim.heightPt),
      );
      offsetPx = fractionFromTop * pageLayout.height;
    }

    const targetTop = Math.max(0, Math.round(pageLayout.top + offsetPx));
    scrollContainer.scrollTop = targetTop;
    scrollTop = targetTop;
  }

  function handleAddBookmark() {
    if (pages.length === 0 || docLayout.layouts.length === 0) return;
    const currentTop = scrollContainer?.scrollTop ?? scrollTop;
    const probeY = currentTop + 24;
    let targetPageIndex = 0;
    for (let i = 0; i < docLayout.layouts.length; i += 1) {
      const layout = docLayout.layouts[i];
      if (layout.top + layout.height >= probeY) {
        targetPageIndex = i;
        break;
      }
      targetPageIndex = i;
    }

    const pageLayout = docLayout.layouts[targetPageIndex];
    const pageDim = pages[targetPageIndex];
    let yPt: number | null = null;
    if (pageLayout && pageDim && pageLayout.height > 0) {
      const offsetInPagePx = Math.max(
        0,
        Math.min(pageLayout.height, currentTop - pageLayout.top),
      );
      const rawY = pageDim.heightPt * (1 - offsetInPagePx / pageLayout.height);
      yPt = Math.round(rawY * 10) / 10;
    }

    const newBookmark: PdfBookmarkItem = {
      id: `bm-user-${nextUserBookmarkSeq++}`,
      title: `Page ${targetPageIndex + 1}`,
      pageIndex: targetPageIndex,
      yPt,
      children: [],
    };
    onBookmarksChange(addBookmarkToTree(bookmarks, newBookmark));
  }

  function handleRenameBookmark(id: string, nextTitle: string) {
    const next = renameBookmarkInTree(bookmarks, id, nextTitle);
    if (next !== bookmarks) {
      onBookmarksChange(next);
    }
  }

  function handleReorderBookmark(id: string, direction: "up" | "down") {
    const next = reorderBookmarkInTree(bookmarks, id, direction);
    if (next !== bookmarks) {
      onBookmarksChange(next);
    }
  }

  function handleDeleteBookmark(id: string) {
    const next = deleteBookmarkInTree(bookmarks, id);
    if (next !== bookmarks) {
      onBookmarksChange(next);
    }
  }

  function scrollToMatch(match: PdfSearchMatch | undefined) {
    if (!match || !scrollContainer) return;
    const pageLayout = docLayout.layouts[match.pageIndex];
    if (!pageLayout) return;
    const firstRect = match.rects[0];
    const rectTopOffset = firstRect ? firstRect.top * pageLayout.height : 0;
    const targetTop = Math.max(0, Math.round(pageLayout.top + rectTopOffset - 120));
    scrollContainer.scrollTop = targetTop;
    scrollTop = targetTop;

    if (firstRect) {
      const currentWidth = scrollContainer.clientWidth || viewportWidth;
      const currentStageWidth = computeStageWidth(docLayout.maxPageWidth, currentWidth);
      const pageLeft = (currentStageWidth - pageLayout.width) / 2;
      const matchLeft = pageLeft + firstRect.left * pageLayout.width;
      const matchRight = matchLeft + firstRect.width * pageLayout.width;
      if (currentWidth > 0) {
        if (
          matchLeft < scrollContainer.scrollLeft ||
          matchRight > scrollContainer.scrollLeft + currentWidth
        ) {
          scrollContainer.scrollLeft = Math.max(
            0,
            Math.round(matchLeft - currentWidth / 3),
          );
        }
      }
    }
  }

  function handleNextMatch() {
    if (searchMatches.length === 0) return;
    activeMatchIndex = (clampedMatchIndex + 1) % searchMatches.length;
    scrollToMatch(searchMatches[activeMatchIndex]);
  }

  function handlePreviousMatch() {
    if (searchMatches.length === 0) return;
    activeMatchIndex =
      (clampedMatchIndex - 1 + searchMatches.length) % searchMatches.length;
    scrollToMatch(searchMatches[activeMatchIndex]);
  }

  async function handleUnlockSubmit(event: SubmitEvent) {
    event.preventDefault();
    if (unlocking) return;
    unlocking = true;
    try {
      await onUnlock(passwordValue);
    } finally {
      unlocking = false;
    }
  }

  function requestVisibleRenders(
    currentDocId: string,
    layouts: PdfPageLayout[],
  ) {
    const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
    for (const pageLayout of layouts) {
      const targetPixelWidth = computeHiDpiPixelWidth(pageLayout.width, dpr);
      if (pageCache.getExact(pageLayout.pageIndex, targetPixelWidth)) {
        continue;
      }
      const flightKey = `${currentDocId}:${pageLayout.pageIndex}@${targetPixelWidth}`;
      if (inFlightRenders.has(flightKey)) {
        continue;
      }
      inFlightRenders.add(flightKey);
      void ipc
        .renderPdfPage(currentDocId, pageLayout.pageIndex, targetPixelWidth)
        .then((rendered) => {
          if (docId !== currentDocId) return;
          pageCache.set(pageLayout.pageIndex, targetPixelWidth, rendered);
          renderRevision += 1;
        })
        .catch(() => {
          // Document may have been closed while render was in flight
        })
        .finally(() => {
          inFlightRenders.delete(flightKey);
        });
    }
  }

  // Reset per-document state when switching PDF tabs or unlocking
  $effect(() => {
    const currentId = docId;
    if (currentId !== lastDocId) {
      lastDocId = currentId;
      pageCache.clear();
      inFlightRenders.clear();
      renderRevision = 0;
      scrollTop = 0;
      searchMatches = [];
      activeMatchIndex = 0;
      if (scrollContainer) {
        scrollContainer.scrollTop = 0;
        scrollContainer.scrollLeft = 0;
        viewportHeight = scrollContainer.clientHeight;
        viewportWidth = scrollContainer.clientWidth;
      }
      zoom = computeFitWidthZoom(pages, scrollContainer?.clientWidth ?? 0);
    }
  });

  // Focus password field cleanly when locked or retrying after any wrong password attempt
  $effect(() => {
    if (!locked) {
      passwordValue = "";
      lastLockedPath = null;
      return;
    }
    const switchedLockedDoc = path !== lastLockedPath;
    if (switchedLockedDoc) {
      lastLockedPath = path;
      passwordValue = "";
    }
    const retryFlag = incorrectPassword;
    void passwordAttemptSeq;
    void tick().then(() => {
      passwordInputEl?.focus();
      if (retryFlag) {
        passwordInputEl?.select();
      }
    });
  });

  // Observe container resize so viewport metrics stay accurate
  $effect(() => {
    const el = scrollContainer;
    if (!el) return;
    viewportHeight = el.clientHeight;
    viewportWidth = el.clientWidth;

    const observer = new ResizeObserver(() => {
      viewportHeight = el.clientHeight;
      viewportWidth = el.clientWidth;
    });
    observer.observe(el);
    return () => observer.disconnect();
  });

  // Lazily render visible pages at HiDPI resolution
  $effect(() => {
    const currentId = docId;
    const isLocked = locked;
    const layoutsToRender = visibleLayouts;
    const currentZoom = zoom;
    void currentZoom;

    if (isLocked || !currentId || layoutsToRender.length === 0) return;

    if (renderDebounceTimer) {
      clearTimeout(renderDebounceTimer);
      renderDebounceTimer = null;
    }

    const hasUnrenderedPage = layoutsToRender.some(
      (p) => !pageCache.hasAny(p.pageIndex),
    );
    if (hasUnrenderedPage) {
      requestVisibleRenders(currentId, layoutsToRender);
    } else {
      renderDebounceTimer = setTimeout(() => {
        renderDebounceTimer = null;
        requestVisibleRenders(currentId, layoutsToRender);
      }, ZOOM_RENDER_DEBOUNCE_MS);
    }
  });

  // Debounced cross-page PDF text search when Find bar is open and query/case changes
  $effect(() => {
    const currentId = docId;
    const isOpen = findBarOpen;
    const isLocked = locked;
    const query = searchQuery;
    const cs = caseSensitive;

    if (searchDebounceTimer) {
      clearTimeout(searchDebounceTimer);
      searchDebounceTimer = null;
    }

    if (!isOpen || isLocked || !currentId || !query) {
      searchRequestSeq += 1;
      searchMatches = [];
      activeMatchIndex = 0;
      return;
    }

    const seq = ++searchRequestSeq;
    searchDebounceTimer = setTimeout(() => {
      searchDebounceTimer = null;
      void ipc
        .searchPdfDocument(currentId, query, cs)
        .then((results) => {
          if (seq !== searchRequestSeq || docId !== currentId) return;
          searchMatches = results;
          activeMatchIndex = 0;
          if (results.length > 0) {
            scrollToMatch(results[0]);
          }
        })
        .catch(() => {
          if (seq !== searchRequestSeq) return;
          searchMatches = [];
        });
    }, SEARCH_DEBOUNCE_MS);
  });

  onDestroy(() => {
    if (zoomPillTimer) clearTimeout(zoomPillTimer);
    if (renderDebounceTimer) clearTimeout(renderDebounceTimer);
    if (searchDebounceTimer) clearTimeout(searchDebounceTimer);
    pageCache.clear();
  });
</script>

<div
  data-testid="pdf-viewer-viewport"
  data-zoom={zoom}
  onwheel={handleWheel}
  class="relative flex flex-1 flex-col overflow-hidden bg-zinc-100 dark:bg-zinc-900"
>
  {#if locked}
    <div
      data-testid="pdf-password-prompt"
      class="flex flex-1 items-center justify-center p-6"
    >
      <form
        onsubmit={handleUnlockSubmit}
        class="w-full max-w-sm rounded-lg border border-zinc-200 bg-white p-6 shadow-sm dark:border-zinc-800 dark:bg-zinc-950"
      >
        <h2 class="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
          Password Required
        </h2>
        <p class="mt-1 truncate text-xs text-zinc-500 dark:text-zinc-400">
          {title} is password protected.
        </p>

        <label class="mt-4 block">
          <span class="sr-only">PDF password</span>
          <input
            bind:this={passwordInputEl}
            bind:value={passwordValue}
            type="password"
            aria-label="PDF password"
            placeholder="Enter password…"
            autocomplete="off"
            class="w-full rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 outline-none focus:border-zinc-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:focus:border-zinc-400"
          />
        </label>

        {#if incorrectPassword}
          <p
            role="alert"
            class="mt-2 text-xs font-medium text-red-600 dark:text-red-400"
          >
            Incorrect password. Please try again.
          </p>
        {/if}

        <div class="mt-4 flex justify-end gap-2">
          <button
            type="button"
            onclick={onCancelUnlock}
            class="rounded-md border border-zinc-300 px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={unlocking || passwordValue.length === 0}
            class="rounded-md bg-zinc-900 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-zinc-800 disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
          >
            Unlock
          </button>
        </div>
      </form>
    </div>
  {:else}
    {#if findBarOpen}
      <FindReplaceBar
        bind:this={findBarRef}
        mode="find"
        query={searchQuery}
        {caseSensitive}
        matchCount={searchMatches.length}
        activeMatchIndex={clampedMatchIndex}
        onQueryChange={(v) => {
          searchQuery = v;
          activeMatchIndex = 0;
        }}
        onToggleCaseSensitive={() => {
          caseSensitive = !caseSensitive;
          activeMatchIndex = 0;
        }}
        onPrevious={handlePreviousMatch}
        onNext={handleNextMatch}
        onClose={onCloseFindBar}
      />
    {/if}

    <ZoomPill {zoom} visible={zoomPillVisible} />

    <div class="flex flex-1 overflow-hidden">
      {#if bookmarksDrawerOpen}
        <BookmarksDrawer
          {bookmarks}
          onNavigate={handleNavigateBookmark}
          onAddBookmark={handleAddBookmark}
          onRenameBookmark={handleRenameBookmark}
          onReorderBookmark={handleReorderBookmark}
          onDeleteBookmark={handleDeleteBookmark}
          onClose={onCloseBookmarksDrawer}
        />
      {/if}

      <div
        bind:this={scrollContainer}
        data-testid="pdf-scroll-container"
        onscroll={handleScroll}
        class="relative flex-1 overflow-auto"
      >
      <div
        class="relative mx-auto"
        style={`height: ${docLayout.totalHeight}px; width: ${stageWidth}px;`}
      >
        {#each renderedVisiblePages as item (item.layout.pageIndex)}
          <div
            data-testid="pdf-page"
            data-page-index={item.layout.pageIndex}
            style={`top: ${item.layout.top}px; left: 50%; transform: translateX(-50%); width: ${item.layout.width}px; height: ${item.layout.height}px;`}
            class="absolute overflow-hidden bg-white shadow-sm ring-1 ring-black/10 dark:ring-black/40"
          >
            {#if item.rendered}
              <img
                src={item.rendered.dataUrl}
                alt={`Page ${item.layout.pageIndex + 1} of ${pages.length}`}
                draggable="false"
                class="block h-full w-full select-none"
              />
            {:else}
              <div
                class="flex h-full w-full items-center justify-center bg-white text-xs text-zinc-400"
              >
                Page {item.layout.pageIndex + 1}
              </div>
            {/if}

            {#if item.matches.length > 0}
              <div class="pointer-events-none absolute inset-0">
                {#each item.matches as match (match.matchIndex)}
                  {#each match.rects as rect, rectIdx (rectIdx)}
                    <span
                      data-testid="pdf-search-match"
                      data-active={match.matchIndex === clampedMatchIndex ? "true" : "false"}
                      style={`left: ${rect.left * 100}%; top: ${rect.top * 100}%; width: ${rect.width * 100}%; height: ${rect.height * 100}%;`}
                      class={`absolute rounded-[2px] ${
                        match.matchIndex === clampedMatchIndex
                          ? "jazz-pdf-search-match-active"
                          : "jazz-pdf-search-match"
                      }`}
                    ></span>
                  {/each}
                {/each}
              </div>
            {/if}
          </div>
        {/each}
      </div>
      </div>
    </div>
  {/if}
</div>
