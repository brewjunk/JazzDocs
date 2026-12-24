<script lang="ts">
  import { Editor } from "@tiptap/core";
  import { TextSelection } from "@tiptap/pm/state";
  import { onDestroy, onMount } from "svelte";
  import { fade } from "svelte/transition";
  import type { Theme } from "../lib/ipc";
  import {
    createMarkdownExtensions,
    searchHighlightPluginKey,
  } from "../lib/markdownExtensions";
  import {
    markdownToHtml,
    proseMirrorDocToMarkdown,
    resolveMarkdownImageUrl,
  } from "../lib/markdownGfm";
  import { MarkdownHistory, type EditSource } from "../lib/markdownHistory";
  import {
    findMatches,
    replaceAllMatches,
    replaceMatch,
  } from "../lib/markdownSearch";
  import FindReplaceBar from "./FindReplaceBar.svelte";
  import RawMarkdownPane from "./RawMarkdownPane.svelte";

  export type FindBarMode = "closed" | "find" | "replace";

  const MIN_ZOOM = 50;
  const MAX_ZOOM = 250;
  const ZOOM_PILL_HIDE_MS = 1500;

  interface Props {
    documentId: string;
    documentPath: string | null;
    content: string;
    theme: Theme;
    splitPaneOpen: boolean;
    findBarMode: FindBarMode;
    resolveAssetUrl: (path: string) => string;
    onCloseFindBar: () => void;
  }

  let {
    documentId,
    documentPath,
    content = $bindable(),
    theme,
    splitPaneOpen,
    findBarMode,
    resolveAssetUrl,
    onCloseFindBar,
  }: Props = $props();

  let inlineContainer = $state<HTMLDivElement | null>(null);
  let findBarRef = $state<FindReplaceBar | null>(null);
  let editor: Editor | null = null;
  let lastSyncedMarkdown = "";
  let lastDocumentId = "";
  let lastDocumentPath: string | null = null;
  let isApplyingExternal = false;

  let searchQuery = $state("");
  let replaceText = $state("");
  let caseSensitive = $state(false);
  let activeMatchIndex = $state(0);

  let zoom = $state(100);
  let zoomPillVisible = $state(false);
  let zoomPillTimer: ReturnType<typeof setTimeout> | null = null;

  const histories = new Map<string, MarkdownHistory>();

  const matches = $derived(
    findBarMode === "closed"
      ? []
      : findMatches(content, searchQuery, caseSensitive),
  );

  const clampedMatchIndex = $derived(
    matches.length === 0 ? 0 : activeMatchIndex % matches.length,
  );

  function showZoomPill() {
    zoomPillVisible = true;
    if (zoomPillTimer) clearTimeout(zoomPillTimer);
    zoomPillTimer = setTimeout(() => {
      zoomPillVisible = false;
      zoomPillTimer = null;
    }, ZOOM_PILL_HIDE_MS);
  }

  function adjustZoom(deltaPercent: number) {
    zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(zoom + deltaPercent)));
    showZoomPill();
  }

  export function zoomIn() {
    adjustZoom(10);
  }

  export function zoomOut() {
    adjustZoom(-10);
  }

  export function resetZoom() {
    zoom = 100;
    showZoomPill();
  }

  export function focusFind() {
    findBarRef?.focusFind();
  }

  function getHistory(docId: string, initialContent: string): MarkdownHistory {
    let history = histories.get(docId);
    if (!history) {
      history = new MarkdownHistory(initialContent);
      histories.set(docId, history);
    }
    return history;
  }

  function syncToInlineEditor(md: string, preserveSelection = true) {
    if (!editor) return;
    isApplyingExternal = true;
    try {
      const prevFrom = editor.state.selection.from;
      const prevTo = editor.state.selection.to;
      editor.commands.setContent(markdownToHtml(md), { emitUpdate: false });
      if (preserveSelection) {
        const maxPos = editor.state.doc.content.size;
        const nextFrom = Math.min(prevFrom, maxPos);
        const nextTo = Math.min(prevTo, maxPos);
        const tr = editor.state.tr.setSelection(
          TextSelection.create(editor.state.doc, nextFrom, nextTo),
        );
        editor.view.dispatch(tr);
      }
      lastSyncedMarkdown = md;
    } finally {
      isApplyingExternal = false;
    }
  }

  function applyContentFromSource(nextMd: string, source: EditSource) {
    if (nextMd === lastSyncedMarkdown) return;
    const history = getHistory(documentId, lastSyncedMarkdown);
    history.push(nextMd, source);
    lastSyncedMarkdown = nextMd;
    content = nextMd;
    if (source !== "inline") {
      syncToInlineEditor(nextMd, true);
    }
  }

  export function undo() {
    const history = getHistory(documentId, content);
    const prev = history.undo();
    if (prev === null) return;
    lastSyncedMarkdown = prev;
    content = prev;
    syncToInlineEditor(prev, true);
  }

  export function redo() {
    const history = getHistory(documentId, content);
    const next = history.redo();
    if (next === null) return;
    lastSyncedMarkdown = next;
    content = next;
    syncToInlineEditor(next, true);
  }

  function handleNextMatch() {
    if (matches.length === 0) return;
    activeMatchIndex = (clampedMatchIndex + 1) % matches.length;
  }

  function handlePreviousMatch() {
    if (matches.length === 0) return;
    activeMatchIndex = (clampedMatchIndex - 1 + matches.length) % matches.length;
  }

  function handleReplaceOne() {
    if (matches.length === 0) return;
    const target = matches[clampedMatchIndex];
    const nextMd = replaceMatch(content, target, replaceText);
    applyContentFromSource(nextMd, "replace");
  }

  function handleReplaceAll() {
    if (!searchQuery) return;
    const { text, count } = replaceAllMatches(
      content,
      searchQuery,
      replaceText,
      caseSensitive,
    );
    if (count > 0) {
      applyContentFromSource(text, "replace");
      activeMatchIndex = 0;
    }
  }

  function handleWheel(event: WheelEvent) {
    if (!event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
    if (event.deltaY === 0) return;
    let delta = Math.round(-event.deltaY * 0.1);
    if (delta === 0) {
      delta = event.deltaY < 0 ? 1 : -1;
    }
    adjustZoom(delta);
  }

  onMount(() => {
    if (!inlineContainer) return;
    lastSyncedMarkdown = content;
    lastDocumentId = documentId;
    lastDocumentPath = documentPath;
    getHistory(documentId, content);

    editor = new Editor({
      element: inlineContainer,
      extensions: createMarkdownExtensions({
        resolveImageSrc: (rawSrc) =>
          resolveMarkdownImageUrl(rawSrc, documentPath, resolveAssetUrl),
      }),
      content: markdownToHtml(content),
      editorProps: {
        attributes: {
          role: "textbox",
          "aria-label": "Markdown Document editor",
          "aria-multiline": "true",
          class: "jazz-prose focus:outline-none",
        },
      },
      onUpdate({ editor: activeEditor }) {
        if (isApplyingExternal) return;
        const nextMd = proseMirrorDocToMarkdown(activeEditor.state.doc);
        if (nextMd !== lastSyncedMarkdown) {
          applyContentFromSource(nextMd, "inline");
        }
      },
    });
  });

  onDestroy(() => {
    if (zoomPillTimer) clearTimeout(zoomPillTimer);
    editor?.destroy();
    editor = null;
  });

  $effect(() => {
    const nextId = documentId;
    const nextPath = documentPath;
    const nextContent = content;

    if (!editor) return;

    const switchedDoc = nextId !== lastDocumentId || nextPath !== lastDocumentPath;
    if (switchedDoc) {
      lastDocumentId = nextId;
      lastDocumentPath = nextPath;
      getHistory(nextId, nextContent);
      syncToInlineEditor(nextContent, false);
      return;
    }

    if (nextContent !== lastSyncedMarkdown) {
      // External content replacement (e.g. disk reload)
      getHistory(nextId, nextContent).reset(nextContent);
      syncToInlineEditor(nextContent, false);
    }
  });

  $effect(() => {
    const query = findBarMode === "closed" ? "" : searchQuery;
    const cs = caseSensitive;
    const idx = clampedMatchIndex;
    if (!editor) return;
    const prev = searchHighlightPluginKey.getState(editor.state);
    if (
      prev &&
      prev.query === query &&
      prev.caseSensitive === cs &&
      prev.activeIndex === idx
    ) {
      return;
    }
    const tr = editor.state.tr.setMeta(searchHighlightPluginKey, {
      query,
      caseSensitive: cs,
      activeIndex: idx,
    });
    editor.view.dispatch(tr);
  });
</script>

<div
  data-testid="markdown-editor-viewport"
  style={`--md-zoom: ${zoom / 100}`}
  onwheel={handleWheel}
  class="relative flex flex-1 overflow-hidden"
>
  {#if findBarMode !== "closed"}
    <FindReplaceBar
      bind:this={findBarRef}
      mode={findBarMode}
      query={searchQuery}
      replacement={replaceText}
      {caseSensitive}
      matchCount={matches.length}
      activeMatchIndex={clampedMatchIndex}
      onQueryChange={(v) => {
        searchQuery = v;
        activeMatchIndex = 0;
      }}
      onReplacementChange={(v) => {
        replaceText = v;
      }}
      onToggleCaseSensitive={() => {
        caseSensitive = !caseSensitive;
        activeMatchIndex = 0;
      }}
      onPrevious={handlePreviousMatch}
      onNext={handleNextMatch}
      onReplaceOne={handleReplaceOne}
      onReplaceAll={handleReplaceAll}
      onClose={onCloseFindBar}
    />
  {/if}

  {#if zoomPillVisible}
    <div
      transition:fade={{ duration: 180 }}
      data-testid="zoom-pill"
      aria-live="polite"
      class="pointer-events-none absolute bottom-4 right-4 z-20 rounded-full border border-zinc-200 bg-white/90 px-3 py-1 text-xs font-medium tabular-nums text-zinc-700 shadow-sm backdrop-blur-xs dark:border-zinc-700 dark:bg-zinc-900/90 dark:text-zinc-200"
    >
      {zoom}%
    </div>
  {/if}

  <div class="flex-1 overflow-auto">
    <div class="mx-auto flex min-h-full w-full max-w-3xl flex-col px-8 py-6">
      <div bind:this={inlineContainer} class="flex-1"></div>
    </div>
  </div>

  {#if splitPaneOpen}
    <div class="flex w-1/2 min-w-[280px] shrink-0 flex-col overflow-hidden">
      <RawMarkdownPane
        {content}
        {theme}
        onChange={(nextMd) => applyContentFromSource(nextMd, "raw")}
        onUndo={undo}
        onRedo={redo}
      />
    </div>
  {/if}
</div>
