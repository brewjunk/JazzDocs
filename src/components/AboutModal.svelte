<script lang="ts">
  import jazzIcon from "../assets/jazz.png";
  import { modalBackdrop, modalPop } from "../lib/motion";
  import { canPrintAndShare, isLinux } from "../lib/platform";

  interface Props {
    version: string;
    onOpenExternalUrl: (url: string) => void;
    onClose: () => void;
  }

  let { version, onOpenExternalUrl, onClose }: Props = $props();

  const REPO_URL = "https://github.com/brewjunk/JazzDocs";
  const ISSUES_URL = "https://github.com/brewjunk/JazzDocs/issues";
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
    aria-label="About JazzDocs"
    tabindex="-1"
    data-testid="about-modal"
    class="w-full max-w-md overflow-hidden rounded-xl border border-zinc-200 bg-white shadow-2xl dark:border-zinc-800 dark:bg-zinc-900"
  >
    <div class="flex flex-col items-center px-6 pt-6 pb-4 text-center">
      <img
        src={jazzIcon}
        alt="JazzDocs logo"
        class="h-20 w-20 object-contain drop-shadow-xs"
        draggable="false"
      />
      <h2 class="font-editorial mt-3 text-xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
        JazzDocs
      </h2>
      <p class="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
        Version {version} · {isLinux() ? "Linux" : "Windows"} · MIT License
      </p>
      <p class="mt-2.5 text-xs leading-relaxed text-zinc-600 dark:text-zinc-300">
        Clean, fast PDF &amp; Markdown viewer and editor. Built with Tauri, Rust, and Svelte.
      </p>
    </div>

    <div class="mx-6 rounded-lg border border-zinc-200/80 bg-zinc-50/70 p-3 text-left text-xs dark:border-zinc-800 dark:bg-zinc-950/60">
      <h3 class="text-[11px] font-semibold uppercase tracking-wider text-zinc-400 dark:text-zinc-500">
        Release Notes · v{version}
      </h3>
      <ul class="mt-1.5 space-y-1 text-zinc-600 dark:text-zinc-400">
        <li>• Native PDF viewing, annotations, text/page edits{canPrintAndShare() ? ", bookmarks & printing" : " & bookmarks"}</li>
        <li>• Live inline Markdown editor with raw split pane &amp; PDF export</li>
        <li>• Local-first overlays{canPrintAndShare() ? ", crash recovery & zero-auth sharing" : " & crash recovery"}</li>
      </ul>
    </div>

    <div class="mt-4 flex items-center justify-between border-t border-zinc-200 px-6 py-3.5 text-xs dark:border-zinc-800">
      <div class="flex items-center gap-3">
        <button
          type="button"
          onclick={() => onOpenExternalUrl(ISSUES_URL)}
          class="font-medium text-zinc-700 underline decoration-zinc-300 underline-offset-2 hover:text-zinc-900 dark:text-zinc-300 dark:decoration-zinc-700 dark:hover:text-zinc-100"
        >
          Report a Bug
        </button>
        <button
          type="button"
          onclick={() => onOpenExternalUrl(REPO_URL)}
          class="text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-200"
        >
          GitHub
        </button>
      </div>
      <button
        type="button"
        onclick={onClose}
        class="rounded-md bg-zinc-900 px-3.5 py-1.5 font-medium text-white hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
      >
        Close
      </button>
    </div>
  </div>
</div>
