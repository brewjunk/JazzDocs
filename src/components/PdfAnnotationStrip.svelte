<script lang="ts">
  import {
    HIGHLIGHT_PALETTE,
    INK_PALETTE,
    INK_THICKNESS_OPTIONS,
    sameHexColor,
    type AnnotationColorSwatch,
  } from "../lib/pdfAnnotations";

  export type PdfAnnotationTool =
    | "select"
    | "highlight"
    | "underline"
    | "strikethrough"
    | "note"
    | "textBox"
    | "ink"
    | "editText";

  interface Props {
    activeTool: PdfAnnotationTool;
    activeHighlightColor: string;
    activeInkColor: string;
    activeInkWidth: number;
    hasTextSelection: boolean;
    onSelectHighlight: (colorHex?: string) => void;
    onSelectHighlightColor: (colorHex: string) => void;
    onSelectUnderline: () => void;
    onSelectStrikethrough: () => void;
    onTogglePinNote: () => void;
    onToggleTextBox: () => void;
    onToggleInk: () => void;
    onSelectInkColor: (colorHex: string) => void;
    onSelectInkWidth: (widthPt: number) => void;
    onToggleEditText: () => void;
    onInsertImage: () => void;
    onClose: () => void;
  }

  let {
    activeTool,
    activeHighlightColor,
    activeInkColor,
    activeInkWidth,
    hasTextSelection,
    onSelectHighlight,
    onSelectHighlightColor,
    onSelectUnderline,
    onSelectStrikethrough,
    onTogglePinNote,
    onToggleTextBox,
    onToggleInk,
    onSelectInkColor,
    onSelectInkWidth,
    onToggleEditText,
    onInsertImage,
    onClose,
  }: Props = $props();

  function isSelectedSwatch(swatch: AnnotationColorSwatch): boolean {
    return sameHexColor(swatch.hex, activeHighlightColor);
  }

  function isSelectedInkSwatch(swatch: AnnotationColorSwatch): boolean {
    return sameHexColor(swatch.hex, activeInkColor);
  }

  function toolButtonClass(active: boolean, extra = ""): string {
    const stateClass = active
      ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"
      : "text-zinc-700 hover:bg-zinc-200/70 dark:text-zinc-200 dark:hover:bg-zinc-800";
    return `rounded px-2 py-1 font-medium transition-colors ${extra} ${stateClass}`;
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
    class={toolButtonClass(activeTool === "highlight")}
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
    class={toolButtonClass(activeTool === "underline", "underline underline-offset-2")}
  >
    Underline
  </button>

  <button
    type="button"
    aria-pressed={activeTool === "strikethrough"}
    onclick={onSelectStrikethrough}
    class={toolButtonClass(activeTool === "strikethrough", "line-through")}
  >
    Strikethrough
  </button>

  <div class="h-4 w-px bg-zinc-200 dark:bg-zinc-800"></div>

  <button
    type="button"
    aria-pressed={activeTool === "note"}
    onclick={onTogglePinNote}
    class={toolButtonClass(activeTool === "note")}
  >
    Pin Note
  </button>

  <button
    type="button"
    aria-pressed={activeTool === "textBox"}
    onclick={onToggleTextBox}
    class={toolButtonClass(activeTool === "textBox")}
  >
    Text Box
  </button>

  <button
    type="button"
    aria-pressed={activeTool === "ink"}
    onclick={onToggleInk}
    class={toolButtonClass(activeTool === "ink")}
  >
    Freehand Ink
  </button>

  <div class="h-4 w-px bg-zinc-200 dark:bg-zinc-800"></div>

  <button
    type="button"
    aria-pressed={activeTool === "editText"}
    onclick={onToggleEditText}
    class={toolButtonClass(activeTool === "editText")}
  >
    Edit Text
  </button>

  <button
    type="button"
    onclick={onInsertImage}
    class={toolButtonClass(false)}
  >
    Insert Image
  </button>

  {#if activeTool === "ink"}
    <div class="h-4 w-px bg-zinc-200 dark:bg-zinc-800"></div>

    <div
      role="group"
      aria-label="Ink colors"
      class="flex items-center gap-1 rounded-md border border-zinc-200 bg-white px-1.5 py-0.5 dark:border-zinc-700 dark:bg-zinc-950"
    >
      {#each INK_PALETTE as swatch (swatch.id)}
        <button
          type="button"
          aria-label={`Ink color ${swatch.name}`}
          aria-pressed={isSelectedInkSwatch(swatch)}
          title={swatch.name}
          onclick={() => onSelectInkColor(swatch.hex)}
          style={`background-color: ${swatch.hex};`}
          class={`h-4 w-4 rounded-full transition-transform ${
            isSelectedInkSwatch(swatch)
              ? "scale-110 ring-2 ring-zinc-900 ring-offset-1 dark:ring-zinc-100 dark:ring-offset-zinc-950"
              : "ring-1 ring-black/15 hover:scale-105"
          }`}
        ></button>
      {/each}
    </div>

    <div
      role="group"
      aria-label="Ink thickness"
      class="flex items-center gap-0.5 rounded-md border border-zinc-200 bg-white p-0.5 dark:border-zinc-700 dark:bg-zinc-950"
    >
      {#each INK_THICKNESS_OPTIONS as opt (opt.id)}
        <button
          type="button"
          aria-label={`Ink thickness ${opt.label}`}
          aria-pressed={Math.abs(activeInkWidth - opt.widthPt) < 0.01}
          title={`${opt.label} (${opt.widthPt}pt)`}
          onclick={() => onSelectInkWidth(opt.widthPt)}
          class={toolButtonClass(
            Math.abs(activeInkWidth - opt.widthPt) < 0.01,
            "px-1.5 py-0.5 text-[11px]",
          )}
        >
          {opt.label}
        </button>
      {/each}
    </div>
  {/if}

  {#if hasTextSelection}
    <span class="ml-1 text-[11px] text-zinc-500 dark:text-zinc-400">
      Text selected
    </span>
  {:else if activeTool === "note"}
    <span class="ml-1 text-[11px] text-zinc-500 dark:text-zinc-400">
      Click page to pin Note
    </span>
  {:else if activeTool === "textBox"}
    <span class="ml-1 text-[11px] text-zinc-500 dark:text-zinc-400">
      Click page to place Text Box
    </span>
  {:else if activeTool === "ink"}
    <span class="ml-1 text-[11px] text-zinc-500 dark:text-zinc-400">
      Draw on page
    </span>
  {:else if activeTool === "editText"}
    <span class="ml-1 text-[11px] text-zinc-500 dark:text-zinc-400">
      Click text block to edit in-place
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
