<script lang="ts">
  import { modalBackdrop, modalPop } from "../lib/motion";
  import { canPrintAndShare } from "../lib/platform";

  interface Props {
    onClose: () => void;
  }

  let { onClose }: Props = $props();

  const shortcuts: [action: string, keys: string][] = [
    ["New Markdown", "Ctrl+N"],
    ["New from Template", "Ctrl+Shift+T"],
    ["New Window", "Ctrl+Shift+N"],
    ["Open Document", "Ctrl+O"],
    ["Save", "Ctrl+S"],
    ["Save As (Markdown)", "Ctrl+Shift+S"],
    ...(canPrintAndShare() ? [["Print", "Ctrl+P"] as [string, string]] : []),
    ["Close Tab", "Ctrl+W"],
    ["Undo / Redo", "Ctrl+Z / Y"],
    ["Find / Replace", "Ctrl+F / H"],
    ["Zoom In / Out / Reset", "Ctrl++ / - / 0"],
    ["Zoom with the mouse", "Ctrl+wheel"],
    ["Split View (Markdown)", "Ctrl+\\"],
    ["Bookmarks & Notes", "Ctrl+B"],
    ["Edit Mode", "Ctrl+Shift+A"],
    ["Remove what is selected (PDF)", "Delete"],
    ["Manage Pages", "Ctrl+Shift+M"],
    ["Full Screen (PDF)", "F11"],
    ["Reading Mode", "Ctrl+Shift+R"],
    ["Exit Reading Mode", "Esc"],
    ["Turn the page in Reading Mode", "← / → / Space"],
    ["Quick Guide", "F1"],
  ];
</script>

<div
  transition:modalBackdrop
  role="presentation"
  class="absolute inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-[2px]"
  onclick={(e) => {
    if (e.target === e.currentTarget) onClose();
  }}
>
  <div
    transition:modalPop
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
          The short version: everything you need, nothing you don't.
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
      <section>
        <h3 class="mb-2 text-[11px] font-semibold uppercase tracking-wider text-zinc-400 dark:text-zinc-500">
          Shortcuts
        </h3>
        <div class="grid grid-cols-1 gap-x-6 gap-y-1.5 sm:grid-cols-2">
          {#each shortcuts as [action, keys] (action)}
            <div class="flex items-center justify-between border-b border-zinc-100 py-1 dark:border-zinc-800/80">
              <span>{action}</span>
              <kbd class="font-mono text-[11px] text-zinc-500 dark:text-zinc-400">{keys}</kbd>
            </div>
          {/each}
        </div>
      </section>

      <section class="rounded-lg border border-zinc-200/80 bg-zinc-50/70 p-3 dark:border-zinc-800 dark:bg-zinc-950/60">
        <h3 class="font-semibold text-zinc-900 dark:text-zinc-100">Tips &amp; Tricks</h3>
        <ul class="mt-1.5 space-y-1.5 text-zinc-600 dark:text-zinc-400">
          <li>• Use <span class="font-medium text-zinc-800 dark:text-zinc-200">Highlight Brush</span> to paint transparent color over anything — hold <kbd class="rounded bg-zinc-200/80 px-1 py-0.5 font-mono text-[10px] dark:bg-zinc-800">Shift</kbd> while dragging for a straight line.</li>
          <li>• Type a page number in the right-edge navigator (or click the bottom number to jump to the last page).</li>
          <li>• <span class="font-medium text-zinc-800 dark:text-zinc-200">Reading Mode</span> shows a PDF Document two pages at a time. Drag a page to turn it. The book icon in the top right corner takes you back.</li>
          <li>• In Reading Mode, <kbd class="rounded bg-zinc-200/80 px-1 py-0.5 font-mono text-[10px] dark:bg-zinc-800">Ctrl+Shift+A</kbd> brings up the Highlight Brush, with its size, its opacity and an <span class="font-medium text-zinc-800 dark:text-zinc-200">Eraser</span> that rubs out only what you painted.</li>
          <li>• In <span class="font-medium text-zinc-800 dark:text-zinc-200">Full Screen</span>, hover the top edge to reveal the menu bar.</li>
          <li>• Drag the right edge of <span class="font-medium text-zinc-800 dark:text-zinc-200">Bookmarks &amp; Notes</span> to resize it, or flip <span class="font-medium text-zinc-800 dark:text-zinc-200">Auto-Save</span> in the titlebar.</li>
          <li>• <span class="font-medium text-zinc-800 dark:text-zinc-200">Split View</span> shows the raw text of a Markdown Document beside the preview.</li>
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
