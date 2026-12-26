<script lang="ts">
  import { fade } from "svelte/transition";

  interface Props {
    zoom: number;
    visible: boolean;
  }

  let { zoom, visible }: Props = $props();
</script>

{#if visible}
  <div
    transition:fade={{ duration: 180 }}
    data-testid="zoom-pill"
    aria-live="polite"
    class="pointer-events-none absolute bottom-14 right-4 z-20 rounded-full border border-zinc-200 bg-white/90 px-3 py-1 text-xs font-medium tabular-nums text-zinc-700 shadow-sm backdrop-blur-xs dark:border-zinc-700 dark:bg-zinc-900/90 dark:text-zinc-200"
  >
    {zoom}%
  </div>
{/if}
