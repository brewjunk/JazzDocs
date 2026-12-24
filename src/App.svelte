<script lang="ts">
  import { onMount } from "svelte";
  import MarkdownEditor from "./components/MarkdownEditor.svelte";
  import StartView from "./components/StartView.svelte";
  import Titlebar, { type MenuId } from "./components/Titlebar.svelte";
  import type {
    JazzDocsIpc,
    MarkdownDocument,
    RecentDocument,
    Theme,
  } from "./lib/ipc";

  interface Props {
    ipc: JazzDocsIpc;
  }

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

  function formatError(err: unknown): string {
    return err instanceof Error ? err.message : String(err);
  }

  function applyTheme(next: Theme) {
    theme = next;
    document.documentElement.classList.toggle("dark", next === "dark");
    document.documentElement.style.colorScheme = next;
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
      errorMessage = formatError(err);
    }
  }

  async function handleOpenDocument() {
    openMenu = null;
    const selected = await ipc.pickOpenMarkdownPath();
    if (selected) {
      await openMarkdownByPath(selected);
    }
  }

  async function saveActiveDocument(targetPath: string) {
    if (!activeDocument) return;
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
      errorMessage = formatError(err);
    }
  }

  async function handleSave() {
    openMenu = null;
    if (!activeDocument) return;
    if (!activeDocument.path) {
      await handleSaveAs();
      return;
    }
    await saveActiveDocument(activeDocument.path);
  }

  async function handleSaveAs() {
    openMenu = null;
    if (!activeDocument) return;
    const targetPath = await ipc.pickSaveMarkdownPath(activeDocument.title);
    if (!targetPath) return;
    await saveActiveDocument(targetPath);
  }

  function handleCloseDocument() {
    openMenu = null;
    activeDocument = null;
    savedContent = "";
    errorMessage = null;
  }

  function handleToggleMenu(menu: Exclude<MenuId, null>) {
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
      void handleOpenDocument();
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
  <Titlebar
    {theme}
    {activeDocument}
    {isDirty}
    {openMenu}
    onToggleMenu={handleToggleMenu}
    onNewMarkdown={() => void handleNewMarkdown()}
    onOpenDocument={() => void handleOpenDocument()}
    onSave={() => void handleSave()}
    onSaveAs={() => void handleSaveAs()}
    onCloseDocument={handleCloseDocument}
    onToggleTheme={() => void handleToggleTheme()}
    onMinimize={() => void ipc.minimizeWindow()}
    onToggleMaximize={() => void ipc.toggleMaximizeWindow()}
    onCloseWindow={() => void ipc.closeWindow()}
  />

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
      <MarkdownEditor bind:content={activeDocument.content} />
    {:else}
      <StartView
        {recentDocuments}
        onNewMarkdown={() => void handleNewMarkdown()}
        onOpenDocument={() => void handleOpenDocument()}
        onOpenRecent={(path) => void openMarkdownByPath(path)}
      />
    {/if}
  </main>
</div>
