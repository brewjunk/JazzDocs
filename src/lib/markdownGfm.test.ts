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
});
