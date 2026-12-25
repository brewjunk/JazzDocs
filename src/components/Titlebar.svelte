<script lang="ts">
  import type { DocumentKind, Theme } from "../lib/ipc";
  import jazzIcon from "../assets/jazz.png";
  import jazzPdfIcon from "../assets/jazz-pdf.png";
  import jazzMdIcon from "../assets/jazz-md.png";

  export type MenuId = "file" | "edit" | "view" | "help" | "share" | null;

  export interface TitlebarTab {
    id: string;
    title: string;
    kind: DocumentKind;
    isDirty: boolean;
  }

  interface Props {
    theme: Theme;
    reopenLastSession: boolean;
    autoSave: boolean;
    splitPaneOpen: boolean;
    bookmarksDrawerOpen: boolean;
    annotationStripOpen: boolean;
    pageManagerOpen: boolean;
    pdfOverlayMode: boolean;
    activeDocumentKind: DocumentKind | null;
    canSave: boolean;
    canPdfOverlayActions: boolean;
    canViewDocument: boolean;
    canToggleBookmarks: boolean;
    canEditPdf: boolean;
    canUndoRedo: boolean;
    canPrint: boolean;
    canShare: boolean;
    tabs: TitlebarTab[];
    activeTabId: string | null;
    openMenu: MenuId;
    onToggleMenu: (menu: Exclude<MenuId, null>) => void;
    onNewMarkdown: () => void;
    onNewWindow: () => void;
    onOpenDocument: () => void;
    onSave: () => void;
    onSaveToPdfOverlay: () => void;
    onTogglePdfOverlayMode: () => void;
    onEmbedPdfOverlay: () => void;
    onSavePdfCopy: () => void;
    onSaveAs: () => void;
    onSaveAsPdf: () => void;
    onPrint: () => void;
    onShareOutlook: () => void;
    onShareGmail: () => void;
    onOpenHelp: () => void;
    onCheckForUpdates: () => void;
    onOpenAbout: () => void;
    onCloseDocument: () => void;
    onToggleAutoSave: () => void;
    onToggleReopenLastSession: () => void;
    onUndo: () => void;
    onRedo: () => void;
    onFind: () => void;
    onFindReplace: () => void;
    onToggleSplitPane: () => void;
    onToggleBookmarksDrawer: () => void;
    onToggleAnnotationStrip: () => void;
    onTogglePageManager: () => void;
    onZoomIn: () => void;
    onZoomOut: () => void;
    onResetZoom: () => void;
    onSelectTab: (id: string) => void;
    onCloseTab: (id: string) => void;
    onToggleTheme: () => void;
    onMinimize: () => void;
    onToggleMaximize: () => void;
    onCloseWindow: () => void;
  }

  let {
    theme,
    reopenLastSession,
    autoSave,
    splitPaneOpen,
    bookmarksDrawerOpen,
    annotationStripOpen,
    pageManagerOpen,
    pdfOverlayMode,
    activeDocumentKind,
    canSave,
    canPdfOverlayActions,
    canViewDocument,
    canToggleBookmarks,
    canEditPdf,
    canUndoRedo,
    canPrint,
    canShare,
    tabs,
    activeTabId,
    openMenu,
    onToggleMenu,
    onNewMarkdown,
    onNewWindow,
    onOpenDocument,
    onSave,
    onSaveToPdfOverlay,
    onTogglePdfOverlayMode,
    onEmbedPdfOverlay,
    onSavePdfCopy,
    onSaveAs,
    onSaveAsPdf,
    onPrint,
    onShareOutlook,
    onShareGmail,
    onOpenHelp,
    onCheckForUpdates,
    onOpenAbout,
    onCloseDocument,
    onToggleAutoSave,
    onToggleReopenLastSession,
    onUndo,
    onRedo,
    onFind,
    onFindReplace,
    onToggleSplitPane,
    onToggleBookmarksDrawer,
    onToggleAnnotationStrip,
    onTogglePageManager,
    onZoomIn,
    onZoomOut,
    onResetZoom,
    onSelectTab,
    onCloseTab,
    onToggleTheme,
    onMinimize,
    onToggleMaximize,
    onCloseWindow,
  }: Props = $props();

  const activeTab = $derived(tabs.find((t) => t.id === activeTabId) ?? null);
  const isMarkdownActive = $derived(activeDocumentKind === "markdown");
  const titlebarLogoSrc = $derived(
    activeDocumentKind === "pdf"
      ? jazzPdfIcon
      : activeDocumentKind === "markdown"
        ? jazzMdIcon
        : jazzIcon,
  );
  const titlebarLogoAlt = $derived(
    activeDocumentKind === "pdf"
      ? "JazzDocs PDF"
      : activeDocumentKind === "markdown"
        ? "JazzDocs Markdown"
        : "JazzDocs",
  );

  function handleMenuHover(menu: Exclude<MenuId, null>) {
    if (openMenu !== null && openMenu !== menu) {
      onToggleMenu(menu);
    }
  }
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
    <img
      src={titlebarLogoSrc}
      alt={titlebarLogoAlt}
      data-testid="titlebar-app-logo"
      class="mr-1.5 h-6 w-6 shrink-0 object-contain"
      draggable="false"
    />
    <div class="relative">
      <button
        type="button"
        aria-expanded={openMenu === "file"}
        aria-haspopup="menu"
        onclick={() => onToggleMenu("file")}
        onmouseenter={() => handleMenuHover("file")}
        class={`rounded px-2.5 py-1 text-xs font-medium transition-colors ${
          openMenu === "file"
            ? "bg-zinc-200/90 text-zinc-900 dark:bg-zinc-800 dark:text-zinc-100"
            : "text-zinc-700 hover:bg-zinc-200/70 dark:text-zinc-200 dark:hover:bg-zinc-800"
        }`}
      >
        File
      </button>
      {#if openMenu === "file"}
        <div
          role="menu"
          class="absolute left-0 top-full mt-1 w-56 rounded-md border border-zinc-200 bg-white py-1 shadow-lg dark:border-zinc-700 dark:bg-zinc-900"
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
            onclick={onNewWindow}
            class="flex w-full items-center justify-between px-3 py-1.5 text-left text-xs text-zinc-800 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-800"
          >
            <span>New Window</span>
            <span class="text-zinc-400">Ctrl+Shift+N</span>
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
            disabled={!canSave}
            onclick={onSave}
            class="flex w-full items-center justify-between px-3 py-1.5 text-left text-xs text-zinc-800 hover:bg-zinc-100 disabled:opacity-40 dark:text-zinc-200 dark:hover:bg-zinc-800"
          >
            <span>Save</span>
            <span class="text-zinc-400">Ctrl+S</span>
          </button>
          {#if activeDocumentKind === "pdf"}
            <button
              type="button"
              role="menuitem"
              disabled={!canPdfOverlayActions}
              onclick={onSaveToPdfOverlay}
              class="flex w-full items-center justify-between px-3 py-1.5 text-left text-xs text-zinc-800 hover:bg-zinc-100 disabled:opacity-40 dark:text-zinc-200 dark:hover:bg-zinc-800"
            >
              <span>Save to PDF Overlay</span>
            </button>
            <button
              type="button"
              role="menuitemcheckbox"
              aria-checked={pdfOverlayMode}
              disabled={!canPdfOverlayActions}
              onclick={onTogglePdfOverlayMode}
              class="flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-xs text-zinc-800 hover:bg-zinc-100 disabled:opacity-40 dark:text-zinc-200 dark:hover:bg-zinc-800"
            >
              <span>Overlay Mode</span>
              <span class="w-3 text-right text-zinc-500 dark:text-zinc-400">
                {pdfOverlayMode ? "✓" : ""}
              </span>
            </button>
            <button
              type="button"
              role="menuitem"
              disabled={!canPdfOverlayActions}
              onclick={onEmbedPdfOverlay}
              class="flex w-full items-center justify-between px-3 py-1.5 text-left text-xs text-zinc-800 hover:bg-zinc-100 disabled:opacity-40 dark:text-zinc-200 dark:hover:bg-zinc-800"
            >
              <span>Embed into PDF</span>
            </button>
            <button
              type="button"
              role="menuitem"
              disabled={!canPdfOverlayActions}
              onclick={onSavePdfCopy}
              class="flex w-full items-center justify-between px-3 py-1.5 text-left text-xs text-zinc-800 hover:bg-zinc-100 disabled:opacity-40 dark:text-zinc-200 dark:hover:bg-zinc-800"
            >
              <span>Save a Copy…</span>
            </button>
          {/if}
          <button
            type="button"
            role="menuitem"
            disabled={!isMarkdownActive}
            onclick={onSaveAs}
            class="flex w-full items-center justify-between px-3 py-1.5 text-left text-xs text-zinc-800 hover:bg-zinc-100 disabled:opacity-40 dark:text-zinc-200 dark:hover:bg-zinc-800"
          >
            <span>Save As…</span>
            <span class="text-zinc-400">Ctrl+Shift+S</span>
          </button>
          <button
            type="button"
            role="menuitem"
            disabled={!isMarkdownActive}
            onclick={onSaveAsPdf}
            class="flex w-full items-center justify-between px-3 py-1.5 text-left text-xs text-zinc-800 hover:bg-zinc-100 disabled:opacity-40 dark:text-zinc-200 dark:hover:bg-zinc-800"
          >
            <span>Save as PDF…</span>
          </button>
          <button
            type="button"
            role="menuitem"
            disabled={!canPrint}
            onclick={onPrint}
            class="flex w-full items-center justify-between px-3 py-1.5 text-left text-xs text-zinc-800 hover:bg-zinc-100 disabled:opacity-40 dark:text-zinc-200 dark:hover:bg-zinc-800"
          >
            <span>Print…</span>
            <span class="text-zinc-400">Ctrl+P</span>
          </button>
          {#if activeTab}
            <div class="my-1 border-t border-zinc-200 dark:border-zinc-800"></div>
            <button
              type="button"
              role="menuitem"
              onclick={onCloseDocument}
              class="flex w-full items-center justify-between px-3 py-1.5 text-left text-xs text-zinc-800 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-800"
            >
              <span>Close Document</span>
              <span class="text-zinc-400">Ctrl+W</span>
            </button>
          {/if}
          <div class="my-1 border-t border-zinc-200 dark:border-zinc-800"></div>
          <button
            type="button"
            role="menuitemcheckbox"
            aria-checked={reopenLastSession}
            onclick={onToggleReopenLastSession}
            class="flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-xs text-zinc-800 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-800"
          >
            <span>Reopen Last Session on Startup</span>
            <span class="w-3 text-right text-zinc-500 dark:text-zinc-400">
              {reopenLastSession ? "✓" : ""}
            </span>
          </button>
        </div>
      {/if}
    </div>

    <div class="relative">
      <button
        type="button"
        aria-expanded={openMenu === "edit"}
        aria-haspopup="menu"
        onclick={() => onToggleMenu("edit")}
        onmouseenter={() => handleMenuHover("edit")}
        class={`rounded px-2.5 py-1 text-xs font-medium transition-colors ${
          openMenu === "edit"
            ? "bg-zinc-200/90 text-zinc-900 dark:bg-zinc-800 dark:text-zinc-100"
            : "text-zinc-700 hover:bg-zinc-200/70 dark:text-zinc-200 dark:hover:bg-zinc-800"
        }`}
      >
        Edit
      </button>
      {#if openMenu === "edit"}
        <div
          role="menu"
          class="absolute left-0 top-full mt-1 w-52 rounded-md border border-zinc-200 bg-white py-1 shadow-lg dark:border-zinc-700 dark:bg-zinc-900"
        >
          <button
            type="button"
            role="menuitem"
            disabled={!canUndoRedo}
            onclick={onUndo}
            class="flex w-full items-center justify-between px-3 py-1.5 text-left text-xs text-zinc-800 hover:bg-zinc-100 disabled:opacity-40 dark:text-zinc-200 dark:hover:bg-zinc-800"
          >
            <span>Undo</span>
            <span class="text-zinc-400">Ctrl+Z</span>
          </button>
          <button
            type="button"
            role="menuitem"
            disabled={!canUndoRedo}
            onclick={onRedo}
            class="flex w-full items-center justify-between px-3 py-1.5 text-left text-xs text-zinc-800 hover:bg-zinc-100 disabled:opacity-40 dark:text-zinc-200 dark:hover:bg-zinc-800"
          >
            <span>Redo</span>
            <span class="text-zinc-400">Ctrl+Y</span>
          </button>
          <div class="my-1 border-t border-zinc-200 dark:border-zinc-800"></div>
          <button
            type="button"
            role="menuitem"
            disabled={!canViewDocument}
            onclick={onFind}
            class="flex w-full items-center justify-between px-3 py-1.5 text-left text-xs text-zinc-800 hover:bg-zinc-100 disabled:opacity-40 dark:text-zinc-200 dark:hover:bg-zinc-800"
          >
            <span>Find…</span>
            <span class="text-zinc-400">Ctrl+F</span>
          </button>
          <button
            type="button"
            role="menuitem"
            disabled={!isMarkdownActive}
            onclick={onFindReplace}
            class="flex w-full items-center justify-between px-3 py-1.5 text-left text-xs text-zinc-800 hover:bg-zinc-100 disabled:opacity-40 dark:text-zinc-200 dark:hover:bg-zinc-800"
          >
            <span>Find &amp; Replace…</span>
            <span class="text-zinc-400">Ctrl+H</span>
          </button>
        </div>
      {/if}
    </div>

    <div class="relative">
      <button
        type="button"
        aria-expanded={openMenu === "view"}
        aria-haspopup="menu"
        onclick={() => onToggleMenu("view")}
        onmouseenter={() => handleMenuHover("view")}
        class={`rounded px-2.5 py-1 text-xs font-medium transition-colors ${
          openMenu === "view"
            ? "bg-zinc-200/90 text-zinc-900 dark:bg-zinc-800 dark:text-zinc-100"
            : "text-zinc-700 hover:bg-zinc-200/70 dark:text-zinc-200 dark:hover:bg-zinc-800"
        }`}
      >
        View
      </button>
      {#if openMenu === "view"}
        <div
          role="menu"
          class="absolute left-0 top-full mt-1 w-56 rounded-md border border-zinc-200 bg-white py-1 shadow-lg dark:border-zinc-700 dark:bg-zinc-900"
        >
          <button
            type="button"
            role="menuitemcheckbox"
            aria-checked={splitPaneOpen}
            disabled={!isMarkdownActive}
            onclick={onToggleSplitPane}
            class="flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-xs text-zinc-800 hover:bg-zinc-100 disabled:opacity-40 dark:text-zinc-200 dark:hover:bg-zinc-800"
          >
            <span>Raw Split Pane</span>
            <span class="flex items-center gap-2 text-zinc-400">
              <span>Ctrl+\</span>
              <span class="w-3 text-right text-zinc-500 dark:text-zinc-400">
                {splitPaneOpen ? "✓" : ""}
              </span>
            </span>
          </button>
          <button
            type="button"
            role="menuitemcheckbox"
            aria-checked={bookmarksDrawerOpen}
            disabled={!canToggleBookmarks}
            onclick={onToggleBookmarksDrawer}
            class="flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-xs text-zinc-800 hover:bg-zinc-100 disabled:opacity-40 dark:text-zinc-200 dark:hover:bg-zinc-800"
          >
            <span>Bookmarks &amp; Notes</span>
            <span class="flex items-center gap-2 text-zinc-400">
              <span>Ctrl+B</span>
              <span class="w-3 text-right text-zinc-500 dark:text-zinc-400">
                {bookmarksDrawerOpen ? "✓" : ""}
              </span>
            </span>
          </button>
          <button
            type="button"
            role="menuitemcheckbox"
            aria-checked={annotationStripOpen}
            disabled={!canEditPdf}
            onclick={onToggleAnnotationStrip}
            class="flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-xs text-zinc-800 hover:bg-zinc-100 disabled:opacity-40 dark:text-zinc-200 dark:hover:bg-zinc-800"
          >
            <span>Annotate PDF</span>
            <span class="flex items-center gap-2 text-zinc-400">
              <span>Ctrl+Shift+A</span>
              <span class="w-3 text-right text-zinc-500 dark:text-zinc-400">
                {annotationStripOpen ? "✓" : ""}
              </span>
            </span>
          </button>
          <button
            type="button"
            role="menuitemcheckbox"
            aria-checked={pageManagerOpen}
            disabled={!canEditPdf}
            onclick={onTogglePageManager}
            class="flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-xs text-zinc-800 hover:bg-zinc-100 disabled:opacity-40 dark:text-zinc-200 dark:hover:bg-zinc-800"
          >
            <span>Manage Pages</span>
            <span class="flex items-center gap-2 text-zinc-400">
              <span>Ctrl+Shift+M</span>
              <span class="w-3 text-right text-zinc-500 dark:text-zinc-400">
                {pageManagerOpen ? "✓" : ""}
              </span>
            </span>
          </button>
          <div class="my-1 border-t border-zinc-200 dark:border-zinc-800"></div>
          <button
            type="button"
            role="menuitem"
            disabled={!canViewDocument}
            onclick={onZoomIn}
            class="flex w-full items-center justify-between px-3 py-1.5 text-left text-xs text-zinc-800 hover:bg-zinc-100 disabled:opacity-40 dark:text-zinc-200 dark:hover:bg-zinc-800"
          >
            <span>Zoom In</span>
            <span class="text-zinc-400">Ctrl++</span>
          </button>
          <button
            type="button"
            role="menuitem"
            disabled={!canViewDocument}
            onclick={onZoomOut}
            class="flex w-full items-center justify-between px-3 py-1.5 text-left text-xs text-zinc-800 hover:bg-zinc-100 disabled:opacity-40 dark:text-zinc-200 dark:hover:bg-zinc-800"
          >
            <span>Zoom Out</span>
            <span class="text-zinc-400">Ctrl+-</span>
          </button>
          <button
            type="button"
            role="menuitem"
            disabled={!canViewDocument}
            onclick={onResetZoom}
            class="flex w-full items-center justify-between px-3 py-1.5 text-left text-xs text-zinc-800 hover:bg-zinc-100 disabled:opacity-40 dark:text-zinc-200 dark:hover:bg-zinc-800"
          >
            <span>Reset Zoom</span>
            <span class="text-zinc-400">Ctrl+0</span>
          </button>
          <div class="my-1 border-t border-zinc-200 dark:border-zinc-800"></div>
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
        aria-expanded={openMenu === "help"}
        aria-haspopup="menu"
        onclick={() => onToggleMenu("help")}
        onmouseenter={() => handleMenuHover("help")}
        class={`rounded px-2.5 py-1 text-xs font-medium transition-colors ${
          openMenu === "help"
            ? "bg-zinc-200/90 text-zinc-900 dark:bg-zinc-800 dark:text-zinc-100"
            : "text-zinc-700 hover:bg-zinc-200/70 dark:text-zinc-200 dark:hover:bg-zinc-800"
        }`}
      >
        Help
      </button>
      {#if openMenu === "help"}
        <div
          role="menu"
          class="absolute left-0 top-full mt-1 w-56 rounded-md border border-zinc-200 bg-white py-1 shadow-lg dark:border-zinc-700 dark:bg-zinc-900"
        >
          <button
            type="button"
            role="menuitem"
            onclick={onOpenHelp}
            class="flex w-full items-center justify-between px-3 py-1.5 text-left text-xs text-zinc-800 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-800"
          >
            <span>Quick Guide &amp; Shortcuts</span>
            <span class="text-zinc-400">F1</span>
          </button>
          <button
            type="button"
            role="menuitem"
            onclick={onCheckForUpdates}
            class="flex w-full items-center justify-between px-3 py-1.5 text-left text-xs text-zinc-800 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-800"
          >
            <span>Check for Updates…</span>
          </button>
          <div class="my-1 border-t border-zinc-200 dark:border-zinc-800"></div>
          <button
            type="button"
            role="menuitem"
            onclick={onOpenAbout}
            class="flex w-full items-center justify-between px-3 py-1.5 text-left text-xs text-zinc-800 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-800"
          >
            <span>About JazzDocs</span>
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
        onmouseenter={() => handleMenuHover("share")}
        class={`rounded px-2.5 py-1 text-xs font-medium transition-colors ${
          openMenu === "share"
            ? "bg-zinc-200/90 text-zinc-900 dark:bg-zinc-800 dark:text-zinc-100"
            : "text-zinc-700 hover:bg-zinc-200/70 dark:text-zinc-200 dark:hover:bg-zinc-800"
        }`}
      >
        Share
      </button>
      {#if openMenu === "share"}
        <div
          role="menu"
          class="absolute left-0 top-full mt-1 w-60 rounded-md border border-zinc-200 bg-white py-1 shadow-lg dark:border-zinc-700 dark:bg-zinc-900"
        >
          <button
            type="button"
            role="menuitem"
            disabled={!canShare}
            onclick={onShareOutlook}
            class="flex w-full items-center justify-between px-3 py-1.5 text-left text-xs text-zinc-800 hover:bg-zinc-100 disabled:opacity-40 dark:text-zinc-200 dark:hover:bg-zinc-800"
          >
            <span>Email via Outlook / Default Mail</span>
          </button>
          <button
            type="button"
            role="menuitem"
            disabled={!canShare}
            onclick={onShareGmail}
            class="flex w-full items-center justify-between px-3 py-1.5 text-left text-xs text-zinc-800 hover:bg-zinc-100 disabled:opacity-40 dark:text-zinc-200 dark:hover:bg-zinc-800"
          >
            <span>Email via Gmail</span>
          </button>
        </div>
      {/if}
    </div>

    <div class="mx-1 h-4 w-px bg-zinc-200 dark:bg-zinc-800" aria-hidden="true"></div>

    <button
      type="button"
      role="switch"
      aria-checked={autoSave}
      aria-label="Auto-Save"
      title={autoSave ? "Auto-Save is on" : "Auto-Save is off"}
      onclick={onToggleAutoSave}
      class="flex items-center gap-1.5 rounded-full px-2 py-1 text-[11px] font-medium text-zinc-600 transition-colors hover:bg-zinc-200/70 hover:text-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
    >
      <span>Auto-Save</span>
      <span
        class={`relative inline-flex h-3.5 w-6 shrink-0 items-center rounded-full transition-colors ${
          autoSave
            ? "bg-emerald-500 dark:bg-emerald-500"
            : "bg-zinc-300 dark:bg-zinc-700"
        }`}
      >
        <span
          class={`inline-block h-2.5 w-2.5 rounded-full bg-white shadow-xs transition-transform ${
            autoSave ? "translate-x-3" : "translate-x-0.5"
          }`}
        ></span>
      </span>
    </button>
  </nav>

  <div
    data-tauri-drag-region
    class="flex h-full min-w-0 flex-1 items-end justify-center px-3 text-xs text-zinc-600 dark:text-zinc-400"
  >
    {#if tabs.length >= 1}
      <div
        role="tablist"
        aria-label="Open Documents"
        class="flex h-full max-w-full items-end gap-1 overflow-x-auto pt-1.5"
      >
        {#each tabs as tab (tab.id)}
          <div
            class={`group relative flex h-8 max-w-52 shrink-0 items-center rounded-t-md border border-b-0 px-2 transition-colors ${
              tab.id === activeTabId
                ? "-mb-px z-10 border-zinc-300 bg-white text-zinc-900 shadow-2xs dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                : "border-zinc-200/80 bg-zinc-200/55 text-zinc-600 hover:bg-zinc-200/90 dark:border-zinc-800 dark:bg-zinc-800/45 dark:text-zinc-400 dark:hover:bg-zinc-800/80"
            }`}
          >
            <button
              type="button"
              role="tab"
              aria-selected={tab.id === activeTabId}
              onclick={() => onSelectTab(tab.id)}
              class="flex min-w-0 items-center gap-1.5 py-1 pr-1 text-left font-medium"
            >
              <span
                class={`inline-block rounded px-1 py-0.5 text-[9px] font-bold leading-none tracking-tight text-white ${
                  tab.kind === "pdf" ? "bg-red-600" : "bg-blue-500"
                }`}
              >
                {tab.kind === "pdf" ? "PDF" : "MD"}
              </span>
              <span class="truncate">{tab.title}</span>
              {#if tab.isDirty}
                <span aria-label="Unsaved changes" class="shrink-0 text-amber-500">●</span>
              {/if}
            </button>
            <button
              type="button"
              aria-label={`Close ${tab.title}`}
              onclick={(e) => {
                e.stopPropagation();
                onCloseTab(tab.id);
              }}
              class="ml-0.5 rounded p-0.5 text-[10px] leading-none text-zinc-400 hover:bg-zinc-200 hover:text-zinc-800 dark:hover:bg-zinc-700 dark:hover:text-zinc-100"
            >
              &#x2715;
            </button>
          </div>
        {/each}
      </div>
    {:else}
      <span class="pointer-events-none self-center font-medium tracking-tight text-zinc-500 dark:text-zinc-400">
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
