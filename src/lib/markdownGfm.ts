import type { Mark, Node as PMNode } from "@tiptap/pm/model";
import { Marked } from "marked";
import {
  isNetworkImagePath,
  isSafeMarkdownImageUrl,
  sanitizeMarkdownHtml,
} from "./markdownSanitize";

const markedInstance = new Marked({
  gfm: true,
  breaks: false,
});

function convertTaskListsForTiptap(html: string): string {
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
        currentRun = doc.createElement("ul");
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

  return doc.body.innerHTML;
}

export function markdownToHtml(markdown: string): string {
  if (!markdown) {
    return "<p></p>";
  }
  const rendered = markedInstance.parse(markdown, { async: false });
  const withTaskLists = convertTaskListsForTiptap(rendered);
  return sanitizeMarkdownHtml(withTaskLists);
}

function serializeImage(node: PMNode): string {
  const alt = String(node.attrs.alt ?? "");
  const src = String(node.attrs.src ?? "");
  const title = node.attrs.title ? ` "${String(node.attrs.title)}"` : "";
  return `![${alt}](${src}${title})`;
}

function getLinkMark(marks: readonly Mark[]): Mark | undefined {
  return marks.find((m) => m.type.name === "link");
}

function sameLinkMark(a: Mark | undefined, b: Mark | undefined): boolean {
  if (!a || !b) return false;
  return a.attrs.href === b.attrs.href && a.attrs.title === b.attrs.title;
}

function serializeInline(node: PMNode): string {
  const children: PMNode[] = [];
  node.forEach((child) => children.push(child));

  let out = "";
  let i = 0;
  while (i < children.length) {
    const child = children[i];
    const linkMark = child.isText ? getLinkMark(child.marks) : undefined;
    if (linkMark) {
      let linkContent = "";
      while (
        i < children.length &&
        children[i].isText &&
        sameLinkMark(getLinkMark(children[i].marks), linkMark)
      ) {
        const innerMarks = children[i].marks.filter((m) => m.type.name !== "link");
        linkContent += wrapWithMarks(children[i].text ?? "", innerMarks);
        i += 1;
      }
      const href = String(linkMark.attrs.href ?? "");
      const title = linkMark.attrs.title ? ` "${String(linkMark.attrs.title)}"` : "";
      out += `[${linkContent}](${href}${title})`;
      continue;
    }

    if (child.isText) {
      out += wrapWithMarks(child.text ?? "", child.marks);
    } else if (child.type.name === "hardBreak") {
      out += "  \n";
    } else if (child.type.name === "image") {
      out += serializeImage(child);
    }
    i += 1;
  }
  return out;
}

function wrapWithMarks(text: string, marks: readonly Mark[]): string {
  if (marks.length === 0) return text;

  const hasCode = marks.some((m) => m.type.name === "code");
  let result = text;

  if (hasCode) {
    const fence = result.includes("`") ? "``" : "`";
    const padded =
      fence.length > 1 && (result.startsWith("`") || result.endsWith("`"))
        ? ` ${result} `
        : result;
    result = `${fence}${padded}${fence}`;
  }

  for (const mark of marks) {
    switch (mark.type.name) {
      case "bold":
        result = `**${result}**`;
        break;
      case "italic":
        result = `*${result}*`;
        break;
      case "strike":
        result = `~~${result}~~`;
        break;
      case "link": {
        const href = String(mark.attrs.href ?? "");
        const title = mark.attrs.title ? ` "${String(mark.attrs.title)}"` : "";
        result = `[${result}](${href}${title})`;
        break;
      }
      case "code":
        break;
      default:
        break;
    }
  }

  return result;
}

function serializeTableCell(cell: PMNode): string {
  const parts: string[] = [];
  cell.forEach((child) => {
    if (child.type.name === "paragraph") {
      parts.push(serializeInline(child));
    } else {
      parts.push(serializeBlock(child, "").trim());
    }
  });
  return parts.join("<br>").replaceAll("|", "\\|").trim();
}

function serializeTable(node: PMNode): string {
  const rows: string[][] = [];
  node.forEach((row) => {
    if (row.type.name !== "tableRow") return;
    const cells: string[] = [];
    row.forEach((cell) => {
      cells.push(serializeTableCell(cell));
    });
    rows.push(cells);
  });

  if (rows.length === 0) return "";
  const colCount = Math.max(...rows.map((r) => r.length));
  const normalizeRow = (r: string[]) => {
    const padded = [...r];
    while (padded.length < colCount) padded.push("");
    return `| ${padded.join(" | ")} |`;
  };

  const header = normalizeRow(rows[0]);
  const separator = `| ${Array.from({ length: colCount }, () => "---").join(" | ")} |`;
  const body = rows.slice(1).map(normalizeRow);
  return [header, separator, ...body].join("\n");
}

function serializeListItem(
  item: PMNode,
  marker: string,
  indent: string,
): string {
  const lines: string[] = [];
  const childIndent = `${indent}  `;
  let first = true;

  item.forEach((child) => {
    if (child.type.name === "paragraph") {
      const text = serializeInline(child);
      if (first) {
        lines.push(`${indent}${marker}${text}`);
        first = false;
      } else {
        lines.push(`${childIndent}${text}`);
      }
    } else if (
      child.type.name === "bulletList" ||
      child.type.name === "orderedList" ||
      child.type.name === "taskList"
    ) {
      if (first) {
        lines.push(`${indent}${marker.trimEnd()}`);
        first = false;
      }
      lines.push(serializeBlock(child, childIndent));
    } else {
      const block = serializeBlock(child, "");
      const prefixed = block
        .split("\n")
        .map((line, idx) =>
          first && idx === 0 ? `${indent}${marker}${line}` : `${childIndent}${line}`,
        )
        .join("\n");
      lines.push(prefixed);
      first = false;
    }
  });

  if (first) {
    lines.push(`${indent}${marker}`.trimEnd());
  }

  return lines.join("\n");
}

function serializeBlock(node: PMNode, indent: string): string {
  switch (node.type.name) {
    case "heading": {
      const level = Math.min(6, Math.max(1, Number(node.attrs.level ?? 1)));
      return `${"#".repeat(level)} ${serializeInline(node)}`;
    }
    case "paragraph":
      return serializeInline(node);
    case "blockquote": {
      const inner = serializeChildren(node);
      return inner
        .split("\n")
        .map((line) => (line.length > 0 ? `> ${line}` : ">"))
        .join("\n");
    }
    case "bulletList": {
      const items: string[] = [];
      node.forEach((item) => {
        items.push(serializeListItem(item, "- ", indent));
      });
      return items.join("\n");
    }
    case "orderedList": {
      const start = Number(node.attrs.start ?? 1);
      const items: string[] = [];
      let index = 0;
      node.forEach((item) => {
        items.push(serializeListItem(item, `${start + index}. `, indent));
        index += 1;
      });
      return items.join("\n");
    }
    case "taskList": {
      const items: string[] = [];
      node.forEach((item) => {
        const checked = Boolean(item.attrs.checked);
        const marker = checked ? "- [x] " : "- [ ] ";
        items.push(serializeListItem(item, marker, indent));
      });
      return items.join("\n");
    }
    case "codeBlock": {
      const lang = String(node.attrs.language ?? "").trim();
      const code = node.textContent.replace(/\r?\n$/, "");
      const fence = code.includes("```") ? "````" : "```";
      return `${fence}${lang}\n${code}\n${fence}`;
    }
    case "table":
      return serializeTable(node);
    case "horizontalRule":
      return "---";
    case "image":
      return serializeImage(node);
    default:
      return serializeInline(node);
  }
}

function serializeChildren(parent: PMNode): string {
  const blocks: string[] = [];
  parent.forEach((child) => {
    blocks.push(serializeBlock(child, ""));
  });
  return blocks.join("\n\n");
}

export function proseMirrorDocToMarkdown(doc: PMNode): string {
  if (
    doc.childCount === 1 &&
    doc.firstChild?.type.name === "paragraph" &&
    doc.firstChild.childCount === 0
  ) {
    return "";
  }
  return serializeChildren(doc);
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
