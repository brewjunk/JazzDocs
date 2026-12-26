<script lang="ts">
  import { floatingPop } from "../lib/motion";

  interface Props {
    zoom: number;
    min: number;
    max: number;
    onSetZoom: (percent: number) => void;
    onResetZoom: () => void;
    onClose: () => void;
  }

  let { zoom, min, max, onSetZoom, onResetZoom, onClose }: Props = $props();
</script>

<div
  transition:floatingPop={{ y: 6 }}
  data-testid="floating-zoom-slider"
  role="region"
  aria-label="Zoom controls"
  class="fixed bottom-4 right-4 z-20 flex items-center gap-2 rounded-full border border-zinc-200/90 bg-white/90 px-3 py-1.5 text-xs text-zinc-700 shadow-md backdrop-blur-xs dark:border-zinc-700/90 dark:bg-zinc-900/90 dark:text-zinc-200"
>
  <svg
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 20 20"
    fill="none"
    stroke="currentColor"
    stroke-width="1.75"
    aria-hidden="true"
    class="h-3.5 w-3.5 shrink-0 text-zinc-500 dark:text-zinc-400"
  >
    <circle cx="9" cy="9" r="5.5" />
    <path stroke-linecap="round" d="M13.2 13.2L17 17" />
  </svg>
  <input
    type="range"
    aria-label="Document zoom"
    {min}
    {max}
    step={5}
    value={zoom}
    oninput={(e) => onSetZoom(Number((e.currentTarget as HTMLInputElement).value))}
    class="h-1.5 w-24 cursor-pointer accent-zinc-800 dark:accent-zinc-200"
  />
  <button
    type="button"
    title="Reset zoom (Ctrl+0)"
    onclick={onResetZoom}
    class="w-9 text-right text-[11px] font-medium tabular-nums text-zinc-600 hover:text-zinc-950 dark:text-zinc-300 dark:hover:text-white"
  >
    {zoom}%
  </button>
  <button
    type="button"
    aria-label="Hide Zoom Slider"
    title="Hide Zoom Slider (reopen in View menu)"
    onclick={onClose}
    class="ml-0.5 rounded-full p-0.5 text-[10px] leading-none text-zinc-400 hover:bg-zinc-200 hover:text-zinc-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
  >
    &#x2715;
  </button>
</div>
