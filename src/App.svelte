<script lang="ts">
  import { onMount } from "svelte";
  import type {
    JazzDocsIpc,
    MarkdownDocument,
    RecentDocument,
    Theme,
  } from "./lib/ipc";

  interface Props {
    ipc: JazzDocsIpc;
  }

  type MenuId = "file" | "edit" | "view" | "share" | null;

  let { ipc }: Props = $props();

  let theme = $state<Theme>("light");
  let recentDocuments = $state<RecentDocument[]>([]);
  let activeDocument = $state<MarkdownDocument | null>(null);
  let savedContent = $state<string>("");
  let openMenu = $state<MenuId>(null);
  let errorMessage = $state<string | null>(null);

  const isDirty = $derived(
    activeDocument !== null && activeDocument.content !== savedContent,
  );

  function applyTheme(next: Theme) {
    theme = next;
    document.documentElement.classList.toggle("dark", next === "dark");
  }

  async function refreshRecent() {
    recentDocuments = await ipc.listRecentDocuments();
  }

  async function handleToggleTheme() {
    openMenu = null;
    const next: Theme = theme === "light" ? "dark" : "light";
    const prefs = await ipc.setTheme(next);
    applyTheme(prefs.theme);
  }

  async function handleNewMarkdown() {
    openMenu = null;
    errorMessage = null;
    const doc = await ipc.createMarkdownDocument();
    activeDocument = doc;
    savedContent = doc.content;
  }

  async function openMarkdownByPath(path: string) {
    try {
      openMenu = null;
      errorMessage = null;
      const doc = await ipc.openMarkdownDocument(path);
      activeDocument = doc;
      savedContent = doc.content;
      await refreshRecent();
    } catch (err) {
      errorMessage = err instanceof Error ? err.message : String(err);
    }
  }

  async function handleOpenFile() {
    openMenu = null;
    const selected = await ipc.pickOpenMarkdownPath();
    if (selected) {
      await openMarkdownByPath(selected);
    }
  }

  async function handleSave() {
    openMenu = null;
    if (!activeDocument) return;
    if (!activeDocument.path) {
      await handleSaveAs();
      return;
    }
    try {
      errorMessage = null;
      const saved = await ipc.saveMarkdownDocument(
        activeDocument.path,
        activeDocument.content,
      );
      activeDocument = saved;
      savedContent = saved.content;
      await refreshRecent();
    } catch (err) {
      errorMessage = err instanceof Error ? err.message : String(err);
    }
  }

  async function handleSaveAs() {
    openMenu = null;
    if (!activeDocument) return;
    const targetPath = await ipc.pickSaveMarkdownPath(activeDocument.title);
    if (!targetPath) return;
    try {
      errorMessage = null;
      const saved = await ipc.saveMarkdownDocument(
        targetPath,
        activeDocument.content,
      );
      activeDocument = saved;
      savedContent = saved.content;
      await refreshRecent();
    } catch (err) {
      errorMessage = err instanceof Error ? err.message : String(err);
    }
  }

  function handleCloseDocument() {
    openMenu = null;
    activeDocument = null;
    savedContent = "";
    errorMessage = null;
  }

  function toggleMenu(menu: Exclude<MenuId, null>) {
    openMenu = openMenu === menu ? null : menu;
  }

  function handleKeydown(event: KeyboardEvent) {
    if (event.key === "Escape" && openMenu !== null) {
      openMenu = null;
      return;
    }
    if (!event.ctrlKey && !event.metaKey) return;
    const key = event.key.toLowerCase();
    if (key === "s") {
      event.preventDefault();
      if (event.shiftKey) {
        void handleSaveAs();
      } else {
        void handleSave();
      }
    } else if (key === "o") {
      event.preventDefault();
      void handleOpenFile();
    } else if (key === "n") {
      event.preventDefault();
      void handleNewMarkdown();
    }
  }

  onMount(() => {
    let unlistenDrop: (() => void) | null = null;
    let disposed = false;

    void ipc
      .onFileDrop((paths) => {
        const firstPath = paths[0];
        if (firstPath) {
          void openMarkdownByPath(firstPath);
        }
      })
      .then((unlisten) => {
        if (disposed) {
          unlisten();
        } else {
          unlistenDrop = unlisten;
        }
      });

    void (async () => {
      const [prefs, recent] = await Promise.all([
        ipc.getPreferences(),
        ipc.listRecentDocuments(),
      ]);
      if (disposed) return;
      applyTheme(prefs.theme);
      recentDocuments = recent;
    })();

    return () => {
      disposed = true;
      unlistenDrop?.();
    };
  });
</script>

<svelte:window onkeydown={handleKeydown} />

<div
  class="flex h-screen flex-col bg-white text-zinc-900 dark:bg-zinc-950 dark:text-zinc-100"
  onclick={() => {
    if (openMenu !== null) openMenu = null;
  }}
  role="presentation"
>
  <header
    data-tauri-drag-region
    class="relative z-20 flex h-10 shrink-0 select-none items-center justify-between border-b border-zinc-200 bg-zinc-50 px-2 dark:border-zinc-800 dark:bg-zinc-900"
  >
    <nav
      aria-label="Application menu"
      class="flex items-center gap-0.5"
      onclick={(e) => e.stopPropagation()}
      role="presentation"
    >
      <div class="relative">
        <button
          type="button"
          aria-expanded={openMenu === "file"}
          aria-haspopup="menu"
          onclick={() => toggleMenu("file")}
          class="rounded px-2.5 py-1 text-xs font-medium text-zinc-700 hover:bg-zinc-200/70 dark:text-zinc-200 dark:hover:bg-zinc-800"
        >
          File
        </button>
        {#if openMenu === "file"}
          <div
            role="menu"
            class="absolute left-0 top-full mt-1 w-48 rounded-md border border-zinc-200 bg-white py-1 shadow-lg dark:border-zinc-700 dark:bg-zinc-900"
          >
            <button
              type="button"
              role="menuitem"
              onclick={handleNewMarkdown}
              class="flex w-full items-center justify-between px-3 py-1.5 text-left text-xs text-zinc-800 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-800"
            >
              <span>New Markdown</span>
              <span class="text-zinc-400">Ctrl+N</span>
            </button>
            <button
              type="button"
              role="menuitem"
              onclick={handleOpenFile}
              class="flex w-full items-center justify-between px-3 py-1.5 text-left text-xs text-zinc-800 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-800"
            >
              <span>Open…</span>
              <span class="text-zinc-400">Ctrl+O</span>
            </button>
            <div class="my-1 border-t border-zinc-200 dark:border-zinc-800"></div>
            <button
              type="button"
              role="menuitem"
              disabled={!activeDocument}
              onclick={handleSave}
              class="flex w-full items-center justify-between px-3 py-1.5 text-left text-xs text-zinc-800 hover:bg-zinc-100 disabled:opacity-40 dark:text-zinc-200 dark:hover:bg-zinc-800"
            >
              <span>Save</span>
              <span class="text-zinc-400">Ctrl+S</span>
            </button>
            <button
              type="button"
              role="menuitem"
              disabled={!activeDocument}
              onclick={handleSaveAs}
              class="flex w-full items-center justify-between px-3 py-1.5 text-left text-xs text-zinc-800 hover:bg-zinc-100 disabled:opacity-40 dark:text-zinc-200 dark:hover:bg-zinc-800"
            >
              <span>Save As…</span>
              <span class="text-zinc-400">Ctrl+Shift+S</span>
            </button>
            {#if activeDocument}
              <div class="my-1 border-t border-zinc-200 dark:border-zinc-800"></div>
              <button
                type="button"
                role="menuitem"
                onclick={handleCloseDocument}
                class="flex w-full items-center justify-between px-3 py-1.5 text-left text-xs text-zinc-800 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-800"
              >
                <span>Close Document</span>
              </button>
            {/if}
          </div>
        {/if}
      </div>

      <div class="relative">
        <button
          type="button"
          aria-expanded={openMenu === "edit"}
          aria-haspopup="menu"
          onclick={() => toggleMenu("edit")}
          class="rounded px-2.5 py-1 text-xs font-medium text-zinc-700 hover:bg-zinc-200/70 dark:text-zinc-200 dark:hover:bg-zinc-800"
        >
          Edit
        </button>
        {#if openMenu === "edit"}
          <div
            role="menu"
            class="absolute left-0 top-full mt-1 w-44 rounded-md border border-zinc-200 bg-white py-1 shadow-lg dark:border-zinc-700 dark:bg-zinc-900"
          >
            <div class="px-3 py-1.5 text-xs text-zinc-400 dark:text-zinc-500">
              No edit actions yet
            </div>
          </div>
        {/if}
      </div>

      <div class="relative">
        <button
          type="button"
          aria-expanded={openMenu === "view"}
          aria-haspopup="menu"
          onclick={() => toggleMenu("view")}
          class="rounded px-2.5 py-1 text-xs font-medium text-zinc-700 hover:bg-zinc-200/70 dark:text-zinc-200 dark:hover:bg-zinc-800"
        >
          View
        </button>
        {#if openMenu === "view"}
          <div
            role="menu"
            class="absolute left-0 top-full mt-1 w-48 rounded-md border border-zinc-200 bg-white py-1 shadow-lg dark:border-zinc-700 dark:bg-zinc-900"
          >
            <button
              type="button"
              role="menuitem"
              onclick={handleToggleTheme}
              class="flex w-full items-center justify-between px-3 py-1.5 text-left text-xs text-zinc-800 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-800"
            >
              <span>{theme === "light" ? "Switch to Dark Mode" : "Switch to Light Mode"}</span>
            </button>
          </div>
        {/if}
      </div>

      <div class="relative">
        <button
          type="button"
          aria-expanded={openMenu === "share"}
          aria-haspopup="menu"
          onclick={() => toggleMenu("share")}
          class="rounded px-2.5 py-1 text-xs font-medium text-zinc-700 hover:bg-zinc-200/70 dark:text-zinc-200 dark:hover:bg-zinc-800"
        >
          Share
        </button>
        {#if openMenu === "share"}
          <div
            role="menu"
            class="absolute left-0 top-full mt-1 w-48 rounded-md border border-zinc-200 bg-white py-1 shadow-lg dark:border-zinc-700 dark:bg-zinc-900"
          >
            <div class="px-3 py-1.5 text-xs text-zinc-400 dark:text-zinc-500">
              Email sharing coming soon
            </div>
          </div>
        {/if}
      </div>
    </nav>

    <div
      data-tauri-drag-region
      class="flex min-w-0 flex-1 items-center justify-center px-4 text-xs text-zinc-600 dark:text-zinc-400"
    >
      {#if activeDocument}
        <span class="truncate font-medium text-zinc-800 dark:text-zinc-200">
          {activeDocument.title}
        </span>
        {#if isDirty}
          <span aria-label="Unsaved changes" class="ml-1.5 text-amber-500">●</span>
        {/if}
      {:else}
        <span class="font-medium tracking-tight text-zinc-500 dark:text-zinc-400">JazzDocs</span>
      {/if}
    </div>

    <div class="flex items-center gap-1">
      <button
        type="button"
        onclick={handleToggleTheme}
        aria-label={theme === "light" ? "Switch to Dark Mode" : "Switch to Light Mode"}
        title={theme === "light" ? "Switch to Dark Mode" : "Switch to Light Mode"}
        class="rounded px-2 py-1 text-xs font-medium text-zinc-700 hover:bg-zinc-200/70 dark:text-zinc-200 dark:hover:bg-zinc-800"
      >
        {theme === "light" ? "Dark" : "Light"}
      </button>
      <button
        type="button"
        onclick={() => ipc.minimizeWindow()}
        aria-label="Minimize"
        class="rounded px-2 py-1 text-xs text-zinc-600 hover:bg-zinc-200/70 dark:text-zinc-300 dark:hover:bg-zinc-800"
      >
        &#x2212;
      </button>
      <button
        type="button"
        onclick={() => ipc.toggleMaximizeWindow()}
        aria-label="Maximize"
        class="rounded px-2 py-1 text-xs text-zinc-600 hover:bg-zinc-200/70 dark:text-zinc-300 dark:hover:bg-zinc-800"
      >
        &#x25A1;
      </button>
      <button
        type="button"
        onclick={() => ipc.closeWindow()}
        aria-label="Close"
        class="rounded px-2 py-1 text-xs text-zinc-600 hover:bg-red-500 hover:text-white dark:text-zinc-300 dark:hover:bg-red-600"
      >
        &#x2715;
      </button>
    </div>
  </header>

  {#if errorMessage}
    <div
      role="alert"
      class="flex items-center justify-between border-b border-red-200 bg-red-50 px-4 py-2 text-xs text-red-700 dark:border-red-900/60 dark:bg-red-950/60 dark:text-red-300"
    >
      <span>{errorMessage}</span>
      <button
        type="button"
        onclick={() => (errorMessage = null)}
        class="ml-4 font-medium underline"
      >
        Dismiss
      </button>
    </div>
  {/if}

  <main class="flex flex-1 flex-col overflow-auto">
    {#if activeDocument}
      <div class="mx-auto flex w-full max-w-3xl flex-1 flex-col px-8 py-6">
        <textarea
          aria-label="Markdown Document editor"
          bind:value={activeDocument.content}
          placeholder="Start writing Markdown..."
          class="flex-1 resize-none bg-transparent font-mono text-sm leading-relaxed text-zinc-900 outline-none placeholder:text-zinc-400 dark:text-zinc-100 dark:placeholder:text-zinc-600"
        ></textarea>
      </div>
    {:else}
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
            onclick={handleNewMarkdown}
            class="rounded-md bg-zinc-900 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
          >
            New Markdown
          </button>
          <button
            type="button"
            onclick={handleOpenFile}
            class="rounded-md border border-zinc-300 bg-white px-4 py-2 text-sm font-medium text-zinc-800 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
          >
            Open File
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
                    onclick={() => openMarkdownByPath(doc.path)}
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
    {/if}
  </main>
</div>
