<script lang="ts">
  interface Props {
    onClose: () => void;
  }

  let { onClose }: Props = $props();
</script>

<div
  role="presentation"
  class="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-[2px]"
  onclick={(e) => {
    if (e.target === e.currentTarget) onClose();
  }}
>
  <div
    role="dialog"
    aria-modal="true"
    aria-label="JazzDocs Quick Guide"
    tabindex="-1"
    data-testid="help-modal"
    class="flex max-h-[82vh] w-full max-w-xl flex-col overflow-hidden rounded-xl border border-zinc-200 bg-white shadow-2xl dark:border-zinc-800 dark:bg-zinc-900"
  >
    <div class="flex items-center justify-between border-b border-zinc-200 px-5 py-3.5 dark:border-zinc-800">
      <div>
        <h2 class="text-sm font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
          Quick Guide
        </h2>
        <p class="text-[11px] text-zinc-500 dark:text-zinc-400">
          The short version — everything you need, nothing you don't.
        </p>
      </div>
      <button
        type="button"
        aria-label="Close Quick Guide"
        onclick={onClose}
        class="rounded-md px-2 py-1 text-xs text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
      >
        &#x2715;
      </button>
    </div>

    <div class="space-y-5 overflow-y-auto px-5 py-4 text-xs text-zinc-700 dark:text-zinc-300">
      <section class="grid gap-3 sm:grid-cols-2">
        <div class="rounded-lg border border-zinc-200/80 bg-zinc-50/70 p-3 dark:border-zinc-800 dark:bg-zinc-950/60">
          <h3 class="font-semibold text-zinc-900 dark:text-zinc-100">PDFs</h3>
          <p class="mt-1 leading-relaxed text-zinc-600 dark:text-zinc-400">
            Highlight, annotate, edit text or pages, and manage bookmarks. On your first edit, JazzDocs offers to save a copy so your original stays untouched — or switch on <span class="font-medium text-zinc-800 dark:text-zinc-200">Overlay Mode</span> to keep edits local until you embed them.
          </p>
        </div>
        <div class="rounded-lg border border-zinc-200/80 bg-zinc-50/70 p-3 dark:border-zinc-800 dark:bg-zinc-950/60">
          <h3 class="font-semibold text-zinc-900 dark:text-zinc-100">Markdown</h3>
          <p class="mt-1 leading-relaxed text-zinc-600 dark:text-zinc-400">
            Write in live rendered view, or toggle the raw split pane (<kbd class="rounded bg-zinc-200/80 px-1 py-0.5 font-mono text-[10px] dark:bg-zinc-800">Ctrl+\</kbd>). Export any Markdown document to a clean, print-ready PDF from the File menu.
          </p>
        </div>
      </section>

      <section>
        <h3 class="mb-2 text-[11px] font-semibold uppercase tracking-wider text-zinc-400 dark:text-zinc-500">
          Shortcuts
        </h3>
        <div class="grid grid-cols-1 gap-x-6 gap-y-1.5 sm:grid-cols-2">
          <div class="flex items-center justify-between border-b border-zinc-100 py-1 dark:border-zinc-800/80">
            <span>New Markdown</span>
            <kbd class="font-mono text-[11px] text-zinc-500 dark:text-zinc-400">Ctrl+N</kbd>
          </div>
          <div class="flex items-center justify-between border-b border-zinc-100 py-1 dark:border-zinc-800/80">
            <span>Open Document</span>
            <kbd class="font-mono text-[11px] text-zinc-500 dark:text-zinc-400">Ctrl+O</kbd>
          </div>
          <div class="flex items-center justify-between border-b border-zinc-100 py-1 dark:border-zinc-800/80">
            <span>Save</span>
            <kbd class="font-mono text-[11px] text-zinc-500 dark:text-zinc-400">Ctrl+S</kbd>
          </div>
          <div class="flex items-center justify-between border-b border-zinc-100 py-1 dark:border-zinc-800/80">
            <span>Print</span>
            <kbd class="font-mono text-[11px] text-zinc-500 dark:text-zinc-400">Ctrl+P</kbd>
          </div>
          <div class="flex items-center justify-between border-b border-zinc-100 py-1 dark:border-zinc-800/80">
            <span>Find / Replace</span>
            <kbd class="font-mono text-[11px] text-zinc-500 dark:text-zinc-400">Ctrl+F / H</kbd>
          </div>
          <div class="flex items-center justify-between border-b border-zinc-100 py-1 dark:border-zinc-800/80">
            <span>Bookmarks &amp; Notes</span>
            <kbd class="font-mono text-[11px] text-zinc-500 dark:text-zinc-400">Ctrl+B</kbd>
          </div>
          <div class="flex items-center justify-between border-b border-zinc-100 py-1 dark:border-zinc-800/80">
            <span>Annotate PDF</span>
            <kbd class="font-mono text-[11px] text-zinc-500 dark:text-zinc-400">Ctrl+Shift+A</kbd>
          </div>
          <div class="flex items-center justify-between border-b border-zinc-100 py-1 dark:border-zinc-800/80">
            <span>Manage Pages</span>
            <kbd class="font-mono text-[11px] text-zinc-500 dark:text-zinc-400">Ctrl+Shift+M</kbd>
          </div>
          <div class="flex items-center justify-between border-b border-zinc-100 py-1 dark:border-zinc-800/80">
            <span>Zoom In / Out / Reset</span>
            <kbd class="font-mono text-[11px] text-zinc-500 dark:text-zinc-400">Ctrl++ / - / 0</kbd>
          </div>
          <div class="flex items-center justify-between border-b border-zinc-100 py-1 dark:border-zinc-800/80">
            <span>Close Tab</span>
            <kbd class="font-mono text-[11px] text-zinc-500 dark:text-zinc-400">Ctrl+W</kbd>
          </div>
        </div>
      </section>

      <section class="rounded-lg border border-zinc-200/80 bg-zinc-50/70 p-3 dark:border-zinc-800 dark:bg-zinc-950/60">
        <h3 class="font-semibold text-zinc-900 dark:text-zinc-100">Tips</h3>
        <ul class="mt-1.5 space-y-1 text-zinc-600 dark:text-zinc-400">
          <li>• Drag the right edge of the <span class="font-medium text-zinc-800 dark:text-zinc-200">Bookmarks &amp; Notes</span> drawer to resize it.</li>
          <li>• Flip the <span class="font-medium text-zinc-800 dark:text-zinc-200">Auto-Save</span> switch in the titlebar whenever you want changes saved automatically.</li>
          <li>• Sharing via Gmail copies the file to your clipboard — just hit <kbd class="rounded bg-zinc-200/80 px-1 py-0.5 font-mono text-[10px] dark:bg-zinc-800">Ctrl+V</kbd> in the compose window to attach.</li>
        </ul>
      </section>
    </div>

    <div class="flex justify-end border-t border-zinc-200 px-5 py-3 dark:border-zinc-800">
      <button
        type="button"
        onclick={onClose}
        class="rounded-md bg-zinc-900 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
      >
        Done
      </button>
    </div>
  </div>
</div>
