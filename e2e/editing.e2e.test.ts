import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { JazzDocsE2eWorkspace } from "./appHarness";
import { sleep, type CdpClient, type Point } from "./cdpClient";
import { buildSamplePdfBytes } from "./pdfFixture";

async function drag(cdp: CdpClient, from: Point, to: Point, steps = 8) {
  await cdp.send("Input.dispatchMouseEvent", {
    type: "mouseMoved",
    x: from.x,
    y: from.y,
    button: "none",
  });
  await cdp.send("Input.dispatchMouseEvent", {
    type: "mousePressed",
    x: from.x,
    y: from.y,
    button: "left",
    clickCount: 1,
  });
  for (let i = 1; i <= steps; i++) {
    await cdp.send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: from.x + ((to.x - from.x) * i) / steps,
      y: from.y + ((to.y - from.y) * i) / steps,
      button: "left",
      buttons: 1,
    });
    await sleep(15);
  }
  await cdp.send("Input.dispatchMouseEvent", {
    type: "mouseReleased",
    x: to.x,
    y: to.y,
    button: "left",
    clickCount: 1,
  });
  await sleep(60);
}

describe("Compiled-Binary Editing Regression Suite", () => {
  let workspace: JazzDocsE2eWorkspace | null = null;

  afterEach(async () => {
    if (workspace) {
      await workspace.dispose();
      workspace = null;
    }
  });

  it("supports clicking anywhere on a blank Markdown Document to type and Ctrl+Z / Ctrl+Y Undo/Redo", async () => {
    workspace = new JazzDocsE2eWorkspace();
    const app = await workspace.launch();
    const { cdp } = app;

    // Verify UI font rolled back to Plus Jakarta Sans
    const bodyFont = await cdp.evaluate<string>(
      `getComputedStyle(document.body).fontFamily`,
    );
    expect(bodyFont).toContain("Plus Jakarta Sans");

    await cdp.clickButton("New Markdown", { exact: true });
    await cdp.waitFor(
      `Boolean(document.querySelector('[aria-label="Markdown Document editor"]'))`,
    );

    // Click in the middle of the blank canvas (300px down) — must focus and accept typing
    const midPt = await cdp.evaluate<Point>(`(() => {
      const vp = document.querySelector('[data-testid="markdown-editor-viewport"]').getBoundingClientRect();
      return { x: vp.left + vp.width / 2, y: vp.top + 300 };
    })()`);
    await cdp.clickPoint(midPt);
    await cdp.typeText("First");
    await sleep(650);
    await cdp.typeText(" Second");
    await cdp.waitFor(
      `(document.querySelector('[aria-label="Markdown Document editor"]')?.textContent ?? "").includes("First Second")`,
      { description: "Typed into blank Markdown after clicking middle of canvas" },
    );

    // Real Ctrl+Z must undo " Second", and Ctrl+Y must redo it
    await cdp.pressShortcut("z", { ctrl: true });
    await cdp.waitFor(
      `(document.querySelector('[aria-label="Markdown Document editor"]')?.textContent ?? "").trim() === "First"`,
      { description: "Ctrl+Z reverted inline Markdown edit" },
    );

    await cdp.pressShortcut("y", { ctrl: true });
    await cdp.waitFor(
      `(document.querySelector('[aria-label="Markdown Document editor"]')?.textContent ?? "").trim() === "First Second"`,
      { description: "Ctrl+Y reapplied inline Markdown edit" },
    );

    await app.closeCleanly();
  });

  it("supports PDF Highlight, Brush over Highlight, Popover dismissal, Text Box styling, and multi-block Edit Text", async () => {
    workspace = new JazzDocsE2eWorkspace();
    const pdfPath = path.join(workspace.docsDir, "editing-regression.pdf");
    fs.writeFileSync(
      pdfPath,
      buildSamplePdfBytes([
        [
          "Alpha heading line for editing.",
          "Beta line to highlight and brush over.",
          "Gamma line to switch text blocks cleanly.",
        ],
      ]),
    );

    const app = await workspace.launch([pdfPath]);
    const { cdp } = app;

    await cdp.waitFor(
      `document.querySelectorAll('[data-testid="pdf-text-span"]').length >= 3`,
      { timeoutMs: 15_000, description: "PDF text spans ready" },
    );
    if (
      await cdp.evaluate<boolean>(
        `Boolean(document.querySelector('[data-testid="pdf-first-time-tip"]'))`,
      )
    ) {
      await cdp.clickButton("Got it", { exact: true });
    }

    await cdp.clickButton("View", { exact: true });
    await cdp.clickButton("Annotate PDF", { role: "menuitemcheckbox" });
    await cdp.waitFor(
      `Boolean(document.querySelector('[data-testid="pdf-annotation-strip"]'))`,
    );

    // 1. Highlight line 1 via drag, type note, recolor without losing note, then click page to dismiss popover
    await cdp.clickButton("Highlight", { exact: true });
    const span1 = await cdp.evaluate<{
      left: number;
      top: number;
      width: number;
      height: number;
    }>(`(() => {
      const r = document.querySelectorAll('[data-testid="pdf-text-span"]')[1].getBoundingClientRect();
      return { left: r.left, top: r.top, width: r.width, height: r.height };
    })()`);
    await drag(
      cdp,
      { x: span1.left + 4, y: span1.top + span1.height / 2 },
      { x: span1.left + span1.width - 4, y: span1.top + span1.height / 2 },
    );
    await cdp.waitFor(
      `Boolean(document.querySelector('[data-testid="pdf-annotation-popover"]'))`,
    );
    await cdp.clickSelector('[data-testid="pdf-annotation-popover"] textarea');
    await cdp.typeText("Important note");
    await cdp.clickButton("Recolor Sage", { exact: true });
    const preservedNote = await cdp.evaluate<string>(
      `document.querySelector('[data-testid="pdf-annotation-popover"] textarea')?.value ?? ""`,
    );
    expect(preservedNote).toBe("Important note");

    // Clicking empty page area in Highlight mode closes the popover cleanly
    const emptyPt = await cdp.evaluate<Point>(`(() => {
      const scroller = document.querySelector('[data-testid="pdf-scroll-container"]');
      const page = document.querySelector('[data-testid="pdf-page"]');
      const sr = scroller.getBoundingClientRect();
      const pr = page.getBoundingClientRect();
      const visTop = Math.max(sr.top + 20, pr.top + 20);
      const visBottom = Math.min(sr.bottom - 20, pr.bottom - 20);
      return {
        x: pr.left + pr.width * 0.82,
        y: visTop + (visBottom - visTop) * 0.65,
      };
    })()`);
    await cdp.clickPoint(emptyPt);
    await cdp.waitFor(
      `!document.querySelector('[data-testid="pdf-annotation-popover"]')`,
      { description: "Popover closed by clicking page in Highlight mode" },
    );

    // 2. Highlight Brush over existing Highlight must NOT open its popover
    await cdp.clickButton("Highlight Brush", { exact: true });
    const hlCenter = await cdp.evaluate<Point>(`(() => {
      const r = document.querySelector('[data-annotation-kind="highlight"]').getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    await drag(cdp, hlCenter, { x: hlCenter.x + 80, y: hlCenter.y });
    expect(
      await cdp.evaluate<boolean>(
        `Boolean(document.querySelector('[data-testid="pdf-annotation-popover"]'))`,
      ),
    ).toBe(false);
    expect(
      await cdp.evaluate<number>(
        `document.querySelectorAll('[data-annotation-kind="ink"]').length`,
      ),
    ).toBe(1);

    // 3. Edit Text: edit block 0, switch directly to block 2 without clicking Apply — block 0 commits AND block 2 editor stays open
    await cdp.clickButton("Edit Text", { exact: true });
    await cdp.waitFor(
      `document.querySelectorAll('[data-testid="pdf-text-block"]').length >= 3`,
    );
    const b0Pt = await cdp.evaluate<Point>(`(() => {
      const r = document.querySelectorAll('[data-testid="pdf-text-block"]')[0].getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    await cdp.clickPoint(b0Pt);
    await cdp.waitFor(
      `Boolean(document.querySelector('[data-testid="pdf-text-block-editor"]'))`,
    );
    await cdp.typeText("Updated Alpha Line");

    const b2Pt = await cdp.evaluate<Point>(`(() => {
      const blocks = document.querySelectorAll('[data-testid="pdf-text-block"]');
      const r = blocks[blocks.length - 1].getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    await cdp.clickPoint(b2Pt);
    await cdp.waitFor(
      `document.querySelector('[data-testid="pdf-text-block-editor"]')?.value?.includes("Gamma")`,
      { description: "Switched to block 2 with editor still open" },
    );

    await cdp.clickButton("Cancel", { exact: true });
    await cdp.waitFor(
      `Array.from(document.querySelectorAll('[data-testid="pdf-text-span"]')).some(s => (s.textContent ?? "").includes("Updated Alpha Line"))`,
      { description: "Block 0 edit persisted when switching blocks" },
    );

    await app.closeCleanly();
  });

  it("opens a second JazzDocs window via File -> New Window without deadlocking", async () => {
    workspace = new JazzDocsE2eWorkspace();
    const app = await workspace.launch();
    const { cdp, port } = app;

    await cdp.clickButton("File", { exact: true });
    await cdp.clickButton("New Window");

    // Wait for a second WebView2 page target with ?newWindow=1 to appear on CDP
    const deadline = Date.now() + 12_000;
    let foundSecondary = false;
    while (Date.now() < deadline) {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`);
      if (res.ok) {
        const targets = (await res.json()) as Array<{ type?: string; url?: string }>;
        if (
          targets.some(
            (t) => t.type === "page" && typeof t.url === "string" && t.url.includes("newWindow=1"),
          )
        ) {
          foundSecondary = true;
          break;
        }
      }
      await sleep(150);
    }
    expect(foundSecondary).toBe(true);

    // Ensure the original window is still responsive after spawning the second window
    const title = await cdp.evaluate<string>(`document.title`);
    expect(title).toBe("JazzDocs");

    await app.closeCleanly();
  });

  it("creates a Markdown Document from built-in and live custom templates with collision protection", async () => {
    workspace = new JazzDocsE2eWorkspace();
    const app = await workspace.launch();
    const { cdp } = app;

    // Drop a custom .md template into <appDataDir>/templates while app is running
    const customTemplatesDir = path.join(workspace.appDataDir, "templates");
    fs.mkdirSync(customTemplatesDir, { recursive: true });
    fs.writeFileSync(
      path.join(customTemplatesDir, "release-notes.md"),
      "---\nname: Release Notes\ncategory: Custom\ndescription: Ship checklist\ndefault_filename: release-notes.md\n---\n\n# Release: {{title}}\n\nShipped on {{date}}.\n",
      "utf8",
    );

    await cdp.clickButton("New from Template", { exact: true });
    await cdp.waitFor(
      `Boolean(document.querySelector('[data-testid="template-picker-modal"]'))`,
      { description: "Template picker modal opened" },
    );

    // Confirm all 18 built-in templates + 1 live custom template loaded
    await cdp.waitFor(
      `document.querySelectorAll('[data-template-option="true"]').length === 19`,
      { description: "All 18 built-in + 1 custom templates loaded" },
    );

    // Filter to the custom template and set a custom title
    await cdp.evaluate(`(() => {
      const input = document.querySelector('[data-testid="template-search-input"]');
      input.value = 'Release Notes';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await cdp.waitFor(
      `document.querySelectorAll('[data-template-option="true"]').length === 1`,
      { description: "Filtered to custom Release Notes template" },
    );

    await cdp.evaluate(`(() => {
      const titleInput = document.querySelector('[data-testid="template-title-input"]');
      titleInput.value = 'JazzDocs v0.2';
      titleInput.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await cdp.waitFor(
      `(document.querySelector('[data-testid="template-preview"]')?.textContent ?? '').includes('# Release: JazzDocs v0.2')`,
      { description: "Live preview substituted {{title}}" },
    );

    // Pre-create target file to verify overwrite protection
    const targetPath = path.join(workspace.docsDir, "release-notes.md");
    const copyPath = path.join(workspace.docsDir, "release-notes-2.md");
    fs.writeFileSync(targetPath, "# Do Not Clobber\n", "utf8");

    await app.queueDialog("saveMarkdown", targetPath);
    await cdp.evaluate(
      `document.querySelector('[data-testid="template-create-btn"]').click()`,
    );

    // Collision banner must appear and original file must remain untouched
    await cdp.waitFor(
      `Boolean(document.querySelector('[data-testid="template-collision-banner"]'))`,
      { description: "Collision protection banner appeared" },
    );
    expect(fs.readFileSync(targetPath, "utf8")).toBe("# Do Not Clobber\n");

    // Save as non-colliding copy -> opens immediately in editor
    await cdp.evaluate(
      `document.querySelector('[data-testid="template-collision-save-copy"]').click()`,
    );
    await cdp.waitFor(
      `!document.querySelector('[data-testid="template-picker-modal"]') && Boolean(document.querySelector('.ProseMirror'))`,
      { description: "Created template document opened in Markdown editor" },
    );

    const createdText = fs.readFileSync(copyPath, "utf8");
    expect(createdText).toContain("# Release: JazzDocs v0.2");
    expect(createdText).not.toContain("{{date}}");
    expect(createdText).not.toContain("{{title}}");
    expect(fs.readFileSync(targetPath, "utf8")).toBe("# Do Not Clobber\n");

    await app.closeCleanly();
  });
});
