<script lang="ts">
  import type { Snippet } from "svelte";
  import { floatingPop } from "../lib/motion";
  import {
    FLUORESCENT_PALETTE,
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
  import type { PdfAnnotationTool } from "../lib/pdfTools.svelte";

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
    /** How much of the page area the ribbon lies over. */
    height?: number;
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
    height = $bindable(0),
  }: Props = $props();

  const brushOpacityMinPercent = Math.round(MIN_HIGHLIGHT_BRUSH_OPACITY * 100);
  const brushOpacityMaxPercent = Math.round(MAX_HIGHLIGHT_BRUSH_OPACITY * 100);
  const optionLabelClass = "text-[10.5px] font-medium text-zinc-500 dark:text-zinc-400";
  const TEXT_BOX_FONT_SIZES = [10, 12, 14, 18] as const;

  type RibbonGroup = "pointer" | "text" | "draw" | "insert" | "edit";
  type RibbonOptions = PdfAnnotationTool | "textBoxStyle";

  /** What the panel below the ribbon shows, if anything. */
  const options = $derived.by<RibbonOptions | null>(() => {
    if (activeTool !== "select") return activeTool;
    if (hasTextSelection) return "highlight";
    if (selectedTextBoxColor && onSelectTextBoxColor && onSelectTextBoxFontSize) {
      return "textBoxStyle";
    }
    return null;
  });
  const activeGroup = $derived.by<RibbonGroup>(() => {
    switch (options) {
      case "highlight":
      case "underline":
      case "strikethrough":
        return "text";
      case "highlightBrush":
      case "ink":
        return "draw";
      case "note":
      case "textBox":
      case "textBoxStyle":
        return "insert";
      case "editText":
        return "edit";
      default:
        return "pointer";
    }
  });

  const GROUP_STYLES: Record<
    RibbonGroup,
    { idle: string; active: string; header: string; panel: string }
  > = {
    pointer: {
      idle: "border-zinc-200 bg-white dark:border-zinc-700 dark:bg-zinc-950",
      active: "border-zinc-300 bg-white dark:border-zinc-600 dark:bg-zinc-950",
      header: "text-zinc-500 dark:text-zinc-400",
      panel: "border-zinc-200 dark:border-zinc-700",
    },
    text: {
      idle: "border-amber-200/90 bg-amber-50 dark:border-amber-800/55 dark:bg-amber-950",
      active: "border-amber-400 bg-amber-50 ring-2 ring-amber-300/40 dark:border-amber-600 dark:bg-amber-950 dark:ring-amber-700/30",
      header: "text-amber-700 dark:text-amber-300",
      panel: "border-amber-300 dark:border-amber-700",
    },
    draw: {
      idle: "border-sky-200/90 bg-sky-50 dark:border-sky-800/55 dark:bg-sky-950",
      active: "border-sky-400 bg-sky-50 ring-2 ring-sky-300/40 dark:border-sky-600 dark:bg-sky-950 dark:ring-sky-700/30",
      header: "text-sky-700 dark:text-sky-300",
      panel: "border-sky-300 dark:border-sky-700",
    },
    insert: {
      idle: "border-emerald-200/90 bg-emerald-50 dark:border-emerald-800/55 dark:bg-emerald-950",
      active: "border-emerald-400 bg-emerald-50 ring-2 ring-emerald-300/40 dark:border-emerald-600 dark:bg-emerald-950 dark:ring-emerald-700/30",
      header: "text-emerald-700 dark:text-emerald-300",
      panel: "border-emerald-300 dark:border-emerald-700",
    },
    edit: {
      idle: "border-violet-200/90 bg-violet-50 dark:border-violet-800/55 dark:bg-violet-950",
      active: "border-violet-400 bg-violet-50 ring-2 ring-violet-300/40 dark:border-violet-600 dark:bg-violet-950 dark:ring-violet-700/30",
      header: "text-violet-700 dark:text-violet-300",
      panel: "border-violet-300 dark:border-violet-700",
    },
  };

  function toolButtonClass(active: boolean): string {
    const stateClass = active
      ? "bg-zinc-900 text-white shadow-sm dark:bg-zinc-100 dark:text-zinc-900"
      : "text-zinc-700 hover:bg-black/[0.055] hover:text-zinc-950 dark:text-zinc-200 dark:hover:bg-white/[0.08] dark:hover:text-white";
    return `group flex min-w-12 flex-col items-center gap-1 whitespace-nowrap rounded-lg px-2 py-1 text-[10.5px] font-medium leading-none transition-[color,background-color,transform] duration-100 active:scale-95 ${stateClass}`;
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

{#snippet swatches(
  itemPrefix: string,
  palette: readonly AnnotationColorSwatch[],
  activeHex: string,
  onPick: (hex: string) => void,
)}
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
{/snippet}

{#snippet colorPicker(
  groupLabel: string,
  itemPrefix: string,
  palette: readonly AnnotationColorSwatch[],
  activeHex: string,
  onPick: (hex: string) => void,
)}
  <div role="group" aria-label={groupLabel} class="flex items-center gap-1.5">
    <span class={optionLabelClass}>Color</span>
    {@render swatches(itemPrefix, palette, activeHex, onPick)}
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

{#snippet tool(
  label: string,
  title: string,
  active: boolean | null,
  onclick: () => void,
  icon: Snippet,
  tint?: string,
)}
  <button type="button" aria-pressed={active ?? undefined} {title} {onclick} class={toolButtonClass(active ?? false)}>
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      stroke-width="1.6"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
      class="h-4 w-4 shrink-0 transition-transform duration-100 group-hover:-translate-y-px"
    >
      {@render icon()}
      {#if tint}
        <path d="M3 18h14" stroke={tint} stroke-width="3" />
      {/if}
    </svg>
    <span>{label}</span>
  </button>
{/snippet}

{#snippet ribbonGroup(id: RibbonGroup, header: string, label: string, tools: Snippet)}
  <div
    role="group"
    aria-label={label}
    data-testid={`ribbon-group-${id}`}
    class={`pointer-events-auto flex flex-col items-center rounded-xl border px-1.5 pb-1 pt-1 shadow-md transition-colors duration-150 ${
      activeGroup === id ? GROUP_STYLES[id].active : GROUP_STYLES[id].idle
    }`}
  >
    <span class={`mb-0.5 select-none text-center text-[9px] font-semibold uppercase leading-none tracking-wider ${GROUP_STYLES[id].header}`}>
      {header}
    </span>
    <div class="flex items-center gap-0.5">
      {@render tools()}
    </div>
  </div>
{/snippet}

{#snippet divider()}
  <div class="h-3.5 w-px bg-zinc-200 dark:bg-zinc-700" aria-hidden="true"></div>
{/snippet}

{#snippet hint(text: string)}
  <span class="text-[11px] text-zinc-600 dark:text-zinc-300">{text}</span>
{/snippet}

<div
  bind:clientHeight={height}
  transition:floatingPop={{ y: -16 }}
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
  class="pointer-events-none absolute left-0 right-4 top-0 z-10 flex items-center justify-between gap-1.5 px-2.5 py-2 text-xs"
>
  <div class="flex flex-1 flex-wrap items-center justify-center gap-1.5">
    {#snippet pointerTools()}
      {#snippet selectIcon()}<path d="M5 3.5l10 7.5-4.8 1.2L8 16.5 5 3.5z" />{/snippet}
      {@render tool("Select", "Select text or annotations", activeTool === "select", onSelectPointer, selectIcon)}
    {/snippet}
    {@render ribbonGroup("pointer", "Pointer", "Pointer", pointerTools)}

    {#snippet textTools()}
      {#snippet highlightIcon()}<path d="M5.5 13.5L10 3l4.5 10.5M7.2 9.8h5.6" />{/snippet}
      {@render tool("Highlight", "Highlight selected text", activeTool === "highlight", () => onSelectHighlight(), highlightIcon, activeHighlightColor)}
      {#snippet underlineIcon()}<path d="M6 3v6a4 4 0 0 0 8 0V3M4.5 17h11" />{/snippet}
      {@render tool("Underline", "Underline selected text", activeTool === "underline", onSelectUnderline, underlineIcon)}
      {#snippet strikethroughIcon()}<path d="M14 5.5C13.2 4 11.8 3.3 10 3.3c-2.3 0-4 1.2-4 3 0 1.5 1 2.3 2.5 2.900M3.5 10.500h13M13.5 12.500c.3 2.5-1.5 4.2-3.7 4.2-2 0-3.5-.9-4.1-2.500" />{/snippet}
      {@render tool("Strikethrough", "Strikethrough selected text", activeTool === "strikethrough", onSelectStrikethrough, strikethroughIcon)}
    {/snippet}
    {@render ribbonGroup("text", "Text", "Text markup tools", textTools)}

    {#snippet drawTools()}
      {#snippet brushIcon()}<path d="M12.5 2.5l4 4-7 7-4.5 1 1-4.5z" /><path d="M10.5 4.5l4 4" />{/snippet}
      {@render tool("Highlight Brush", "Highlight Brush: brush transparent color over anything (hold Shift for straight line)", activeTool === "highlightBrush", onToggleHighlightBrush, brushIcon, activeBrushColor)}
      {#snippet inkIcon()}<path d="M10 1.5l4 6.5-1.8 4H7.8L6 8l4-6.5z" /><path d="M10 1.5V8M7.5 14.5h5" />{/snippet}
      {@render tool("Freehand Ink", "Freehand Ink: draw with a fountain pen (hold Shift for straight line)", activeTool === "ink", onToggleInk, inkIcon, activeInkColor)}
    {/snippet}
    {@render ribbonGroup("draw", "Draw", "Drawing tools", drawTools)}

    {#snippet insertTools()}
      {#snippet noteIcon()}<path d="M4 3.5h12v8.5l-4.5 4.5H4z" /><path d="M16 12h-4.5v4.5M7 7.5h6M7 10.5h3" />{/snippet}
      {@render tool("Pin Note", "Click anywhere on a page to pin a Note", activeTool === "note", onTogglePinNote, noteIcon)}
      {#snippet textBoxIcon()}<rect x="3" y="3.5" width="14" height="13" rx="1.5" /><path d="M7 7.5h6M10 7.5v6" />{/snippet}
      {@render tool("Text Box", "Click anywhere on a page to add a Text Box", activeTool === "textBox", onToggleTextBox, textBoxIcon)}
      {#snippet imageIcon()}<rect x="3" y="3.5" width="14" height="13" rx="1.5" /><circle cx="7.3" cy="7.8" r="1.3" /><path d="M3.5 14.5l4-3.5 2.5 2 3-3.5 3.5 3.5" />{/snippet}
      {@render tool("Insert Image", "Insert an image or signature onto the current page", null, onInsertImage, imageIcon)}
    {/snippet}
    {@render ribbonGroup("insert", "Insert", "Insert tools", insertTools)}

    {#snippet editTools()}
      {#snippet editTextIcon()}<path d="M3 5V3.5h9V5M7.5 3.5v11M5.5 14.5h3.5" /><path d="M16.5 8.5l-5 5-.5 2.5 2.5-.5 4-4.2z" />{/snippet}
      {@render tool("Edit Text", "Click a text block on the page to edit it in-place", activeTool === "editText", onToggleEditText, editTextIcon)}
    {/snippet}
    {@render ribbonGroup("edit", "Edit", "Content editing", editTools)}
  </div>

  <!-- Done button -->
  <div class="pointer-events-auto flex shrink-0 items-center">
    <button
      type="button"
      aria-label="Close annotation strip"
      title="Done annotating"
      onclick={onClose}
      class="rounded-lg border border-zinc-200/90 bg-white px-2 py-1 text-[11px] font-medium text-zinc-600 shadow-md transition-colors hover:bg-zinc-100 hover:text-zinc-950 dark:border-zinc-700/80 dark:bg-zinc-950 dark:text-zinc-300 dark:hover:bg-zinc-800 dark:hover:text-white"
    >
      Done
    </button>
  </div>

  <!-- Options of the active tool. They lie over the page, so showing them moves nothing. -->
  <div class="pointer-events-none absolute inset-x-0 top-full -z-10 grid justify-items-center px-2">
    {#key options}
      {#if options}
        <div
          in:floatingPop|global={{ y: -28, duration: 180 }}
          out:floatingPop|global={{ y: -28, duration: 110 }}
          data-testid="pdf-tool-options-bar"
          data-attached-group={activeGroup}
          class={`pointer-events-auto col-start-1 row-start-1 flex max-w-full origin-top flex-wrap items-center justify-center gap-x-3 gap-y-1.5 self-start rounded-2xl border bg-white px-4 py-2 text-xs shadow-lg will-change-transform dark:bg-zinc-900 ${GROUP_STYLES[activeGroup].panel}`}
        >
        {#if options === "highlight"}
          {@render colorPicker("Highlight colors", "Highlight color", HIGHLIGHT_PALETTE, activeHighlightColor, onSelectHighlightColor)}
          {@render divider()}
          {@render hint(hasTextSelection ? "Click Highlight, Underline, or Strikethrough" : "Drag across text to highlight")}
        {:else if options === "underline"}
          {@render hint("Drag across text on the page to underline")}
        {:else if options === "strikethrough"}
          {@render hint("Drag across text on the page to strike through")}
        {:else if options === "highlightBrush"}
          <div role="group" aria-label="Brush colors" class="grid grid-cols-[auto_auto] items-center gap-x-2 gap-y-1">
            <span class={optionLabelClass}>Fluorescent</span>
            {@render swatches("Brush color", FLUORESCENT_PALETTE, activeBrushColor, onSelectBrushColor)}
            <span class={optionLabelClass}>Pastel</span>
            {@render swatches("Brush color", HIGHLIGHT_PALETTE, activeBrushColor, onSelectBrushColor)}
          </div>
          {@render divider()}
          {@render sizePicker("Highlight brush thickness", "Brush thickness", HIGHLIGHT_BRUSH_THICKNESS_OPTIONS, activeBrushWidth, onSelectBrushWidth)}
          {@render divider()}
          <div
            role="group"
            aria-label="Brush transparency"
            class="flex items-center gap-1.5"
          >
            <span class={optionLabelClass}>Opacity</span>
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
          {@render divider()}
          <span class="text-[10.5px] text-zinc-500 dark:text-zinc-400">
            <kbd class="rounded border border-zinc-300 bg-zinc-100 px-1 py-0.5 font-mono text-[10px] font-medium text-zinc-700 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">Shift</kbd>
            + drag: straight
          </span>
        {:else if options === "ink"}
          {@render colorPicker("Ink colors", "Ink color", INK_PALETTE, activeInkColor, onSelectInkColor)}
          {@render divider()}
          {@render sizePicker("Ink thickness", "Ink thickness", INK_THICKNESS_OPTIONS, activeInkWidth, onSelectInkWidth)}
          {@render divider()}
          <span class="text-[10.5px] text-zinc-500 dark:text-zinc-400">
            <kbd class="rounded border border-zinc-300 bg-zinc-100 px-1 py-0.5 font-mono text-[10px] font-medium text-zinc-700 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">Shift</kbd>
            + drag: straight
          </span>
        {:else if options === "note"}
          {@render hint("Click anywhere on a page to pin a Note")}
        {:else if options === "textBox"}
          {@render hint("Click anywhere on a page to place a Text Box")}
        {:else if options === "textBoxStyle" && selectedTextBoxColor && onSelectTextBoxColor && onSelectTextBoxFontSize}
          {@render colorPicker("Text Box colors", "Text Box color", INK_PALETTE, selectedTextBoxColor, onSelectTextBoxColor)}
          {@render divider()}
          <div role="group" aria-label="Text Box font size" class="flex items-center gap-1.5">
            <span class={optionLabelClass}>Size</span>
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
        {:else if options === "editText"}
          {#if editTextNoBlocks}
            <span
              data-testid="edit-text-empty-hint"
              class="text-[11px] text-amber-700 dark:text-amber-400"
            >
              No editable text blocks detected on this page (scanned or outlined PDF). Use Text Box to add text.
            </span>
          {:else}
            {@render hint("Click any highlighted text block on the page to edit it in-place")}
          {/if}
        {/if}
        </div>
      {/if}
    {/key}
  </div>
</div>
