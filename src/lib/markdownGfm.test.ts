import { Editor } from "@tiptap/core";
import { describe, expect, it } from "vitest";
import { createMarkdownExtensions } from "./markdownExtensions";
import {
  markdownToHtml,
  proseMirrorDocToMarkdown,
  resolveMarkdownImageUrl,
} from "./markdownGfm";

function roundTripMarkdown(md: string): string {
  const editor = new Editor({
    extensions: createMarkdownExtensions({
      resolveImageSrc: (src) => src,
    }),
    content: markdownToHtml(md),
  });
  const result = proseMirrorDocToMarkdown(editor.state.doc);
  editor.destroy();
  return result;
}

describe("GFM Markdown Round-Trip", () => {
  it("round-trips headings, emphasis, strikethrough, inline code, links, and blockquotes", () => {
    const input = [
      "# Main Heading",
      "",
      "## Subheading",
      "",
      "Paragraph with **bold**, *italic*, ~~struck~~, `code`, [JazzDocs](https://example.com), and [**bold** link](https://example.com/mixed).",
      "",
      "> A quoted line",
    ].join("\n");

    expect(roundTripMarkdown(input)).toBe(input);
  });

  it("round-trips unordered lists, ordered lists, and task checklists", () => {
    const input = [
      "- First bullet",
      "- Second bullet",
      "",
      "1. Step one",
      "2. Step two",
      "",
      "- [ ] Unchecked task",
      "- [x] Completed task",
    ].join("\n");

    expect(roundTripMarkdown(input)).toBe(input);
  });

  it("round-trips GFM tables, fenced code blocks with language, and local/relative images", () => {
    const input = [
      "| Name | Value |",
      "| --- | --- |",
      "| Alpha | 1 |",
      "| Beta | 2 |",
      "",
      "```ts",
      "const x: number = 42;",
      "```",
      "",
      "![Architecture](./images/arch.png)",
    ].join("\n");

    expect(roundTripMarkdown(input)).toBe(input);
  });

  it("resolves relative and absolute local image paths while leaving remote URLs untouched", () => {
    const toAsset = (absPath: string) => `asset://local/${absPath}`;

    expect(
      resolveMarkdownImageUrl(
        "./images/arch.png",
        "C:\\Docs\\Project\\notes.md",
        toAsset,
      ),
    ).toBe("asset://local/C:/Docs/Project/images/arch.png");

    expect(
      resolveMarkdownImageUrl(
        "../shared/logo.svg",
        "C:/Docs/Project/notes.md",
        toAsset,
      ),
    ).toBe("asset://local/C:/Docs/shared/logo.svg");

    expect(
      resolveMarkdownImageUrl(
        "C:\\Images\\photo.jpg",
        "C:/Docs/notes.md",
        toAsset,
      ),
    ).toBe("asset://local/C:/Images/photo.jpg");

    expect(
      resolveMarkdownImageUrl(
        "https://example.com/pic.png",
        "C:/Docs/notes.md",
        toAsset,
      ),
    ).toBe("https://example.com/pic.png");
  });

  it("never shows an image from a network path but keeps its address when saving", () => {
    const toAsset = (absPath: string) => `asset://local/${absPath}`;

    for (const src of [
      "\\\\server\\share\\a.png",
      "//server/share/a.png",
      "/\\server/share/a.png",
      "\\/server/share/a.png",
      "/\t/server/share/a.png",
    ]) {
      expect(resolveMarkdownImageUrl(src, "C:/Docs/notes.md", toAsset)).toBe("");
      expect(resolveMarkdownImageUrl(src, null, toAsset)).toBe("");
    }

    const saved = roundTripMarkdown('<img src="\\\\server\\share\\a.png" alt="Plan">');
    expect(saved).toBe("![Plan](\\\\server\\share\\a.png)");
  });

  it("strips dangerous image URLs in resolveMarkdownImageUrl", () => {
    const toAsset = (absPath: string) => `asset://local/${absPath}`;

    expect(resolveMarkdownImageUrl("javascript:alert(1)", "C:/Docs/notes.md", toAsset)).toBe("");
    expect(resolveMarkdownImageUrl("file:///C:/Windows/win.ini", "C:/Docs/notes.md", toAsset)).toBe("");
    expect(
      resolveMarkdownImageUrl("data:text/html,<script>alert(1)</script>", "C:/Docs/notes.md", toAsset),
    ).toBe("");
    expect(
      resolveMarkdownImageUrl("data:image/svg+xml,<svg onload=alert(1)>", "C:/Docs/notes.md", toAsset),
    ).toBe("");
  });
});

describe("Markdown XSS and Protocol Sanitization", () => {
  it("strips script tags, inline event handlers, iframes, and raw SVG payloads", () => {
    const malicious = [
      "# Report",
      "",
      "<script>window.__xss = true;</script>",
      '<img src="x" onerror="window.__xss = true">',
      '<svg onload="window.__xss = true"><script>alert(1)</script></svg>',
      '<iframe src="https://evil.example/embed"></iframe>',
      '<a href="https://example.com" onclick="alert(1)" onmouseover="alert(2)">Safe Link</a>',
    ].join("\n");

    const html = markdownToHtml(malicious);

    expect(html).not.toMatch(/<script/i);
    expect(html).not.toMatch(/onerror/i);
    expect(html).not.toMatch(/onload/i);
    expect(html).not.toMatch(/onclick/i);
    expect(html).not.toMatch(/onmouseover/i);
    expect(html).not.toMatch(/<svg/i);
    expect(html).not.toMatch(/<iframe/i);
    expect(html).toContain('href="https://example.com"');
    expect(html).toContain("Safe Link");
  });

  it("restricts rendered link protocols to https:, http:, and mailto:", () => {
    const markdown = [
      "[HTTPS](https://jazzdocs.dev)",
      "[HTTP](http://example.com/docs)",
      "[Mail](mailto:hello@example.com)",
      "[JS](javascript:alert(1))",
      "[JS Mixed](JaVaScRiPt:alert(1))",
      "[Data](data:text/html,<script>alert(1)</script>)",
      "[File](file:///C:/Windows/System32/cmd.exe)",
      '<a href="javascript:alert(2)">Raw JS</a>',
      '<a href="data:text/html;base64,PHNjcmlwdD4=">Raw Data</a>',
      '<a href="file:///C:/secret.txt">Raw File</a>',
    ].join("\n\n");

    const html = markdownToHtml(markdown);
    const parser = new DOMParser();
    const doc = parser.parseFromString(`<body>${html}</body>`, "text/html");
    const hrefs = Array.from(doc.body.querySelectorAll("a"))
      .map((a) => a.getAttribute("href"))
      .filter((h): h is string => h !== null);

    expect(hrefs).toEqual([
      "https://jazzdocs.dev",
      "http://example.com/docs",
      "mailto:hello@example.com",
    ]);
    expect(html).not.toMatch(/javascript:/i);
    expect(html).not.toMatch(/data:text\/html/i);
    expect(html).not.toMatch(/file:\/\/\//i);
  });

  it("strips obfuscated schemes and non-task-list input elements while preserving GFM task checkboxes", () => {
    const markdown = [
      "- [x] Legitimate task",
      "",
      '<input type="text" autofocus onfocus="alert(1)">',
      '<input type="checkbox" onclick="alert(2)">',
      '<a href="java&#x09;script:alert(3)">Tab JS</a>',
      '<a href="  vbscript:msgbox(1)">VBScript</a>',
    ].join("\n");

    const html = markdownToHtml(markdown);
    const parser = new DOMParser();
    const doc = parser.parseFromString(`<body>${html}</body>`, "text/html");

    const inputs = doc.body.querySelectorAll("input");
    expect(inputs).toHaveLength(1);
    expect(inputs[0].closest('li[data-type="taskItem"]')).not.toBeNull();
    expect(inputs[0].getAttribute("onclick")).toBeNull();

    const hrefs = Array.from(doc.body.querySelectorAll("a"))
      .map((a) => a.getAttribute("href"))
      .filter((h): h is string => h !== null);
    expect(hrefs).toEqual([]);
  });
});
