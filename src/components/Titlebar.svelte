<script lang="ts">
  import type { DocumentKind, RecentDocument, Theme } from "../lib/ipc";
  import { menuPop } from "../lib/motion";
  import { canPrintAndShare } from "../lib/platform";
  import DocumentName from "./DocumentName.svelte";
  import OpenRecentMenu from "./OpenRecentMenu.svelte";
  import jazzIcon from "../assets/jazz.png";
  import jazzPdfIcon from "../assets/jazz-pdf.png";
  import jazzMdIcon from "../assets/jazz-md.png";

  export type MenuId = "file" | "edit" | "view" | "help" | "share" | null;

  export interface TitlebarTab {
    id: string;
    title: string;
    path: string | null;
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
    zoom: number;
    zoomMin: number;
    zoomMax: number;
    zoomSliderOpen: boolean;
    isFullscreen: boolean;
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
    /** What Open Recent offers. */
    recentDocuments: RecentDocument[];
    /** Whether the recent list has any Document, which may all be open. */
    canClearRecent: boolean;
    openMenu: MenuId;
    onToggleMenu: (menu: Exclude<MenuId, null>) => void;
    onNewMarkdown: () => void;
    onNewFromTemplate: () => void;
    onNewWindow: () => void;
    onOpenDocument: () => void;
    onOpenRecent: (path: string) => void;
    onClearRecent: () => void;
    onSave: () => void;
    onSaveToPdfOverlay: () => void;
    onTogglePdfOverlayMode: () => void;
    onEmbedPdfOverlay: () => void;
    onSavePdfCopy: () => void;
    onSaveAs: () => void;
    onSaveAsPdf: () => void;
    onSaveAsTemplate: () => void;
    onPrint: () => void;
    onShareGmail: () => void;
    onOpenHelp: () => void;
    onOpenEditModeGuide: () => void;
    onSetDefaultApp: () => void;
    onOpenAbout: () => void;
    onCloseDocument: () => void;
    onCloseApp: () => void;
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
    onSetZoom: (zoom: number) => void;
    onResetZoom: () => void;
    onToggleZoomSlider: () => void;
    onToggleFullscreen: () => void;
    canUseReadingMode: boolean;
    asksForReadingMode: boolean;
    onStartReadingMode: () => void;
    onToggleAsksForReadingMode: () => void;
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
    zoom,
    zoomMin,
    zoomMax,
    zoomSliderOpen,
    isFullscreen,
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
    recentDocuments,
    canClearRecent,
    openMenu,
    onToggleMenu,
    onNewMarkdown,
    onNewFromTemplate,
    onNewWindow,
    onOpenDocument,
    onOpenRecent,
    onClearRecent,
    onSave,
    onSaveToPdfOverlay,
    onTogglePdfOverlayMode,
    onEmbedPdfOverlay,
    onSavePdfCopy,
    onSaveAs,
    onSaveAsPdf,
    onSaveAsTemplate,
    onPrint,
    onShareGmail,
    onOpenHelp,
    onOpenEditModeGuide,
    onSetDefaultApp,
    onOpenAbout,
    onCloseDocument,
    onCloseApp,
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
    onSetZoom,
    onResetZoom,
    onToggleZoomSlider,
    onToggleFullscreen,
    canUseReadingMode,
    asksForReadingMode,
    onStartReadingMode,
    onToggleAsksForReadingMode,
    onSelectTab,
    onCloseTab,
    onToggleTheme,
    onMinimize,
    onToggleMaximize,
    onCloseWindow,
  }: Props = $props();

  const activeTab = $derived(tabs.find((t) => t.id === activeTabId) ?? null);

  /** The other tab under the mouse, if its name does not fit into it. */
  let cutOffTab = $state<{ id: string; left: number; bottom: number } | null>(null);
  const nameLabel = $derived.by(() => {
    const tab = tabs.find((t) => t.id === cutOffTab?.id);
    return cutOffTab && tab && tab.id !== activeTabId ? { ...cutOffTab, tab } : null;
  });
  let nameLabelWidth = $state(0);
  let windowWidth = $state(0);

  function handleTabEnter(event: MouseEvent, id: string) {
    const element = event.currentTarget as HTMLElement;
    const name = element.querySelector<HTMLElement>("[data-tab-name]");
    if (!name || name.scrollWidth <= name.clientWidth) return;
    const { left, bottom } = element.getBoundingClientRect();
    cutOffTab = { id, left, bottom };
  }

  let tabList = $state<HTMLElement>();
  $effect(() => {
    void activeTabId;
    void tabs.length;
    tabList?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ inline: "nearest", block: "nearest" });
  });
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

<svelte:window bind:innerWidth={windowWidth} />

{#snippet modeSwitch(label: string, on: boolean, onToggle: () => void, disabled = false)}
  <button
    type="button"
    role="switch"
    aria-checked={on}
    aria-label={label}
    title={`${label} is ${on ? "on" : "off"}`}
    {disabled}
    onclick={onToggle}
    class="flex items-center gap-1.5 rounded-full px-2 py-1 text-[11px] font-medium text-zinc-600 transition-colors hover:bg-zinc-200/70 hover:text-zinc-900 disabled:pointer-events-none disabled:opacity-40 dark:text-zinc-300 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
  >
    <span>{label}</span>
    <span
      class={`relative inline-flex h-3.5 w-6 shrink-0 items-center rounded-full transition-colors ${
        on
          ? "bg-emerald-500 dark:bg-emerald-500"
          : "bg-zinc-300 dark:bg-zinc-700"
      }`}
    >
      <span
        class={`inline-block h-2.5 w-2.5 rounded-full bg-white shadow-xs transition-transform ${
          on ? "translate-x-3" : "translate-x-0.5"
        }`}
      ></span>
    </span>
  </button>
{/snippet}

{#snippet menuTooltip(text: string)}
  <div
    role="tooltip"
    class="pointer-events-none invisible absolute left-full top-1/2 z-50 ml-2 w-56 -translate-y-1/2 rounded-lg border border-zinc-200 bg-white px-3 py-2 text-[11px] leading-snug text-zinc-600 opacity-0 shadow-lg transition-opacity group-hover/tip:visible group-hover/tip:opacity-100 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300"
  >
    {text}
  </div>
{/snippet}

<header
  data-tauri-drag-region
  class="relative z-40 flex h-10 shrink-0 select-none items-center justify-between border-b border-zinc-200 bg-zinc-50 px-2 dark:border-zinc-800 dark:bg-zinc-900"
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
          transition:menuPop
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
            onclick={onNewFromTemplate}
            class="flex w-full items-center justify-between px-3 py-1.5 text-left text-xs text-zinc-800 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-800"
          >
            <span>New from Template…</span>
            <span class="text-zinc-400">Ctrl+Shift+T</span>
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
          <OpenRecentMenu
            documents={recentDocuments}
            canClear={canClearRecent}
            onOpen={onOpenRecent}
            onClear={onClearRecent}
          />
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
            <div class="group/tip relative">
              <button
                type="button"
                role="menuitem"
                disabled={!canPdfOverlayActions}
                onclick={onSaveToPdfOverlay}
                class="flex w-full items-center justify-between px-3 py-1.5 text-left text-xs text-zinc-800 hover:bg-zinc-100 disabled:opacity-40 dark:text-zinc-200 dark:hover:bg-zinc-800"
              >
                <span>Save to PDF Overlay</span>
              </button>
              {@render menuTooltip("Saves your edits in a separate local layer without modifying the original PDF Document.")}
            </div>
            <div class="group/tip relative">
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
              {@render menuTooltip("When enabled, Ctrl+S saves to the PDF Overlay instead of writing directly into the PDF Document.")}
            </div>
            <div class="group/tip relative">
              <button
                type="button"
                role="menuitem"
                disabled={!canPdfOverlayActions}
                onclick={onEmbedPdfOverlay}
                class="flex w-full items-center justify-between px-3 py-1.5 text-left text-xs text-zinc-800 hover:bg-zinc-100 disabled:opacity-40 dark:text-zinc-200 dark:hover:bg-zinc-800"
              >
                <span>Embed into PDF</span>
              </button>
              {@render menuTooltip("Writes all annotations, bookmarks, and edits permanently into the PDF Document.")}
            </div>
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
            disabled={!isMarkdownActive}
            onclick={onSaveAsTemplate}
            class="flex w-full items-center justify-between px-3 py-1.5 text-left text-xs text-zinc-800 hover:bg-zinc-100 disabled:opacity-40 dark:text-zinc-200 dark:hover:bg-zinc-800"
          >
            <span>Save as Template…</span>
          </button>
          {#if canPrintAndShare()}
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
          {/if}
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
            role="menuitem"
            onclick={onCloseApp}
            class="flex w-full items-center justify-between px-3 py-1.5 text-left text-xs text-zinc-800 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-800"
          >
            <span>Close JazzDocs</span>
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
          transition:menuPop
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
          transition:menuPop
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
            <span>Split View</span>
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
            <span>Edit Mode</span>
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
          <div class="px-3 py-2" onclick={(e) => e.stopPropagation()} role="presentation">
            <div class="mb-1.5 flex items-center justify-between text-xs">
              <span class="font-medium text-zinc-700 dark:text-zinc-200">Zoom</span>
              <div class="flex items-center gap-2">
                <span class="tabular-nums text-[11px] text-zinc-500 dark:text-zinc-400">
                  {zoom}%
                </span>
                <button
                  type="button"
                  role="menuitem"
                  disabled={!canViewDocument}
                  onclick={onResetZoom}
                  title="Reset Zoom (Ctrl+0)"
                  class="rounded px-1.5 py-0.5 text-[10px] font-medium text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 disabled:opacity-40 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
                >
                  Reset
                </button>
              </div>
            </div>
            <div class="flex items-center gap-1.5">
              <button
                type="button"
                role="menuitem"
                aria-label="Zoom Out"
                title="Zoom Out (Ctrl+-)"
                disabled={!canViewDocument}
                onclick={onZoomOut}
                class="flex h-6 w-6 shrink-0 items-center justify-center rounded border border-zinc-200 text-xs font-medium text-zinc-700 hover:bg-zinc-100 disabled:opacity-40 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
              >
                &#x2212;
              </button>
              <input
                type="range"
                aria-label="Zoom level"
                min={zoomMin}
                max={zoomMax}
                step={5}
                value={zoom}
                disabled={!canViewDocument}
                oninput={(e) => onSetZoom(Number((e.currentTarget as HTMLInputElement).value))}
                class="h-1.5 min-w-0 flex-1 cursor-pointer accent-zinc-800 disabled:cursor-default disabled:opacity-40 dark:accent-zinc-200"
              />
              <button
                type="button"
                role="menuitem"
                aria-label="Zoom In"
                title="Zoom In (Ctrl++)"
                disabled={!canViewDocument}
                onclick={onZoomIn}
                class="flex h-6 w-6 shrink-0 items-center justify-center rounded border border-zinc-200 text-xs font-medium text-zinc-700 hover:bg-zinc-100 disabled:opacity-40 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
              >
                +
              </button>
            </div>
          </div>
          <div class="group/tip relative">
            <button
              type="button"
              role="menuitemcheckbox"
              aria-checked={zoomSliderOpen}
              onclick={onToggleZoomSlider}
              class="flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-xs text-zinc-800 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-800"
            >
              <span>Zoom Slider</span>
              <span class="w-3 text-right text-zinc-500 dark:text-zinc-400">
                {zoomSliderOpen ? "✓" : ""}
              </span>
            </button>
            {@render menuTooltip("Show or hide the floating zoom slider in the bottom-right corner of the document.")}
          </div>
          <button
            type="button"
            role="menuitem"
            disabled={!canEditPdf && !isFullscreen}
            onclick={onToggleFullscreen}
            class="flex w-full items-center justify-between px-3 py-1.5 text-left text-xs text-zinc-800 hover:bg-zinc-100 disabled:opacity-40 dark:text-zinc-200 dark:hover:bg-zinc-800"
          >
            <span>{isFullscreen ? "Exit Full Screen" : "Full Screen"}</span>
            <span class="text-zinc-400">F11</span>
          </button>
          <button
            type="button"
            role="menuitem"
            disabled={!canUseReadingMode}
            onclick={onStartReadingMode}
            class="flex w-full items-center justify-between px-3 py-1.5 text-left text-xs text-zinc-800 hover:bg-zinc-100 disabled:opacity-40 dark:text-zinc-200 dark:hover:bg-zinc-800"
          >
            <span>Reading Mode</span>
            <span class="text-zinc-400">Ctrl+Shift+R</span>
          </button>
          <button
            type="button"
            role="menuitemcheckbox"
            aria-checked={asksForReadingMode}
            title="Ask about Reading Mode each time you open a PDF Document"
            onclick={onToggleAsksForReadingMode}
            class="flex w-full items-center justify-between px-3 py-1.5 text-left text-xs text-zinc-800 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-800"
          >
            <span>Offer Reading Mode</span>
            <span class="w-3 text-right text-zinc-500 dark:text-zinc-400">
              {asksForReadingMode ? "✓" : ""}
            </span>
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
          transition:menuPop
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
            onclick={onOpenEditModeGuide}
            class="flex w-full items-center justify-between px-3 py-1.5 text-left text-xs text-zinc-800 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-800"
          >
            <span>Edit Mode Guide</span>
          </button>
          <div class="my-1 border-t border-zinc-200 dark:border-zinc-800"></div>
          <button
            type="button"
            role="menuitem"
            onclick={onSetDefaultApp}
            class="flex w-full items-center justify-between px-3 py-1.5 text-left text-xs text-zinc-800 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-800"
          >
            <span>Set as Default App…</span>
          </button>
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

    {#if canPrintAndShare()}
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
            transition:menuPop
            role="menu"
            class="absolute left-0 top-full mt-1 w-52 rounded-md border border-zinc-200 bg-white py-1 shadow-lg dark:border-zinc-700 dark:bg-zinc-900"
          >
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
    {/if}
  </nav>

  <!-- One pixel taller than the titlebar inside, so that the active tab covers the line below it. -->
  <div
    data-tauri-drag-region
    class="-mb-px flex h-[calc(100%+1px)] min-w-0 flex-1 items-end justify-center overflow-hidden px-3 text-xs text-zinc-600 dark:text-zinc-400"
  >
    {#if tabs.length >= 1}
      <div
        bind:this={tabList}
        role="tablist"
        aria-label="Open Documents"
        class="flex h-full max-w-full items-end gap-1 overflow-hidden"
      >
        {#each tabs as tab (tab.id)}
          <div
            role="presentation"
            onmouseenter={(event) => handleTabEnter(event, tab.id)}
            onmouseleave={() => (cutOffTab = null)}
            class={`group relative flex items-center rounded-t-md border border-b-0 transition-colors ${
              tab.id === activeTabId
                ? "z-10 h-9 max-w-full shrink-0 border-zinc-400/80 bg-white px-3 font-semibold text-zinc-900 shadow-2xs dark:border-zinc-600 dark:bg-zinc-950 dark:text-zinc-50"
                : "mb-px h-7 min-w-0 shrink overflow-hidden border-zinc-200/60 bg-zinc-200/30 px-2 font-medium text-zinc-500 hover:bg-zinc-200/90 hover:text-zinc-800 dark:border-zinc-800/60 dark:bg-zinc-800/25 dark:text-zinc-400 dark:hover:bg-zinc-800/90 dark:hover:text-zinc-200"
            }`}
          >
            <button
              type="button"
              role="tab"
              aria-selected={tab.id === activeTabId}
              title={tab.id === activeTabId ? (tab.path ?? tab.title) : undefined}
              onclick={() => onSelectTab(tab.id)}
              class="flex min-w-0 items-center gap-1.5 py-1 pr-1 text-left"
            >
              <span
                class={`inline-block shrink-0 rounded px-1 py-0.5 text-[9px] font-bold leading-none tracking-tight text-white transition-opacity ${
                  tab.kind === "pdf" ? "bg-red-600" : "bg-blue-500"
                } ${tab.id === activeTabId ? "" : "opacity-70 group-hover:opacity-100"}`}
              >
                {tab.kind === "pdf" ? "PDF" : "MD"}
              </span>
              <!-- A name that does not fit fades out. The fade lies in the padding of one that does. -->
              <span
                data-tab-name
                class="overflow-hidden whitespace-nowrap pr-2 [mask-image:linear-gradient(to_right,black_calc(100%-0.5rem),transparent)]"
              >
                <DocumentName title={tab.title} path={tab.path} />
              </span>
              {#if tab.isDirty}
                <span aria-label="Unsaved changes" class="shrink-0 text-amber-500">●</span>
              {/if}
            </button>
            <!-- In the other tabs it lies over the name, and only while the mouse is there, to leave room. -->
            <button
              type="button"
              aria-label={`Close ${tab.title}`}
              onclick={(e) => {
                e.stopPropagation();
                onCloseTab(tab.id);
              }}
              class={`rounded p-0.5 text-[10px] leading-none text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-100 ${
                tab.id === activeTabId
                  ? "ml-0.5 hover:bg-zinc-200 dark:hover:bg-zinc-700"
                  : "pointer-events-none absolute right-1 top-1/2 -translate-y-1/2 bg-zinc-200 opacity-0 hover:bg-zinc-300 focus-visible:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100 dark:bg-zinc-800 dark:hover:bg-zinc-700"
              }`}
            >
              &#x2715;
            </button>
          </div>
        {/each}
      </div>
      {#if nameLabel}
        <div
          bind:clientWidth={nameLabelWidth}
          data-testid="tab-name-label"
          aria-hidden="true"
          style:left={`${Math.max(8, Math.min(nameLabel.left, windowWidth - nameLabelWidth - 8))}px`}
          style:top={`${nameLabel.bottom + 4}px`}
          class="pointer-events-none fixed z-50 whitespace-nowrap rounded-md border border-zinc-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-zinc-900 shadow-lg dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-50"
        >
          <DocumentName title={nameLabel.tab.title} path={nameLabel.tab.path} />
        </div>
      {/if}
    {:else}
      <span class="pointer-events-none self-center font-medium tracking-tight text-zinc-500 dark:text-zinc-400">
        JazzDocs
      </span>
    {/if}
  </div>

  <div class="flex shrink-0 items-center gap-1">
    {#if isMarkdownActive}
      {@render modeSwitch("Split View", splitPaneOpen, onToggleSplitPane)}
    {:else if canEditPdf}
      {@render modeSwitch("Edit Mode", annotationStripOpen, onToggleAnnotationStrip)}
      <!-- Always off here, as Reading Mode hides the titlebar. -->
      {@render modeSwitch("Reading Mode", false, onStartReadingMode, !canUseReadingMode)}
    {/if}
    {@render modeSwitch("Auto-Save", autoSave, onToggleAutoSave)}
    <div class="mx-0.5 h-4 w-px bg-zinc-200 dark:bg-zinc-800" aria-hidden="true"></div>
    {#if isFullscreen}
      <button
        type="button"
        data-testid="exit-fullscreen-btn"
        onclick={onToggleFullscreen}
        class="mr-1 rounded-md bg-zinc-900 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
      >
        Exit Full Screen
      </button>
    {/if}
    <div
      role="group"
      aria-label="Theme"
      class="inline-flex items-center overflow-hidden rounded-md border border-zinc-200 bg-zinc-100/80 p-0.5 text-[11px] font-medium dark:border-zinc-700 dark:bg-zinc-800/80"
    >
      <button
        type="button"
        aria-label="Switch to Dark Mode"
        aria-pressed={theme === "dark"}
        disabled={theme === "dark"}
        onclick={() => {
          if (theme !== "dark") onToggleTheme();
        }}
        class={`rounded px-1.5 py-0.5 transition-colors ${
          theme === "dark"
            ? "cursor-default bg-zinc-700/80 text-zinc-400"
            : "text-zinc-700 hover:bg-zinc-200/80 hover:text-zinc-950"
        }`}
      >
        Dark
      </button>
      <span class="px-0.5 text-[10px] text-zinc-300 dark:text-zinc-600" aria-hidden="true">|</span>
      <button
        type="button"
        aria-label="Switch to Light Mode"
        aria-pressed={theme === "light"}
        disabled={theme === "light"}
        onclick={() => {
          if (theme !== "light") onToggleTheme();
        }}
        class={`rounded px-1.5 py-0.5 transition-colors ${
          theme === "light"
            ? "cursor-default bg-zinc-200/90 text-zinc-400"
            : "text-zinc-200 hover:bg-zinc-700/80 hover:text-white"
        }`}
      >
        Light
      </button>
    </div>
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
