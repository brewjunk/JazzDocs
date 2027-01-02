<script lang="ts">
  import DocumentName from "./DocumentName.svelte";
  import type { RecentDocument } from "../lib/ipc";

  interface Props {
    recentDocuments: RecentDocument[];
    openingPath?: string | null;
    onNewMarkdown: () => void;
    onNewFromTemplate: () => void;
    onOpenDocument: () => void;
    onOpenRecent: (path: string) => void;
    onClearRecent: () => void;
  }

  let {
    recentDocuments,
    openingPath = null,
    onNewMarkdown,
    onNewFromTemplate,
    onOpenDocument,
    onOpenRecent,
    onClearRecent,
  }: Props = $props();
</script>

<section class="mx-auto flex w-full max-w-2xl flex-1 flex-col justify-center px-6 py-12">
  <div class="flex flex-wrap gap-3">
    <button
      type="button"
      onclick={onNewMarkdown}
      class="cursor-pointer rounded-lg bg-zinc-900 px-4 py-2 text-sm font-medium text-white shadow-2xs transition-colors hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
    >
      New Markdown
    </button>
    <button
      type="button"
      onclick={onNewFromTemplate}
      class="cursor-pointer rounded-lg border border-zinc-300 bg-white px-4 py-2 text-sm font-medium text-zinc-800 shadow-2xs transition-colors hover:border-zinc-400 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:border-zinc-600 dark:hover:bg-zinc-800"
    >
      New from Template
    </button>
    <button
      type="button"
      onclick={onOpenDocument}
      class="cursor-pointer rounded-lg border border-zinc-300 bg-white px-4 py-2 text-sm font-medium text-zinc-800 shadow-2xs transition-colors hover:border-zinc-400 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:border-zinc-600 dark:hover:bg-zinc-800"
    >
      Open Document
    </button>
  </div>

  <div class="mt-8">
    <div class="flex items-baseline justify-between gap-3">
      <h2 class="text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
        Recent Documents
      </h2>
      {#if recentDocuments.length > 0}
        <button
          type="button"
          disabled={openingPath !== null}
          onclick={onClearRecent}
          class="cursor-pointer rounded px-2.5 text-xs text-zinc-500 transition-colors hover:text-zinc-800 hover:underline disabled:cursor-wait disabled:opacity-60 dark:text-zinc-400 dark:hover:text-zinc-200"
        >
          Clear Recent Documents
        </button>
      {/if}
    </div>
    {#if recentDocuments.length === 0}
      <p class="mt-2 text-sm text-zinc-400 dark:text-zinc-500">
        No recent documents yet.
      </p>
    {:else}
      <ul class="mt-2 divide-y divide-zinc-100 dark:divide-zinc-800/80">
        {#each recentDocuments as doc (doc.path)}
          <li>
            <button
              type="button"
              title={`Open ${doc.path}`}
              disabled={openingPath !== null}
              onclick={() => onOpenRecent(doc.path)}
              class="group flex w-full cursor-pointer items-center justify-between gap-3 rounded-lg px-2.5 py-2 text-left text-sm transition-colors hover:bg-zinc-100/90 disabled:cursor-wait disabled:opacity-60 dark:hover:bg-zinc-900/90"
            >
              <span class="flex min-w-0 shrink-0 max-w-[58%] items-center gap-2">
                <span
                  aria-hidden="true"
                  class={`inline-flex shrink-0 items-center justify-center rounded px-1.5 py-0.5 text-[9.5px] font-bold tracking-tight ${
                    doc.kind === "pdf"
                      ? "bg-red-100 text-red-700 dark:bg-red-950/70 dark:text-red-300"
                      : "bg-blue-100 text-blue-700 dark:bg-blue-950/70 dark:text-blue-300"
                  }`}
                >
                  {doc.kind === "pdf" ? "PDF" : "MD"}
                </span>
                <span
                  class="truncate font-medium text-zinc-800 transition-colors group-hover:text-blue-600 group-hover:underline group-hover:decoration-blue-400/60 group-hover:underline-offset-2 dark:text-zinc-200 dark:group-hover:text-blue-400"
                >
                  <DocumentName title={doc.title} path={doc.path} />
                </span>
              </span>
              <span class="flex min-w-0 items-center gap-2.5">
                <span class="min-w-0 truncate text-xs text-zinc-400 transition-colors group-hover:text-zinc-600 dark:text-zinc-500 dark:group-hover:text-zinc-300">
                  {doc.path}
                </span>
                <span
                  aria-hidden="true"
                  class="shrink-0 text-xs font-medium text-blue-600 opacity-0 transition-opacity group-hover:opacity-100 dark:text-blue-400"
                >
                  Open →
                </span>
              </span>
            </button>
          </li>
        {/each}
      </ul>
    {/if}
  </div>
</section>
