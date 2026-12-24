<script lang="ts">
  import {
    HIGHLIGHT_PALETTE,
    type HighlightColorSwatch,
  } from "../lib/pdfAnnotations";

  export type PdfAnnotationTool =
    | "select"
    | "highlight"
    | "underline"
    | "strikethrough"
    | "note";

  interface Props {
    activeTool: PdfAnnotationTool;
    activeHighlightColor: string;
    hasTextSelection: boolean;
    onSelectHighlight: (colorHex?: string) => void;
    onSelectHighlightColor: (colorHex: string) => void;
    onSelectUnderline: () => void;
    onSelectStrikethrough: () => void;
    onTogglePinNote: () => void;
    onClose: () => void;
  }

  let {
    activeTool,
    activeHighlightColor,
    hasTextSelection,
    onSelectHighlight,
    onSelectHighlightColor,
    onSelectUnderline,
    onSelectStrikethrough,
    onTogglePinNote,
    onClose,
  }: Props = $props();

  function isSelectedSwatch(swatch: HighlightColorSwatch): boolean {
    return swatch.hex.toUpperCase() === activeHighlightColor.toUpperCase();
  }
</script>

<div
  data-testid="pdf-annotation-strip"
  role="toolbar"
  aria-label="PDF Annotations"
  class="flex shrink-0 items-center justify-center gap-2 border-b border-zinc-200 bg-zinc-50/95 px-3 py-1.5 text-xs dark:border-zinc-800 dark:bg-zinc-900/95"
>
  <button
    type="button"
    aria-pressed={activeTool === "highlight"}
    onclick={() => onSelectHighlight()}
    class={`rounded px-2 py-1 font-medium transition-colors ${
      activeTool === "highlight"
        ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"
        : "text-zinc-700 hover:bg-zinc-200/70 dark:text-zinc-200 dark:hover:bg-zinc-800"
    }`}
  >
    Highlight
  </button>

  <div
    role="group"
    aria-label="Highlight colors"
    class="flex items-center gap-1 rounded-md border border-zinc-200 bg-white px-1.5 py-0.5 dark:border-zinc-700 dark:bg-zinc-950"
  >
    {#each HIGHLIGHT_PALETTE as swatch (swatch.id)}
      <button
        type="button"
        aria-label={`Highlight color ${swatch.name}`}
        aria-pressed={isSelectedSwatch(swatch)}
        title={swatch.name}
        onclick={() => onSelectHighlightColor(swatch.hex)}
        style={`background-color: ${swatch.hex};`}
        class={`h-4 w-4 rounded-full transition-transform ${
          isSelectedSwatch(swatch)
            ? "scale-110 ring-2 ring-zinc-900 ring-offset-1 dark:ring-zinc-100 dark:ring-offset-zinc-950"
            : "ring-1 ring-black/15 hover:scale-105"
        }`}
      ></button>
    {/each}
  </div>

  <div class="h-4 w-px bg-zinc-200 dark:bg-zinc-800"></div>

  <button
    type="button"
    aria-pressed={activeTool === "underline"}
    onclick={onSelectUnderline}
    class={`rounded px-2 py-1 font-medium underline underline-offset-2 transition-colors ${
      activeTool === "underline"
        ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"
        : "text-zinc-700 hover:bg-zinc-200/70 dark:text-zinc-200 dark:hover:bg-zinc-800"
    }`}
  >
    Underline
  </button>

  <button
    type="button"
    aria-pressed={activeTool === "strikethrough"}
    onclick={onSelectStrikethrough}
    class={`rounded px-2 py-1 font-medium line-through transition-colors ${
      activeTool === "strikethrough"
        ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"
        : "text-zinc-700 hover:bg-zinc-200/70 dark:text-zinc-200 dark:hover:bg-zinc-800"
    }`}
  >
    Strikethrough
  </button>

  <div class="h-4 w-px bg-zinc-200 dark:bg-zinc-800"></div>

  <button
    type="button"
    aria-pressed={activeTool === "note"}
    onclick={onTogglePinNote}
    class={`rounded px-2 py-1 font-medium transition-colors ${
      activeTool === "note"
        ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"
        : "text-zinc-700 hover:bg-zinc-200/70 dark:text-zinc-200 dark:hover:bg-zinc-800"
    }`}
  >
    Pin Note
  </button>

  {#if hasTextSelection}
    <span class="ml-1 text-[11px] text-zinc-500 dark:text-zinc-400">
      Text selected
    </span>
  {:else if activeTool === "note"}
    <span class="ml-1 text-[11px] text-zinc-500 dark:text-zinc-400">
      Click page to pin Note
    </span>
  {/if}

  <div class="ml-auto flex items-center">
    <button
      type="button"
      aria-label="Close annotation strip"
      title="Done annotating"
      onclick={onClose}
      class="rounded px-2 py-1 text-xs font-medium text-zinc-500 hover:bg-zinc-200/70 hover:text-zinc-800 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
    >
      Done
    </button>
  </div>
</div>
