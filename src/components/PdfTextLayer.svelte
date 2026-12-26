<script lang="ts">
  import type { PdfTextSpan } from "../lib/ipc";
  import { TEXT_LAYER_FONT_FAMILY, textSpanStyle } from "../lib/pdfTextLayer";

  /** Invisible, selectable text laid over one rendered page. */
  interface Props {
    spans: PdfTextSpan[];
    /** Page size in CSS pixels. */
    pageWidth: number;
    pageHeight: number;
  }

  let { spans, pageWidth, pageHeight }: Props = $props();

  // The viewer hands over new page objects while scrolling. Deriving each input first
  // means spans are only restyled when the text or page size really changes.
  const stableSpans = $derived(spans);
  const stableWidth = $derived(pageWidth);
  const stableHeight = $derived(pageHeight);
  const styledSpans = $derived(
    stableSpans.map((span) => ({
      // A tab would jump to a tab stop, which is wider than the space it is measured as.
      text: span.text.replaceAll("\t", " "),
      style: textSpanStyle(span, stableWidth, stableHeight),
    })),
  );
</script>

{#if styledSpans.length > 0}
  <div
    data-testid="pdf-text-layer"
    class="absolute inset-0 overflow-hidden select-text"
    style:font-family={TEXT_LAYER_FONT_FAMILY}
    style:text-rendering="geometricPrecision"
  >
    {#each styledSpans as span, spanIdx (spanIdx)}
      <span
        data-testid="pdf-text-span"
        data-span-index={spanIdx}
        style={span.style}
        class="absolute origin-top-left whitespace-pre leading-none text-transparent selection:bg-blue-400/30"
      >{span.text}</span>
    {/each}
  </div>
{/if}
