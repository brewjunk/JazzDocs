<script lang="ts">
  import type { PdfAnnotationEditing } from "../lib/pdfAnnotationEditing.svelte";
  import {
    annotationDisplayLabel,
    buildSmoothSvgPath,
    DEFAULT_INK_STROKE_WIDTH,
    isHighlightBrushAnnotation,
  } from "../lib/pdfAnnotations";
  import type { PdfErasing } from "../lib/pdfErasing.svelte";
  import type { PdfInkDrawing } from "../lib/pdfInkDrawing.svelte";
  import type { PdfPageLayout } from "../lib/pdfViewport";

  /** The ink on one rendered page, with the stroke the user is drawing. */
  interface Props {
    annotations: PdfAnnotationEditing;
    ink: PdfInkDrawing;
    eraser: PdfErasing;
    layout: PdfPageLayout;
    /** CSS pixels per point. */
    scale: number;
    /** The active tool works on the page below the ink. */
    clickThrough: boolean;
  }

  let { annotations, ink, eraser, layout, scale, clickThrough }: Props = $props();

  const onPage = $derived(annotations.onPage(layout.pageIndex));
  const drawnStroke = $derived(ink.strokeOnPage(layout.pageIndex));
</script>

{#if onPage.some((a) => a.kind === "ink") || drawnStroke}
  <svg
    data-testid="pdf-ink-layer"
    viewBox={`0 0 ${layout.width} ${layout.height}`}
    class="pointer-events-none absolute inset-0 h-full w-full overflow-visible"
  >
    {#each onPage as annot (annot.id)}
      {#if annot.kind === "ink" && annot.inkStrokes}
        <g
          role="button"
          tabindex={clickThrough ? -1 : 0}
          data-testid="pdf-annotation"
          data-annotation-id={annot.id}
          data-annotation-kind="ink"
          data-annotation-color={annot.color}
          data-stroke-width={annot.strokeWidth ?? DEFAULT_INK_STROKE_WIDTH}
          aria-label={`${annotationDisplayLabel(annot)} on page ${annot.pageIndex + 1}`}
          style={isHighlightBrushAnnotation(annot) ? "mix-blend-mode: multiply;" : undefined}
          onmousedown={(e) => {
            if (!clickThrough) e.stopPropagation();
          }}
          onclick={(e) => {
            if (clickThrough) return;
            e.stopPropagation();
            annotations.select(annot);
          }}
          onkeydown={(e) => {
            if (clickThrough) return;
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              e.stopPropagation();
              annotations.select(annot);
            }
          }}
        >
          {#each eraser.strokesOf(annot) as stroke, strokeIdx (strokeIdx)}
            <path
              d={buildSmoothSvgPath(stroke, layout.width, layout.height)}
              fill="none"
              stroke="transparent"
              stroke-width={Math.max(14, (annot.strokeWidth ?? DEFAULT_INK_STROKE_WIDTH) * scale + 10)}
              stroke-linecap="round"
              stroke-linejoin="round"
              pointer-events={clickThrough ? "none" : "stroke"}
              class="cursor-pointer"
            />
            <path
              d={buildSmoothSvgPath(stroke, layout.width, layout.height)}
              fill="none"
              stroke={annot.color}
              stroke-opacity={annotations.shownOpacity(annot)}
              stroke-width={(annot.strokeWidth ?? DEFAULT_INK_STROKE_WIDTH) * scale}
              stroke-linecap="round"
              stroke-linejoin="round"
              pointer-events="none"
            />
          {/each}
          {#if annotations.isSelected(annot) && annot.rects[0]}
            <rect
              x={annot.rects[0].left * layout.width}
              y={annot.rects[0].top * layout.height}
              width={annot.rects[0].width * layout.width}
              height={annot.rects[0].height * layout.height}
              fill="none"
              stroke="#18181B"
              stroke-width="1"
              stroke-dasharray="4 3"
              pointer-events="none"
            />
          {/if}
        </g>
      {/if}
    {/each}
    {#if drawnStroke}
      <path
        data-testid="pdf-ink-preview"
        d={buildSmoothSvgPath(drawnStroke, layout.width, layout.height)}
        fill="none"
        stroke={ink.style.color}
        stroke-opacity={ink.style.opacity ?? 1}
        stroke-width={ink.style.strokeWidth * scale}
        stroke-linecap="round"
        stroke-linejoin="round"
        style={ink.isBrush ? "mix-blend-mode: multiply;" : undefined}
        pointer-events="none"
      />
    {/if}
  </svg>
{/if}
