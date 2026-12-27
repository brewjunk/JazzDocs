<script lang="ts">
  import { imageContentStyle } from "../lib/pdfContentEdits";
  import type { PdfImageEditing } from "../lib/pdfImageEditing.svelte";

  /** The inserted images on one rendered page. */
  interface Props {
    images: PdfImageEditing;
    pageIndex: number;
    /** Page size in CSS pixels. */
    pageWidth: number;
    pageHeight: number;
    /** The active tool works on the page below the images. */
    clickThrough: boolean;
  }

  let { images, pageIndex, pageWidth, pageHeight, clickThrough }: Props = $props();

  const placements = $derived(images.onPage(pageIndex));
</script>

{#if placements.length > 0}
  <div class="pointer-events-none absolute inset-0 z-20">
    {#each placements as img (img.id)}
      {const rect = $derived(images.shownRect(img))}
      <div
        data-testid="pdf-image-placement"
        data-image-id={img.id}
        onmousedown={(e) => {
          if (!clickThrough) e.stopPropagation();
        }}
        onclick={(e) => {
          if (clickThrough) return;
          e.stopPropagation();
          images.select(img.id);
        }}
        role="presentation"
        style={`left: ${rect.left * 100}%; top: ${rect.top * 100}%; width: ${rect.width * 100}%; height: ${rect.height * 100}%;`}
        class={`${clickThrough ? "pointer-events-none" : "pointer-events-auto"} absolute rounded border ${
          images.selectedId === img.id
            ? "z-30 border-blue-600 ring-1 ring-blue-600/40"
            : "border-transparent hover:border-zinc-400"
        }`}
      >
        <img
          src={img.imageDataUrl}
          alt="Inserted graphic"
          draggable="false"
          style={imageContentStyle(img, rect, pageWidth, pageHeight)}
          class="absolute left-1/2 top-1/2 max-w-none select-none object-fill"
        />
        {#if images.selectedId === img.id}
          <div class="absolute -top-6 left-0 flex items-center gap-1 rounded border border-zinc-200 bg-white px-1 py-0.5 text-[10px] text-zinc-700 shadow-xs">
            <button
              type="button"
              data-testid="image-move-handle"
              aria-label="Move Image"
              title="Drag to move Image"
              onmousedown={(e) => images.startDrag(e, img, "move")}
              class="cursor-move rounded px-1 font-medium hover:bg-zinc-100"
            >
              ⋮⋮ Move
            </button>
            <button
              type="button"
              aria-label="Delete Image"
              title="Delete Image"
              onclick={(e) => {
                e.stopPropagation();
                images.delete(img.id);
              }}
              class="rounded px-1 font-medium text-red-600 hover:bg-red-50"
            >
              ✕
            </button>
          </div>
          <button
            type="button"
            data-testid="image-resize-handle"
            aria-label="Resize Image"
            title="Drag to resize Image"
            onmousedown={(e) => images.startDrag(e, img, "resize")}
            class="absolute -bottom-1.5 -right-1.5 h-3 w-3 cursor-nwse-resize rounded-xs border border-blue-600 bg-white shadow-xs"
          ></button>
        {/if}
      </div>
    {/each}
  </div>
{/if}
