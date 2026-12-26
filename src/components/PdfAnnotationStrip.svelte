<script lang="ts">
  import { stripSlide } from "../lib/motion";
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
    editTextNoBlocks?: boolean;
    selectedTextBoxColor?: string | null;
    selectedTextBoxFontSize?: number | null;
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
    onSelectTextBoxColor?: (colorHex: string) => void;
    onSelectTextBoxFontSize?: (fontSizePt: number) => void;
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
    editTextNoBlocks = false,
    selectedTextBoxColor = null,
    selectedTextBoxFontSize = null,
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
    onSelectTextBoxColor,
    onSelectTextBoxFontSize,
    onToggleInk,
    onSelectInkColor,
    onSelectInkWidth,
    onToggleEditText,
    onInsertImage,
    onClose,
  }: Props = $props();

  const brushOpacityMinPercent = Math.round(MIN_HIGHLIGHT_BRUSH_OPACITY * 100);
  const brushOpacityMaxPercent = Math.round(MAX_HIGHLIGHT_BRUSH_OPACITY * 100);
  const TEXT_BOX_FONT_SIZES = [10, 12, 14, 18] as const;

  const showTextTab = $derived(
    activeTool === "highlight" ||
      activeTool === "underline" ||
      activeTool === "strikethrough" ||
      (hasTextSelection && activeTool === "select"),
  );
  const showDrawTab = $derived(
    activeTool === "highlightBrush" || activeTool === "ink",
  );
  const showInsertTab = $derived(
    activeTool === "note" ||
      activeTool === "textBox" ||
      (activeTool === "select" &&
        Boolean(selectedTextBoxColor && onSelectTextBoxColor && onSelectTextBoxFontSize)),
  );
  const showEditTab = $derived(activeTool === "editText");

  function toolButtonClass(active: boolean, extra = ""): string {
    const stateClass = active
      ? "bg-zinc-900 text-white shadow-xs dark:bg-zinc-100 dark:text-zinc-900"
      : "text-zinc-700 hover:bg-black/[0.055] hover:text-zinc-950 dark:text-zinc-200 dark:hover:bg-white/[0.08] dark:hover:text-white";
    return `inline-flex items-center gap-1 whitespace-nowrap rounded-lg px-1.5 py-1 text-[11px] font-medium leading-none transition-all ${extra} ${stateClass}`;
  }

  function optionPillClass(active: boolean): string {
    return active
      ? "rounded-md bg-zinc-900 px-2 py-0.5 text-[11px] font-medium text-white shadow-2xs transition-colors dark:bg-zinc-100 dark:text-zinc-900"
      : "rounded-md px-2 py-0.5 text-[11px] font-medium text-zinc-600 transition-colors hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800 dark:hover:text-zinc-100";
  }

  function swatchClass(selected: boolean): string {
    return `h-4 w-4 rounded-full transition-transform ${
      selected
        ? "scale-110 ring-2 ring-zinc-900 ring-offset-1 dark:ring-zinc-100 dark:ring-offset-zinc-900"
        : "ring-1 ring-black/15 hover:scale-110"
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
    <span class="text-[10.5px] font-medium text-zinc-500 dark:text-zinc-400">Color</span>
    <div class="flex items-center gap-1.5 rounded-lg border border-zinc-200/80 bg-zinc-50/90 px-2 py-1 dark:border-zinc-700/80 dark:bg-zinc-950/70">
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
    <span class="text-[10.5px] font-medium text-zinc-500 dark:text-zinc-400">Size</span>
    <div class="flex items-center gap-0.5 rounded-lg border border-zinc-200/80 bg-zinc-50/90 p-0.5 dark:border-zinc-700/80 dark:bg-zinc-950/70">
      {#each options as opt (opt.id)}
        <button
          type="button"
          aria-label={`${itemPrefix} ${opt.label}`}
          aria-pressed={Math.abs(activeWidth - opt.widthPt) < 0.01}
          title={`${opt.label} (${opt.widthPt}pt)`}
          onclick={() => onPick(opt.widthPt)}
          class={optionPillClass(Math.abs(activeWidth - opt.widthPt) < 0.01)}
        >
          {opt.label}
        </button>
      {/each}
    </div>
  </div>
{/snippet}

<div
  transition:stripSlide
  data-testid="pdf-annotation-strip"
  role="toolbar"
  tabindex="-1"
  aria-label="PDF Annotations"
  onmousedown={(e) => {
    // Keep live browser text selections intact when clicking ribbon buttons/swatches.
    if (!(e.target instanceof HTMLInputElement)) {
      e.preventDefault();
    }
  }}
  class="relative z-20 flex shrink-0 items-center justify-between gap-1.5 overflow-visible border-b border-zinc-200/85 bg-zinc-50/90 px-2.5 py-1 text-xs backdrop-blur-md dark:border-zinc-800/85 dark:bg-zinc-900/90"
>
  <div class="flex flex-1 flex-wrap items-center justify-center gap-1.5">
  <!-- Pointer / Select capsule -->
  <div class="flex items-center rounded-xl border border-zinc-200/90 bg-white/85 p-0.5 shadow-2xs dark:border-zinc-700/80 dark:bg-zinc-950/60">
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
  </div>

  <!-- Group 1: TEXT (Amber capsule + attached tab) -->
  <div class="relative">
    <div
      role="group"
      aria-label="Text markup tools"
      data-testid="ribbon-group-text"
      class={`flex items-center gap-0.5 rounded-xl border px-1 py-0.5 shadow-2xs transition-colors ${
        showTextTab
          ? "border-amber-300 bg-amber-50/95 ring-1 ring-amber-300/40 dark:border-amber-700/80 dark:bg-amber-950/55 dark:ring-amber-700/30"
          : "border-amber-200/90 bg-amber-50/65 dark:border-amber-800/55 dark:bg-amber-950/30"
      }`}
    >
      <span class="select-none px-1 text-[9px] font-semibold uppercase tracking-wider text-amber-700/90 dark:text-amber-300/90">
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

    {#if showTextTab}
      <div
        data-testid="pdf-tool-options-bar"
        data-attached-group="text"
        class="absolute left-1/2 top-full z-40 mt-1.5 flex -translate-x-1/2 items-center gap-2.5 whitespace-nowrap rounded-xl border border-amber-200/95 bg-white/95 px-3 py-1.5 text-xs shadow-lg ring-1 ring-black/5 backdrop-blur-md dark:border-amber-800/70 dark:bg-zinc-900/95 dark:ring-white/5"
      >
        <span
          aria-hidden="true"
          class="pointer-events-none absolute -top-1 left-1/2 h-2 w-2 -translate-x-1/2 rotate-45 border-l border-t border-amber-200/95 bg-white/95 dark:border-amber-800/70 dark:bg-zinc-900/95"
        ></span>
        {#if activeTool === "highlight" || (hasTextSelection && activeTool === "select")}
          {@render colorPicker("Highlight colors", "Highlight color", HIGHLIGHT_PALETTE, activeHighlightColor, onSelectHighlightColor)}
          <div class="h-3.5 w-px bg-zinc-200 dark:bg-zinc-700" aria-hidden="true"></div>
          <span class="text-[11px] text-zinc-500 dark:text-zinc-400">
            {hasTextSelection
              ? "Click Highlight, Underline, or Strikethrough"
              : "Drag across text to highlight"}
          </span>
        {:else if activeTool === "underline"}
          <span class="text-[11px] text-zinc-600 dark:text-zinc-300">
            Drag across text on the page to underline
          </span>
        {:else if activeTool === "strikethrough"}
          <span class="text-[11px] text-zinc-600 dark:text-zinc-300">
            Drag across text on the page to strike through
          </span>
        {/if}
      </div>
    {/if}
  </div>

  <!-- Group 2: DRAW (Sky capsule + attached tab) -->
  <div class="relative">
    <div
      role="group"
      aria-label="Drawing tools"
      data-testid="ribbon-group-draw"
      class={`flex items-center gap-0.5 rounded-xl border px-1 py-0.5 shadow-2xs transition-colors ${
        showDrawTab
          ? "border-sky-300 bg-sky-50/95 ring-1 ring-sky-300/40 dark:border-sky-700/80 dark:bg-sky-950/55 dark:ring-sky-700/30"
          : "border-sky-200/90 bg-sky-50/65 dark:border-sky-800/55 dark:bg-sky-950/30"
      }`}
    >
      <span class="select-none px-1 text-[9px] font-semibold uppercase tracking-wider text-sky-700/90 dark:text-sky-300/90">
        Draw
      </span>
      <button
        type="button"
        aria-pressed={activeTool === "highlightBrush"}
        title="Highlight Brush: brush transparent color over anything (hold Shift for straight line)"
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
        title="Freehand Ink: draw with a fountain pen (hold Shift for straight line)"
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

    {#if showDrawTab}
      <div
        data-testid="pdf-tool-options-bar"
        data-attached-group="draw"
        class="absolute left-1/2 top-full z-40 mt-1.5 flex w-max max-w-[92vw] -translate-x-1/2 flex-wrap items-center justify-center gap-2 rounded-xl border border-sky-200/95 bg-white/95 px-3 py-1.5 text-xs shadow-lg ring-1 ring-black/5 backdrop-blur-md dark:border-sky-800/70 dark:bg-zinc-900/95 dark:ring-white/5"
      >
        <span
          aria-hidden="true"
          class="pointer-events-none absolute -top-1 left-1/2 h-2 w-2 -translate-x-1/2 rotate-45 border-l border-t border-sky-200/95 bg-white/95 dark:border-sky-800/70 dark:bg-zinc-900/95"
        ></span>
        {#if activeTool === "highlightBrush"}
          {@render colorPicker("Brush colors", "Brush color", HIGHLIGHT_PALETTE, activeBrushColor, onSelectBrushColor)}
          <div class="h-3.5 w-px bg-zinc-200 dark:bg-zinc-700" aria-hidden="true"></div>
          {@render sizePicker("Highlight brush thickness", "Brush thickness", HIGHLIGHT_BRUSH_THICKNESS_OPTIONS, activeBrushWidth, onSelectBrushWidth)}
          <div class="h-3.5 w-px bg-zinc-200 dark:bg-zinc-700" aria-hidden="true"></div>
          <div
            role="group"
            aria-label="Brush transparency"
            class="flex items-center gap-1.5"
          >
            <span class="text-[10.5px] font-medium text-zinc-500 dark:text-zinc-400">Opacity</span>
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
          <div class="h-3.5 w-px bg-zinc-200 dark:bg-zinc-700" aria-hidden="true"></div>
          <span class="text-[10.5px] text-zinc-500 dark:text-zinc-400">
            <kbd class="rounded border border-zinc-300 bg-zinc-100 px-1 py-0.5 font-mono text-[10px] font-medium text-zinc-700 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">Shift</kbd>
            + drag: straight
          </span>
        {:else if activeTool === "ink"}
          {@render colorPicker("Ink colors", "Ink color", INK_PALETTE, activeInkColor, onSelectInkColor)}
          <div class="h-3.5 w-px bg-zinc-200 dark:bg-zinc-700" aria-hidden="true"></div>
          {@render sizePicker("Ink thickness", "Ink thickness", INK_THICKNESS_OPTIONS, activeInkWidth, onSelectInkWidth)}
          <div class="h-3.5 w-px bg-zinc-200 dark:bg-zinc-700" aria-hidden="true"></div>
          <span class="text-[10.5px] text-zinc-500 dark:text-zinc-400">
            <kbd class="rounded border border-zinc-300 bg-zinc-100 px-1 py-0.5 font-mono text-[10px] font-medium text-zinc-700 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">Shift</kbd>
            + drag: straight
          </span>
        {/if}
      </div>
    {/if}
  </div>

  <!-- Group 3: INSERT (Emerald capsule + attached tab) -->
  <div class="relative">
    <div
      role="group"
      aria-label="Insert tools"
      data-testid="ribbon-group-insert"
      class={`flex items-center gap-0.5 rounded-xl border px-1 py-0.5 shadow-2xs transition-colors ${
        showInsertTab
          ? "border-emerald-300 bg-emerald-50/95 ring-1 ring-emerald-300/40 dark:border-emerald-700/80 dark:bg-emerald-950/55 dark:ring-emerald-700/30"
          : "border-emerald-200/90 bg-emerald-50/65 dark:border-emerald-800/55 dark:bg-emerald-950/30"
      }`}
    >
      <span class="select-none px-1 text-[9px] font-semibold uppercase tracking-wider text-emerald-700/90 dark:text-emerald-300/90">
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

    {#if showInsertTab}
      <div
        data-testid="pdf-tool-options-bar"
        data-attached-group="insert"
        class="absolute left-1/2 top-full z-40 mt-1.5 flex -translate-x-1/2 items-center gap-2.5 whitespace-nowrap rounded-xl border border-emerald-200/95 bg-white/95 px-3 py-1.5 text-xs shadow-lg ring-1 ring-black/5 backdrop-blur-md dark:border-emerald-800/70 dark:bg-zinc-900/95 dark:ring-white/5"
      >
        <span
          aria-hidden="true"
          class="pointer-events-none absolute -top-1 left-1/2 h-2 w-2 -translate-x-1/2 rotate-45 border-l border-t border-emerald-200/95 bg-white/95 dark:border-emerald-800/70 dark:bg-zinc-900/95"
        ></span>
        {#if activeTool === "note"}
          <span class="text-[11px] text-zinc-600 dark:text-zinc-300">
            Click anywhere on a page to pin a Note
          </span>
        {:else if activeTool === "textBox"}
          <span class="text-[11px] text-zinc-600 dark:text-zinc-300">
            Click anywhere on a page to place a Text Box
          </span>
        {:else if selectedTextBoxColor && onSelectTextBoxColor && onSelectTextBoxFontSize}
          {@render colorPicker("Text Box colors", "Text Box color", INK_PALETTE, selectedTextBoxColor, onSelectTextBoxColor)}
          <div class="h-3.5 w-px bg-zinc-200 dark:bg-zinc-700" aria-hidden="true"></div>
          <div role="group" aria-label="Text Box font size" class="flex items-center gap-1.5">
            <span class="text-[10.5px] font-medium text-zinc-500 dark:text-zinc-400">Size</span>
            <div class="flex items-center gap-0.5 rounded-lg border border-zinc-200/80 bg-zinc-50/90 p-0.5 dark:border-zinc-700/80 dark:bg-zinc-950/70">
              {#each TEXT_BOX_FONT_SIZES as sz (sz)}
                <button
                  type="button"
                  aria-label={`Text Box size ${sz}pt`}
                  aria-pressed={Math.round(selectedTextBoxFontSize ?? 12) === sz}
                  onclick={() => onSelectTextBoxFontSize(sz)}
                  class={optionPillClass(Math.round(selectedTextBoxFontSize ?? 12) === sz)}
                >
                  {sz}pt
                </button>
              {/each}
            </div>
          </div>
        {/if}
      </div>
    {/if}
  </div>

  <!-- Group 4: EDIT (Violet capsule + attached tab) -->
  <div class="relative">
    <div
      role="group"
      aria-label="Content editing"
      data-testid="ribbon-group-edit"
      class={`flex items-center gap-0.5 rounded-xl border px-1 py-0.5 shadow-2xs transition-colors ${
        showEditTab
          ? "border-violet-300 bg-violet-50/95 ring-1 ring-violet-300/40 dark:border-violet-700/80 dark:bg-violet-950/55 dark:ring-violet-700/30"
          : "border-violet-200/90 bg-violet-50/65 dark:border-violet-800/55 dark:bg-violet-950/30"
      }`}
    >
      <span class="select-none px-1 text-[9px] font-semibold uppercase tracking-wider text-violet-700/90 dark:text-violet-300/90">
        Edit
      </span>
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

    {#if showEditTab}
      <div
        data-testid="pdf-tool-options-bar"
        data-attached-group="edit"
        class="absolute right-0 top-full z-40 mt-1.5 flex items-center gap-2 whitespace-nowrap rounded-xl border border-violet-200/95 bg-white/95 px-3 py-1.5 text-xs shadow-lg ring-1 ring-black/5 backdrop-blur-md dark:border-violet-800/70 dark:bg-zinc-900/95 dark:ring-white/5"
      >
        <span
          aria-hidden="true"
          class="pointer-events-none absolute -top-1 right-6 h-2 w-2 rotate-45 border-l border-t border-violet-200/95 bg-white/95 dark:border-violet-800/70 dark:bg-zinc-900/95"
        ></span>
        {#if editTextNoBlocks}
          <span
            data-testid="edit-text-empty-hint"
            class="text-[11px] text-amber-700 dark:text-amber-400"
          >
            No editable text blocks detected on this page (scanned or outlined PDF). Use Text Box to add text.
          </span>
        {:else}
          <span class="text-[11px] text-zinc-600 dark:text-zinc-300">
            Click any highlighted text block on the page to edit it in-place
          </span>
        {/if}
      </div>
    {/if}
  </div>

  </div>

  <!-- Done button -->
  <div class="flex shrink-0 items-center">
    <button
      type="button"
      aria-label="Close annotation strip"
      title="Done annotating"
      onclick={onClose}
      class="rounded-lg border border-zinc-200/90 bg-white/85 px-2 py-1 text-[11px] font-medium text-zinc-600 shadow-2xs transition-colors hover:bg-zinc-100 hover:text-zinc-950 dark:border-zinc-700/80 dark:bg-zinc-950/60 dark:text-zinc-300 dark:hover:bg-zinc-800 dark:hover:text-white"
    >
      Done
    </button>
  </div>
</div>
