<script lang="ts">
  import { tick } from "svelte";
  import type { RecentDocument } from "../lib/ipc";
  import { menuPop } from "../lib/motion";
  import DocumentName from "./DocumentName.svelte";

  interface Props {
    documents: RecentDocument[];
    /** Whether there is anything to clear, which may be only Documents that are open. */
    canClear: boolean;
    onOpen: (path: string) => void;
    onClear: () => void;
  }

  let { documents, canClear, onOpen, onClear }: Props = $props();

  const hasItems = $derived(documents.length > 0 || canClear);

  let isOpen = $state(false);
  let trigger = $state<HTMLButtonElement>();
  let submenu = $state<HTMLDivElement>();

  function items(): HTMLButtonElement[] {
    return [...(submenu?.querySelectorAll<HTMLButtonElement>("button") ?? [])];
  }

  async function openWithKeyboard() {
    isOpen = true;
    await tick();
    items()[0]?.focus();
  }

  function handleTriggerKeydown(e: KeyboardEvent) {
    if (e.key !== "ArrowRight" && e.key !== "Enter" && e.key !== " ") return;
    e.preventDefault();
    e.stopPropagation();
    void openWithKeyboard();
  }

  function handleSubmenuKeydown(e: KeyboardEvent) {
    if (e.key === "ArrowLeft") {
      trigger?.focus();
      isOpen = false;
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      const all = items();
      const step = e.key === "ArrowDown" ? 1 : -1;
      const current = all.indexOf(document.activeElement as HTMLButtonElement);
      all[(current + step + all.length) % all.length]?.focus();
    } else {
      return;
    }
    e.preventDefault();
    e.stopPropagation();
  }
</script>

<div
  class="relative"
  role="presentation"
  onmouseenter={() => (isOpen = hasItems)}
  onmouseleave={() => (isOpen = false)}
>
  <!-- A click only opens, as the pointer has opened the submenu already when it gets here. -->
  <button
    bind:this={trigger}
    type="button"
    role="menuitem"
    aria-haspopup="menu"
    aria-expanded={isOpen}
    disabled={!hasItems}
    onclick={() => (isOpen = true)}
    onkeydown={handleTriggerKeydown}
    class="flex w-full items-center justify-between px-3 py-1.5 text-left text-xs text-zinc-800 hover:bg-zinc-100 disabled:opacity-40 disabled:hover:bg-transparent dark:text-zinc-200 dark:hover:bg-zinc-800 dark:disabled:hover:bg-transparent"
  >
    <span>Open Recent</span>
    <span aria-hidden="true" class="text-zinc-400">&#x203A;</span>
  </button>
  {#if isOpen}
    <div
      bind:this={submenu}
      transition:menuPop
      role="menu"
      aria-label="Open Recent"
      tabindex="-1"
      onkeydown={handleSubmenuKeydown}
      class="absolute -top-1 left-full z-50 w-max min-w-64 max-w-[36rem] rounded-md border border-zinc-200 bg-white py-1 shadow-lg dark:border-zinc-700 dark:bg-zinc-900"
    >
      {#each documents as doc (doc.path)}
        <button
          type="button"
          role="menuitem"
          title={doc.path}
          onclick={() => onOpen(doc.path)}
          class="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-zinc-800 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-800"
        >
          <span
            class={`shrink-0 rounded px-1 py-0.5 text-[9px] font-bold leading-none tracking-tight text-white ${
              doc.kind === "pdf" ? "bg-red-600" : "bg-blue-500"
            }`}
          >
            {doc.kind === "pdf" ? "PDF" : "MD"}
          </span>
          <span class="truncate"><DocumentName title={doc.title} path={doc.path} /></span>
        </button>
      {/each}
      {#if canClear}
        {#if documents.length > 0}
          <div class="my-1 border-t border-zinc-200 dark:border-zinc-800"></div>
        {/if}
        <button
          type="button"
          role="menuitem"
          onclick={onClear}
          class="flex w-full items-center px-3 py-1.5 text-left text-xs text-zinc-800 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-800"
        >
          Clear Recent Documents
        </button>
      {/if}
    </div>
  {/if}
</div>
