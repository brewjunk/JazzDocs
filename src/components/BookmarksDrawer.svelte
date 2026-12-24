<script lang="ts">
  import { tick } from "svelte";
  import type { PdfBookmarkItem } from "../lib/ipc";

  interface Props {
    docId: string | null;
    bookmarks: PdfBookmarkItem[];
    onNavigate: (bookmark: PdfBookmarkItem) => void;
    onAddBookmark: () => void;
    onRenameBookmark: (id: string, title: string) => void;
    onReorderBookmark: (id: string, direction: "up" | "down") => void;
    onDeleteBookmark: (id: string) => void;
    onClose: () => void;
  }

  let {
    docId,
    bookmarks,
    onNavigate,
    onAddBookmark,
    onRenameBookmark,
    onReorderBookmark,
    onDeleteBookmark,
    onClose,
  }: Props = $props();

  let collapsedIds = $state<Record<string, boolean>>({});
  let editingId = $state<string | null>(null);
  let editingTitle = $state("");
  let renameInputEl = $state<HTMLInputElement | null>(null);
  let lastDocId: string | null = null;

  $effect(() => {
    if (docId !== lastDocId) {
      lastDocId = docId;
      collapsedIds = {};
      editingId = null;
      editingTitle = "";
    }
  });

  export function commitPendingRename() {
    commitRename();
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
              onblur={commitRename}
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
  data-testid="pdf-bookmarks-drawer"
  aria-label="Bookmarks & Notes"
  class="flex w-64 shrink-0 flex-col border-r border-zinc-200 bg-zinc-50/95 dark:border-zinc-800 dark:bg-zinc-950"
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
      <div class="flex flex-col items-center justify-center px-3 py-8 text-center">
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
  </div>
</aside>
