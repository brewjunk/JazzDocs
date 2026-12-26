<script module lang="ts">
  export type FindBarMode = "closed" | "find" | "replace";
  export const MARKDOWN_MIN_ZOOM = 50;
  export const MARKDOWN_MAX_ZOOM = 250;
</script>

<script lang="ts">
  import { Editor } from "@tiptap/core";
  import { TextSelection } from "@tiptap/pm/state";
  import { onDestroy, onMount } from "svelte";
  import type { Theme } from "../lib/ipc";
  import { drawerSlide } from "../lib/motion";
  import {
    createMarkdownExtensions,
    searchHighlightPluginKey,
  } from "../lib/markdownExtensions";
  import { resolveMarkdownImageUrl } from "../lib/markdownGfm";
  import { MarkdownHistory, type EditSource } from "../lib/markdownHistory";
  import {
    findMatches,
    replaceAllMatches,
    replaceMatch,
  } from "../lib/markdownSearch";
  import { MarkdownSource } from "../lib/markdownSource";
  import FindReplaceBar from "./FindReplaceBar.svelte";
  import RawMarkdownPane from "./RawMarkdownPane.svelte";

  interface Props {
    documentId: string;
    documentPath: string | null;
    content: string;
    theme: Theme;
    splitPaneOpen: boolean;
    findBarMode: FindBarMode;
    resolveAssetUrl: (path: string) => string;
    onCloseFindBar: () => void;
    onZoomChange?: (zoom: number) => void;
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
    onZoomChange,
  }: Props = $props();

  let inlineContainer = $state<HTMLDivElement | null>(null);
  let findBarRef = $state<FindReplaceBar | null>(null);
  let editor: Editor | null = null;
  let source = $state.raw<MarkdownSource | null>(null);
  let lastSyncedMarkdown = "";
  let lastDocumentId = "";
  let lastDocumentPath: string | null = null;
  let isApplyingExternal = false;

  let searchQuery = $state("");
  let replaceText = $state("");
  let caseSensitive = $state(false);
  let activeMatchIndex = $state(0);

  let zoom = $state(100);

  const histories = new Map<string, MarkdownHistory>();

  const matches = $derived(
    findBarMode === "closed"
      ? []
      : findMatches(content, searchQuery, caseSensitive),
  );

  const clampedMatchIndex = $derived(
    matches.length === 0 ? 0 : activeMatchIndex % matches.length,
  );

  function adjustZoom(deltaPercent: number) {
    setZoom(zoom + deltaPercent);
  }

  export function zoomIn() {
    adjustZoom(10);
  }

  export function zoomOut() {
    adjustZoom(-10);
  }

  export function resetZoom() {
    zoom = 100;
  }

  export function setZoom(percent: number) {
    zoom = Math.min(MARKDOWN_MAX_ZOOM, Math.max(MARKDOWN_MIN_ZOOM, Math.round(percent)));
  }

  $effect(() => {
    onZoomChange?.(zoom);
  });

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
      source = new MarkdownSource(md, editor.schema);
      editor.commands.setContent(source.doc, { emitUpdate: false });
      if (preserveSelection) {
        const maxPos = editor.state.doc.content.size;
        const nextFrom = Math.max(0, Math.min(prevFrom, maxPos));
        const nextTo = Math.max(0, Math.min(prevTo, maxPos));
        const selection =
          nextFrom === nextTo
            ? TextSelection.near(editor.state.doc.resolve(nextFrom))
            : TextSelection.between(
                editor.state.doc.resolve(nextFrom),
                editor.state.doc.resolve(nextTo),
              );
        const tr = editor.state.tr.setSelection(selection);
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
        onUndo: undo,
        onRedo: redo,
      }),
      editorProps: {
        attributes: {
          role: "textbox",
          "aria-label": "Markdown Document editor",
          "aria-multiline": "true",
          class: "jazz-prose focus:outline-none",
        },
      },
      onUpdate({ editor: activeEditor }) {
        if (isApplyingExternal || !source) return;
        const nextMd = source.toMarkdown(activeEditor.state.doc);
        if (nextMd !== lastSyncedMarkdown) {
          applyContentFromSource(nextMd, "inline");
        }
      },
    });
    syncToInlineEditor(content, false);
  });

  onDestroy(() => {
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
    // Matches in frontmatter count, but the inline editor has nothing to highlight for them.
    const idx =
      clampedMatchIndex - findMatches(source?.frontmatter ?? "", query, cs).length;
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

  <div
    class="flex-1 cursor-text overflow-auto"
    onclick={(event) => {
      if (!editor) return;
      const target = event.target as HTMLElement | null;
      if (target && inlineContainer?.contains(target) && target !== inlineContainer) {
        return;
      }
      editor.commands.focus("end");
    }}
    role="presentation"
  >
    <div
      data-testid="markdown-editor-canvas"
      style="max-width: calc(54rem * var(--md-zoom, 1));"
      class="mx-auto flex min-h-full w-full flex-col px-6 py-6"
    >
      <div bind:this={inlineContainer} class="flex flex-1 flex-col"></div>
    </div>
  </div>

  {#if splitPaneOpen}
    <div
      transition:drawerSlide={{ side: "right" }}
      class="flex w-1/2 min-w-[280px] shrink-0 flex-col overflow-hidden"
    >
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
