<script lang="ts">
  import { onMount } from "svelte";
  import MarkdownEditor, { type FindBarMode } from "./components/MarkdownEditor.svelte";
  import StartView from "./components/StartView.svelte";
  import Titlebar, { type MenuId, type TitlebarTab } from "./components/Titlebar.svelte";
  import type {
    ExternalMarkdownChange,
    JazzDocsIpc,
    MarkdownDocument,
    RecentDocument,
    Theme,
  } from "./lib/ipc";

  interface OpenDocumentTab {
    id: string;
    path: string | null;
    title: string;
    content: string;
    diskContent: string;
    externalChangeContent: string | null;
  }

  interface Props {
    ipc: JazzDocsIpc;
  }

  let { ipc }: Props = $props();

  let nextTabSeq = 1;
  let theme = $state<Theme>("light");
  let reopenLastSession = $state(false);
  let recentDocuments = $state<RecentDocument[]>([]);
  let openTabs = $state<OpenDocumentTab[]>([]);
  let activeTabId = $state<string | null>(null);
  let openMenu = $state<MenuId>(null);
  let errorMessage = $state<string | null>(null);
  let splitPaneOpen = $state(false);
  let findBarMode = $state<FindBarMode>("closed");
  let zoom = $state(100);
  let zoomPillVisible = $state(false);
  let zoomPillTimer: ReturnType<typeof setTimeout> | null = null;
  let markdownEditorRef = $state<MarkdownEditor | null>(null);

  const activeTab = $derived(
    openTabs.find((t) => t.id === activeTabId) ?? null,
  );

  const titlebarTabs = $derived<TitlebarTab[]>(
    openTabs.map((t) => ({
      id: t.id,
      title: t.title,
      isDirty: t.content !== t.diskContent,
    })),
  );

  function pathsEqual(a: string, b: string): boolean {
    return a.toLowerCase() === b.toLowerCase();
  }

  function appendTab(doc: MarkdownDocument): string {
    const id = `tab-${nextTabSeq++}`;
    openTabs.push({
      id,
      path: doc.path,
      title: doc.title,
      content: doc.content,
      diskContent: doc.content,
      externalChangeContent: null,
    });
    return id;
  }

  function unwatchIfUnused(path: string | null) {
    if (
      path &&
      !openTabs.some((t) => t.path !== null && pathsEqual(t.path, path))
    ) {
      void ipc.unwatchMarkdownDocument(path);
    }
  }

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

  function persistSession() {
    const openPaths = openTabs
      .map((t) => t.path)
      .filter((p): p is string => p !== null);
    if (ipc.isSecondaryWindow() && openPaths.length === 0) return;
    const current = openTabs.find((t) => t.id === activeTabId) ?? null;
    const activePath = current?.path ?? null;
    void ipc.saveSession({ openPaths, activePath });
  }

  async function handleToggleTheme() {
    openMenu = null;
    const next: Theme = theme === "light" ? "dark" : "light";
    const prefs = await ipc.setTheme(next);
    applyTheme(prefs.theme);
  }

  async function handleToggleReopenLastSession() {
    openMenu = null;
    try {
      const prefs = await ipc.setReopenLastSession(!reopenLastSession);
      reopenLastSession = prefs.reopenLastSession;
    } catch (err) {
      errorMessage = formatError(err);
    }
  }

  async function handleNewWindow() {
    openMenu = null;
    try {
      await ipc.openNewWindow();
    } catch (err) {
      errorMessage = formatError(err);
    }
  }

  async function handleNewMarkdown() {
    openMenu = null;
    errorMessage = null;
    const doc = await ipc.createMarkdownDocument();
    activeTabId = appendTab(doc);
  }

  async function openMarkdownByPath(path: string) {
    try {
      openMenu = null;
      errorMessage = null;
      const existing = openTabs.find(
        (t) => t.path !== null && pathsEqual(t.path, path),
      );
      if (existing) {
        activeTabId = existing.id;
        persistSession();
        return;
      }
      const doc = await ipc.openMarkdownDocument(path);
      activeTabId = appendTab(doc);
      persistSession();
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

  async function saveTab(tab: OpenDocumentTab, targetPath: string) {
    try {
      errorMessage = null;
      const previousPath = tab.path;
      const saved = await ipc.saveMarkdownDocument(targetPath, tab.content);
      tab.path = saved.path;
      tab.title = saved.title;
      tab.content = saved.content;
      tab.diskContent = saved.content;
      tab.externalChangeContent = null;
      if (previousPath && !pathsEqual(previousPath, targetPath)) {
        unwatchIfUnused(previousPath);
      }
      persistSession();
      await refreshRecent();
    } catch (err) {
      errorMessage = formatError(err);
    }
  }

  async function handleSave() {
    openMenu = null;
    if (!activeTab) return;
    if (!activeTab.path) {
      await handleSaveAs();
      return;
    }
    await saveTab(activeTab, activeTab.path);
  }

  async function handleSaveAs() {
    openMenu = null;
    if (!activeTab) return;
    const targetPath = await ipc.pickSaveMarkdownPath(activeTab.title);
    if (!targetPath) return;
    await saveTab(activeTab, targetPath);
  }

  function handleSelectTab(id: string) {
    openMenu = null;
    activeTabId = id;
    persistSession();
  }

  function handleCloseTab(id: string) {
    openMenu = null;
    const idx = openTabs.findIndex((t) => t.id === id);
    if (idx < 0) return;
    const [closed] = openTabs.splice(idx, 1);
    unwatchIfUnused(closed.path);
    if (activeTabId === id) {
      const next = openTabs[Math.min(idx, openTabs.length - 1)] ?? null;
      activeTabId = next ? next.id : null;
    }
    if (openTabs.length === 0) {
      errorMessage = null;
    }
    persistSession();
  }

  function handleExternalChange(change: ExternalMarkdownChange) {
    for (const tab of openTabs) {
      if (tab.path === null || !pathsEqual(tab.path, change.path)) continue;
      const isClean =
        tab.content === tab.diskContent && tab.externalChangeContent === null;
      if (isClean) {
        tab.content = change.content;
        tab.diskContent = change.content;
      } else {
        tab.externalChangeContent = change.content;
      }
    }
  }

  function handleReloadExternal() {
    if (!activeTab || activeTab.externalChangeContent === null) return;
    activeTab.content = activeTab.externalChangeContent;
    activeTab.diskContent = activeTab.externalChangeContent;
    activeTab.externalChangeContent = null;
  }

  function handleKeepMine() {
    if (!activeTab || activeTab.externalChangeContent === null) return;
    activeTab.diskContent = activeTab.externalChangeContent;
    activeTab.externalChangeContent = null;
  }

  function handleCloseWindow() {
    persistSession();
    for (const tab of openTabs) {
      if (tab.path) {
        void ipc.unwatchMarkdownDocument(tab.path);
      }
    }
    void ipc.closeWindow();
  }

  function handleCloseDocument() {
    if (activeTabId) {
      handleCloseTab(activeTabId);
    }
  }

  function handleToggleMenu(menu: Exclude<MenuId, null>) {
    openMenu = openMenu === menu ? null : menu;
  }

  function handleToggleSplitPane() {
    openMenu = null;
    if (!activeTab) return;
    splitPaneOpen = !splitPaneOpen;
  }

  function showZoomPill() {
    zoomPillVisible = true;
    if (zoomPillTimer) clearTimeout(zoomPillTimer);
    zoomPillTimer = setTimeout(() => {
      zoomPillVisible = false;
      zoomPillTimer = null;
    }, 1500);
  }

  function handleAdjustZoom(deltaPercent: number) {
    if (!activeTab) return;
    zoom = Math.min(250, Math.max(50, Math.round(zoom + deltaPercent)));
    showZoomPill();
  }

  function handleResetZoom() {
    openMenu = null;
    if (!activeTab) return;
    zoom = 100;
    showZoomPill();
  }

  function handleOpenFind(mode: Exclude<FindBarMode, "closed">) {
    openMenu = null;
    if (!activeTab) return;
    findBarMode = mode;
  }

  function handleUndo() {
    openMenu = null;
    markdownEditorRef?.undo();
  }

  function handleRedo() {
    openMenu = null;
    markdownEditorRef?.redo();
  }

  function handleKeydown(event: KeyboardEvent) {
    if (event.defaultPrevented) return;
    if (event.key === "Escape") {
      if (openMenu !== null) {
        openMenu = null;
        return;
      }
      if (findBarMode !== "closed") {
        findBarMode = "closed";
        return;
      }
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
      if (event.shiftKey) {
        void handleNewWindow();
      } else {
        void handleNewMarkdown();
      }
    } else if (key === "w" && activeTabId) {
      event.preventDefault();
      handleCloseTab(activeTabId);
    } else if (key === "\\" && activeTab) {
      event.preventDefault();
      handleToggleSplitPane();
    } else if (key === "f" && activeTab) {
      event.preventDefault();
      handleOpenFind("find");
    } else if (key === "h" && activeTab) {
      event.preventDefault();
      handleOpenFind("replace");
    } else if (key === "0" && activeTab) {
      event.preventDefault();
      handleResetZoom();
    } else if ((key === "=" || key === "+") && activeTab) {
      event.preventDefault();
      handleAdjustZoom(10);
    } else if (key === "-" && activeTab) {
      event.preventDefault();
      handleAdjustZoom(-10);
    } else if (key === "z" && activeTab) {
      event.preventDefault();
      if (event.shiftKey) {
        handleRedo();
      } else {
        handleUndo();
      }
    } else if (key === "y" && activeTab) {
      event.preventDefault();
      handleRedo();
    }
  }

  onMount(() => {
    let unlistenDrop: (() => void) | null = null;
    let unlistenExternal: (() => void) | null = null;
    let disposed = false;

    void ipc
      .onFileDrop((paths) => {
        void (async () => {
          for (const path of paths) {
            await openMarkdownByPath(path);
          }
        })();
      })
      .then((unlisten) => {
        if (disposed) {
          unlisten();
        } else {
          unlistenDrop = unlisten;
        }
      });

    void ipc
      .onExternalMarkdownChange((change) => {
        handleExternalChange(change);
      })
      .then((unlisten) => {
        if (disposed) {
          unlisten();
        } else {
          unlistenExternal = unlisten;
        }
      });

    void (async () => {
      const [prefs, recent] = await Promise.all([
        ipc.getPreferences(),
        ipc.listRecentDocuments(),
      ]);
      if (disposed) return;
      applyTheme(prefs.theme);
      reopenLastSession = prefs.reopenLastSession;
      recentDocuments = recent;

      if (prefs.reopenLastSession && !ipc.isSecondaryWindow()) {
        const session = await ipc.getSession();
        if (disposed) return;
        let activeRestoredId: string | null = null;
        for (const path of session.openPaths) {
          try {
            const doc = await ipc.openMarkdownDocument(path);
            if (disposed) return;
            const id = appendTab(doc);
            if (
              session.activePath &&
              doc.path &&
              pathsEqual(doc.path, session.activePath)
            ) {
              activeRestoredId = id;
            }
          } catch {
            // Skip Documents that were moved or deleted since last session
          }
        }
        if (openTabs.length > 0) {
          activeTabId = activeRestoredId ?? openTabs[0].id;
          await refreshRecent();
        }
      }
    })();

    return () => {
      disposed = true;
      if (zoomPillTimer) clearTimeout(zoomPillTimer);
      unlistenDrop?.();
      unlistenExternal?.();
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
    {reopenLastSession}
    {splitPaneOpen}
    tabs={titlebarTabs}
    {activeTabId}
    {openMenu}
    onToggleMenu={handleToggleMenu}
    onNewMarkdown={() => void handleNewMarkdown()}
    onNewWindow={() => void handleNewWindow()}
    onOpenDocument={() => void handleOpenDocument()}
    onSave={() => void handleSave()}
    onSaveAs={() => void handleSaveAs()}
    onCloseDocument={handleCloseDocument}
    onToggleReopenLastSession={() => void handleToggleReopenLastSession()}
    onUndo={handleUndo}
    onRedo={handleRedo}
    onFind={() => handleOpenFind("find")}
    onFindReplace={() => handleOpenFind("replace")}
    onToggleSplitPane={handleToggleSplitPane}
    onZoomIn={() => {
      openMenu = null;
      handleAdjustZoom(10);
    }}
    onZoomOut={() => {
      openMenu = null;
      handleAdjustZoom(-10);
    }}
    onResetZoom={handleResetZoom}
    onSelectTab={handleSelectTab}
    onCloseTab={handleCloseTab}
    onToggleTheme={() => void handleToggleTheme()}
    onMinimize={() => void ipc.minimizeWindow()}
    onToggleMaximize={() => void ipc.toggleMaximizeWindow()}
    onCloseWindow={handleCloseWindow}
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

  {#if activeTab && activeTab.externalChangeContent !== null}
    <div
      role="alert"
      class="flex items-center justify-between gap-4 border-b border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/50 dark:text-amber-200"
    >
      <span>{activeTab.title} was modified outside JazzDocs.</span>
      <div class="flex shrink-0 items-center gap-2">
        <button
          type="button"
          onclick={handleReloadExternal}
          class="rounded bg-amber-900 px-2.5 py-1 font-medium text-white hover:bg-amber-800 dark:bg-amber-200 dark:text-amber-950 dark:hover:bg-amber-100"
        >
          Reload
        </button>
        <button
          type="button"
          onclick={handleKeepMine}
          class="rounded border border-amber-300 bg-white px-2.5 py-1 font-medium text-amber-900 hover:bg-amber-100 dark:border-amber-800 dark:bg-zinc-900 dark:text-amber-200 dark:hover:bg-amber-950"
        >
          Keep mine
        </button>
        <button
          type="button"
          onclick={() => void handleSaveAs()}
          class="rounded border border-amber-300 bg-white px-2.5 py-1 font-medium text-amber-900 hover:bg-amber-100 dark:border-amber-800 dark:bg-zinc-900 dark:text-amber-200 dark:hover:bg-amber-950"
        >
          Save As
        </button>
      </div>
    </div>
  {/if}

  <main class="flex flex-1 flex-col overflow-hidden">
    {#if activeTab}
      <MarkdownEditor
        bind:this={markdownEditorRef}
        documentId={activeTab.id}
        documentPath={activeTab.path}
        bind:content={activeTab.content}
        {theme}
        {splitPaneOpen}
        {findBarMode}
        {zoom}
        {zoomPillVisible}
        resolveAssetUrl={(path) => ipc.resolveAssetUrl(path)}
        onCloseFindBar={() => (findBarMode = "closed")}
        onAdjustZoom={handleAdjustZoom}
      />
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
