import { Extension, mergeAttributes, type Extensions } from "@tiptap/core";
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
            const needle = caseSensitive ? query : query.toLowerCase();
            const decorations: Decoration[] = [];
            let matchIdx = 0;

            state.doc.descendants((node, pos) => {
              if (!node.isText || !node.text) return;
              const haystack = caseSensitive ? node.text : node.text.toLowerCase();
              let offset = 0;
              while (offset <= haystack.length - needle.length) {
                const idx = haystack.indexOf(needle, offset);
                if (idx === -1) break;
                const from = pos + idx;
                const to = from + needle.length;
                decorations.push(
                  Decoration.inline(from, to, {
                    class:
                      matchIdx === activeIndex
                        ? "jazz-search-match-active"
                        : "jazz-search-match",
                  }),
                );
                matchIdx += 1;
                offset = idx + Math.max(1, needle.length);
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

  return [
    StarterKit.configure({
      codeBlock: false,
      undoRedo: false,
      link: false,
      trailingNode: false,
    }),
    Link.configure({
      openOnClick: false,
      autolink: true,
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
  ];
}
