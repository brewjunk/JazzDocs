import type { Mark, Node as PMNode } from "@tiptap/pm/model";

export interface SerializeOptions {
  /**
   * Which emphasis to write as HTML tags. Markdown's own delimiters do not work everywhere,
   * for example around `"quoted"` text that touches a letter.
   */
  emphasisAsHtml?: "whereNeeded" | "always";
  /** Leaves out the backslashes that stop literal text from being read as Markdown. */
  unescaped?: boolean;
  /**
   * Leaves out what does not change the meaning, so that results can be compared: runs of
   * spaces, blank lines between list items, and links that Markdown makes from an address.
   */
  forComparison?: boolean;
}

interface InlineContext extends SerializeOptions {
  inTable?: boolean;
  /** Line breaks cannot be written as `\n` in headings and table cells. */
  singleLine?: boolean;
  startsListItem?: boolean;
}

/** Text, or a node such as an image, with the marks that apply to it. */
interface InlinePiece {
  text: string;
  node: PMNode | null;
  marks: readonly Mark[];
}

const ASCII_PUNCTUATION_RE = /[!-/:-@[-`{-~]/;
const MARKDOWN_DELIMITERS: Record<string, [string, string]> = {
  bold: ["**", "**"],
  italic: ["*", "*"],
  strike: ["~~", "~~"],
  underline: ["<u>", "</u>"],
};
const HTML_DELIMITERS: Record<string, [string, string]> = {
  ...MARKDOWN_DELIMITERS,
  bold: ["<strong>", "</strong>"],
  italic: ["<em>", "</em>"],
  strike: ["<del>", "</del>"],
};

function childrenOf(node: PMNode): PMNode[] {
  const children: PMNode[] = [];
  node.forEach((child) => children.push(child));
  return children;
}

function escapeAll(text: string): string {
  return text.replace(/[\\`*_~[\]<>&!|]/g, "\\$&");
}

function longestRun(text: string, char: string): number {
  return Math.max(0, ...(text.match(new RegExp(`${char}+`, "g")) ?? []).map((r) => r.length));
}

// Inline content

function serializeDestination(url: string): string {
  const escaped = url.replace(/\\(?=[!-/:-@[-`{-~])/g, "\\\\");
  if (url !== "" && !/[\s<>()]/.test(url)) return escaped;
  return `<${escaped.replace(/[<>]/g, "\\$&")}>`;
}

function serializeTitle(title: unknown): string {
  return title ? ` "${String(title).replace(/["\\]/g, "\\$&")}"` : "";
}

function serializeImage(node: PMNode): string {
  const { alt, src, title } = node.attrs;
  return `![${escapeAll(String(alt ?? ""))}](${serializeDestination(String(src ?? ""))}${serializeTitle(title)})`;
}

function serializeCode(text: string, context: InlineContext): string {
  const runs = new Set((text.match(/`+/g) ?? []).map((run) => run.length));
  let length = 1;
  while (runs.has(length)) length += 1;
  const fence = "`".repeat(length);
  const needsPadding = /^`|`$/.test(text) || (/^ .* $/.test(text) && text.trim() !== "");
  const content = needsPadding ? ` ${text} ` : text;
  return `${fence}${context.inTable ? content.replaceAll("|", "\\|") : content}${fence}`;
}

function piecesOf(node: PMNode): InlinePiece[] {
  return childrenOf(node).map((child) => ({
    text: child.isText ? (child.text ?? "") : "",
    node: child.isText ? null : child,
    marks: child.marks,
  }));
}

function hasMark(piece: InlinePiece | undefined, name: string): boolean {
  return piece?.marks.some((mark) => mark.type.name === name) ?? false;
}

/** Emphasis cannot start or end with a space in Markdown, so those spaces move outside it. */
function moveSpacesOutOfEmphasis(pieces: InlinePiece[]): InlinePiece[] {
  let result = pieces;
  for (const name of ["bold", "italic", "strike"]) {
    const trimEdges = (list: InlinePiece[], reversed: boolean) => {
      const next: InlinePiece[] = [];
      for (const piece of list) {
        const atEdge = !hasMark(next[next.length - 1], name);
        if (!hasMark(piece, name) || !atEdge || hasMark(piece, "code")) {
          next.push(piece);
          continue;
        }
        const plain = piece.marks.filter((mark) => mark.type.name !== name);
        if (piece.node) {
          const isBreak = piece.node.type.name === "hardBreak";
          next.push(isBreak ? { ...piece, marks: plain } : piece);
          continue;
        }
        const spaces = (reversed ? /\s*$/ : /^\s*/).exec(piece.text)![0];
        const rest = reversed
          ? piece.text.slice(0, piece.text.length - spaces.length)
          : piece.text.slice(spaces.length);
        if (spaces) next.push({ ...piece, text: spaces, marks: plain });
        if (rest) next.push({ ...piece, text: rest });
      }
      return next;
    };
    result = trimEdges(result, false);
    result = trimEdges(result.reverse(), true).reverse();
  }
  return result;
}

function withoutAutolink(piece: InlinePiece): InlinePiece {
  const isAutolink = (mark: Mark) =>
    mark.type.name === "link" &&
    !mark.attrs.title &&
    ["", "mailto:", "http://"].some((scheme) => mark.attrs.href === scheme + piece.text);
  return { ...piece, marks: piece.marks.filter((mark) => !isAutolink(mark)) };
}

function collapseSpaces(pieces: InlinePiece[]): InlinePiece[] {
  let afterSpace = true;
  return pieces.map((piece) => {
    if (piece.node) {
      afterSpace = piece.node.type.name === "hardBreak";
      return piece;
    }
    let text = piece.text.replace(/[ \t\r\n\f]+/g, " ");
    if (afterSpace && text.startsWith(" ")) text = text.slice(1);
    if (text) afterSpace = text.endsWith(" ");
    return { ...piece, text };
  }).filter((piece) => piece.node || piece.text);
}

/**
 * Escapes the characters in `full[from, to)` that Markdown would otherwise act on, and no
 * others, so that ordinary text such as `snake_case` stays readable.
 */
function escapeText(
  full: string,
  from: number,
  to: number,
  usedDelimiters: string,
  context: InlineContext & { inLink: boolean; atLineStart: boolean },
): string {
  if (context.unescaped) return full.slice(from, to);
  const canPair = (char: string) =>
    usedDelimiters.includes(char) || full.indexOf(char) !== full.lastIndexOf(char);
  const isSpace = (char: string | undefined) => char === undefined || /\s/.test(char);
  const isWord = (char: string | undefined) => char !== undefined && /[\p{L}\p{N}]/u.test(char);

  let out = "";
  for (let i = from; i < to; i += 1) {
    const char = full[i];
    const prev = full[i - 1];
    const next = full[i + 1];
    const rest = full.slice(i, i + 40);
    let escape = false;
    switch (char) {
      case "\\":
        escape = i + 1 === to ? to < full.length : ASCII_PUNCTUATION_RE.test(next);
        break;
      case "`":
        escape = canPair(char);
        break;
      case "*":
      case "~":
        escape = canPair(char) && !(isSpace(prev) && isSpace(next));
        break;
      case "_":
        escape =
          canPair(char) && !(isSpace(prev) && isSpace(next)) && !(isWord(prev) && isWord(next));
        break;
      case "[":
        escape = context.inLink || /^\[[^\]]*\][([]/.test(full.slice(i));
        break;
      case "]":
        escape = context.inLink;
        break;
      case "<":
        escape = /^<[A-Za-z/!?]/.test(rest);
        break;
      case "&":
        escape = /^&(?:#\d+|#x[\da-f]+|[a-z][\da-z]*);/i.test(rest);
        break;
      case "|":
        escape = context.inTable === true;
        break;
    }
    out += escape ? `\\${char}` : char;
  }

  if (!context.atLineStart) return out;
  out = out.replace(/^[^\S\u00a0]+/, "");
  const line = /^[^\n]*/.exec(full.slice(from).replace(/^[^\S\u00a0]+/, ""))![0];
  if (context.startsListItem && from === 0 && /^\[[ xX]\]/.test(line)) return `\\${out}`;
  if (/^\[[^\]]+\]:/.test(line)) return `\\${out}`;
  if (/^(?:#{1,6}(?:\s|$)|>|[-+*](?:\s|$)|[-=_*|:][-=_*|:\s]*$)/.test(line)) {
    return out.startsWith("\\") ? out : `\\${out}`;
  }
  return out.replace(/^(\d{1,9})([.)])(?=\s|$)/, "$1\\$2");
}

/** Writes a link whose text is its own address the way authors do. */
function serializeAutolink(link: Mark, text: string, before: string, after: string): string | null {
  const href = String(link.attrs.href);
  if (link.attrs.title || !/^[^\s<>]+$/.test(text)) return null;
  if (href === `mailto:${text}`) return `<${text}>`;
  if (href !== text || !/^https?:\/\//.test(href)) return null;
  const standsAlone = /(?:^|\s)$/.test(before) && /^(?:\s|$)/.test(after);
  return standsAlone && /[\p{L}\p{N}/]$/u.test(href) ? href : `<${href}>`;
}

/** Whether Markdown's delimiters would work around `full[from, to)`. */
function canUseDelimiters(full: string, from: number, to: number): boolean {
  const isSpace = (char: string) => char === "" || /\s/.test(char);
  const isPunctuation = (char: string) => /[\p{P}\p{S}]/u.test(char);
  const works = (inner: string, outer: string) =>
    !isSpace(inner) && (!isPunctuation(inner) || isSpace(outer) || isPunctuation(outer));
  return (
    works(full.charAt(from), full.charAt(from - 1)) && works(full.charAt(to - 1), full.charAt(to))
  );
}

function serializeInline(node: PMNode, context: InlineContext): string {
  const spacedPieces = moveSpacesOutOfEmphasis(piecesOf(node));
  const pieces = context.forComparison
    ? collapseSpaces(spacedPieces.map(withoutAutolink))
    : spacedPieces;
  // Stand-ins keep the positions of line breaks and other nodes in the plain text.
  const plain = pieces.map((piece) =>
    piece.node ? (piece.node.type.name === "hardBreak" ? "\n" : "\ufffc") : piece.text,
  );
  const full = plain.join("");
  let usedDelimiters = "";
  for (const piece of pieces) {
    for (const mark of piece.marks) {
      usedDelimiters += mark.type.name === "code" ? "`" : (MARKDOWN_DELIMITERS[mark.type.name]?.[0] ?? "");
    }
  }

  const isLink = (mark: Mark) => mark.type.name === "link" || mark.type.name === "inertLink";
  const open: Mark[] = [];
  const openDelimiters: Array<[string, string]> = [];
  let out = "";
  let offset = 0;

  const closeDownTo = (depth: number) => {
    while (open.length > depth) {
      const mark = open.pop()!;
      const [, end] = openDelimiters.pop()!;
      out += isLink(mark)
        ? `](${serializeDestination(String(mark.attrs.href ?? ""))}${serializeTitle(mark.attrs.title)})`
        : end;
    }
  };
  const emit = (text: string) => {
    // `!` directly before a link would turn it into an image.
    if (text.startsWith("[") && /(?:^|[^\\])!$/.test(out)) out = `${out.slice(0, -1)}\\!`;
    out += text;
  };

  pieces.forEach((piece, index) => {
    const marks = piece.marks.filter((mark) => isLink(mark) || mark.type.name in MARKDOWN_DELIMITERS);
    let shared = 0;
    while (shared < open.length && open[shared].isInSet(marks)) shared += 1;
    closeDownTo(shared);

    const lastsFor = (mark: Mark) => {
      let end = index;
      while (end < pieces.length && mark.isInSet(pieces[end].marks)) end += 1;
      return end;
    };
    const toOpen = marks
      .filter((mark) => !mark.isInSet(open))
      .sort((a, b) => lastsFor(b) - lastsFor(a) || Number(isLink(b)) - Number(isLink(a)));

    const pieceEnd = offset + plain[index].length;
    const autolink =
      toOpen.length > 0 && isLink(toOpen[toOpen.length - 1]) && !piece.node && !hasMark(piece, "code")
        ? toOpen[toOpen.length - 1]
        : null;
    const address =
      autolink && lastsFor(autolink) === index + 1
        ? serializeAutolink(autolink, piece.text, full.slice(0, offset), full.slice(pieceEnd))
        : null;
    if (address !== null) toOpen.pop();
    for (const mark of toOpen) {
      const end = offset + plain.slice(index, lastsFor(mark)).join("").length;
      const asHtml =
        context.emphasisAsHtml === "always" ||
        (context.emphasisAsHtml === "whereNeeded" && !canUseDelimiters(full, offset, end));
      const delimiters = isLink(mark)
        ? (["[", ""] as [string, string])
        : (asHtml ? HTML_DELIMITERS : MARKDOWN_DELIMITERS)[mark.type.name];
      emit(delimiters[0]);
      open.push(mark);
      openDelimiters.push(delimiters);
    }

    if (address !== null) {
      emit(address);
    } else if (piece.node) {
      switch (piece.node.type.name) {
        case "hardBreak":
          // Two line breaks in a row would end the paragraph.
          if (context.singleLine || full[offset - 1] === "\n" || full[pieceEnd] === "\n") {
            out += "<br>";
          } else if (pieceEnd < full.length) {
            out += "  \n";
          }
          break;
        case "image":
          out += serializeImage(piece.node);
          break;
        case "opaqueInline":
          out += String(piece.node.attrs.source);
          break;
      }
    } else if (hasMark(piece, "code")) {
      out += serializeCode(piece.text, context);
    } else {
      emit(
        escapeText(full, offset, pieceEnd, usedDelimiters, {
          ...context,
          inLink: open.some(isLink),
          atLineStart: out === "" || out.endsWith("\n"),
        }),
      );
    }
    offset = pieceEnd;
  });
  closeDownTo(0);
  return out.replace(/[ \t]+$/, "");
}

// Blocks

const LIST_TYPES = new Set(["bulletList", "orderedList", "taskList"]);

function isBlank(node: PMNode | undefined): boolean {
  return node?.type.name === "paragraph" && node.childCount === 0;
}

/** Whether `next` can follow `prev` in a list item without a blank line between them. */
function canFollowDirectly(prev: PMNode, next: PMNode): boolean {
  if (prev.type.name !== "paragraph" && prev.type.name !== "codeBlock") return false;
  if (LIST_TYPES.has(next.type.name)) {
    if (next.type.name === "orderedList" && next.attrs.start !== 1) return false;
    return !isBlank(next.firstChild?.firstChild ?? undefined);
  }
  return next.type.name === "codeBlock" || next.type.name === "blockquote";
}

/** An item that starts with something other than text has an empty paragraph in the editor. */
function itemBlocks(item: PMNode): PMNode[] {
  const blocks = childrenOf(item);
  return isBlank(blocks[0]) && blocks.length > 1 ? blocks.slice(1) : blocks;
}

function indentAfterFirstLine(text: string, indent: string): string {
  return text.replace(/\n(?=[^\n])/g, `\n${indent}`);
}

function serializeList(list: PMNode, options: SerializeOptions): string {
  const items = childrenOf(list).map(itemBlocks);
  const loose =
    (list.attrs.loose === true && !options.forComparison) ||
    items.some((blocks) => blocks.some((b, i) => i > 0 && !canFollowDirectly(blocks[i - 1], b)));

  const lines = items.map((blocks, index) => {
    const marker =
      list.type.name === "orderedList"
        ? `${Number(list.attrs.start ?? 1) + index}${list.attrs.marker}`
        : String(list.attrs.marker);
    const checkbox =
      list.type.name === "taskList" ? (list.child(index).attrs.checked ? "[x] " : "[ ] ") : "";
    let content = "";
    blocks.forEach((block, i) => {
      if (i > 0) content += loose || !canFollowDirectly(blocks[i - 1], block) ? "\n\n" : "\n";
      content +=
        block.type.name === "horizontalRule"
          ? "***" // `- ---` would be a rule instead of a list item
          : serializeBlock(block, { ...options, startsListItem: i === 0 });
    });
    const indent = " ".repeat(marker.length + 1);
    return `${marker} ${checkbox}${indentAfterFirstLine(content, indent)}`.trimEnd();
  });
  return lines.join(loose ? "\n\n" : "\n");
}

function serializeTable(table: PMNode, options: SerializeOptions): string {
  const rows = childrenOf(table).map(childrenOf);
  const columnCount = Math.max(...rows.map((cells) => cells.length));
  const serializeCell = (cell: PMNode) =>
    childrenOf(cell)
      .map((block) =>
        block.isTextblock
          ? serializeInline(block, { ...options, inTable: true, singleLine: true })
          : serializeBlock(block, options).replaceAll("|", "\\|").replaceAll("\n", "<br>"),
      )
      .join("<br>")
      .trim();
  const serializeRow = (cells: string[]) =>
    `| ${Array.from({ length: columnCount }, (_, i) => cells[i] ?? "").join(" | ")} |`;
  const delimiters = Array.from({ length: columnCount }, (_, i) => {
    const align = rows[0][i]?.attrs.align;
    return `${align === "left" || align === "center" ? ":" : ""}---${align === "right" || align === "center" ? ":" : ""}`;
  });
  const [header, ...body] = rows.map((cells) => serializeRow(cells.map(serializeCell)));
  return [header, serializeRow(delimiters), ...body].join("\n");
}

function serializeBlock(node: PMNode, context: InlineContext): string {
  const { startsListItem: _, ...options } = context;
  switch (node.type.name) {
    case "heading": {
      const text = serializeInline(node, { ...options, singleLine: true });
      const content = options.unescaped ? text : text.replace(/(^|\s)(#+\s*)$/, "$1\\$2");
      return `${"#".repeat(Number(node.attrs.level ?? 1))} ${content}`.trimEnd();
    }
    case "blockquote":
      return serializeMarkdown(childrenOf(node), options)
        .split("\n")
        .map((line) => (line ? `> ${line}` : ">"))
        .join("\n");
    case "bulletList":
    case "orderedList":
    case "taskList":
      return serializeList(node, options);
    case "codeBlock": {
      const code = node.textContent;
      const fence = "`".repeat(Math.max(3, longestRun(code, "`") + 1));
      return `${fence}${String(node.attrs.language ?? "")}\n${code ? `${code}\n` : ""}${fence}`;
    }
    case "table":
      return serializeTable(node, options);
    case "horizontalRule":
      return "---";
    case "opaqueBlock":
      return String(node.attrs.source);
    default:
      return serializeInline(node, context);
  }
}

/** Writes blocks as Markdown in JazzDocs' own style. */
export function serializeMarkdown(blocks: readonly PMNode[], options: SerializeOptions = {}): string {
  return blocks.map((block) => serializeBlock(block, options)).join("\n\n");
}
