<script lang="ts">
  import { tick } from "svelte";
  import type { PdfAnnotation, PdfBookmarkItem } from "../lib/ipc";
  import { drawerSlide } from "../lib/motion";
  import { annotationDisplayLabel } from "../lib/pdfAnnotations";
  import { followId, followKeys, type PdfFollowedIds } from "../lib/pdfNewerEdits";

  interface Props {
    docId: string | null;
    bookmarks: PdfBookmarkItem[];
    annotations: PdfAnnotation[];
    onNavigate: (bookmark: PdfBookmarkItem) => void;
    onAddBookmark: () => void;
    onRenameBookmark: (id: string, title: string) => void;
    onReorderBookmark: (id: string, direction: "up" | "down") => void;
    onDeleteBookmark: (id: string) => void;
    onNavigateAnnotation: (annotation: PdfAnnotation) => void;
    onUpdateAnnotationNote: (id: string, note: string) => void;
    onDeleteAnnotation: (id: string) => void;
    onClose: () => void;
  }

  let {
    docId,
    bookmarks,
    annotations,
    onNavigate,
    onAddBookmark,
    onRenameBookmark,
    onReorderBookmark,
    onDeleteBookmark,
    onNavigateAnnotation,
    onUpdateAnnotationNote,
    onDeleteAnnotation,
    onClose,
  }: Props = $props();

  let collapsedIds = $state<Record<string, boolean>>({});
  let editingId = $state<string | null>(null);
  let editingTitle = $state("");
  let renameInputEl = $state<HTMLInputElement | null>(null);
  let editingAnnotId = $state<string | null>(null);
  let editingAnnotNote = $state("");
  let noteEditInputEl = $state<HTMLInputElement | null>(null);
  /** An input is replaced when its item gets another id, which must not end the typing. */
  let isFollowingIds = false;
  let lastDocId: string | null = null;
  let drawerWidth = $state(260);
  let isResizing = $state(false);
  let resizeStartX = 0;
  let resizeStartWidth = 260;

  const MIN_DRAWER_WIDTH = 200;
  const MAX_DRAWER_WIDTH = 520;

  function startResize(event: PointerEvent) {
    event.preventDefault();
    isResizing = true;
    resizeStartX = event.clientX;
    resizeStartWidth = drawerWidth;
    (event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId);
  }

  function handleResizeMove(event: PointerEvent) {
    if (!isResizing) return;
    const delta = event.clientX - resizeStartX;
    drawerWidth = Math.max(
      MIN_DRAWER_WIDTH,
      Math.min(MAX_DRAWER_WIDTH, Math.round(resizeStartWidth + delta)),
    );
  }

  function endResize(event: PointerEvent) {
    if (!isResizing) return;
    isResizing = false;
    (event.currentTarget as HTMLElement).releasePointerCapture?.(event.pointerId);
  }

  const sortedAnnotations = $derived(
    [...annotations].sort((a, b) => {
      if (a.pageIndex !== b.pageIndex) return a.pageIndex - b.pageIndex;
      const aTop = a.rects[0]?.top ?? 0;
      const bTop = b.rects[0]?.top ?? 0;
      return aTop - bTop;
    }),
  );

  $effect(() => {
    if (docId !== lastDocId) {
      lastDocId = docId;
      collapsedIds = {};
      editingId = null;
      editingTitle = "";
      editingAnnotId = null;
      editingAnnotNote = "";
    }
  });

  /** Goes on with the same items after saving gave them other ids. */
  export async function followIds(ids: PdfFollowedIds) {
    const active = document.activeElement;
    const isTypingTitle = active !== null && active === renameInputEl;
    const isTypingNote = active !== null && active === noteEditInputEl;
    isFollowingIds = true;
    collapsedIds = followKeys(ids.bookmarks, collapsedIds);
    editingId = followId(ids.bookmarks, editingId);
    editingAnnotId = followId(ids.annotations, editingAnnotId);
    await tick();
    isFollowingIds = false;
    if (isTypingTitle) renameInputEl?.focus();
    if (isTypingNote) noteEditInputEl?.focus();
  }

  export function commitPendingRename() {
    commitRename();
  }

  export function commitPendingNoteEdit() {
    commitNoteEdit();
  }

  async function startNoteEdit(annot: PdfAnnotation) {
    editingAnnotId = annot.id;
    editingAnnotNote = annot.note;
    await tick();
    noteEditInputEl?.focus();
    noteEditInputEl?.select();
  }

  function commitNoteEdit() {
    if (editingAnnotId === null) return;
    const id = editingAnnotId;
    const nextNote = editingAnnotNote;
    editingAnnotId = null;
    onUpdateAnnotationNote(id, nextNote);
  }

  function cancelNoteEdit() {
    editingAnnotId = null;
    editingAnnotNote = "";
  }

  function handleNoteEditKeydown(event: KeyboardEvent) {
    if (event.key === "Enter") {
      event.preventDefault();
      commitNoteEdit();
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      cancelNoteEdit();
    }
  }

  function annotationSummaryLabel(annot: PdfAnnotation): string {
    if (annot.kind === "note") {
      return annot.note.trim() || "Empty Note";
    }
    if (annot.kind === "textBox") {
      return annot.note.trim() || "Empty Text Box";
    }
    if (annot.kind === "ink") {
      return annotationDisplayLabel(annot);
    }
    return annot.quotedText.trim() || annotationDisplayLabel(annot);
  }

  function toggleCollapse(id: string) {
    collapsedIds[id] = !collapsedIds[id];
  }

  async function startRename(item: PdfBookmarkItem) {
    editingId = item.id;
    editingTitle = item.title;
    await tick();
    renameInputEl?.focus();
    renameInputEl?.select();
  }

  function handleRenameBlur() {
    if (!isFollowingIds) commitRename();
  }

  function handleNoteEditBlur() {
    if (!isFollowingIds) commitNoteEdit();
  }

  function commitRename() {
    if (editingId === null) return;
    const id = editingId;
    const title = editingTitle.trim();
    editingId = null;
    if (title) {
      onRenameBookmark(id, title);
    }
  }

  function cancelRename() {
    editingId = null;
    editingTitle = "";
  }

  function handleRenameKeydown(event: KeyboardEvent) {
    if (event.key === "Enter") {
      event.preventDefault();
      commitRename();
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      cancelRename();
    }
  }
</script>

{#snippet bookmarkList(items: PdfBookmarkItem[], depth: number)}
  <ul role={depth === 0 ? "tree" : "group"} aria-label={depth === 0 ? "Bookmarks" : undefined} class="space-y-0.5">
    {#each items as item, idx (item.id)}
      <li
        role="treeitem"
        aria-expanded={item.children.length > 0 ? !collapsedIds[item.id] : undefined}
        aria-selected="false"
      >
        <div
          class="group flex items-center gap-1 rounded px-1.5 py-1 text-xs text-zinc-700 hover:bg-zinc-200/70 dark:text-zinc-200 dark:hover:bg-zinc-800"
          style={`padding-left: ${6 + depth * 14}px;`}
        >
          {#if item.children.length > 0}
            <button
              type="button"
              aria-label={collapsedIds[item.id] ? `Expand ${item.title}` : `Collapse ${item.title}`}
              onclick={() => toggleCollapse(item.id)}
              class="flex h-4 w-4 shrink-0 items-center justify-center rounded text-[10px] text-zinc-400 hover:bg-zinc-300/60 hover:text-zinc-700 dark:hover:bg-zinc-700 dark:hover:text-zinc-200"
            >
              {collapsedIds[item.id] ? "▸" : "▾"}
            </button>
          {:else}
            <span class="inline-block h-4 w-4 shrink-0"></span>
          {/if}

          {#if editingId === item.id}
            <input
              bind:this={renameInputEl}
              bind:value={editingTitle}
              type="text"
              aria-label="Rename bookmark"
              onblur={handleRenameBlur}
              onkeydown={handleRenameKeydown}
              class="min-w-0 flex-1 rounded border border-zinc-400 bg-white px-1.5 py-0.5 text-xs text-zinc-900 outline-none dark:border-zinc-600 dark:bg-zinc-950 dark:text-zinc-100"
            />
          {:else}
            <button
              type="button"
              onclick={() => onNavigate(item)}
              ondblclick={() => void startRename(item)}
              class="flex min-w-0 flex-1 items-center justify-between gap-2 text-left"
            >
              <span class="truncate">{item.title || "Untitled Bookmark"}</span>
              {#if item.pageIndex !== null}
                <span class="shrink-0 text-[10px] tabular-nums text-zinc-400 dark:text-zinc-500">
                  p. {item.pageIndex + 1}
                </span>
              {/if}
            </button>

            <div class="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
              <button
                type="button"
                aria-label={`Rename ${item.title}`}
                title="Rename"
                onclick={() => void startRename(item)}
                class="rounded px-1 py-0.5 text-[10px] text-zinc-500 hover:bg-zinc-300/70 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-700 dark:hover:text-zinc-100"
              >
                ✎
              </button>
              <button
                type="button"
                aria-label={`Move ${item.title} up`}
                title="Move up"
                disabled={idx === 0}
                onclick={() => onReorderBookmark(item.id, "up")}
                class="rounded px-1 py-0.5 text-[10px] text-zinc-500 hover:bg-zinc-300/70 hover:text-zinc-900 disabled:opacity-30 dark:text-zinc-400 dark:hover:bg-zinc-700 dark:hover:text-zinc-100"
              >
                ↑
              </button>
              <button
                type="button"
                aria-label={`Move ${item.title} down`}
                title="Move down"
                disabled={idx === items.length - 1}
                onclick={() => onReorderBookmark(item.id, "down")}
                class="rounded px-1 py-0.5 text-[10px] text-zinc-500 hover:bg-zinc-300/70 hover:text-zinc-900 disabled:opacity-30 dark:text-zinc-400 dark:hover:bg-zinc-700 dark:hover:text-zinc-100"
              >
                ↓
              </button>
              <button
                type="button"
                aria-label={`Delete ${item.title}`}
                title="Delete"
                onclick={() => onDeleteBookmark(item.id)}
                class="rounded px-1 py-0.5 text-[10px] text-zinc-500 hover:bg-red-100 hover:text-red-700 dark:text-zinc-400 dark:hover:bg-red-950 dark:hover:text-red-300"
              >
                ✕
              </button>
            </div>
          {/if}
        </div>

        {#if item.children.length > 0 && !collapsedIds[item.id]}
          {@render bookmarkList(item.children, depth + 1)}
        {/if}
      </li>
    {/each}
  </ul>
{/snippet}

<aside
  transition:drawerSlide={{ side: "left" }}
  data-testid="pdf-bookmarks-drawer"
  aria-label="Bookmarks & Notes"
  style={`width: ${drawerWidth}px;`}
  class="relative flex shrink-0 flex-col border-r border-zinc-200 bg-zinc-50/95 dark:border-zinc-800 dark:bg-zinc-950"
>
  <div class="flex items-center justify-between border-b border-zinc-200 px-3 py-2 dark:border-zinc-800">
    <h2 class="text-xs font-semibold tracking-tight text-zinc-700 dark:text-zinc-200">
      Bookmarks &amp; Notes
    </h2>
    <div class="flex items-center gap-1">
      <button
        type="button"
        aria-label="Add Bookmark"
        title="Add Bookmark for current page"
        onclick={onAddBookmark}
        class="rounded px-2 py-0.5 text-xs font-medium text-zinc-700 hover:bg-zinc-200/80 dark:text-zinc-200 dark:hover:bg-zinc-800"
      >
        + Add
      </button>
      <button
        type="button"
        aria-label="Close Bookmarks & Notes"
        title="Close drawer"
        onclick={onClose}
        class="rounded px-1.5 py-0.5 text-xs text-zinc-500 hover:bg-zinc-200/80 hover:text-zinc-800 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
      >
        &#x2715;
      </button>
    </div>
  </div>

  <div class="flex-1 overflow-y-auto p-2">
    {#if bookmarks.length === 0}
      <div class="flex flex-col items-center justify-center px-3 py-6 text-center">
        <p class="text-xs text-zinc-500 dark:text-zinc-400">No bookmarks yet.</p>
        <button
          type="button"
          onclick={onAddBookmark}
          class="mt-3 rounded-md border border-zinc-300 bg-white px-2.5 py-1 text-xs font-medium text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
        >
          Add Bookmark
        </button>
      </div>
    {:else}
      {@render bookmarkList(bookmarks, 0)}
    {/if}

    <div
      data-testid="drawer-annotations-section"
      class="mt-3 border-t border-zinc-200 pt-3 dark:border-zinc-800"
    >
      <div class="mb-1.5 flex items-center justify-between px-1.5">
        <h3 class="text-[11px] font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
          Notes &amp; Annotations
        </h3>
        <span class="text-[10px] tabular-nums text-zinc-400 dark:text-zinc-500">
          {sortedAnnotations.length}
        </span>
      </div>

      {#if sortedAnnotations.length === 0}
        <p class="px-1.5 py-2 text-xs text-zinc-400 dark:text-zinc-500">
          No notes or annotations yet.
        </p>
      {:else}
        <ul aria-label="Notes and Annotations" class="space-y-1">
          {#each sortedAnnotations as annot (annot.id)}
            <li
              data-testid="drawer-annotation-item"
              data-annotation-id={annot.id}
              data-annotation-kind={annot.kind}
              class="group rounded px-1.5 py-1.5 text-xs text-zinc-700 hover:bg-zinc-200/70 dark:text-zinc-200 dark:hover:bg-zinc-800"
            >
              {#if editingAnnotId === annot.id}
                <input
                  bind:this={noteEditInputEl}
                  bind:value={editingAnnotNote}
                  type="text"
                  aria-label="Edit annotation note"
                  onblur={handleNoteEditBlur}
                  onkeydown={handleNoteEditKeydown}
                  class="w-full rounded border border-zinc-400 bg-white px-1.5 py-1 text-xs text-zinc-900 outline-none dark:border-zinc-600 dark:bg-zinc-950 dark:text-zinc-100"
                />
              {:else}
                <div class="flex items-start gap-1.5">
                  <span
                    style={`background-color: ${annot.color};`}
                    class="mt-1 h-2.5 w-2.5 shrink-0 rounded-full ring-1 ring-black/15"
                  ></span>

                  <button
                    type="button"
                    onclick={() => onNavigateAnnotation(annot)}
                    class="min-w-0 flex-1 text-left"
                  >
                    <div class="flex items-center justify-between gap-2">
                      <span class="text-[10px] font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
                        {annotationDisplayLabel(annot)}
                      </span>
                      <span class="shrink-0 text-[10px] tabular-nums text-zinc-400 dark:text-zinc-500">
                        p. {annot.pageIndex + 1}
                      </span>
                    </div>
                    <p class="mt-0.5 truncate text-xs text-zinc-800 dark:text-zinc-100">
                      {annotationSummaryLabel(annot)}
                    </p>
                    {#if annot.kind !== "note" && annot.kind !== "textBox" && annot.note.trim().length > 0}
                      <p class="mt-0.5 truncate text-[11px] text-zinc-500 dark:text-zinc-400">
                        {annot.note}
                      </p>
                    {/if}
                  </button>

                  <div class="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
                    {#if annot.kind === "highlight" || annot.kind === "note" || annot.kind === "textBox"}
                      <button
                        type="button"
                        aria-label={`${annot.kind === "textBox" ? "Edit Text Box" : "Edit Note"} for ${annotationSummaryLabel(annot)}`}
                        title={annot.kind === "textBox" ? "Edit Text Box" : "Edit Note"}
                        onclick={() => void startNoteEdit(annot)}
                        class="rounded px-1 py-0.5 text-[10px] text-zinc-500 hover:bg-zinc-300/70 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-700 dark:hover:text-zinc-100"
                      >
                        ✎
                      </button>
                    {/if}
                    <button
                      type="button"
                      aria-label={`Delete ${annotationDisplayLabel(annot)} ${annotationSummaryLabel(annot)}`}
                      title="Delete"
                      onclick={() => onDeleteAnnotation(annot.id)}
                      class="rounded px-1 py-0.5 text-[10px] text-zinc-500 hover:bg-red-100 hover:text-red-700 dark:text-zinc-400 dark:hover:bg-red-950 dark:hover:text-red-300"
                    >
                      ✕
                    </button>
                  </div>
                </div>
              {/if}
            </li>
          {/each}
        </ul>
      {/if}
    </div>
  </div>

  <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
  <div
    role="separator"
    aria-orientation="vertical"
    aria-label="Resize Bookmarks & Notes panel"
    aria-valuenow={drawerWidth}
    aria-valuemin={MIN_DRAWER_WIDTH}
    aria-valuemax={MAX_DRAWER_WIDTH}
    data-testid="bookmarks-drawer-resize-handle"
    onpointerdown={startResize}
    onpointermove={handleResizeMove}
    onpointerup={endResize}
    onpointercancel={endResize}
    class={`absolute inset-y-0 -right-1 z-10 w-2 cursor-col-resize transition-colors ${
      isResizing
        ? "bg-blue-500/40"
        : "hover:bg-zinc-400/30 dark:hover:bg-zinc-600/40"
    }`}
  ></div>
</aside>
