import type { Node as PMNode, Schema } from "@tiptap/pm/model";
import type { Links } from "marked";
import { restoreLineEndings, toEditorLineEndings } from "./lineEndings";
import { markdownBlockTypes, parseMarkdownBlocks, type MarkdownBlock } from "./markdownGfm";
import { serializeMarkdown } from "./markdownSerialize";
import { diffSequences, mergeText } from "./textMerge";

const FRONTMATTER_RE = /^\ufeff?---[ \t]*\n(?:([^]*?)\n)?(?:---|\.\.\.)[ \t]*(?:\n|$)/;
const YAML_LINE_RE = /^(?:[^\s#:-][^:]*:(?:\s|$)|#)/m;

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
    return restoreLineEndings(this.frontmatter + body, this.markdown);
  }

  private buildParts(edited: PMNode): OutputPart[] {
    const editedNodes: PMNode[] = [];
    edited.forEach((node) => editedNodes.push(node));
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
      parts.push({ text: this.writeNew(nodes), gapAfter, nodes, copyOf: null });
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
    const merge = (unescaped: boolean) =>
      mergeText(
        serializeMarkdown(before, { unescaped }),
        source,
        serializeMarkdown(after, { unescaped }),
      );
    // Without escapes first: the author's own are part of `source` and usually still right.
    const [withoutEscapes] = merge(true);
    if (this.readsAs(withoutEscapes, after)) return withoutEscapes;
    for (const merged of merge(false)) {
      if (this.readsAs(merged, after)) return merged;
    }
    return this.writeNew(after);
  }

  private writeNew(nodes: readonly PMNode[]): string {
    const markdown = serializeMarkdown(nodes);
    if (this.readsAs(markdown, nodes)) return markdown;
    const alternative = serializeMarkdown(nodes, { emphasisAsHtml: true });
    return this.readsAs(alternative, nodes) ? alternative : markdown;
  }

  /** Whether opening `markdown` would show the same content as `nodes`. */
  private readsAs(markdown: string, nodes: readonly PMNode[]): boolean {
    const { blocks } = parseMarkdownBlocks(markdown, this.schema, this.links);
    const shown = blocks.flatMap((block) => block.nodes);
    const comparable = (content: readonly PMNode[]) =>
      serializeMarkdown(content, { collapseSpaces: true });
    return comparable(shown) === comparable(nodes);
  }

  private joinParts(parts: OutputPart[]): string {
    return parts.reduce((markdown, part, index) => {
      const next = parts[index + 1];
      const wereNeighbors =
        next && part.copyOf !== null && next.copyOf !== null && next.copyOf === part.copyOf + 1;
      if (!next || wereNeighbors) return markdown + part.text + part.gapAfter;

      if (!this.staySeparate(part.text, part.gapAfter, next.text)) {
        part.gapAfter = "\n\n";
        if (/^(?: {4}|\t)/.test(next.text) && !this.staySeparate(part.text, "\n\n", next.text)) {
          // Indented code would become part of a list above it.
          next.text = this.writeNew(next.nodes);
          next.copyOf = null;
        }
      }
      return markdown + part.text + part.gapAfter;
    }, "");
  }

  private staySeparate(text: string, gap: string, nextText: string): boolean {
    const isRisky = !/\n\s*\n/.test(gap) || /^\s/.test(nextText);
    if (!isRisky || text === "" || nextText === "") return true;
    const together = markdownBlockTypes(text + gap + nextText);
    const apart = [...markdownBlockTypes(text), ...markdownBlockTypes(nextText)];
    return together.join() === apart.join();
  }
}
