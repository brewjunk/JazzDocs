<script lang="ts">
  interface Props {
    currentPage: number;
    pageCount: number;
    onGoToPage: (pageNumber: number) => void;
  }

  let { currentPage, pageCount, onGoToPage }: Props = $props();

  let editing = $state(false);
  let draftValue = $state("");

  const displayValue = $derived(editing ? draftValue : String(currentPage));

  function handleFocus(event: FocusEvent) {
    editing = true;
    draftValue = String(currentPage);
    (event.currentTarget as HTMLInputElement).select();
  }

  function commitJump() {
    if (!editing) return;
    const parsed = Number.parseInt(draftValue.trim(), 10);
    editing = false;
    if (Number.isFinite(parsed) && pageCount > 0) {
      const clamped = Math.max(1, Math.min(pageCount, parsed));
      onGoToPage(clamped);
    }
  }

  function handleKeydown(event: KeyboardEvent) {
    if (event.key === "Enter") {
      event.preventDefault();
      commitJump();
      (event.currentTarget as HTMLInputElement).blur();
    } else if (event.key === "Escape") {
      event.preventDefault();
      editing = false;
      (event.currentTarget as HTMLInputElement).blur();
    }
  }
</script>

{#if pageCount > 0}
  <div
    data-testid="pdf-page-navigator"
    role="region"
    aria-label="Page navigation"
    class="absolute right-3 top-1/2 z-20 flex w-11 -translate-y-1/2 flex-col items-center rounded-xl border border-zinc-200/90 bg-white/90 px-1 py-2 text-xs shadow-md backdrop-blur-xs dark:border-zinc-700/90 dark:bg-zinc-900/90"
  >
    <input
      type="text"
      inputmode="numeric"
      aria-label="Current page"
      title="Type a page number and press Enter"
      value={displayValue}
      onfocus={handleFocus}
      oninput={(e) => {
        draftValue = (e.currentTarget as HTMLInputElement).value;
      }}
      onblur={commitJump}
      onkeydown={handleKeydown}
      class="w-9 rounded py-0.5 text-center text-xs font-semibold tabular-nums text-zinc-900 outline-none focus:bg-zinc-100 focus:ring-1 focus:ring-zinc-400 dark:text-zinc-100 dark:focus:bg-zinc-800 dark:focus:ring-zinc-600"
    />
    <div class="my-1.5 h-px w-5 bg-zinc-200 dark:bg-zinc-700" aria-hidden="true"></div>
    <button
      type="button"
      aria-label={`Last page (${pageCount})`}
      title={`Jump to last page (${pageCount})`}
      onclick={() => onGoToPage(pageCount)}
      class="w-9 rounded py-0.5 text-center text-[11px] font-medium tabular-nums text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
    >
      {pageCount}
    </button>
  </div>
{/if}
