<script lang="ts">
  import type { PdfSearch } from "../lib/pdfSearch.svelte";

  /** Marks the search matches on one rendered page. */
  interface Props {
    search: PdfSearch;
    pageIndex: number;
  }

  let { search, pageIndex }: Props = $props();

  const matches = $derived(search.onPage(pageIndex));
</script>

{#if matches.length > 0}
  <div class="pointer-events-none absolute inset-0">
    {#each matches as match (match.matchIndex)}
      {#each match.rects as rect, rectIdx (rectIdx)}
        <span
          data-testid="pdf-search-match"
          data-active={match.matchIndex === search.activeIndex ? "true" : "false"}
          style={`left: ${rect.left * 100}%; top: ${rect.top * 100}%; width: ${rect.width * 100}%; height: ${rect.height * 100}%;`}
          class={`absolute rounded-[2px] ${
            match.matchIndex === search.activeIndex
              ? "jazz-pdf-search-match-active"
              : "jazz-pdf-search-match"
          }`}
        ></span>
      {/each}
    {/each}
  </div>
{/if}
