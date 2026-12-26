<script lang="ts">
  import { onMount } from "svelte";
  import { floatingPop } from "../lib/motion";

  interface Props {
    mode: "find" | "replace";
    query: string;
    replacement?: string;
    caseSensitive: boolean;
    matchCount: number;
    activeMatchIndex: number;
    onQueryChange: (value: string) => void;
    onReplacementChange?: (value: string) => void;
    onToggleCaseSensitive: () => void;
    onPrevious: () => void;
    onNext: () => void;
    onReplaceOne?: () => void;
    onReplaceAll?: () => void;
    onClose: () => void;
  }

  let {
    mode,
    query,
    replacement = "",
    caseSensitive,
    matchCount,
    activeMatchIndex,
    onQueryChange,
    onReplacementChange,
    onToggleCaseSensitive,
    onPrevious,
    onNext,
    onReplaceOne,
    onReplaceAll,
    onClose,
  }: Props = $props();

  let findInputEl = $state<HTMLInputElement | null>(null);

  export function focusFind() {
    findInputEl?.focus();
    findInputEl?.select();
  }

  onMount(() => {
    focusFind();
  });

  function handleFindKeydown(event: KeyboardEvent) {
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (event.shiftKey) {
        onPrevious();
      } else {
        onNext();
      }
    }
  }

  function handleReplaceKeydown(event: KeyboardEvent) {
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
    } else if (event.key === "Enter") {
      event.preventDefault();
      onReplaceOne?.();
    }
  }

  const counterText = $derived(
    !query
      ? ""
      : matchCount === 0
        ? "No matches"
        : `${activeMatchIndex + 1} of ${matchCount}`,
  );
</script>

<div
  transition:floatingPop
  role="region"
  aria-label="Find and Replace"
  class="absolute right-4 top-3 z-20 flex w-80 flex-col gap-1.5 rounded-lg border border-zinc-200 bg-white/95 p-2 shadow-lg backdrop-blur-xs dark:border-zinc-700 dark:bg-zinc-900/95"
>
  <div class="flex items-center gap-1">
    <input
      bind:this={findInputEl}
      type="text"
      aria-label="Find"
      placeholder="Find…"
      value={query}
      onkeydown={handleFindKeydown}
      oninput={(e) => onQueryChange((e.currentTarget as HTMLInputElement).value)}
      class="min-w-0 flex-1 rounded border border-zinc-200 bg-zinc-50 px-2 py-1 text-xs text-zinc-900 outline-none focus:border-zinc-400 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 dark:focus:border-zinc-500"
    />
    {#if counterText}
      <span class="shrink-0 px-1 text-[11px] tabular-nums text-zinc-500 dark:text-zinc-400">
        {counterText}
      </span>
    {/if}
    <button
      type="button"
      aria-label="Match case"
      aria-pressed={caseSensitive}
      onclick={onToggleCaseSensitive}
      class={`rounded px-1.5 py-1 text-[11px] font-medium ${
        caseSensitive
          ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"
          : "text-zinc-600 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800"
      }`}
    >
      Aa
    </button>
    <button
      type="button"
      aria-label="Previous match"
      disabled={matchCount === 0}
      onclick={onPrevious}
      class="rounded px-1.5 py-1 text-xs text-zinc-600 hover:bg-zinc-100 disabled:opacity-35 dark:text-zinc-300 dark:hover:bg-zinc-800"
    >
      &#x2191;
    </button>
    <button
      type="button"
      aria-label="Next match"
      disabled={matchCount === 0}
      onclick={onNext}
      class="rounded px-1.5 py-1 text-xs text-zinc-600 hover:bg-zinc-100 disabled:opacity-35 dark:text-zinc-300 dark:hover:bg-zinc-800"
    >
      &#x2193;
    </button>
    <button
      type="button"
      aria-label="Close find bar"
      onclick={onClose}
      class="rounded px-1.5 py-1 text-xs text-zinc-500 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800"
    >
      &#x2715;
    </button>
  </div>

  {#if mode === "replace"}
    <div class="flex items-center gap-1">
      <input
        type="text"
        aria-label="Replace"
        placeholder="Replace with…"
        value={replacement}
        onkeydown={handleReplaceKeydown}
        oninput={(e) =>
          onReplacementChange?.((e.currentTarget as HTMLInputElement).value)}
        class="min-w-0 flex-1 rounded border border-zinc-200 bg-zinc-50 px-2 py-1 text-xs text-zinc-900 outline-none focus:border-zinc-400 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 dark:focus:border-zinc-500"
      />
      <button
        type="button"
        disabled={matchCount === 0}
        onclick={() => onReplaceOne?.()}
        class="rounded border border-zinc-200 px-2 py-1 text-[11px] font-medium text-zinc-700 hover:bg-zinc-100 disabled:opacity-35 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
      >
        Replace
      </button>
      <button
        type="button"
        disabled={matchCount === 0}
        onclick={() => onReplaceAll?.()}
        class="rounded border border-zinc-200 px-2 py-1 text-[11px] font-medium text-zinc-700 hover:bg-zinc-100 disabled:opacity-35 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
      >
        Replace All
      </button>
    </div>
  {/if}
</div>
