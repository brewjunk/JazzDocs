import DOMPurify from "dompurify";

const SAFE_LINK_PROTOCOL_RE = /^(https?:|mailto:)/i;
const SAFE_DATA_IMAGE_RE = /^data:image\/(?:png|jpe?g|gif|webp);base64,/i;
const SAFE_IMAGE_SCHEME_RE = /^https?:/i;
const WINDOWS_DRIVE_PATH_RE = /^[A-Za-z]:[\\/]/;
const ANY_URI_SCHEME_RE = /^[A-Za-z][A-Za-z0-9+.-]*:/;

// Strip ASCII control characters and surrounding whitespace before protocol inspection
// so obfuscated schemes like "java\tscript:" or "\u0000javascript:" cannot bypass checks.
function normalizeUrlForSchemeCheck(rawUrl: string): string {
  // eslint-disable-next-line no-control-regex
  return rawUrl.replace(/[\u0000-\u001f\u007f]+/g, "").trim();
}

export function isSafeMarkdownLinkUrl(rawUrl: string): boolean {
  const normalized = normalizeUrlForSchemeCheck(rawUrl);
  if (!normalized) return false;
  return SAFE_LINK_PROTOCOL_RE.test(normalized);
}

/**
 * True for paths such as `\\server\share\a.png`. Windows and browsers both accept any mix
 * of two leading slashes, and loading one sends the user's credentials to that server.
 */
export function isNetworkImagePath(rawUrl: string): boolean {
  return /^[\\/]{2}/.test(normalizeUrlForSchemeCheck(rawUrl));
}

export function isSafeMarkdownImageUrl(rawUrl: string): boolean {
  const normalized = normalizeUrlForSchemeCheck(rawUrl);
  if (!normalized) return false;
  if (SAFE_IMAGE_SCHEME_RE.test(normalized)) return true;
  if (SAFE_DATA_IMAGE_RE.test(normalized)) return true;
  if (WINDOWS_DRIVE_PATH_RE.test(normalized)) return true;
  // Relative or POSIX local image paths without a URI scheme (e.g. ./img.png, /assets/a.png)
  if (!ANY_URI_SCHEME_RE.test(normalized) && !normalized.startsWith("//")) {
    return true;
  }
  return false;
}

const ALLOWED_TAGS = [
  "a",
  "blockquote",
  "br",
  "code",
  "del",
  "div",
  "em",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "hr",
  "img",
  "input",
  "label",
  "li",
  "ol",
  "p",
  "pre",
  "s",
  "span",
  "strong",
  "table",
  "tbody",
  "td",
  "th",
  "thead",
  "tr",
  "u",
  "ul",
];

const ALLOWED_ATTR = [
  "align",
  "alt",
  "checked",
  "class",
  "colspan",
  "data-carried",
  "data-checked",
  "data-type",
  "disabled",
  "href",
  "rowspan",
  "src",
  "start",
  "title",
  "type",
];

let purifierInstance: ReturnType<typeof DOMPurify> | null = null;

function getPurifier(): ReturnType<typeof DOMPurify> | null {
  if (typeof window === "undefined") {
    return null;
  }
  if (!purifierInstance) {
    const instance = DOMPurify(window);

    instance.addHook("uponSanitizeElement", (node, data) => {
      if (data.tagName === "input" && node instanceof Element) {
        const type = node.getAttribute("type")?.toLowerCase();
        const insideTaskItem = node.closest('li[data-type="taskItem"]') !== null;
        if (type !== "checkbox" || !insideTaskItem) {
          node.remove();
        }
      }
    });

    instance.addHook("uponSanitizeAttribute", (node, data) => {
      const attr = data.attrName.toLowerCase();
      if (attr === "href") {
        if (!isSafeMarkdownLinkUrl(data.attrValue)) {
          data.keepAttr = false;
          data.forceKeepAttr = false;
        }
        return;
      }
      if (attr === "src") {
        if (node.tagName === "IMG" && isSafeMarkdownImageUrl(data.attrValue)) {
          // Allow validated Windows drive paths (C:\...) that
          // DOMPurify's default URI regex otherwise treats as unknown schemes.
          data.forceKeepAttr = true;
        } else {
          data.keepAttr = false;
          data.forceKeepAttr = false;
        }
      }
    });

    purifierInstance = instance;
  }
  return purifierInstance;
}

export function sanitizeMarkdownHtml(html: string): string {
  const purifier = getPurifier();
  if (!purifier) {
    return "";
  }
  return purifier.sanitize(html, {
    ALLOWED_TAGS,
    ALLOWED_ATTR,
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
    ALLOW_UNKNOWN_PROTOCOLS: false,
    RETURN_TRUSTED_TYPE: false,
  });
}
