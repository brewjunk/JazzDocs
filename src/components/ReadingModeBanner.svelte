<script lang="ts">
  interface Props {
    onRead: () => void;
    onDismiss: () => void;
    onDontAskAgain: () => void;
  }

  let { onRead, onDismiss, onDontAskAgain }: Props = $props();
</script>

<div
  data-testid="reading-mode-banner"
  role="region"
  aria-label="Reading Mode prompt"
  class="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-200 bg-zinc-50 px-4 py-1.5 text-xs text-zinc-800 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200"
>
  <span>Read this PDF Document in Reading Mode?</span>
  <div class="flex shrink-0 items-center gap-2">
    <button
      type="button"
      title="Two pages side by side, like a book (Ctrl+Shift+R)"
      onclick={onRead}
      class="rounded bg-zinc-900 px-2.5 py-1 font-medium text-white hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
    >
      Reading Mode
    </button>
    <button
      type="button"
      onclick={onDismiss}
      class="rounded border border-zinc-300 bg-white px-2.5 py-1 font-medium text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-200 dark:hover:bg-zinc-800"
    >
      Default View
    </button>
    <button
      type="button"
      onclick={onDontAskAgain}
      class="rounded px-2 py-1 text-zinc-500 hover:bg-zinc-200/70 hover:text-zinc-800 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
    >
      Don't ask again
    </button>
  </div>
</div>
