import type { Node as PMNode, Schema } from "@tiptap/pm/model";
import type { Links } from "marked";
import { restoreLineEndings, toEditorLineEndings } from "./lineEndings";
import {
  hasUnclosedCode,
  markdownBlockTypes,
  markdownListItems,
  parseMarkdownBlocks,
  type MarkdownBlock,
} from "./markdownGfm";
import { serializeMarkdown, type SerializeOptions } from "./markdownSerialize";
import { diffSequences, mergeText } from "./textMerge";

const FRONTMATTER_RE = /^\ufeff?---[ \t]*\n(?:([^]*?)\n)?(?:---|\.\.\.)[ \t]*(?:\n|$)/;
const YAML_LINE_RE = /^(?:[^\s#:-][^:]*:(?:\s|$)|#)/m;

/** Blocks that go on until they are closed, so an unclosed one swallows what follows it. */
const CLOSABLE_BLOCK_RE = /^ {0,3}(?:`{3}|~{3}|<)/m;
const HTML_CLOSERS = ["-->", "?>", "]]>", "</pre>", "</script>", "</style>", "</textarea>", ">"];

function childrenOf(node: PMNode): PMNode[] {
  const children: PMNode[] = [];
  node.forEach((child) => children.push(child));
  return children;
}

/** Length of the YAML frontmatter, or of the byte order mark if there is none. */
function frontmatterLength(markdown: string): number {
  const match = FRONTMATTER_RE.exec(markdown);
  const yaml = match?.[1];
  // Two horizontal rules look the same, but have no YAML directly below the first one.
  if (match && (yaml === undefined || (!/^\s*\n/.test(yaml) && YAML_LINE_RE.test(yaml)))) {
    return match[0].length;
  }
  return markdown.startsWith("\ufeff") ? 1 : 0;
}

function comparable(nodes: readonly PMNode[]): string {
  return serializeMarkdown(nodes, { forComparison: true });
}

/** A piece of the Markdown being written, and the blank space after it. */
interface OutputPart {
  text: string;
  gapAfter: string;
  nodes: readonly PMNode[];
  /** Index of the source block this is an unchanged copy of. */
  copyOf: number | null;
}

/**
 * The text of a Markdown Document together with what the inline editor shows for it.
 *
 * The editor's model cannot represent everything an author can write, so saving never
 * regenerates the whole text. Blocks that did not change are copied from the source, and a
 * change inside a block is merged into the author's own wording of that block.
 */
export class MarkdownSource {
  /** What the inline editor shows. */
  readonly doc: PMNode;
  /** Text at the start of the source that the inline editor does not show. */
  readonly frontmatter: string;
  private readonly leadingGap: string;
  private readonly blocks: MarkdownBlock[];
  private readonly links: Links;

  constructor(
    private readonly markdown: string,
    private readonly schema: Schema,
  ) {
    const text = toEditorLineEndings(markdown);
    this.frontmatter = text.slice(0, frontmatterLength(text));
    const parsed = parseMarkdownBlocks(text.slice(this.frontmatter.length), schema);
    this.leadingGap = parsed.leadingGap;
    this.blocks = parsed.blocks;
    this.links = parsed.links;
    const nodes = this.blocks.flatMap((block) => block.nodes);
    this.doc = schema.topNodeType.createAndFill(null, nodes)!;
  }

  /** The source with the changes between this document and `edited` applied to it. */
  toMarkdown(edited: PMNode): string {
    if (edited.eq(this.doc)) return this.markdown;
    const isEmpty = edited.childCount === 1 && edited.child(0).content.size === 0;
    const body =
      isEmpty && edited.child(0).type.name === "paragraph"
        ? ""
        : this.leadingGap + this.joinParts(this.buildParts(edited));
    // Frontmatter that ends the Document has no line break after it yet.
    const separator = body && this.frontmatter.endsWith("-") ? "\n" : "";
    return restoreLineEndings(this.frontmatter + separator + body, this.markdown);
  }

  private buildParts(edited: PMNode): OutputPart[] {
    const editedNodes = childrenOf(edited);
    const sourceNodes = this.blocks.flatMap((block) => block.nodes);

    // Where each source node ended up in the edited document, or -1 if it changed.
    const positions = sourceNodes.map(() => -1);
    let sourceIndex = 0;
    let editedIndex = 0;
    const markUnchanged = (end: number) => {
      while (sourceIndex < end) positions[sourceIndex++] = editedIndex++;
    };
    for (const change of diffSequences(sourceNodes, editedNodes, (a, b) => a.eq(b))) {
      markUnchanged(change.aFrom);
      sourceIndex = change.aTo;
      editedIndex = change.bTo;
    }
    markUnchanged(sourceNodes.length);

    const parts: OutputPart[] = [];
    let changedBlocks: MarkdownBlock[] = [];
    let nextEdited = 0;
    let firstNode = 0;
    this.blocks.forEach((block, index) => {
      const position = positions[firstNode];
      const isUnchanged = block.nodes.every(
        (_, i) => position >= 0 && positions[firstNode + i] === position + i,
      );
      firstNode += block.nodes.length;
      if (!isUnchanged) {
        changedBlocks.push(block);
        return;
      }
      this.pushChanged(parts, changedBlocks, editedNodes.slice(nextEdited, position), false);
      changedBlocks = [];
      nextEdited = position + block.nodes.length;
      parts.push({ ...block, text: block.source, copyOf: index });
    });
    this.pushChanged(parts, changedBlocks, editedNodes.slice(nextEdited), true);
    return parts;
  }

  /** Adds the parts for `nodes`, which took the place of the source blocks `replaced`. */
  private pushChanged(
    parts: OutputPart[],
    replaced: MarkdownBlock[],
    nodes: PMNode[],
    isLast: boolean,
  ): void {
    const previous = parts[parts.length - 1];
    if (nodes.length === 0) {
      if (isLast && previous && replaced.length > 0) {
        previous.gapAfter = replaced[replaced.length - 1].gapAfter;
      }
      return;
    }

    if (replaced.length === 0) {
      let gapAfter = isLast ? "" : "\n\n";
      if (previous) {
        gapAfter = previous.gapAfter;
        previous.gapAfter = "\n\n";
      }
      parts.push({ text: this.writeNew(nodes).markdown, gapAfter, nodes, copyOf: null });
      return;
    }

    const isOneToOne = replaced.reduce((n, block) => n + block.nodes.length, 0) === nodes.length;
    if (isOneToOne) {
      let start = 0;
      for (const block of replaced) {
        const own = nodes.slice(start, start + block.nodes.length);
        start += block.nodes.length;
        const text = this.rewrite(block.source, block.nodes, own);
        parts.push({ text, gapAfter: block.gapAfter, nodes: own, copyOf: null });
      }
      return;
    }

    const last = replaced[replaced.length - 1];
    const source = replaced
      .map((block) => (block === last ? block.source : block.source + block.gapAfter))
      .join("");
    const text = this.rewrite(source, replaced.flatMap((block) => block.nodes), nodes);
    parts.push({ text, gapAfter: last.gapAfter, nodes, copyOf: null });
  }

  /** Applies the change from `before` to `after` to `source`, the author's text for `before`. */
  private rewrite(source: string, before: readonly PMNode[], after: readonly PMNode[]): string {
    return this.rewriteListItems(source, before, after) ?? this.rewriteBlocks(source, before, after);
  }

  /**
   * Rewrites only the items of a list that changed. This keeps typing in long lists fast, and
   * the other items as they are even if an edit cannot be merged. Returns null if that is
   * not possible.
   */
  private rewriteListItems(
    source: string,
    [before, ...moreBefore]: readonly PMNode[],
    [after, ...moreAfter]: readonly PMNode[],
  ): string | null {
    if (moreBefore.length > 0 || moreAfter.length > 0) return null;
    if (!before.sameMarkup(after) || !/List$/.test(before.type.name)) return null;
    const sources = markdownListItems(source);
    if (sources?.length !== before.childCount) return null;

    const oldItems = childrenOf(before);
    const newItems = childrenOf(after);
    const shared = Math.min(oldItems.length, newItems.length);
    let start = 0;
    while (start < shared && oldItems[start].eq(newItems[start])) start += 1;
    let kept = 0;
    // A different number of items changes the numbers of all that follow.
    if (before.type.name !== "orderedList" || oldItems.length === newItems.length) {
      const last = shared - start;
      while (kept < last && oldItems.at(-1 - kept)!.eq(newItems.at(-1 - kept)!)) kept += 1;
    }
    // There has to be an item to merge with, and one that remains.
    while (oldItems.length - kept === start || newItems.length - kept === start) {
      if (start > 0) start -= 1;
      else if (kept > 0) kept -= 1;
      else return null;
    }

    const end = sources.length - kept;
    const changed = sources.slice(start, end).join("");
    const text = changed.replace(/\s*\n\s*$/, "");
    const { blocks } = parseMarkdownBlocks(text, this.schema, this.links);
    const list = blocks.length === 1 && blocks[0].nodes.length === 1 ? blocks[0].nodes[0] : null;
    const oldPart = oldItems.slice(start, oldItems.length - kept);
    if (
      list?.type !== before.type ||
      list.childCount !== oldPart.length ||
      !oldPart.every((item, i) => item.eq(list.child(i)))
    ) {
      return null;
    }
    const attrs = { ...list.attrs, loose: before.attrs.loose };
    const rewritten = this.rewriteBlocks(
      text,
      [before.type.create(attrs, oldPart)],
      [before.type.create(attrs, newItems.slice(start, newItems.length - kept))],
    );
    return (
      sources.slice(0, start).join("") +
      rewritten +
      changed.slice(text.length) +
      sources.slice(end).join("")
    );
  }

  private rewriteBlocks(
    source: string,
    before: readonly PMNode[],
    after: readonly PMNode[],
  ): string {
    const merge = (options: SerializeOptions) =>
      mergeText(serializeMarkdown(before, options), source, serializeMarkdown(after, options));
    const mayBeUnclosed = hasUnclosedCode(source);
    const isAcceptable = (markdown: string, meaning: string) =>
      this.meaningOf(markdown) === meaning && (mayBeUnclosed || !hasUnclosedCode(markdown));

    // Without escapes first: the author's own are part of `source` and usually still right.
    const [withoutEscapes] = merge({ unescaped: true });
    if (isAcceptable(withoutEscapes, comparable(after))) return withoutEscapes;

    // Not everything reads back the same. An address, for example, turns into a link. Then
    // the result only has to read like the best Markdown there is for it.
    const { markdown, options } = this.writeNew(after);
    const meaning = this.meaningOf(markdown);
    for (const merged of merge(options)) {
      if (isAcceptable(merged, meaning)) return merged;
    }
    return markdown;
  }

  /** Writes `nodes` in JazzDocs' own style. */
  private writeNew(nodes: readonly PMNode[]): { markdown: string; options: SerializeOptions } {
    const usual = { markdown: serializeMarkdown(nodes), options: {} };
    const meaning = comparable(nodes);
    if (this.meaningOf(usual.markdown) === meaning) return usual;
    for (const emphasisAsHtml of ["whereNeeded", "always"] as const) {
      const options = { emphasisAsHtml };
      const markdown = serializeMarkdown(nodes, options);
      if (markdown !== usual.markdown && this.meaningOf(markdown) === meaning) {
        return { markdown, options };
      }
    }
    return usual;
  }

  /** What opening `markdown` would show, in a form that can be compared. */
  private meaningOf(markdown: string): string {
    const { blocks } = parseMarkdownBlocks(markdown, this.schema, this.links);
    return comparable(blocks.flatMap((block) => block.nodes));
  }

  private joinParts(parts: OutputPart[]): string {
    return parts.reduce((markdown, part, index) => {
      const next = parts[index + 1];
      const wereNeighbors =
        next && part.copyOf !== null && next.copyOf !== null && next.copyOf === part.copyOf + 1;
      if (!next || wereNeighbors) return markdown + part.text + part.gapAfter;

      if (!this.staySeparate(part.text, part.gapAfter, next.text)) this.separate(part, next);
      return markdown + part.text + part.gapAfter;
    }, "");
  }

  /** Changes two parts that would run into each other as little as possible. */
  private separate(part: OutputPart, next: OutputPart): void {
    part.gapAfter = "\n\n";
    const works = () => this.staySeparate(part.text, part.gapAfter, next.text);
    if (works()) return;
    if (/^[ \t]/.test(next.text)) {
      // Indented, it would become part of a list above it.
      next.text = this.writeNew(next.nodes).markdown;
      next.copyOf = null;
      if (works()) return;
    }
    if (!CLOSABLE_BLOCK_RE.test(part.text)) return;
    const { text } = part;
    const fence = /^ {0,3}(`{3,}|~{3,})/.exec(text)?.[1];
    for (const closer of fence ? [fence] : HTML_CLOSERS) {
      part.text = `${text}\n${closer}`;
      if (works()) return;
    }
    part.text = text;
  }

  private staySeparate(text: string, gap: string, nextText: string): boolean {
    const isRisky = !/\n\s*\n/.test(gap) || /^\s/.test(nextText) || CLOSABLE_BLOCK_RE.test(text);
    if (!isRisky || text === "" || nextText === "") return true;
    const together = markdownBlockTypes(text + gap + nextText);
    const apart = [...markdownBlockTypes(text), ...markdownBlockTypes(nextText)];
    return together.join() === apart.join();
  }
}
