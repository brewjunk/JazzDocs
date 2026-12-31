<script module lang="ts">
  import type { PdfAnnotationTool } from "../lib/pdfTools.svelte";

  export type PdfToolIconName = PdfAnnotationTool | "image";
</script>

<script lang="ts">
  interface Props {
    name: PdfToolIconName;
    /** The color the tool draws with, shown as a bar below the icon. */
    tint?: string;
    class?: string;
  }

  let { name, tint, class: className = "" }: Props = $props();
</script>

<svg
  xmlns="http://www.w3.org/2000/svg"
  viewBox="0 0 20 20"
  fill="none"
  stroke="currentColor"
  stroke-width="1.6"
  stroke-linecap="round"
  stroke-linejoin="round"
  aria-hidden="true"
  class={`h-4 w-4 shrink-0 ${className}`}
>
  {#if name === "select"}
    <path d="M5 3.5l10 7.5-4.8 1.2L8 16.5 5 3.5z" />
  {:else if name === "highlight"}
    <path d="M5.5 13.5L10 3l4.5 10.5M7.2 9.8h5.6" />
  {:else if name === "underline"}
    <path d="M6 3v6a4 4 0 0 0 8 0V3M4.5 17h11" />
  {:else if name === "strikethrough"}
    <path d="M14 5.5C13.2 4 11.8 3.3 10 3.3c-2.3 0-4 1.2-4 3 0 1.5 1 2.3 2.5 2.900M3.5 10.500h13M13.5 12.500c.3 2.5-1.5 4.2-3.7 4.2-2 0-3.5-.9-4.1-2.500" />
  {:else if name === "highlightBrush"}
    <path d="M12.5 2.5l4 4-7 7-4.5 1 1-4.5z" /><path d="M10.5 4.5l4 4" />
  {:else if name === "ink"}
    <path d="M10 1.5l4 6.5-1.8 4H7.8L6 8l4-6.5z" /><path d="M10 1.5V8M7.5 14.5h5" />
  {:else if name === "eraser"}
    <path d="M11.5 3.5l5 5-7.5 7.5H6l-3-3z" /><path d="M7 8l5 5M9 16h8" />
  {:else if name === "note"}
    <path d="M4 3.5h12v8.5l-4.5 4.5H4z" /><path d="M16 12h-4.5v4.5M7 7.5h6M7 10.5h3" />
  {:else if name === "textBox"}
    <rect x="3" y="3.5" width="14" height="13" rx="1.5" /><path d="M7 7.5h6M10 7.5v6" />
  {:else if name === "image"}
    <rect x="3" y="3.5" width="14" height="13" rx="1.5" /><circle cx="7.3" cy="7.8" r="1.3" /><path d="M3.5 14.5l4-3.5 2.5 2 3-3.5 3.5 3.5" />
  {:else if name === "editText"}
    <path d="M3 5V3.5h9V5M7.5 3.5v11M5.5 14.5h3.5" /><path d="M16.5 8.5l-5 5-.5 2.5 2.5-.5 4-4.2z" />
  {/if}
  {#if tint}
    <path d="M3 18h14" stroke={tint} stroke-width="3" />
  {/if}
</svg>
