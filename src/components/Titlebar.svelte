<script lang="ts">
  import type { MarkdownDocument, Theme } from "../lib/ipc";

  export type MenuId = "file" | "edit" | "view" | "share" | null;

  interface Props {
    theme: Theme;
    activeDocument: MarkdownDocument | null;
    isDirty: boolean;
    openMenu: MenuId;
    onToggleMenu: (menu: Exclude<MenuId, null>) => void;
    onNewMarkdown: () => void;
    onOpenDocument: () => void;
    onSave: () => void;
    onSaveAs: () => void;
    onCloseDocument: () => void;
    onToggleTheme: () => void;
    onMinimize: () => void;
    onToggleMaximize: () => void;
    onCloseWindow: () => void;
  }

  let {
    theme,
    activeDocument,
    isDirty,
    openMenu,
    onToggleMenu,
    onNewMarkdown,
    onOpenDocument,
    onSave,
    onSaveAs,
    onCloseDocument,
    onToggleTheme,
    onMinimize,
    onToggleMaximize,
    onCloseWindow,
  }: Props = $props();
</script>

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
        onclick={() => onToggleMenu("file")}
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
            onclick={onNewMarkdown}
            class="flex w-full items-center justify-between px-3 py-1.5 text-left text-xs text-zinc-800 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-800"
          >
            <span>New Markdown</span>
            <span class="text-zinc-400">Ctrl+N</span>
          </button>
          <button
            type="button"
            role="menuitem"
            onclick={onOpenDocument}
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
            onclick={onSave}
            class="flex w-full items-center justify-between px-3 py-1.5 text-left text-xs text-zinc-800 hover:bg-zinc-100 disabled:opacity-40 dark:text-zinc-200 dark:hover:bg-zinc-800"
          >
            <span>Save</span>
            <span class="text-zinc-400">Ctrl+S</span>
          </button>
          <button
            type="button"
            role="menuitem"
            disabled={!activeDocument}
            onclick={onSaveAs}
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
              onclick={onCloseDocument}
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
        onclick={() => onToggleMenu("edit")}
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
        onclick={() => onToggleMenu("view")}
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
            onclick={onToggleTheme}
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
        onclick={() => onToggleMenu("share")}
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
      <span class="pointer-events-none truncate font-medium text-zinc-800 dark:text-zinc-200">
        {activeDocument.title}
      </span>
      {#if isDirty}
        <span aria-label="Unsaved changes" class="pointer-events-none ml-1.5 text-amber-500">●</span>
      {/if}
    {:else}
      <span class="pointer-events-none font-medium tracking-tight text-zinc-500 dark:text-zinc-400">
        JazzDocs
      </span>
    {/if}
  </div>

  <div class="flex items-center gap-1">
    <button
      type="button"
      onclick={onToggleTheme}
      aria-label={theme === "light" ? "Switch to Dark Mode" : "Switch to Light Mode"}
      title={theme === "light" ? "Switch to Dark Mode" : "Switch to Light Mode"}
      class="rounded px-2 py-1 text-xs font-medium text-zinc-700 hover:bg-zinc-200/70 dark:text-zinc-200 dark:hover:bg-zinc-800"
    >
      {theme === "light" ? "Dark" : "Light"}
    </button>
    <button
      type="button"
      onclick={onMinimize}
      aria-label="Minimize"
      class="rounded px-2 py-1 text-xs text-zinc-600 hover:bg-zinc-200/70 dark:text-zinc-300 dark:hover:bg-zinc-800"
    >
      &#x2212;
    </button>
    <button
      type="button"
      onclick={onToggleMaximize}
      aria-label="Maximize"
      class="rounded px-2 py-1 text-xs text-zinc-600 hover:bg-zinc-200/70 dark:text-zinc-300 dark:hover:bg-zinc-800"
    >
      &#x25A1;
    </button>
    <button
      type="button"
      onclick={onCloseWindow}
      aria-label="Close"
      class="rounded px-2 py-1 text-xs text-zinc-600 hover:bg-red-500 hover:text-white dark:text-zinc-300 dark:hover:bg-red-600"
    >
      &#x2715;
    </button>
  </div>
</header>
