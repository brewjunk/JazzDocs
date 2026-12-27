<script lang="ts">
  import type { PdfAnnotation } from "../lib/ipc";
  import type { PdfAnnotationEditing } from "../lib/pdfAnnotationEditing.svelte";
  import {
    annotationKindLabel,
    DEFAULT_TEXT_BOX_FONT_SIZE,
    textBaselineSide,
  } from "../lib/pdfAnnotations";
  import { isSideways } from "../lib/pdfGeometry";

  /** The marked text, notes and text boxes on one rendered page. */
  interface Props {
    annotations: PdfAnnotationEditing;
    pageIndex: number;
    /** CSS pixels per point. */
    scale: number;
    /** The active tool works on the page below the Annotations. */
    clickThrough: boolean;
  }

  let { annotations, pageIndex, scale, clickThrough }: Props = $props();

  const onPage = $derived(annotations.onPage(pageIndex));

  function fontSizePx(annot: PdfAnnotation): number {
    return Math.max(10, Math.round((annot.fontSize ?? DEFAULT_TEXT_BOX_FONT_SIZE) * scale));
  }
</script>

{#if onPage.length > 0}
  <div class="pointer-events-none absolute inset-0">
    {#each onPage as annot (annot.id)}
      {#if annot.kind === "note"}
        {#if annot.rects[0]}
          <button
            type="button"
            data-testid="pdf-annotation"
            data-annotation-id={annot.id}
            data-annotation-kind="note"
            data-annotation-color={annot.color}
            aria-label={annot.note ? `Note: ${annot.note}` : `Pinned Note on page ${annot.pageIndex + 1}`}
            onmousedown={(e) => {
              if (!clickThrough) e.stopPropagation();
            }}
            onclick={(e) => {
              if (clickThrough) return;
              e.stopPropagation();
              annotations.select(annot, true);
            }}
            style={`left: ${annot.rects[0].left * 100}%; top: ${annot.rects[0].top * 100}%; background-color: ${annot.color};`}
            class={`${clickThrough ? "pointer-events-none" : "pointer-events-auto"} absolute flex h-6 w-6 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full text-[11px] font-bold text-zinc-900 shadow-sm ring-1 ring-black/25 hover:scale-110 ${
              annotations.isSelected(annot) ? "ring-2 ring-zinc-900" : ""
            }`}
          >
            ✎
          </button>
        {/if}
      {:else if annot.kind === "textBox"}
        {const box = $derived(annotations.shownRect(annot))}
        {#if box}
          <div
            data-testid="pdf-annotation"
            data-annotation-id={annot.id}
            data-annotation-kind="textBox"
            data-annotation-color={annot.color}
            onmousedown={(e) => {
              if (!clickThrough) e.stopPropagation();
            }}
            onclick={(e) => {
              if (clickThrough) return;
              e.stopPropagation();
              annotations.select(annot, true);
            }}
            onkeydown={(e) => {
              if (e.key === "Escape") {
                e.stopPropagation();
                annotations.clearSelection();
              }
            }}
            role="presentation"
            style={`left: ${box.left * 100}%; top: ${box.top * 100}%; width: ${box.width * 100}%; height: ${box.height * 100}%; color: ${annot.color};`}
            class={`${clickThrough ? "pointer-events-none" : "pointer-events-auto"} absolute flex flex-col rounded border bg-white/90 shadow-xs ${
              annotations.isSelected(annot)
                ? "z-20 border-zinc-900 ring-1 ring-zinc-900/40"
                : "border-zinc-400/70 hover:border-zinc-600"
            }`}
          >
            {#if annotations.isSelected(annot)}
              <div
                onmousedown={(e) => annotations.startTextBoxDrag(e, annot, "move")}
                onclick={(e) => e.stopPropagation()}
                role="presentation"
                class="flex shrink-0 cursor-move items-center justify-between gap-1 border-b border-zinc-200 bg-zinc-100/90 px-1 py-0.5 text-[10px] text-zinc-600 select-none"
              >
                <button
                  type="button"
                  data-testid="textbox-move-handle"
                  aria-label="Move Text Box"
                  title="Drag to move Text Box"
                  onmousedown={(e) => annotations.startTextBoxDrag(e, annot, "move")}
                  onclick={(e) => e.stopPropagation()}
                  class="cursor-move rounded px-1 font-medium hover:bg-zinc-200"
                >
                  ⋮⋮ Move
                </button>
                <button
                  type="button"
                  aria-label="Delete Text Box"
                  title="Delete Text Box"
                  onmousedown={(e) => e.stopPropagation()}
                  onclick={(e) => {
                    e.stopPropagation();
                    annotations.delete(annot.id);
                  }}
                  class="rounded px-1 font-medium text-red-600 hover:bg-red-50"
                >
                  ✕
                </button>
              </div>
              <textarea
                bind:this={annotations.textBoxInput}
                bind:value={annotations.draft}
                aria-label="Text Box content"
                placeholder="Type text…"
                onblur={annotations.commitText}
                onmousedown={(e) => e.stopPropagation()}
                onclick={(e) => e.stopPropagation()}
                style={`font-size: ${fontSizePx(annot)}px; color: ${annot.color};`}
                class="min-h-0 flex-1 resize-none bg-transparent px-1.5 py-1 leading-snug outline-none"
              ></textarea>
              <button
                type="button"
                data-testid="textbox-resize-handle"
                aria-label="Resize Text Box"
                title="Drag to resize Text Box"
                onmousedown={(e) => annotations.startTextBoxDrag(e, annot, "resize")}
                onclick={(e) => e.stopPropagation()}
                class="absolute -bottom-1.5 -right-1.5 h-3 w-3 cursor-nwse-resize rounded-xs border border-zinc-900 bg-white shadow-xs"
              ></button>
            {:else}
              <div
                style={`font-size: ${fontSizePx(annot)}px;`}
                class="h-full w-full overflow-hidden whitespace-pre-wrap break-words px-1.5 py-1 leading-snug"
              >
                {annot.note || "Text Box"}
              </div>
            {/if}
          </div>
        {/if}
      {:else if annot.kind !== "ink"}
        {#each annot.rects as rect, rectIdx (rectIdx)}
          <button
            type="button"
            data-testid={rectIdx === 0 ? "pdf-annotation" : "pdf-annotation-segment"}
            data-annotation-id={annot.id}
            data-annotation-kind={annot.kind}
            data-annotation-color={annot.color}
            aria-label={`${annotationKindLabel(annot.kind)}: ${annot.quotedText || `Page ${annot.pageIndex + 1}`}`}
            onmousedown={(e) => {
              if (!clickThrough) e.stopPropagation();
            }}
            onclick={(e) => {
              if (clickThrough) return;
              e.stopPropagation();
              annotations.select(annot);
            }}
            style={`left: ${rect.left * 100}%; top: ${rect.top * 100}%; width: ${rect.width * 100}%; height: ${rect.height * 100}%; ${
              annot.kind === "highlight"
                ? `background-color: ${annot.color}70;`
                : annot.kind === "underline"
                  ? `border-${textBaselineSide(annot)}: 2px solid ${annot.color};`
                  : ""
            }`}
            class={`${clickThrough ? "pointer-events-none" : "pointer-events-auto"} absolute cursor-pointer rounded-[2px] border-0 p-0 ${
              annotations.isSelected(annot) ? "ring-1 ring-zinc-900/70" : ""
            }`}
          >
            {#if annot.kind === "strikethrough"}
              <span
                style={`background-color: ${annot.color};`}
                class={`pointer-events-none absolute ${
                  isSideways(annot.textRotation ?? 0)
                    ? "bottom-0 left-1/2 top-0 w-[2px] -translate-x-1/2"
                    : "left-0 right-0 top-1/2 h-[2px] -translate-y-1/2"
                }`}
              ></span>
            {/if}
            {#if rectIdx === 0 && annot.kind === "highlight" && annot.note.trim().length > 0}
              <span
                data-testid="highlight-note-badge"
                title={annot.note}
                class="pointer-events-none absolute -right-1.5 -top-1.5 flex h-3.5 w-3.5 items-center justify-center rounded-full bg-zinc-900 text-[8px] text-white shadow-xs"
              >
                ✎
              </span>
            {/if}
          </button>
        {/each}
      {/if}
    {/each}
  </div>
{/if}
