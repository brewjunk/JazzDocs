<script lang="ts">
  import type { PdfTextEditing } from "../lib/pdfTextEditing.svelte";

  /** The text blocks on one rendered page while the user edits text. */
  interface Props {
    textEditing: PdfTextEditing;
    pageIndex: number;
  }

  let { textEditing, pageIndex }: Props = $props();

  const blocks = $derived(textEditing.onPage(pageIndex));
</script>

{#if blocks.length > 0}
  <div
    data-testid="pdf-text-blocks-layer"
    class="pointer-events-none absolute inset-0 z-20"
  >
    {#each blocks as block (block.objectIndex)}
      {#if textEditing.isEditingBlock(block)}
        <div
          onmousedown={(e) => e.stopPropagation()}
          onclick={(e) => e.stopPropagation()}
          role="presentation"
          style={`left: ${Math.min(62, block.rect.left * 100)}%; top: ${block.rect.top * 100}%; min-width: ${Math.max(24, Math.min(80, block.rect.width * 100))}%; max-width: 92%;`}
          class="pointer-events-auto absolute z-30 flex flex-col gap-1 rounded border border-blue-600 bg-white p-1.5 shadow-md"
        >
          <div class="flex items-center gap-1">
            <input
              bind:this={textEditing.input}
              bind:value={textEditing.draft}
              type="text"
              data-testid="pdf-text-block-editor"
              aria-label="Edit PDF text block"
              onkeydown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  void textEditing.commit();
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  textEditing.cancel();
                }
              }}
              class="min-w-0 flex-1 rounded border border-zinc-300 bg-white px-1.5 py-0.5 text-xs text-zinc-900 outline-none focus:border-blue-500"
            />
            <button
              type="button"
              onclick={() => void textEditing.commit()}
              class="rounded bg-zinc-900 px-2 py-0.5 text-[11px] font-medium text-white hover:bg-zinc-800"
            >
              Apply
            </button>
            <button
              type="button"
              aria-label="Cancel text edit"
              onclick={() => textEditing.cancel()}
              class="rounded px-1.5 py-0.5 text-[11px] font-medium text-zinc-500 hover:bg-zinc-100 hover:text-zinc-800"
            >
              Cancel
            </button>
          </div>
          {#if block.isSubsetFont}
            <span
              data-testid="subset-font-fallback-badge"
              class="text-[10px] text-amber-700"
            >
              Subset font (using {block.fallbackFont})
            </span>
          {/if}
        </div>
      {:else}
        <button
          type="button"
          data-testid="pdf-text-block"
          data-object-index={block.objectIndex}
          data-subset-font={block.isSubsetFont ? "true" : "false"}
          aria-label={`Edit text block: ${block.text}`}
          onmousedown={(e) => e.stopPropagation()}
          onclick={(e) => {
            e.stopPropagation();
            void textEditing.start(block);
          }}
          style={`left: ${block.rect.left * 100}%; top: ${block.rect.top * 100}%; width: ${block.rect.width * 100}%; height: ${block.rect.height * 100}%;`}
          class="pointer-events-auto absolute cursor-text rounded-[2px] border border-dashed border-blue-500/70 bg-blue-500/10 transition-colors hover:border-blue-600 hover:bg-blue-500/20"
        ></button>
      {/if}
    {/each}
  </div>
{/if}
