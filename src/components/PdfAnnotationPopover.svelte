<script lang="ts">
  import type { PdfAnnotationEditing } from "../lib/pdfAnnotationEditing.svelte";
  import {
    annotationDisplayLabel,
    DEFAULT_HIGHLIGHT_BRUSH_WIDTH,
    DEFAULT_INK_STROKE_WIDTH,
    HIGHLIGHT_BRUSH_OPACITY,
    HIGHLIGHT_BRUSH_THICKNESS_OPTIONS,
    HIGHLIGHT_PALETTE,
    INK_PALETTE,
    INK_THICKNESS_OPTIONS,
    isHighlightBrushAnnotation,
    MAX_HIGHLIGHT_BRUSH_OPACITY,
    MIN_HIGHLIGHT_BRUSH_OPACITY,
    sameHexColor,
  } from "../lib/pdfAnnotations";

  /** Details of the selected Annotation, shown on its page. Text boxes are edited in place. */
  interface Props {
    annotations: PdfAnnotationEditing;
    pageIndex: number;
  }

  let { annotations, pageIndex }: Props = $props();

  const selected = $derived(annotations.selected);
  const isBrush = $derived(selected ? isHighlightBrushAnnotation(selected) : false);
  const strokePalette = $derived(isBrush ? HIGHLIGHT_PALETTE : INK_PALETTE);
  const strokeOptions = $derived(
    isBrush ? HIGHLIGHT_BRUSH_THICKNESS_OPTIONS : INK_THICKNESS_OPTIONS,
  );
  const defaultStrokeWidth = $derived(
    isBrush ? DEFAULT_HIGHLIGHT_BRUSH_WIDTH : DEFAULT_INK_STROKE_WIDTH,
  );
</script>

{#if selected && selected.kind !== "textBox" && selected.pageIndex === pageIndex && selected.rects[0]}
  <div
    data-testid="pdf-annotation-popover"
    role="dialog"
    tabindex="-1"
    aria-label={`${annotationDisplayLabel(selected)} details`}
    onmousedown={(e) => e.stopPropagation()}
    onclick={(e) => e.stopPropagation()}
    onkeydown={(e) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        annotations.clearSelection();
      }
    }}
    style={`left: ${Math.min(68, Math.max(2, selected.rects[0].left * 100))}%; top: ${Math.min(82, (selected.rects[0].top + selected.rects[0].height) * 100 + 2)}%;`}
    class="absolute z-30 w-64 rounded-lg border border-zinc-200 bg-white p-3 text-xs shadow-lg dark:border-zinc-700 dark:bg-zinc-900"
  >
    <div class="flex items-center justify-between gap-2">
      <span class="font-semibold text-zinc-800 dark:text-zinc-100">
        {annotationDisplayLabel(selected)}
      </span>
      <div class="flex items-center gap-1">
        <button
          type="button"
          aria-label="Delete annotation"
          onclick={() => annotations.delete(selected.id)}
          class="rounded px-1.5 py-0.5 text-[11px] font-medium text-red-600 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/60"
        >
          Delete
        </button>
        <button
          type="button"
          aria-label="Close annotation popover"
          onclick={annotations.clearSelection}
          class="rounded px-1 py-0.5 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
        >
          &#x2715;
        </button>
      </div>
    </div>

    {#if selected.quotedText}
      <p class="mt-1.5 line-clamp-2 border-l-2 border-zinc-300 pl-2 text-[11px] italic text-zinc-600 dark:border-zinc-700 dark:text-zinc-400">
        {selected.quotedText}
      </p>
    {/if}

    {#if selected.kind === "ink"}
      <div class="mt-2 flex items-center gap-1.5">
        <span class="text-[11px] text-zinc-500 dark:text-zinc-400">Color</span>
        {#each strokePalette as swatch (swatch.id)}
          <button
            type="button"
            aria-label={`Recolor ${swatch.name}`}
            title={swatch.name}
            onclick={() =>
              annotations.recolor(selected.id, swatch.hex)
            }
            style={`background-color: ${swatch.hex};`}
            class={`h-4 w-4 rounded-full ${
              sameHexColor(selected.color, swatch.hex)
                ? "ring-2 ring-zinc-900 ring-offset-1 dark:ring-zinc-100 dark:ring-offset-zinc-900"
                : "ring-1 ring-black/15"
            }`}
          ></button>
        {/each}
      </div>
      <div class="mt-2 flex items-center gap-1">
        <span class="text-[11px] text-zinc-500 dark:text-zinc-400">Size</span>
        {#each strokeOptions as opt (opt.id)}
          <button
            type="button"
            onclick={() => annotations.setInkWidth(selected.id, opt.widthPt)}
            class={`rounded px-1.5 py-0.5 text-[11px] font-medium ${
              Math.abs((selected.strokeWidth ?? defaultStrokeWidth) - opt.widthPt) < 0.01
                ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"
                : "text-zinc-600 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800"
            }`}
          >
            {opt.label}
          </button>
        {/each}
      </div>
      {#if isBrush}
        <div class="mt-2 flex items-center gap-2">
          <span class="text-[11px] text-zinc-500 dark:text-zinc-400">Opacity</span>
          <input
            type="range"
            aria-label="Selected brush opacity"
            min={Math.round(MIN_HIGHLIGHT_BRUSH_OPACITY * 100)}
            max={Math.round(MAX_HIGHLIGHT_BRUSH_OPACITY * 100)}
            step={5}
            value={Math.round((selected.opacity ?? HIGHLIGHT_BRUSH_OPACITY) * 100)}
            oninput={(e) =>
              annotations.setInkOpacity(
                selected.id,
                Number((e.currentTarget as HTMLInputElement).value) / 100,
              )}
            class="h-1.5 flex-1 cursor-pointer accent-zinc-800 dark:accent-zinc-200"
          />
          <span class="w-8 text-right text-[11px] tabular-nums text-zinc-600 dark:text-zinc-300">
            {Math.round((selected.opacity ?? HIGHLIGHT_BRUSH_OPACITY) * 100)}%
          </span>
        </div>
      {/if}
    {:else if selected.kind !== "note"}
      <div class="mt-2 flex items-center gap-1.5">
        <span class="text-[11px] text-zinc-500 dark:text-zinc-400">Color</span>
        {#each HIGHLIGHT_PALETTE as swatch (swatch.id)}
          <button
            type="button"
            aria-label={`Recolor ${swatch.name}`}
            title={swatch.name}
            onclick={() =>
              annotations.recolor(selected.id, swatch.hex)
            }
            style={`background-color: ${swatch.hex};`}
            class={`h-4 w-4 rounded-full ${
              sameHexColor(selected.color, swatch.hex)
                ? "ring-2 ring-zinc-900 ring-offset-1 dark:ring-zinc-100 dark:ring-offset-zinc-900"
                : "ring-1 ring-black/15"
            }`}
          ></button>
        {/each}
      </div>
    {/if}

    {#if selected.kind === "highlight" || selected.kind === "note"}
      <label class="mt-2 block">
        <span class="mb-1 block text-[11px] font-medium text-zinc-600 dark:text-zinc-300">
          {selected.kind === "highlight" ? "Attached Note" : "Note"}
        </span>
        <textarea
          bind:this={annotations.noteInput}
          bind:value={annotations.draft}
          rows="3"
          aria-label="Annotation note"
          placeholder="Add a note…"
          onblur={annotations.commitText}
          class="w-full resize-none rounded border border-zinc-300 bg-white px-2 py-1.5 text-xs text-zinc-900 outline-none focus:border-zinc-500 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
        ></textarea>
      </label>
      <div class="mt-2 flex justify-end">
        <button
          type="button"
          onclick={annotations.clearSelection}
          class="rounded bg-zinc-900 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
        >
          Save Note
        </button>
      </div>
    {/if}
  </div>
{/if}
