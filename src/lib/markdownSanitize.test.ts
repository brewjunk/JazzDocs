import { describe, expect, it } from "vitest";
import {
  isSafeMarkdownImageUrl,
  isSafeMarkdownLinkUrl,
  sanitizeMarkdownHtml,
} from "./markdownSanitize";

describe("markdownSanitize", () => {
  it("allows only https:, http:, and mailto: link protocols", () => {
    expect(isSafeMarkdownLinkUrl("https://jazzdocs.dev")).toBe(true);
    expect(isSafeMarkdownLinkUrl("http://example.com/path")).toBe(true);
    expect(isSafeMarkdownLinkUrl("mailto:team@jazzdocs.dev")).toBe(true);
    expect(isSafeMarkdownLinkUrl("  HTTPS://EXAMPLE.COM ")).toBe(true);

    expect(isSafeMarkdownLinkUrl("")).toBe(false);
    expect(isSafeMarkdownLinkUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeMarkdownLinkUrl("java\tscript:alert(1)")).toBe(false);
    expect(isSafeMarkdownLinkUrl("data:text/html,<script>alert(1)</script>")).toBe(false);
    expect(isSafeMarkdownLinkUrl("file:///C:/Windows/win.ini")).toBe(false);
    expect(isSafeMarkdownLinkUrl("//evil.example/phish")).toBe(false);
  });

  it("allows safe remote, raster data, asset, and local image paths while rejecting unsafe schemes", () => {
    expect(isSafeMarkdownImageUrl("https://example.com/a.png")).toBe(true);
    expect(isSafeMarkdownImageUrl("http://example.com/a.png")).toBe(true);
    expect(isSafeMarkdownImageUrl("asset://localhost/C%3A%2FDocs%2Fimg.png")).toBe(true);
    expect(isSafeMarkdownImageUrl("data:image/png;base64,iVBORw0KGgo=")).toBe(true);
    expect(isSafeMarkdownImageUrl("./images/arch.png")).toBe(true);
    expect(isSafeMarkdownImageUrl("../shared/logo.svg")).toBe(true);
    expect(isSafeMarkdownImageUrl("C:\\Images\\photo.jpg")).toBe(true);
    expect(isSafeMarkdownImageUrl("C:/Docs/img.png")).toBe(true);

    expect(isSafeMarkdownImageUrl("")).toBe(false);
    expect(isSafeMarkdownImageUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeMarkdownImageUrl("file:///C:/Windows/win.ini")).toBe(false);
    expect(isSafeMarkdownImageUrl("data:text/html,<script>alert(1)</script>")).toBe(false);
    expect(isSafeMarkdownImageUrl("data:image/svg+xml,<svg onload=alert(1)>")).toBe(false);
    expect(isSafeMarkdownImageUrl("//evil.example/img.png")).toBe(false);
  });

  it("preserves Windows drive-letter and asset: img src attributes while stripping data-raw-src and XSS vectors", () => {
    const html = sanitizeMarkdownHtml(
      [
        '<img src="C:/Docs/img.png" alt="Win" data-raw-src="javascript:alert(1)">',
        '<img src="asset://localhost/C%3A%2FDocs%2Fimg.png" alt="Asset">',
        '<img src="javascript:alert(1)" alt="Bad">',
      ].join(""),
    );

    const parser = new DOMParser();
    const doc = parser.parseFromString(`<body>${html}</body>`, "text/html");
    const imgs = Array.from(doc.body.querySelectorAll("img"));

    expect(imgs).toHaveLength(3);
    expect(imgs[0].getAttribute("src")).toBe("C:/Docs/img.png");
    expect(imgs[0].getAttribute("data-raw-src")).toBeNull();
    expect(imgs[1].getAttribute("src")).toBe("asset://localhost/C%3A%2FDocs%2Fimg.png");
    expect(imgs[2].getAttribute("src")).toBeNull();
  });
});
