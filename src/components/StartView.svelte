<script lang="ts">
  import type { RecentDocument } from "../lib/ipc";

  interface Props {
    recentDocuments: RecentDocument[];
    onNewMarkdown: () => void;
    onOpenDocument: () => void;
    onOpenRecent: (path: string) => void;
  }

  let { recentDocuments, onNewMarkdown, onOpenDocument, onOpenRecent }: Props = $props();
</script>

<section class="mx-auto flex w-full max-w-md flex-1 flex-col justify-center px-6 py-12">
  <h1 class="text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
    JazzDocs
  </h1>
  <p class="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
    Minimalist PDF &amp; Markdown viewer and editor
  </p>

  <div class="mt-6 flex gap-3">
    <button
      type="button"
      onclick={onNewMarkdown}
      class="rounded-md bg-zinc-900 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
    >
      New Markdown
    </button>
    <button
      type="button"
      onclick={onOpenDocument}
      class="rounded-md border border-zinc-300 bg-white px-4 py-2 text-sm font-medium text-zinc-800 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
    >
      Open Document
    </button>
  </div>

  <div class="mt-8">
    <h2 class="text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
      Recent Documents
    </h2>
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
              onclick={() => onOpenRecent(doc.path)}
              class="flex w-full items-center justify-between rounded px-2 py-2 text-left text-sm hover:bg-zinc-100 dark:hover:bg-zinc-900"
            >
              <span class="truncate font-medium text-zinc-800 dark:text-zinc-200">
                {doc.title}
              </span>
              <span class="ml-3 truncate text-xs text-zinc-400 dark:text-zinc-500">
                {doc.path}
              </span>
            </button>
          </li>
        {/each}
      </ul>
    {/if}
  </div>
</section>
