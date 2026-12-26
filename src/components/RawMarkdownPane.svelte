<script lang="ts">
  import { defaultKeymap } from "@codemirror/commands";
  import { markdown } from "@codemirror/lang-markdown";
  import {
    defaultHighlightStyle,
    HighlightStyle,
    syntaxHighlighting,
  } from "@codemirror/language";
  import { languages } from "@codemirror/language-data";
  import { Annotation, Compartment, EditorState } from "@codemirror/state";
  import { EditorView, keymap } from "@codemirror/view";
  import { tags } from "@lezer/highlight";
  import { onDestroy, onMount } from "svelte";
  import type { Theme } from "../lib/ipc";
  import { restoreLineEndings, toEditorLineEndings } from "../lib/lineEndings";

  interface Props {
    content: string;
    theme: Theme;
    onChange: (nextContent: string) => void;
    onUndo: () => void;
    onRedo: () => void;
  }

  let { content, theme, onChange, onUndo, onRedo }: Props = $props();

  let hostEl = $state<HTMLDivElement | null>(null);
  let view: EditorView | null = null;
  // The last text with line endings. Cutting everything must not make the pane forget them.
  let lineEndingReference = "";
  let lastEmitted: string | null = null;
  const themeCompartment = new Compartment();
  const externalSync = Annotation.define<boolean>();

  const darkHighlightStyle = HighlightStyle.define([
    { tag: tags.heading, color: "#f4f4f5", fontWeight: "700" },
    { tag: tags.strong, color: "#fafafa", fontWeight: "700" },
    { tag: tags.emphasis, color: "#e4e4e7", fontStyle: "italic" },
    { tag: tags.strikethrough, color: "#a1a1aa", textDecoration: "line-through" },
    { tag: tags.link, color: "#60a5fa", textDecoration: "underline" },
    { tag: tags.url, color: "#93c5fd" },
    { tag: [tags.keyword, tags.operatorKeyword], color: "#c084fc" },
    { tag: [tags.string, tags.special(tags.string)], color: "#4ade80" },
    { tag: [tags.number, tags.bool, tags.atom], color: "#fbbf24" },
    { tag: [tags.comment, tags.quote], color: "#a1a1aa", fontStyle: "italic" },
    { tag: [tags.typeName, tags.className], color: "#2dd4bf" },
    { tag: [tags.function(tags.variableName), tags.propertyName], color: "#60a5fa" },
    { tag: [tags.monospace, tags.processingInstruction], color: "#e4e4e7" },
    { tag: tags.meta, color: "#71717a" },
  ]);

  function buildThemeExtension(currentTheme: Theme) {
    const isDark = currentTheme === "dark";
    return [
      EditorView.theme(
        {
          "&": {
            height: "100%",
            backgroundColor: isDark ? "#09090b" : "#fafafa",
            color: isDark ? "#f4f4f5" : "#18181b",
            fontSize: "calc(0.875rem * var(--md-zoom, 1))",
          },
          ".cm-scroller": {
            overflow: "auto",
            fontFamily:
              '"Cascadia Code", "Fira Code", Consolas, ui-monospace, monospace',
            lineHeight: "1.65",
            padding: "1.5rem 1.75rem",
          },
          ".cm-content": {
            caretColor: isDark ? "#f4f4f5" : "#18181b",
          },
          "&.cm-focused": {
            outline: "none",
          },
          ".cm-cursor": {
            borderLeftColor: isDark ? "#f4f4f5" : "#18181b",
          },
          ".cm-selectionBackground, ::selection": {
            backgroundColor: isDark
              ? "rgba(96, 165, 250, 0.28)"
              : "rgba(37, 99, 235, 0.18)",
          },
        },
        { dark: isDark },
      ),
      syntaxHighlighting(isDark ? darkHighlightStyle : defaultHighlightStyle, {
        fallback: true,
      }),
    ];
  }

  function applyExternalContent(nextContent: string) {
    if (!view) return;
    const current = view.state.doc.toString();
    if (current === nextContent) return;

    // Minimal diff so CodeMirror maps the existing cursor/selection cleanly through changes
    let start = 0;
    const minLen = Math.min(current.length, nextContent.length);
    while (start < minLen && current.charCodeAt(start) === nextContent.charCodeAt(start)) {
      start += 1;
    }
    let endCurrent = current.length;
    let endNext = nextContent.length;
    while (
      endCurrent > start &&
      endNext > start &&
      current.charCodeAt(endCurrent - 1) === nextContent.charCodeAt(endNext - 1)
    ) {
      endCurrent -= 1;
      endNext -= 1;
    }

    view.dispatch({
      changes: {
        from: start,
        to: endCurrent,
        insert: nextContent.slice(start, endNext),
      },
      annotations: externalSync.of(true),
    });
  }

  onMount(() => {
    if (!hostEl) return;

    const state = EditorState.create({
      doc: toEditorLineEndings(content),
      extensions: [
        markdown({ codeLanguages: languages }),
        EditorView.lineWrapping,
        EditorView.contentAttributes.of({
          "aria-label": "Raw Markdown split pane",
          "aria-multiline": "true",
        }),
        themeCompartment.of(buildThemeExtension(theme)),
        keymap.of([
          {
            key: "Mod-z",
            run: () => {
              onUndo();
              return true;
            },
          },
          {
            key: "Mod-y",
            run: () => {
              onRedo();
              return true;
            },
          },
          {
            key: "Mod-Shift-z",
            run: () => {
              onRedo();
              return true;
            },
          },
          ...defaultKeymap,
        ]),
        EditorView.updateListener.of((update) => {
          if (!update.docChanged) return;
          if (update.transactions.some((tr) => tr.annotation(externalSync))) {
            return;
          }
          const next = restoreLineEndings(update.state.doc.toString(), lineEndingReference);
          if (/[\r\n]/.test(next)) lineEndingReference = next;
          lastEmitted = next;
          onChange(next);
        }),
      ],
    });

    view = new EditorView({
      state,
      parent: hostEl,
    });
  });

  onDestroy(() => {
    view?.destroy();
    view = null;
  });

  $effect(() => {
    if (content !== lastEmitted) {
      lineEndingReference = content;
      lastEmitted = null;
    }
    const nextContent = toEditorLineEndings(content);
    applyExternalContent(nextContent);
  });

  $effect(() => {
    const nextTheme = theme;
    if (!view) return;
    view.dispatch({
      effects: themeCompartment.reconfigure(buildThemeExtension(nextTheme)),
    });
  });
</script>

<div
  bind:this={hostEl}
  data-testid="raw-markdown-pane"
  class="h-full w-full overflow-hidden border-l border-zinc-200 bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-950"
></div>
