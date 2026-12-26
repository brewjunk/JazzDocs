<script lang="ts">
  import {
    HIGHLIGHT_BRUSH_THICKNESS_OPTIONS,
    HIGHLIGHT_PALETTE,
    INK_PALETTE,
    INK_THICKNESS_OPTIONS,
    MAX_HIGHLIGHT_BRUSH_OPACITY,
    MIN_HIGHLIGHT_BRUSH_OPACITY,
    sameHexColor,
    type AnnotationColorSwatch,
    type InkThicknessOption,
  } from "../lib/pdfAnnotations";

  export type PdfAnnotationTool =
    | "select"
    | "highlight"
    | "highlightBrush"
    | "underline"
    | "strikethrough"
    | "note"
    | "textBox"
    | "ink"
    | "editText";

  interface Props {
    activeTool: PdfAnnotationTool;
    activeHighlightColor: string;
    activeBrushColor: string;
    activeBrushWidth: number;
    activeBrushOpacity: number;
    activeInkColor: string;
    activeInkWidth: number;
    hasTextSelection: boolean;
    onSelectPointer: () => void;
    onSelectHighlight: (colorHex?: string) => void;
    onToggleHighlightBrush: () => void;
    onSelectHighlightColor: (colorHex: string) => void;
    onSelectBrushColor: (colorHex: string) => void;
    onSelectBrushWidth: (widthPt: number) => void;
    onSelectBrushOpacity: (opacity: number) => void;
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
    activeBrushColor,
    activeBrushWidth,
    activeBrushOpacity,
    activeInkColor,
    activeInkWidth,
    hasTextSelection,
    onSelectPointer,
    onSelectHighlight,
    onToggleHighlightBrush,
    onSelectHighlightColor,
    onSelectBrushColor,
    onSelectBrushWidth,
    onSelectBrushOpacity,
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

  const brushOpacityMinPercent = Math.round(MIN_HIGHLIGHT_BRUSH_OPACITY * 100);
  const brushOpacityMaxPercent = Math.round(MAX_HIGHLIGHT_BRUSH_OPACITY * 100);

  function toolButtonClass(active: boolean, extra = ""): string {
    const stateClass = active
      ? "bg-zinc-900 text-white shadow-2xs dark:bg-zinc-100 dark:text-zinc-900"
      : "text-zinc-700 hover:bg-zinc-200/70 dark:text-zinc-200 dark:hover:bg-zinc-800";
    return `inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium transition-colors ${extra} ${stateClass}`;
  }

  function swatchClass(selected: boolean): string {
    return `h-4 w-4 rounded-full transition-transform ${
      selected
        ? "scale-110 ring-2 ring-zinc-900 ring-offset-1 dark:ring-zinc-100 dark:ring-offset-zinc-950"
        : "ring-1 ring-black/15 hover:scale-105"
    }`;
  }

  function isSelected(swatch: AnnotationColorSwatch, activeHex: string): boolean {
    return sameHexColor(swatch.hex, activeHex);
  }
</script>

{#snippet colorPicker(
  groupLabel: string,
  itemPrefix: string,
  palette: readonly AnnotationColorSwatch[],
  activeHex: string,
  onPick: (hex: string) => void,
)}
  <div role="group" aria-label={groupLabel} class="flex items-center gap-1.5">
    <span class="text-[11px] text-zinc-500 dark:text-zinc-400">Color</span>
    <div class="flex items-center gap-1 rounded-md border border-zinc-200 bg-white px-1.5 py-0.5 dark:border-zinc-700 dark:bg-zinc-900">
      {#each palette as swatch (swatch.id)}
        <button
          type="button"
          aria-label={`${itemPrefix} ${swatch.name}`}
          aria-pressed={isSelected(swatch, activeHex)}
          title={swatch.name}
          onclick={() => onPick(swatch.hex)}
          style={`background-color: ${swatch.hex};`}
          class={swatchClass(isSelected(swatch, activeHex))}
        ></button>
      {/each}
    </div>
  </div>
{/snippet}

{#snippet sizePicker(
  groupLabel: string,
  itemPrefix: string,
  options: readonly InkThicknessOption[],
  activeWidth: number,
  onPick: (widthPt: number) => void,
)}
  <div role="group" aria-label={groupLabel} class="flex items-center gap-1.5">
    <span class="text-[11px] text-zinc-500 dark:text-zinc-400">Size</span>
    <div class="flex items-center gap-0.5 rounded-md border border-zinc-200 bg-white p-0.5 dark:border-zinc-700 dark:bg-zinc-900">
      {#each options as opt (opt.id)}
        <button
          type="button"
          aria-label={`${itemPrefix} ${opt.label}`}
          aria-pressed={Math.abs(activeWidth - opt.widthPt) < 0.01}
          title={`${opt.label} (${opt.widthPt}pt)`}
          onclick={() => onPick(opt.widthPt)}
          class={toolButtonClass(
            Math.abs(activeWidth - opt.widthPt) < 0.01,
            "px-1.5 py-0.5 text-[11px]",
          )}
        >
          {opt.label}
        </button>
      {/each}
    </div>
  </div>
{/snippet}

<div
  data-testid="pdf-annotation-strip"
  role="toolbar"
  aria-label="PDF Annotations"
  class="flex shrink-0 flex-col border-b border-zinc-200 bg-zinc-50/95 text-xs dark:border-zinc-800 dark:bg-zinc-900/95"
>
  <!-- Primary tool bar: spatially stable, grouped by user intent -->
  <div class="flex flex-wrap items-center justify-center gap-1.5 px-3 py-1.5">
    <!-- Pointer / Exit drawing mode -->
    <button
      type="button"
      aria-pressed={activeTool === "select"}
      title="Select text or annotations"
      onclick={onSelectPointer}
      class={toolButtonClass(activeTool === "select")}
    >
      <svg
        xmlns="http://www.w3.org/2000/svg"
        viewBox="0 0 20 20"
        fill="none"
        stroke="currentColor"
        stroke-width="1.6"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
        class="h-3.5 w-3.5 shrink-0"
      >
        <path d="M5 3.5l10 7.5-4.8 1.2L8 16.5 5 3.5z" />
      </svg>
      <span>Select</span>
    </button>

    <div class="h-4 w-px bg-zinc-200 dark:bg-zinc-800" aria-hidden="true"></div>

    <!-- Group 1: Text Markup -->
    <div
      role="group"
      aria-label="Text markup tools"
      class="flex items-center gap-0.5 rounded-lg bg-zinc-200/50 p-0.5 dark:bg-zinc-800/50"
    >
      <span class="px-1.5 text-[10px] font-semibold uppercase tracking-wider text-zinc-400 dark:text-zinc-500">
        Text
      </span>
      <button
        type="button"
        aria-pressed={activeTool === "highlight"}
        title="Highlight selected text"
        onclick={() => onSelectHighlight()}
        class={toolButtonClass(activeTool === "highlight")}
      >
        Highlight
      </button>
      <button
        type="button"
        aria-pressed={activeTool === "underline"}
        title="Underline selected text"
        onclick={onSelectUnderline}
        class={toolButtonClass(activeTool === "underline", "underline underline-offset-2")}
      >
        Underline
      </button>
      <button
        type="button"
        aria-pressed={activeTool === "strikethrough"}
        title="Strikethrough selected text"
        onclick={onSelectStrikethrough}
        class={toolButtonClass(activeTool === "strikethrough", "line-through")}
      >
        Strikethrough
      </button>
    </div>

    <!-- Group 2: Freehand Drawing -->
    <div
      role="group"
      aria-label="Drawing tools"
      class="flex items-center gap-0.5 rounded-lg bg-zinc-200/50 p-0.5 dark:bg-zinc-800/50"
    >
      <span class="px-1.5 text-[10px] font-semibold uppercase tracking-wider text-zinc-400 dark:text-zinc-500">
        Draw
      </span>
      <button
        type="button"
        aria-pressed={activeTool === "highlightBrush"}
        title="Highlight Brush: brush transparent color over anything"
        onclick={onToggleHighlightBrush}
        class={toolButtonClass(activeTool === "highlightBrush")}
      >
        <svg
          xmlns="http://www.w3.org/2000/svg"
          viewBox="0 0 20 20"
          fill="none"
          stroke="currentColor"
          stroke-width="1.6"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
          class="h-3.5 w-3.5 shrink-0"
        >
          <path d="M12.5 3.5l4 4-7.5 7.5-4.5 1 1-4.5 7-8z" />
          <path d="M10.5 5.5l4 4" />
          <path d="M3 17.5h14" stroke-opacity="0.45" />
        </svg>
        <span>Highlight Brush</span>
      </button>
      <button
        type="button"
        aria-pressed={activeTool === "ink"}
        title="Freehand Ink: draw with a fountain pen"
        onclick={onToggleInk}
        class={toolButtonClass(activeTool === "ink")}
      >
        <svg
          xmlns="http://www.w3.org/2000/svg"
          viewBox="0 0 20 20"
          fill="none"
          stroke="currentColor"
          stroke-width="1.5"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
          class="h-3.5 w-3.5 shrink-0"
        >
          <path d="M10 2.5L14.5 9.5L12.5 14H7.5L5.5 9.5L10 2.5Z" />
          <path d="M10 2.5V9.5" />
          <circle cx="10" cy="10.2" r="1" fill="currentColor" stroke="none" />
          <path d="M7 14h6v2.5H7z" />
        </svg>
        <span>Freehand Ink</span>
      </button>
    </div>

    <!-- Group 3: Insert Notes & Objects -->
    <div
      role="group"
      aria-label="Insert tools"
      class="flex items-center gap-0.5 rounded-lg bg-zinc-200/50 p-0.5 dark:bg-zinc-800/50"
    >
      <span class="px-1.5 text-[10px] font-semibold uppercase tracking-wider text-zinc-400 dark:text-zinc-500">
        Insert
      </span>
      <button
        type="button"
        aria-pressed={activeTool === "note"}
        title="Click anywhere on a page to pin a Note"
        onclick={onTogglePinNote}
        class={toolButtonClass(activeTool === "note")}
      >
        Pin Note
      </button>
      <button
        type="button"
        aria-pressed={activeTool === "textBox"}
        title="Click anywhere on a page to add a Text Box"
        onclick={onToggleTextBox}
        class={toolButtonClass(activeTool === "textBox")}
      >
        Text Box
      </button>
      <button
        type="button"
        title="Insert an image or signature onto the current page"
        onclick={onInsertImage}
        class={toolButtonClass(false)}
      >
        Insert Image
      </button>
    </div>

    <!-- Group 4: Content Edit -->
    <div
      role="group"
      aria-label="Content editing"
      class="flex items-center gap-0.5 rounded-lg bg-zinc-200/50 p-0.5 dark:bg-zinc-800/50"
    >
      <button
        type="button"
        aria-pressed={activeTool === "editText"}
        title="Click a text block on the page to edit it in-place"
        onclick={onToggleEditText}
        class={toolButtonClass(activeTool === "editText")}
      >
        Edit Text
      </button>
    </div>

    <div class="ml-auto flex items-center">
      <button
        type="button"
        aria-label="Close annotation strip"
        title="Done annotating"
        onclick={onClose}
        class="rounded-md px-2.5 py-1 text-xs font-medium text-zinc-500 hover:bg-zinc-200/70 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
      >
        Done
      </button>
    </div>
  </div>

  <!-- Contextual secondary bar: fixed height prevents vertical layout jumps -->
  <div
    data-testid="pdf-tool-options-bar"
    class="flex min-h-[34px] flex-wrap items-center justify-center gap-3 border-t border-zinc-200/80 bg-white/80 px-3 py-1 text-xs dark:border-zinc-800/80 dark:bg-zinc-950/70"
  >
    {#if activeTool === "highlight" || (hasTextSelection && activeTool === "select")}
      {@render colorPicker("Highlight colors", "Highlight color", HIGHLIGHT_PALETTE, activeHighlightColor, onSelectHighlightColor)}
      <span class="text-[11px] text-zinc-500 dark:text-zinc-400">
        {hasTextSelection
          ? "Text selected: click Highlight, Underline, or Strikethrough"
          : "Select text on the page to highlight"}
      </span>
    {:else if activeTool === "highlightBrush"}
      {@render colorPicker("Brush colors", "Brush color", HIGHLIGHT_PALETTE, activeBrushColor, onSelectBrushColor)}
      <div class="h-4 w-px bg-zinc-200 dark:bg-zinc-800" aria-hidden="true"></div>
      {@render sizePicker("Highlight brush thickness", "Brush thickness", HIGHLIGHT_BRUSH_THICKNESS_OPTIONS, activeBrushWidth, onSelectBrushWidth)}
      <div class="h-4 w-px bg-zinc-200 dark:bg-zinc-800" aria-hidden="true"></div>
      <div
        role="group"
        aria-label="Brush transparency"
        class="flex items-center gap-1.5"
      >
        <span class="text-[11px] text-zinc-500 dark:text-zinc-400">Opacity</span>
        <input
          type="range"
          aria-label="Brush opacity"
          min={brushOpacityMinPercent}
          max={brushOpacityMaxPercent}
          step={5}
          value={Math.round(activeBrushOpacity * 100)}
          oninput={(e) =>
            onSelectBrushOpacity(
              Number((e.currentTarget as HTMLInputElement).value) / 100,
            )}
          class="h-1.5 w-20 cursor-pointer accent-zinc-800 dark:accent-zinc-200"
        />
        <span class="w-8 text-right text-[11px] tabular-nums text-zinc-600 dark:text-zinc-300">
          {Math.round(activeBrushOpacity * 100)}%
        </span>
      </div>
      <span class="text-[11px] text-zinc-500 dark:text-zinc-400">
        Drag anywhere on the page to highlight
      </span>
    {:else if activeTool === "ink"}
      {@render colorPicker("Ink colors", "Ink color", INK_PALETTE, activeInkColor, onSelectInkColor)}
      <div class="h-4 w-px bg-zinc-200 dark:bg-zinc-800" aria-hidden="true"></div>
      {@render sizePicker("Ink thickness", "Ink thickness", INK_THICKNESS_OPTIONS, activeInkWidth, onSelectInkWidth)}
      <span class="text-[11px] text-zinc-500 dark:text-zinc-400">
        Draw freehand anywhere on the page
      </span>
    {:else if activeTool === "underline"}
      <span class="text-[11px] text-zinc-500 dark:text-zinc-400">
        Select text on the page to underline
      </span>
    {:else if activeTool === "strikethrough"}
      <span class="text-[11px] text-zinc-500 dark:text-zinc-400">
        Select text on the page to strike through
      </span>
    {:else if activeTool === "note"}
      <span class="text-[11px] text-zinc-500 dark:text-zinc-400">
        Click anywhere on the page to pin a Note
      </span>
    {:else if activeTool === "textBox"}
      <span class="text-[11px] text-zinc-500 dark:text-zinc-400">
        Click anywhere on the page to place a Text Box
      </span>
    {:else if activeTool === "editText"}
      <span class="text-[11px] text-zinc-500 dark:text-zinc-400">
        Click any text block on the page to edit it in-place
      </span>
    {:else}
      <span class="text-[11px] text-zinc-500 dark:text-zinc-400">
        Select text or click an annotation to edit, or pick a tool above
      </span>
    {/if}
  </div>
</div>
