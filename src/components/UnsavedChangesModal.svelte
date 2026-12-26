<script lang="ts">
  import { modalBackdrop, sheetDrop } from "../lib/motion";
  import type { CloseCandidateTab } from "../lib/unsavedCloseGuard";

  interface Props {
    tabs: CloseCandidateTab[];
    busy?: boolean;
    onSaveNow: () => void;
    onSaveCopy: () => void;
    onIgnoreChanges: () => void;
    onCancel: () => void;
  }

  let {
    tabs,
    busy = false,
    onSaveNow,
    onSaveCopy,
    onIgnoreChanges,
    onCancel,
  }: Props = $props();
</script>

<div
  transition:modalBackdrop
  role="presentation"
  class="absolute inset-0 z-50 flex items-start justify-center bg-black/35 p-4 pt-14 backdrop-blur-[2px]"
  onclick={(e) => {
    if (e.target === e.currentTarget && !busy) {
      onCancel();
    }
  }}
>
  <div
    transition:sheetDrop
    role="dialog"
    aria-modal="true"
    aria-labelledby="unsaved-changes-heading"
    tabindex="-1"
    data-testid="unsaved-changes-modal"
    class="w-full max-w-md overflow-hidden rounded-xl border border-zinc-200 bg-white shadow-2xl dark:border-zinc-800 dark:bg-zinc-900"
  >
    <div class="flex items-start justify-between gap-3 border-b border-zinc-200 px-5 py-4 dark:border-zinc-800">
      <div class="min-w-0">
        <h2
          id="unsaved-changes-heading"
          class="text-sm font-semibold tracking-tight text-zinc-900 dark:text-zinc-100"
        >
          Wait! You have modified the opened document(s).
        </h2>
        <p class="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
          Choose how to handle your unsaved changes before closing.
        </p>
      </div>
      <button
        type="button"
        aria-label="Cancel closing"
        disabled={busy}
        onclick={onCancel}
        class="shrink-0 rounded-md px-2 py-1 text-xs text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 disabled:opacity-40 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
      >
        &#x2715;
      </button>
    </div>

    {#if tabs.length > 0}
      <div class="px-5 py-3.5">
        <ul
          aria-label="Modified Documents"
          class="max-h-36 space-y-1.5 overflow-y-auto rounded-lg border border-zinc-200/80 bg-zinc-50/80 px-3 py-2 text-xs dark:border-zinc-800 dark:bg-zinc-950/60"
        >
          {#each tabs as tab (tab.id)}
            <li class="flex items-center gap-2 text-zinc-800 dark:text-zinc-200">
              <span
                class={`inline-block shrink-0 rounded px-1.5 py-0.5 text-[9px] font-bold leading-none tracking-tight text-white ${
                  tab.kind === "pdf" ? "bg-red-600" : "bg-blue-500"
                }`}
              >
                {tab.kind === "pdf" ? "PDF" : "MD"}
              </span>
              <span class="truncate font-medium" title={tab.title}>
                {tab.title}
              </span>
            </li>
          {/each}
        </ul>
      </div>
    {/if}

    <div class="flex flex-wrap items-center justify-end gap-2 border-t border-zinc-200 bg-zinc-50/50 px-5 py-3 text-xs dark:border-zinc-800 dark:bg-zinc-900/50">
      <button
        type="button"
        disabled={busy}
        onclick={onIgnoreChanges}
        class="mr-auto rounded-md border border-red-200 bg-white px-3 py-1.5 font-medium text-red-600 transition-colors hover:bg-red-50 hover:text-red-700 disabled:opacity-40 dark:border-red-900/60 dark:bg-zinc-950 dark:text-red-400 dark:hover:bg-red-950/50 dark:hover:text-red-300"
      >
        Ignore Changes
      </button>
      <button
        type="button"
        disabled={busy}
        onclick={onSaveCopy}
        class="rounded-md border border-zinc-300 bg-white px-3 py-1.5 font-medium text-zinc-800 transition-colors hover:bg-zinc-100 disabled:opacity-40 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-200 dark:hover:bg-zinc-800"
      >
        Save a Copy
      </button>
      <button
        type="button"
        disabled={busy}
        onclick={onSaveNow}
        class="rounded-md bg-zinc-900 px-3.5 py-1.5 font-medium text-white transition-colors hover:bg-zinc-800 disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
      >
        Save Now
      </button>
    </div>
  </div>
</div>
