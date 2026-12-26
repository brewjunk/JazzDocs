import { Extension, mergeAttributes, type Extensions } from "@tiptap/core";
import Code from "@tiptap/extension-code";
import CodeBlockLowlight from "@tiptap/extension-code-block-lowlight";
import Image from "@tiptap/extension-image";
import Link from "@tiptap/extension-link";
import { Table } from "@tiptap/extension-table";
import TableCell from "@tiptap/extension-table-cell";
import TableHeader from "@tiptap/extension-table-header";
import TableRow from "@tiptap/extension-table-row";
import TaskItem from "@tiptap/extension-task-item";
import TaskList from "@tiptap/extension-task-list";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import StarterKit from "@tiptap/starter-kit";
import { common, createLowlight } from "lowlight";
import { createOpaqueContentExtensions } from "./markdownOpaque";
import { findMatches } from "./markdownSearch";
import { isSafeMarkdownLinkUrl } from "./markdownSanitize";

const lowlight = createLowlight(common);

export interface SearchHighlightState {
  query: string;
  caseSensitive: boolean;
  activeIndex: number;
}

export const searchHighlightPluginKey = new PluginKey<SearchHighlightState>(
  "jazzSearchHighlight",
);

const SearchHighlight = Extension.create({
  name: "searchHighlight",

  addProseMirrorPlugins() {
    return [
      new Plugin<SearchHighlightState>({
        key: searchHighlightPluginKey,
        state: {
          init: () => ({ query: "", caseSensitive: false, activeIndex: 0 }),
          apply(tr, prev) {
            const meta = tr.getMeta(searchHighlightPluginKey) as
              | SearchHighlightState
              | undefined;
            return meta ?? prev;
          },
        },
        props: {
          decorations(state) {
            const pluginState = searchHighlightPluginKey.getState(state);
            if (!pluginState || !pluginState.query) {
              return DecorationSet.empty;
            }

            const { query, caseSensitive, activeIndex } = pluginState;
            const decorations: Decoration[] = [];
            let matchIdx = 0;

            state.doc.descendants((node, pos) => {
              if (!node.isText || !node.text) return;
              for (const match of findMatches(node.text, query, caseSensitive)) {
                decorations.push(
                  Decoration.inline(pos + match.from, pos + match.to, {
                    class:
                      matchIdx === activeIndex
                        ? "jazz-search-match-active"
                        : "jazz-search-match",
                  }),
                );
                matchIdx += 1;
              }
            });

            return DecorationSet.create(state.doc, decorations);
          },
        },
      }),
    ];
  },
});

export interface MarkdownExtensionsOptions {
  resolveImageSrc: (rawSrc: string) => string;
  onUndo?: () => void;
  onRedo?: () => void;
}

export function createMarkdownExtensions(
  options: MarkdownExtensionsOptions,
): Extensions {
  const JazzImage = Image.extend({
    renderHTML({ HTMLAttributes }) {
      const rawSrc = String(HTMLAttributes.src ?? "");
      const resolvedSrc = options.resolveImageSrc(rawSrc);
      return [
        "img",
        mergeAttributes(this.options.HTMLAttributes, HTMLAttributes, {
          src: resolvedSrc,
          "data-raw-src": rawSrc,
        }),
      ];
    },
    parseHTML() {
      return [
        {
          tag: "img[src]",
          getAttrs: (el) => {
            if (!(el instanceof HTMLElement)) return false;
            return {
              src: el.getAttribute("data-raw-src") ?? el.getAttribute("src"),
              alt: el.getAttribute("alt"),
              title: el.getAttribute("title"),
            };
          },
        },
      ];
    },
  });

  const UnifiedHistoryShortcuts = Extension.create({
    name: "jazzUnifiedHistoryShortcuts",
    addKeyboardShortcuts() {
      return {
        "Mod-z": () => {
          if (!options.onUndo) return false;
          options.onUndo();
          return true;
        },
        "Mod-y": () => {
          if (!options.onRedo) return false;
          options.onRedo();
          return true;
        },
        "Mod-Shift-z": () => {
          if (!options.onRedo) return false;
          options.onRedo();
          return true;
        },
      };
    },
  });

  return [
    StarterKit.configure({
      code: false,
      codeBlock: false,
      undoRedo: false,
      link: false,
      trailingNode: false,
    }),
    UnifiedHistoryShortcuts,
    // Markdown allows code inside links and bold text, so code must not remove them.
    Code.extend({ excludes: "" }),
    Link.configure({
      openOnClick: false,
      autolink: true,
      protocols: ["http", "https", "mailto"],
      isAllowedUri: (url) => isSafeMarkdownLinkUrl(url),
    }),
    TaskList,
    TaskItem.configure({
      nested: true,
    }),
    Table.configure({
      resizable: false,
    }),
    TableRow,
    TableHeader,
    TableCell,
    CodeBlockLowlight.configure({
      lowlight,
    }),
    JazzImage.configure({
      inline: true,
      allowBase64: true,
    }),
    SearchHighlight,
    ...createOpaqueContentExtensions({ resolveImageSrc: options.resolveImageSrc }),
  ];
}
