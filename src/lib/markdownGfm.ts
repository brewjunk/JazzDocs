import { DOMParser as PMDOMParser, type Node as PMNode, type Schema } from "@tiptap/pm/model";
import { Lexer, Marked, type Links, type Token, type Tokens } from "marked";
import {
  isNetworkImagePath,
  isSafeMarkdownImageUrl,
  isSafeMarkdownLinkUrl,
  sanitizeMarkdownHtml,
} from "./markdownSanitize";

/** One top-level piece of a Markdown Document and what the inline editor shows for it. */
export interface MarkdownBlock {
  source: string;
  /** Blank space between this block and the next one. */
  gapAfter: string;
  nodes: PMNode[];
}

export interface ParsedMarkdown {
  leadingGap: string;
  blocks: MarkdownBlock[];
  /** Link reference definitions, needed to read a single block on its own. */
  links: Links;
}

/** Inline tags the editor can show as formatting without losing anything. */
const FORMATTING_TAG_RE = /^<(\/?)(strong|b|em|i|s|del|u|code)>$/i;
const LINK_OPEN_TAG_RE = /^<a\s+href="([^"<>]*)"(?:\s+title="[^"<>]*")?\s*>$/i;
const LINK_CLOSE_TAG_RE = /^<\/a>$/i;
const LINE_BREAK_TAG_RE = /^<br\s*\/?>$/i;

function formattingTagName(tag: string): { name: string; closing: boolean } | null {
  const formatting = FORMATTING_TAG_RE.exec(tag);
  if (formatting) {
    return { name: formatting[2].toLowerCase(), closing: formatting[1] === "/" };
  }
  const link = LINK_OPEN_TAG_RE.exec(tag);
  if (link) {
    return isSafeMarkdownLinkUrl(link[1]) ? { name: "a", closing: false } : null;
  }
  return LINK_CLOSE_TAG_RE.test(tag) ? { name: "a", closing: true } : null;
}

interface TokenRoles {
  /** HTML tags the editor can show as formatting. All other HTML stays opaque. */
  formattingTags: Set<Token>;
  /** Checkboxes in numbered lists, which the editor has no task items for. */
  numberedCheckboxes: Set<Token>;
}

function findTokenRoles(
  tokens: Token[],
  inNumberedItem = false,
  roles: TokenRoles = { formattingTags: new Set(), numberedCheckboxes: new Set() },
): TokenRoles {
  const open: Array<{ name: string; token: Token }> = [];
  for (const token of tokens) {
    if (token.type === "html" && !token.block) {
      const tag = formattingTagName(token.raw);
      if (LINE_BREAK_TAG_RE.test(token.raw)) {
        roles.formattingTags.add(token);
      } else if (tag && !tag.closing) {
        open.push({ name: tag.name, token });
      } else if (tag && open[open.length - 1]?.name === tag.name) {
        roles.formattingTags.add(open.pop()!.token);
        roles.formattingTags.add(token);
      }
    } else if (token.type === "checkbox" && inNumberedItem) {
      roles.numberedCheckboxes.add(token);
    } else if (token.type === "list") {
      const { ordered, items } = token as Tokens.List;
      for (const item of items) {
        if (!ordered) markEmptyTask(item);
        findTokenRoles(item.tokens, ordered, roles);
      }
    } else if (token.type === "table") {
      const { header, rows } = token as Tokens.Table;
      for (const cell of [header, ...rows].flat()) findTokenRoles(cell.tokens, false, roles);
    } else if ("tokens" in token && token.tokens) {
      findTokenRoles(token.tokens, inNumberedItem, roles);
    }
  }
  return roles;
}

/** Marked reads `- [ ]` as a task only if text follows, but a new task starts out empty. */
function markEmptyTask(item: Tokens.ListItem): void {
  const first = item.tokens[0];
  const checkbox = first?.type === "text" ? /^\[([ xX])\]$/.exec(first.raw.trim()) : null;
  if (!checkbox) return;
  const token = { type: "checkbox", raw: checkbox[0], checked: checkbox[1] !== " " };
  Object.assign(first, { tokens: [token] });
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/**
 * Renders tokens to HTML for the inline editor. Content the editor has no formatting for
 * is left out of the HTML and `carry` is given its source instead, so nothing from the
 * Document reaches the page without passing the sanitizer.
 */
function createRenderer(
  roles: TokenRoles,
  carry: (attributes: Record<string, string>) => string,
): Marked {
  const opaqueBlock = (raw: string) =>
    `<div data-type="opaqueBlock" ${carry({ "data-source": raw.replace(/\s*\n\s*$/, "") })}></div>`;
  const opaqueInline = (raw: string) =>
    `<span data-type="opaqueInline" ${carry({ "data-source": raw })}></span>`;

  return new Marked({
    gfm: true,
    breaks: false,
    renderer: {
      html(token) {
        if (token.block) return opaqueBlock(token.raw);
        return roles.formattingTags.has(token) ? token.text : opaqueInline(token.raw);
      },
      def: (token) => opaqueBlock(token.raw),
      image: (token) => (isSafeMarkdownImageUrl(token.href) ? false : opaqueInline(token.raw)),
      link(token) {
        if (isSafeMarkdownLinkUrl(token.href)) return false;
        const target = { "data-href": token.href, "data-title": token.title ?? "" };
        return `<span data-type="inertLink" ${carry(target)}>${this.parser.parseInline(token.tokens)}</span>`;
      },
      code({ text, lang }) {
        const language = /^\S*/.exec(lang ?? "")![0];
        const className = language ? ` class="language-${escapeHtml(language)}"` : "";
        // A final line break ends the last line. Shown, it would look like an empty line.
        return `<pre><code${className}>${escapeHtml(text.replace(/\n$/, ""))}</code></pre>\n`;
      },
      checkbox(token) {
        return roles.numberedCheckboxes.has(token) ? opaqueInline(token.raw) : false;
      },
      list(token) {
        const tag = token.ordered ? "ol" : "ul";
        const marker = /^\s*(?:\d+([.)])|([-+*]))/.exec(token.raw);
        const style = carry({
          "data-marker": marker?.[1] ?? marker?.[2] ?? "",
          "data-loose": String(token.loose),
        });
        const start = token.ordered && token.start !== 1 ? ` start="${token.start}"` : "";
        const items = token.items.map((item) => this.listitem(item)).join("");
        return `<${tag}${start} ${style}>\n${items}</${tag}>\n`;
      },
    },
  });
}

const BLOCK_ELEMENTS = new Set(
  "BLOCKQUOTE DIV H1 H2 H3 H4 H5 H6 HR OL PRE TABLE UL".split(" "),
);

/** The editor's list items start with a paragraph. Without one, it would split the list. */
function startListItemsWithParagraph(body: HTMLElement): void {
  for (const item of body.querySelectorAll("li")) {
    const content = item.dataset.type === "taskItem" ? item.querySelector("div") : item;
    const first = Array.from(content?.childNodes ?? []).find(
      (child) => child.nodeType !== Node.TEXT_NODE || child.textContent?.trim(),
    );
    if (first instanceof Element && BLOCK_ELEMENTS.has(first.tagName)) {
      first.before(item.ownerDocument.createElement("p"));
    }
  }
}

function convertListsForTiptap(html: string): string {
  // Marked renders GFM task lists as:
  // <ul>\n<li><input disabled="" type="checkbox"> text</li>\n</ul>
  // TipTap TaskList/TaskItem expects:
  // <ul data-type="taskList"><li data-type="taskItem" data-checked="true|false"><label><input type="checkbox" ...></label><div>...</div></li></ul>
  if (typeof DOMParser === "undefined") {
    return html;
  }

  const parser = new DOMParser();
  const doc = parser.parseFromString(`<body>${html}</body>`, "text/html");

  const lists = Array.from(doc.body.querySelectorAll("ul"));
  for (const ul of lists) {
    const directItems = Array.from(ul.children).filter(
      (el): el is HTMLLIElement => el.tagName === "LI",
    );
    if (directItems.length === 0) continue;

    const itemMeta = directItems.map((li) => {
      const firstEl = li.firstElementChild;
      if (
        firstEl &&
        firstEl.tagName === "INPUT" &&
        (firstEl as HTMLInputElement).type === "checkbox"
      ) {
        return { li, checkbox: firstEl as HTMLInputElement };
      }
      if (firstEl && firstEl.tagName === "P") {
        const pFirst = firstEl.firstElementChild;
        if (
          pFirst &&
          pFirst.tagName === "INPUT" &&
          (pFirst as HTMLInputElement).type === "checkbox"
        ) {
          return { li, checkbox: pFirst as HTMLInputElement };
        }
      }
      return { li, checkbox: null };
    });

    if (!itemMeta.some((m) => m.checkbox !== null)) continue;

    const convertToTaskItem = (li: HTMLLIElement, checkbox: HTMLInputElement) => {
      const checked = checkbox.hasAttribute("checked");
      checkbox.remove();

      const firstChild = li.firstChild;
      if (firstChild && firstChild.nodeType === Node.TEXT_NODE && firstChild.textContent) {
        firstChild.textContent = firstChild.textContent.replace(/^\s+/, "");
      } else if (li.firstElementChild?.tagName === "P") {
        const pFirstNode = li.firstElementChild.firstChild;
        if (pFirstNode && pFirstNode.nodeType === Node.TEXT_NODE && pFirstNode.textContent) {
          pFirstNode.textContent = pFirstNode.textContent.replace(/^\s+/, "");
        }
      }

      li.setAttribute("data-type", "taskItem");
      li.setAttribute("data-checked", checked ? "true" : "false");

      const contentDiv = doc.createElement("div");
      while (li.firstChild) {
        contentDiv.appendChild(li.firstChild);
      }
      if (
        contentDiv.childNodes.length === 0 ||
        (contentDiv.firstChild && contentDiv.firstChild.nodeType === Node.TEXT_NODE)
      ) {
        const p = doc.createElement("p");
        while (contentDiv.firstChild) {
          p.appendChild(contentDiv.firstChild);
        }
        contentDiv.appendChild(p);
      }

      const label = doc.createElement("label");
      const input = doc.createElement("input");
      input.type = "checkbox";
      if (checked) {
        input.setAttribute("checked", "checked");
      }
      label.appendChild(input);

      li.appendChild(label);
      li.appendChild(contentDiv);
    };

    if (itemMeta.every((m) => m.checkbox !== null)) {
      ul.setAttribute("data-type", "taskList");
      for (const { li, checkbox } of itemMeta) {
        convertToTaskItem(li, checkbox!);
      }
      continue;
    }

    // Split mixed <ul> into consecutive regular <ul> and <ul data-type="taskList"> runs
    const parent = ul.parentNode;
    if (!parent) continue;
    let currentRun: HTMLUListElement | null = null;
    let currentIsTask: boolean | null = null;

    for (const { li, checkbox } of itemMeta) {
      const isTask = checkbox !== null;
      if (isTask) {
        convertToTaskItem(li, checkbox!);
      }
      if (!currentRun || currentIsTask !== isTask) {
        currentRun = ul.cloneNode(false) as HTMLUListElement;
        if (isTask) {
          currentRun.setAttribute("data-type", "taskList");
        }
        parent.insertBefore(currentRun, ul);
        currentIsTask = isTask;
      }
      currentRun.appendChild(li);
    }
    ul.remove();
  }

  startListItemsWithParagraph(doc.body);
  return doc.body.innerHTML;
}

/**
 * Splits Markdown into its top-level blocks. Together, the leading gap and every block's
 * source and following gap are exactly the given text.
 */
export function parseMarkdownBlocks(
  markdown: string,
  schema: Schema,
  links: Links = {},
): ParsedMarkdown {
  const carried: Array<Record<string, string>> = [];
  const carry = (attributes: Record<string, string>) =>
    `data-carried="${carried.push(attributes) - 1}"`;

  const lexer = new Lexer({ gfm: true, breaks: false });
  Object.assign(lexer.tokens.links, links);
  const tokens = lexer.lex(markdown);
  const renderer = createRenderer(findTokenRoles(tokens), carry);

  // Marked's tokens cover the text without gaps. If that ever fails, one block holding
  // everything is still safe, just coarser.
  const isComplete = tokens.map((t) => t.raw).join("") === markdown;
  const pieces: Array<{ raw: string; tokens: Token[] }> = [];
  for (const token of isComplete ? tokens : []) {
    if (token.type === "space" && pieces.length > 0) {
      pieces[pieces.length - 1].raw += token.raw;
    } else {
      pieces.push({ raw: token.raw, tokens: [token] });
    }
  }
  if (!isComplete) pieces.push({ raw: markdown, tokens });
  const leadingGap = pieces[0]?.tokens[0]?.type === "space" ? pieces.shift()!.raw : "";

  const html = pieces
    .map((piece) => `<div data-type="block">${renderer.parser(piece.tokens)}</div>`)
    .join("");
  const page = new DOMParser().parseFromString(
    sanitizeMarkdownHtml(convertListsForTiptap(html)),
    "text/html",
  );
  for (const element of page.querySelectorAll("[data-carried]")) {
    const attributes = carried[Number(element.getAttribute("data-carried"))] ?? {};
    element.removeAttribute("data-carried");
    for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
  }

  const parser = PMDOMParser.fromSchema(schema);
  const containers = Array.from(page.body.children);
  const blocks = pieces.map(({ raw }, i) => {
    const source = raw.replace(/\s*\n\s*$/, "");
    const nodes: PMNode[] = [];
    parser.parse(containers[i]).forEach((node) => nodes.push(node));
    return { source, gapAfter: raw.slice(source.length), nodes };
  });
  return { leadingGap, blocks, links: lexer.tokens.links };
}

/** Which kinds of block the Markdown is made of, without reading their contents. */
export function markdownBlockTypes(markdown: string): string[] {
  return new Lexer({ gfm: true })
    .blockTokens(markdown, [])
    .map((token) => token.type)
    .filter((type) => type !== "space");
}

/** The source of every item, if the Markdown is a single list. */
export function markdownListItems(markdown: string): string[] | null {
  const tokens = new Lexer({ gfm: true }).blockTokens(markdown, []);
  if (tokens.length !== 1 || tokens[0].type !== "list") return null;
  const items = (tokens[0] as Tokens.List).items.map((item) => item.raw);
  return items.join("") === markdown ? items : null;
}

/** Whether a fenced code block is missing the fence that ends it. */
export function hasUnclosedCode(markdown: string): boolean {
  if (!/`{3}|~{3}/.test(markdown)) return false;
  let found = false;
  new Marked().walkTokens(new Lexer({ gfm: true }).lex(markdown), (token) => {
    if (token.type !== "code" || token.codeBlockStyle === "indented") return;
    const fence = /^\s*(`{3,}|~{3,})/.exec(token.raw)?.[1] ?? "```";
    const end = new RegExp(`\\n[ \\t]*${fence[0]}{${fence.length},}\\s*$`);
    if (!end.test(token.raw)) found = true;
  });
  return found;
}

function normalizePosixSegments(baseDir: string, relativePath: string): string {
  const normalizedBase = baseDir.replaceAll("\\", "/").replace(/\/+$/, "");
  const normalizedRel = relativePath.replaceAll("\\", "/");

  const driveMatch = normalizedBase.match(/^([A-Za-z]:)(?:\/(.*))?$/);
  const drivePrefix = driveMatch ? driveMatch[1] : "";
  const isLeadingSlash = !drivePrefix && normalizedBase.startsWith("/");

  const baseParts = (driveMatch ? (driveMatch[2] ?? "") : normalizedBase)
    .split("/")
    .filter((p) => p.length > 0 && p !== ".");

  const relParts = normalizedRel.split("/").filter((p) => p.length > 0);
  const combined = [...baseParts];
  for (const part of relParts) {
    if (part === ".") continue;
    if (part === "..") {
      if (combined.length > 0) combined.pop();
    } else {
      combined.push(part);
    }
  }

  if (drivePrefix) {
    return `${drivePrefix}/${combined.join("/")}`;
  }
  return `${isLeadingSlash ? "/" : ""}${combined.join("/")}`;
}

export function resolveMarkdownImageUrl(
  src: string,
  documentPath: string | null,
  resolveAssetUrl: (absPath: string) => string,
): string {
  const trimmed = src.trim();
  if (!trimmed || !isSafeMarkdownImageUrl(trimmed) || isNetworkImagePath(trimmed)) return "";

  if (/^(https?:|data:)/i.test(trimmed)) {
    return trimmed;
  }

  // Absolute Windows path (e.g. C:\... or C:/...) or POSIX path (/...)
  if (/^[A-Za-z]:[\\/]/.test(trimmed) || trimmed.startsWith("/")) {
    return resolveAssetUrl(trimmed.replaceAll("\\", "/"));
  }

  if (!documentPath) {
    return trimmed;
  }

  const normalizedDoc = documentPath.replaceAll("\\", "/");
  const lastSlash = normalizedDoc.lastIndexOf("/");
  const baseDir = lastSlash >= 0 ? normalizedDoc.slice(0, lastSlash) : "";
  if (!baseDir) {
    return trimmed;
  }

  const resolvedAbs = normalizePosixSegments(baseDir, trimmed);
  return resolveAssetUrl(resolvedAbs);
}
