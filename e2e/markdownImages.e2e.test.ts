import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { JazzDocsE2eWorkspace } from "./appHarness";

const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

describe("Compiled-Binary Markdown Image Suite", () => {
  let workspace: JazzDocsE2eWorkspace | null = null;

  afterEach(async () => {
    await workspace?.dispose();
    workspace = null;
  });

  it("shows local images but never loads one from a network location", async () => {
    workspace = new JazzDocsE2eWorkspace();
    const imagePath = path.join(workspace.docsDir, "my chart.png");
    fs.writeFileSync(imagePath, PNG_1X1);
    fs.writeFileSync(
      path.join(workspace.docsDir, "logo.svg"),
      '<svg xmlns="http://www.w3.org/2000/svg" width="5" height="5"/>',
    );

    // The same image through this machine's own network share, so nothing leaves the PC.
    const share = `localhost/${imagePath.replace(":", "$").replaceAll("\\", "/")}`;
    const encodedShare = encodeURIComponent(`//${share}`);
    const images: Record<string, string> = {
      "local relative": "my chart.png",
      "local absolute": imagePath.replaceAll("\\", "/"),
      "local svg": "logo.svg",
      "network slashes": `//${share}`,
      "network mixed": `/\\${share}`,
      "network backslashes": `\\\\${share.replaceAll("/", "\\")}`,
      "network asset url": `http://asset.localhost/${encodedShare}`,
      "network asset scheme": `asset://localhost/${encodedShare}`,
      "network localimage url": `http://localimage.localhost/${encodedShare}`,
    };
    const markdownPath = path.join(workspace.docsDir, "images.md");
    fs.writeFileSync(
      markdownPath,
      Object.entries(images)
        // Raw HTML keeps each address exactly as written.
        .map(([alt, src]) => `<p><img alt="${alt}" src="${src}"></p>`)
        .join("\n\n"),
    );

    const app = await workspace.launch([markdownPath]);
    const loaded = await app.cdp.waitFor<string[] | null>(
      `(() => {
        const images = Array.from(
          document.querySelectorAll('[aria-label="Markdown Document editor"] img'),
        );
        if (images.length < ${Object.keys(images).length} || !images.every((i) => i.complete)) {
          return null;
        }
        return images.filter((i) => i.naturalWidth > 0).map((i) => i.alt);
      })()`,
      { description: "all images settled" },
    );

    expect(loaded).toEqual(["local relative", "local absolute", "local svg"]);
    await app.closeCleanly();
  });
});
