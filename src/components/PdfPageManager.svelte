<script lang="ts">
  import { onDestroy } from "svelte";
  import type { JazzDocsIpc, PdfPageDimension, RenderedPdfPage } from "../lib/ipc";
  import { releaseRenderedPage } from "../lib/pdfViewport";

  const THUMBNAIL_PIXEL_WIDTH = 240;
  const MAX_CONCURRENT_THUMB_RENDERS = 4;

  interface Props {
    ipc: JazzDocsIpc;
    docId: string;
    pages: PdfPageDimension[];
    pagesVersion: number;
    busy: boolean;
    onRotate: (
      selectedIndices: number[],
      deltaDegrees: number,
    ) => Promise<number[] | null>;
    onMove: (
      selectedIndices: number[],
      direction: "up" | "down",
    ) => Promise<number[] | null>;
    onReorder: (fromIndex: number, toIndex: number) => Promise<number[] | null>;
    onDelete: (selectedIndices: number[]) => Promise<number[] | null>;
    onInsertBlank: (afterIndex: number | null) => Promise<number[] | null>;
    onMergePdf: (afterIndex: number | null) => Promise<number[] | null>;
    onExtractPages: (selectedIndices: number[]) => Promise<void>;
    onClose: () => void;
  }

  let {
    ipc,
    docId,
    pages,
    pagesVersion,
    busy,
    onRotate,
    onMove,
    onReorder,
    onDelete,
    onInsertBlank,
    onMergePdf,
    onExtractPages,
    onClose,
  }: Props = $props();

  let selectedIndices = $state<number[]>([]);
  let lastClickedIndex = $state<number | null>(null);
  let dragFromIndex = $state<number | null>(null);
  let thumbRevision = $state(0);

  const thumbnails = new Map<number, RenderedPdfPage>();
  const inFlightThumbs = new Set<string>();
  let lastCacheKey = "";

  function clearThumbnails() {
    for (const page of thumbnails.values()) {
      releaseRenderedPage(page);
    }
    thumbnails.clear();
  }

  onDestroy(() => {
    lastCacheKey = "";
    clearThumbnails();
  });

  const selectedSet = $derived(new Set(selectedIndices));
  const hasSelection = $derived(selectedIndices.length > 0);
  const canDelete = $derived(
    selectedIndices.length > 0 && selectedIndices.length < pages.length,
  );
  const canMoveUp = $derived(
    selectedIndices.length > 0 && Math.max(...selectedIndices) > 0 && selectedIndices.some((i) => i > 0 && !selectedSet.has(i - 1)),
  );
  const canMoveDown = $derived(
    selectedIndices.length > 0 &&
      Math.min(...selectedIndices) < pages.length - 1 &&
      selectedIndices.some((i) => i < pages.length - 1 && !selectedSet.has(i + 1)),
  );
  const insertionAnchor = $derived(
    selectedIndices.length > 0 ? Math.max(...selectedIndices) : pages.length - 1,
  );

  // Prune out-of-range selection indices if pages shrink (e.g. via Undo)
  $effect(() => {
    const count = pages.length;
    const pruned = selectedIndices.filter((idx) => idx >= 0 && idx < count);
    if (pruned.length !== selectedIndices.length) {
      selectedIndices = pruned;
    }
  });

  function pumpThumbnailQueue(currentDocId: string, cacheKey: string, pageCount: number) {
    for (let pageIndex = 0; pageIndex < pageCount; pageIndex += 1) {
      if (inFlightThumbs.size >= MAX_CONCURRENT_THUMB_RENDERS) break;
      if (thumbnails.has(pageIndex)) continue;
      const flightKey = `${cacheKey}:${pageIndex}`;
      if (inFlightThumbs.has(flightKey)) continue;
      inFlightThumbs.add(flightKey);
      void ipc
        .renderPdfPage(currentDocId, pageIndex, THUMBNAIL_PIXEL_WIDTH)
        .then((rendered) => {
          if (lastCacheKey !== cacheKey) {
            releaseRenderedPage(rendered);
            return;
          }
          const prev = thumbnails.get(pageIndex);
          if (prev && prev !== rendered) {
            releaseRenderedPage(prev);
          }
          thumbnails.set(pageIndex, rendered);
          thumbRevision += 1;
        })
        .catch(() => {
          // Document may have changed or closed while rendering
        })
        .finally(() => {
          inFlightThumbs.delete(flightKey);
          if (lastCacheKey === cacheKey) {
            pumpThumbnailQueue(currentDocId, cacheKey, pages.length);
          }
        });
    }
  }

  // Render thumbnails in bounded batches whenever docId, pagesVersion, or pages change
  $effect(() => {
    const currentDocId = docId;
    const currentVersion = pagesVersion;
    const pageCount = pages.length;
    const cacheKey = `${currentDocId}@${currentVersion}`;

    if (cacheKey !== lastCacheKey) {
      lastCacheKey = cacheKey;
      clearThumbnails();
      inFlightThumbs.clear();
      thumbRevision += 1;
    }

    pumpThumbnailQueue(currentDocId, cacheKey, pageCount);
  });

  function togglePageCheckbox(index: number) {
    if (selectedSet.has(index)) {
      selectedIndices = selectedIndices.filter((i) => i !== index);
    } else {
      selectedIndices = [...selectedIndices, index].sort((a, b) => a - b);
    }
    lastClickedIndex = index;
  }

  function handleCardClick(event: MouseEvent, index: number) {
    if (event.shiftKey && lastClickedIndex !== null) {
      const start = Math.min(lastClickedIndex, index);
      const end = Math.max(lastClickedIndex, index);
      const range: number[] = [];
      for (let i = start; i <= end; i += 1) {
        range.push(i);
      }
      selectedIndices = range;
      return;
    }
    if (event.ctrlKey || event.metaKey) {
      togglePageCheckbox(index);
      return;
    }
    selectedIndices = [index];
    lastClickedIndex = index;
  }

  function handleSelectAll() {
    if (selectedIndices.length === pages.length) {
      selectedIndices = [];
    } else {
      selectedIndices = pages.map((_, idx) => idx);
    }
  }

  async function runSelectionAction(action: () => Promise<number[] | null>) {
    if (busy) return;
    const nextSelection = await action();
    if (nextSelection !== null) {
      selectedIndices = nextSelection;
      lastClickedIndex = nextSelection[nextSelection.length - 1] ?? null;
    }
  }

  function handleDragStart(index: number) {
    dragFromIndex = index;
  }

  function handleDragOver(event: DragEvent) {
    event.preventDefault();
  }

  function handleDrop(targetIndex: number) {
    const from = dragFromIndex;
    dragFromIndex = null;
    if (from === null || from === targetIndex) return;
    void runSelectionAction(() => onReorder(from, targetIndex));
  }

  const cardItems = $derived.by(() => {
    void thumbRevision;
    return pages.map((page, idx) => ({
      page,
      idx,
      isSelected: selectedSet.has(idx),
      rotation: page.rotationDegrees ?? 0,
      thumb: thumbnails.get(idx),
    }));
  });

  function cardAspectStyle(page: PdfPageDimension): string {
    const w = page.widthPt > 0 ? page.widthPt : 612;
    const h = page.heightPt > 0 ? page.heightPt : 792;
    return `aspect-ratio: ${w} / ${h};`;
  }
</script>

<div
  data-testid="pdf-page-manager"
  class="flex flex-1 flex-col overflow-hidden bg-zinc-100 dark:bg-zinc-900"
>
  <div
    data-testid="pdf-page-manager-toolbar"
    role="toolbar"
    aria-label="PDF Page Operations"
    class="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-zinc-200 bg-zinc-50/95 px-3 py-1.5 text-xs dark:border-zinc-800 dark:bg-zinc-900/95"
  >
    <button
      type="button"
      onclick={handleSelectAll}
      disabled={busy || pages.length === 0}
      class="rounded px-2 py-1 font-medium text-zinc-700 hover:bg-zinc-200/70 disabled:opacity-40 dark:text-zinc-200 dark:hover:bg-zinc-800"
    >
      {selectedIndices.length === pages.length && pages.length > 0
        ? "Clear Selection"
        : "Select All"}
    </button>

    <span class="px-1 text-[11px] text-zinc-500 dark:text-zinc-400">
      {selectedIndices.length > 0
        ? `${selectedIndices.length} of ${pages.length} selected`
        : `${pages.length} ${pages.length === 1 ? "page" : "pages"}`}
    </span>

    <div class="h-4 w-px bg-zinc-200 dark:bg-zinc-800"></div>

    <button
      type="button"
      disabled={busy || !hasSelection}
      onclick={() => void runSelectionAction(() => onRotate(selectedIndices, 90))}
      class="rounded px-2 py-1 font-medium text-zinc-700 hover:bg-zinc-200/70 disabled:opacity-40 dark:text-zinc-200 dark:hover:bg-zinc-800"
    >
      Rotate 90° CW
    </button>
    <button
      type="button"
      disabled={busy || !hasSelection}
      onclick={() => void runSelectionAction(() => onRotate(selectedIndices, 270))}
      class="rounded px-2 py-1 font-medium text-zinc-700 hover:bg-zinc-200/70 disabled:opacity-40 dark:text-zinc-200 dark:hover:bg-zinc-800"
    >
      Rotate 90° CCW
    </button>
    <button
      type="button"
      disabled={busy || !hasSelection}
      onclick={() => void runSelectionAction(() => onRotate(selectedIndices, 180))}
      class="rounded px-2 py-1 font-medium text-zinc-700 hover:bg-zinc-200/70 disabled:opacity-40 dark:text-zinc-200 dark:hover:bg-zinc-800"
    >
      Rotate 180°
    </button>

    <div class="h-4 w-px bg-zinc-200 dark:bg-zinc-800"></div>

    <button
      type="button"
      disabled={busy || !canMoveUp}
      onclick={() => void runSelectionAction(() => onMove(selectedIndices, "up"))}
      class="rounded px-2 py-1 font-medium text-zinc-700 hover:bg-zinc-200/70 disabled:opacity-40 dark:text-zinc-200 dark:hover:bg-zinc-800"
    >
      Move Up
    </button>
    <button
      type="button"
      disabled={busy || !canMoveDown}
      onclick={() => void runSelectionAction(() => onMove(selectedIndices, "down"))}
      class="rounded px-2 py-1 font-medium text-zinc-700 hover:bg-zinc-200/70 disabled:opacity-40 dark:text-zinc-200 dark:hover:bg-zinc-800"
    >
      Move Down
    </button>

    <div class="h-4 w-px bg-zinc-200 dark:bg-zinc-800"></div>

    <button
      type="button"
      disabled={busy}
      onclick={() =>
        void runSelectionAction(() =>
          onInsertBlank(pages.length > 0 ? insertionAnchor : null),
        )
      }
      class="rounded px-2 py-1 font-medium text-zinc-700 hover:bg-zinc-200/70 disabled:opacity-40 dark:text-zinc-200 dark:hover:bg-zinc-800"
    >
      Insert Blank
    </button>
    <button
      type="button"
      disabled={busy}
      onclick={() =>
        void runSelectionAction(() =>
          onMergePdf(pages.length > 0 ? insertionAnchor : null),
        )
      }
      class="rounded px-2 py-1 font-medium text-zinc-700 hover:bg-zinc-200/70 disabled:opacity-40 dark:text-zinc-200 dark:hover:bg-zinc-800"
    >
      Merge PDF…
    </button>
    <button
      type="button"
      disabled={busy || !hasSelection}
      onclick={() => void onExtractPages(selectedIndices)}
      class="rounded px-2 py-1 font-medium text-zinc-700 hover:bg-zinc-200/70 disabled:opacity-40 dark:text-zinc-200 dark:hover:bg-zinc-800"
    >
      Extract Selected…
    </button>
    <button
      type="button"
      disabled={busy || !canDelete}
      onclick={() => void runSelectionAction(() => onDelete(selectedIndices))}
      class="rounded px-2 py-1 font-medium text-red-600 hover:bg-red-50 disabled:opacity-40 dark:text-red-400 dark:hover:bg-red-950/60"
    >
      Delete
    </button>

    <div class="ml-auto flex items-center">
      <button
        type="button"
        aria-label="Close page manager"
        onclick={onClose}
        class="rounded px-2.5 py-1 font-medium text-zinc-600 hover:bg-zinc-200/70 hover:text-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
      >
        Done
      </button>
    </div>
  </div>

  <div class="flex-1 overflow-auto p-6">
    <div
      class="mx-auto grid max-w-5xl grid-cols-2 gap-5 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5"
    >
      {#each cardItems as item (item.idx)}
        <div
          data-testid="page-manager-card"
          data-page-index={item.idx}
          data-selected={item.isSelected ? "true" : "false"}
          data-rotation={item.rotation}
          draggable="true"
          ondragstart={() => handleDragStart(item.idx)}
          ondragover={handleDragOver}
          ondrop={() => handleDrop(item.idx)}
          onclick={(e) => handleCardClick(e, item.idx)}
          onkeydown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              togglePageCheckbox(item.idx);
            }
          }}
          role="button"
          tabindex="0"
          aria-pressed={item.isSelected}
          aria-label={`Page ${item.idx + 1}${item.rotation ? `, rotated ${item.rotation}°` : ""}`}
          class={`group relative flex cursor-pointer flex-col items-center rounded-lg border p-2.5 transition-all ${
            item.isSelected
              ? "border-zinc-900 bg-white ring-2 ring-zinc-900/20 dark:border-zinc-100 dark:bg-zinc-800/80 dark:ring-zinc-100/20"
              : "border-zinc-200 bg-zinc-50/70 hover:border-zinc-400 hover:bg-white dark:border-zinc-800 dark:bg-zinc-950/50 dark:hover:border-zinc-600"
          }`}
        >
          <input
            type="checkbox"
            checked={item.isSelected}
            aria-label={`Select page ${item.idx + 1}`}
            onclick={(e) => {
              e.stopPropagation();
              togglePageCheckbox(item.idx);
            }}
            class="absolute left-2 top-2 z-10 h-3.5 w-3.5 accent-zinc-900 dark:accent-zinc-100"
          />

          {#if item.rotation !== 0}
            <span
              data-testid="page-rotation-badge"
              class="absolute right-2 top-2 z-10 rounded bg-zinc-900/80 px-1.5 py-0.5 text-[10px] font-medium text-white dark:bg-zinc-100/90 dark:text-zinc-900"
            >
              {item.rotation}°
            </span>
          {/if}

          <div
            class="flex h-40 w-full items-center justify-center overflow-hidden p-1"
          >
            <div
              style={cardAspectStyle(item.page)}
              class="flex max-h-full max-w-full items-center justify-center overflow-hidden bg-white shadow-xs ring-1 ring-black/10"
            >
              {#if item.thumb}
                <img
                  src={item.thumb.dataUrl}
                  alt={`Thumbnail of page ${item.idx + 1}`}
                  decoding="async"
                  draggable="false"
                  class="block h-full w-full object-contain select-none"
                />
              {:else}
                <span class="text-[11px] text-zinc-400">Page {item.idx + 1}</span>
              {/if}
            </div>
          </div>

          <div class="mt-2 flex items-center gap-1.5 text-xs font-medium text-zinc-700 dark:text-zinc-300">
            <span>Page {item.idx + 1}</span>
          </div>
        </div>
      {/each}
    </div>
  </div>
</div>
