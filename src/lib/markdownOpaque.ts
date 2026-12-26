import { Extension, Mark, Node, type Extensions } from "@tiptap/core";
import { sanitizeMarkdownHtml } from "./markdownSanitize";

export interface OpaqueContentOptions {
  resolveImageSrc: (rawSrc: string) => string;
}

const sourceAttribute = {
  source: {
    default: "",
    parseHTML: (element: HTMLElement) => element.getAttribute("data-source") ?? "",
    renderHTML: (attributes: Record<string, unknown>) => ({ "data-source": attributes.source }),
  },
};

/** Shows what the sanitizer lets through or, if that is nothing visible, the source text. */
function renderOpaque(element: HTMLElement, source: string, options: OpaqueContentOptions) {
  const preview = document.createElement("template");
  preview.innerHTML = sanitizeMarkdownHtml(source);
  // JazzDocs' own classes could make the content cover or imitate the rest of the window.
  for (const styled of preview.content.querySelectorAll("[class]")) {
    styled.removeAttribute("class");
  }
  // The template's content is inert, so no image loads before its address is resolved.
  const images = preview.content.querySelectorAll("img");
  for (const image of images) {
    const src = options.resolveImageSrc(image.getAttribute("src") ?? "");
    if (src) {
      image.setAttribute("src", src);
    } else {
      image.removeAttribute("src");
    }
  }

  if (images.length > 0 || preview.content.textContent?.trim()) {
    element.append(preview.content);
  } else {
    element.classList.add("jazz-opaque-source");
    element.textContent = source;
  }
  // Unlike links in editable text, these would navigate the whole window away.
  for (const eventName of ["click", "auxclick"]) {
    element.addEventListener(eventName, (event) => {
      if (event.target instanceof Element && event.target.closest("a")) event.preventDefault();
    });
  }
}

/** HTML blocks, comments and link definitions, kept exactly as written. */
const OpaqueBlock = Node.create<OpaqueContentOptions>({
  name: "opaqueBlock",
  group: "block",
  atom: true,
  addAttributes: () => sourceAttribute,
  parseHTML: () => [{ tag: 'div[data-type="opaqueBlock"]' }],
  renderHTML: ({ HTMLAttributes }) => ["div", { "data-type": "opaqueBlock", ...HTMLAttributes }],
  addNodeView() {
    return ({ node }) => {
      const dom = document.createElement("div");
      dom.dataset.type = "opaqueBlock";
      renderOpaque(dom, String(node.attrs.source), this.options);
      return { dom };
    };
  },
});

/** HTML tags, comments and unsafe images inside a paragraph, kept exactly as written. */
const OpaqueInline = Node.create<OpaqueContentOptions>({
  name: "opaqueInline",
  group: "inline",
  inline: true,
  atom: true,
  addAttributes: () => sourceAttribute,
  parseHTML: () => [{ tag: 'span[data-type="opaqueInline"]' }],
  renderHTML: ({ HTMLAttributes }) => ["span", { "data-type": "opaqueInline", ...HTMLAttributes }],
  addNodeView() {
    return ({ node }) => {
      const dom = document.createElement("span");
      dom.dataset.type = "opaqueInline";
      renderOpaque(dom, String(node.attrs.source), this.options);
      return { dom };
    };
  },
});

/** Remembers where a link points when the sanitizer does not allow it to be followed. */
const InertLink = Mark.create({
  name: "inertLink",
  inclusive: false,
  addAttributes: () => ({
    href: {
      default: "",
      parseHTML: (element) => element.getAttribute("data-href") ?? "",
      renderHTML: (attributes) => ({ "data-href": attributes.href }),
    },
    title: {
      default: "",
      parseHTML: (element) => element.getAttribute("data-title") ?? "",
      renderHTML: (attributes) => ({ "data-title": attributes.title }),
    },
  }),
  parseHTML: () => [{ tag: 'span[data-type="inertLink"]' }],
  // Used for copying. The page itself shows the text only, without the address.
  renderHTML: ({ HTMLAttributes }) => ["span", { "data-type": "inertLink", ...HTMLAttributes }, 0],
  addMarkView() {
    return () => {
      const dom = document.createElement("span");
      dom.dataset.type = "inertLink";
      return { dom, contentDOM: dom };
    };
  },
});

function dataAttribute(name: string, fallback: unknown, read: (value: string) => unknown) {
  return {
    default: fallback,
    rendered: false,
    parseHTML: (element: HTMLElement) => {
      const value = element.getAttribute(`data-${name}`);
      return value ? read(value) : fallback;
    },
  };
}

/** Remembers how the author writes each list, so that new items match. */
const ListStyle = Extension.create({
  name: "listStyle",
  addGlobalAttributes: () => [
    {
      types: ["bulletList", "taskList"],
      attributes: { marker: dataAttribute("marker", "-", String) },
    },
    { types: ["orderedList"], attributes: { marker: dataAttribute("marker", ".", String) } },
    {
      types: ["bulletList", "taskList", "orderedList"],
      attributes: { loose: dataAttribute("loose", false, (value) => value === "true") },
    },
  ],
});

/**
 * Lets the inline editor carry Markdown it has no formatting for, so that saving can put
 * it back unchanged.
 */
export function createOpaqueContentExtensions(options: OpaqueContentOptions): Extensions {
  return [
    OpaqueBlock.configure(options),
    OpaqueInline.configure(options),
    InertLink,
    ListStyle,
  ];
}
