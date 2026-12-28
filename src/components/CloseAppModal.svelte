<script lang="ts">
  import { modalBackdrop, sheetDrop } from "../lib/motion";

  interface Props {
    onYes: () => void;
    onNo: () => void;
  }

  let { onYes, onNo }: Props = $props();

  let yesButton = $state<HTMLButtonElement | null>(null);

  $effect(() => yesButton?.focus());
</script>

<div
  transition:modalBackdrop
  role="presentation"
  class="absolute inset-0 z-50 flex items-start justify-center bg-black/35 p-4 pt-14 backdrop-blur-[2px]"
  onclick={(e) => {
    if (e.target === e.currentTarget) onNo();
  }}
>
  <div
    transition:sheetDrop
    role="dialog"
    aria-modal="true"
    aria-labelledby="close-app-heading"
    tabindex="-1"
    data-testid="close-app-modal"
    class="w-full max-w-sm overflow-hidden rounded-xl border border-zinc-200 bg-white shadow-2xl dark:border-zinc-800 dark:bg-zinc-900"
  >
    <h2
      id="close-app-heading"
      class="px-5 py-5 text-sm font-semibold tracking-tight text-zinc-900 dark:text-zinc-100"
    >
      Are you sure you want to close JazzDocs?
    </h2>
    <div
      class="flex items-center justify-end gap-2 border-t border-zinc-200 bg-zinc-50/50 px-5 py-3 text-xs dark:border-zinc-800 dark:bg-zinc-900/50"
    >
      <button
        type="button"
        onclick={onNo}
        class="min-w-16 rounded-md border border-zinc-300 bg-white px-3 py-1.5 font-medium text-zinc-800 transition-colors hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-200 dark:hover:bg-zinc-800"
      >
        No
      </button>
      <button
        bind:this={yesButton}
        type="button"
        onclick={onYes}
        class="min-w-16 rounded-md bg-zinc-900 px-3.5 py-1.5 font-medium text-white transition-colors hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
      >
        Yes
      </button>
    </div>
  </div>
</div>
