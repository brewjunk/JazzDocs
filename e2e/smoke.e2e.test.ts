import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { JazzDocsE2eWorkspace } from "./appHarness";
import { sleep, type CdpClient, type Point } from "./cdpClient";
import { buildSamplePdfBytes } from "./pdfFixture";

const MARKDOWN_EDITOR_SELECTOR =
  '[role="textbox"][aria-label="Markdown Document editor"]';

async function waitForMarkdownEditorText(
  cdp: CdpClient,
  expectedText: string,
  description: string,
): Promise<void> {
  await cdp.waitFor(
    `(document.querySelector(${JSON.stringify(MARKDOWN_EDITOR_SELECTOR)})?.textContent ?? "").includes(${JSON.stringify(expectedText)})`,
    { description },
  );
}

async function waitForPdfPageImage(
  cdp: CdpClient,
  pageIndex: number,
  description: string,
): Promise<string> {
  return cdp.waitFor<string | null>(
    `(() => {
      const page = document.querySelector('[data-testid="pdf-page"][data-page-index="${pageIndex}"]');
      if (!page) return null;
      const canvas = page.querySelector('canvas[data-testid="pdf-page-canvas"]');
      if (canvas && canvas.width > 0 && canvas.height > 0) {
        return "canvas:" + canvas.width + "x" + canvas.height;
      }
      const img = page.querySelector('img[src^="data:image/png;base64,"], img[src^="blob:"]');
      return img ? img.getAttribute("src") : null;
    })()`,
    { timeoutMs: 20_000, description },
  );
}

function sha256File(filePath: string): string {
  return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

function waitForFile(
  filePath: string,
  predicate: (buf: Buffer) => boolean = (buf) => buf.length > 0,
  timeoutMs = 15_000,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + timeoutMs;
    const poll = () => {
      if (fs.existsSync(filePath)) {
        try {
          const buf = fs.readFileSync(filePath);
          if (predicate(buf)) {
            resolve(buf);
            return;
          }
        } catch {
          // File may still be flushing.
        }
      }
      if (Date.now() >= deadline) {
        reject(new Error(`Timed out after ${timeoutMs}ms waiting for file ${filePath}`));
        return;
      }
      setTimeout(poll, 100);
    };
    poll();
  });
}

describe("Compiled-Binary E2E Smoke Suite", () => {
  let workspace: JazzDocsE2eWorkspace | null = null;

  afterEach(async () => {
    if (workspace) {
      await workspace.dispose();
      workspace = null;
    }
  });

  it("toggles independent Light/Dark Theme and runs the full Markdown Document journey (create, inline + split pane edit, save, export PDF)", async () => {
    workspace = new JazzDocsE2eWorkspace();
    const app = await workspace.launch();
    const { cdp } = app;

    // 1. Verify Start View & independent Light/Dark Theme switching.
    await cdp.waitFor(
      `document.body.innerText.includes("New Markdown")`,
      { description: "Start View ready" },
    );
    expect(
      await cdp.evaluate<boolean>(`document.documentElement.classList.contains("dark")`),
    ).toBe(false);

    await cdp.clickButton("Switch to Dark Mode", { exact: true });
    await cdp.waitFor(
      `document.documentElement.classList.contains("dark")`,
      { description: "Dark Mode enabled" },
    );

    await cdp.clickButton("Switch to Light Mode", { exact: true });
    await cdp.waitFor(
      `!document.documentElement.classList.contains("dark")`,
      { description: "Light Mode restored" },
    );

    // 2. Create a new Markdown Document and edit inline.
    await cdp.clickButton("New Markdown", { exact: true });
    await cdp.clickSelector(MARKDOWN_EDITOR_SELECTOR);
    await cdp.typeText("Hello JazzDocs Inline");

    await waitForMarkdownEditorText(
      cdp,
      "Hello JazzDocs Inline",
      "Inline Markdown text rendered",
    );

    // 3. Open Raw Split Pane, verify sync, edit raw Markdown, verify reverse sync.
    await cdp.clickButton("View", { exact: true });
    await cdp.clickButton("Raw Split Pane", { role: "menuitemcheckbox" });
    await cdp.waitFor(
      `(document.querySelector('[data-testid="raw-markdown-pane"]')?.textContent ?? "").includes("Hello JazzDocs Inline")`,
      { description: "Raw Markdown split pane synced from inline editor" },
    );

    await cdp.clickSelector('[data-testid="raw-markdown-pane"] .cm-content');
    await cdp.pressShortcut("Enter");
    await cdp.pressShortcut("Enter");
    await cdp.typeText("Synced from raw split pane.");

    await waitForMarkdownEditorText(
      cdp,
      "Synced from raw split pane.",
      "Inline editor synced from raw split pane",
    );

    // 4. Save Markdown Document to a real .md file via Ctrl+S.
    const savedMdPath = path.join(workspace.docsDir, "smoke-notes.md");
    await app.queueDialog("saveMarkdown", savedMdPath);
    await cdp.pressShortcut("s", { ctrl: true });

    const savedMdBytes = await waitForFile(
      savedMdPath,
      (buf) => buf.toString("utf8").includes("Synced from raw split pane."),
    );
    const savedMdText = savedMdBytes.toString("utf8");
    expect(savedMdText).toContain("Hello JazzDocs Inline");
    expect(savedMdText).toContain("Synced from raw split pane.");

    // 5. Switch to Dark Mode and export to a real print-ready PDF via File -> Save as PDF.
    await cdp.clickButton("Switch to Dark Mode", { exact: true });
    await cdp.waitFor(`document.documentElement.classList.contains("dark")`);

    const exportedPdfPath = path.join(workspace.docsDir, "smoke-export.pdf");
    await app.queueDialog("savePdf", exportedPdfPath);
    await cdp.clickButton("File", { exact: true });
    await cdp.clickButton("Save as PDF", { role: "menuitem" });

    const exportedPdfBytes = await waitForFile(
      exportedPdfPath,
      (buf) => buf.subarray(0, 5).toString("ascii") === "%PDF-" && buf.length > 200,
    );
    expect(exportedPdfBytes.subarray(0, 5).toString("ascii")).toBe("%PDF-");

    // 6. Verify zero CSP violation errors across the entire Markdown Document journey.
    expect(await cdp.getCspViolations()).toEqual([]);

    await app.closeCleanly();
  });

  it("runs the full PDF Document journey (open, Theme independence, Ctrl+Wheel zoom, Highlight/Note/Bookmark, Save to PDF Overlay, Embed, and reopen)", async () => {
    workspace = new JazzDocsE2eWorkspace();
    const pdfPath = path.join(workspace.docsDir, "smoke-sample.pdf");
    fs.writeFileSync(
      pdfPath,
      buildSamplePdfBytes([
        [
          "JazzDocs E2E Smoke Fixture",
          "Highlight target passage for annotation verification.",
        ],
        ["Second page content for zoom and navigation."],
      ]),
    );
    const originalSha256 = sha256File(pdfPath);

    // 1. Launch compiled binary directly with the real .pdf path.
    const app = await workspace.launch([pdfPath]);
    const { cdp } = app;

    // Wait for real PDFium to render page 1 image and extract selectable text spans.
    const lightModePageSrc = await waitForPdfPageImage(
      cdp,
      0,
      "PDFium rendered page 0 PNG",
    );
    await cdp.waitFor(
      `document.querySelectorAll('[data-testid="pdf-page"][data-page-index="0"] [data-testid="pdf-text-span"]').length > 0`,
      { timeoutMs: 15_000, description: "PDFium extracted page 0 text spans" },
    );

    // 2. Toggle Light -> Dark Theme and verify PDF Document page colors and rendered PNG remain unchanged.
    await cdp.clickButton("Switch to Dark Mode", { exact: true });
    await cdp.waitFor(`document.documentElement.classList.contains("dark")`);

    const pdfPageColors = await cdp.evaluate<{
      pageBg: string;
      imgFilter: string;
      imgSrc: string;
    }>(`(() => {
      const page = document.querySelector('[data-testid="pdf-page"][data-page-index="0"]');
      const img = page?.querySelector('img');
      return {
        pageBg: page ? getComputedStyle(page).backgroundColor : "",
        imgFilter: img ? getComputedStyle(img).filter : "",
        imgSrc: img?.getAttribute("src") ?? "",
      };
    })()`);
    expect(pdfPageColors.pageBg).toBe("rgb(255, 255, 255)");
    expect(pdfPageColors.imgFilter).toBe("none");
    expect(pdfPageColors.imgSrc).toBe(lightModePageSrc);

    await cdp.clickButton("Switch to Light Mode", { exact: true });
    await cdp.waitFor(`!document.documentElement.classList.contains("dark")`);

    // Dismiss the centered first-time PDF tip if visible so wheel events hit the PDF viewport.
    if (
      await cdp.evaluate<boolean>(
        `Boolean(document.querySelector('[data-testid="pdf-first-time-tip"]'))`,
      )
    ) {
      await cdp.clickButton("Got it", { exact: true });
    }

    // 3. Smooth Ctrl + Mouse Wheel zoom and Ctrl+0 reset.
    const initialMetrics = await cdp.evaluate<{
      pageWidth: number;
      zoom: number;
      center: Point;
    }>(`(() => {
      const vp = document.querySelector('[data-testid="pdf-viewer-viewport"]');
      const scroller = document.querySelector('[data-testid="pdf-scroll-container"]');
      const page = document.querySelector('[data-testid="pdf-page"][data-page-index="0"]');
      const sr = scroller.getBoundingClientRect();
      const pr = page.getBoundingClientRect();
      return {
        pageWidth: pr.width,
        zoom: Number(vp?.getAttribute("data-zoom") ?? 100),
        center: {
          x: sr.left + sr.width / 2,
          y: sr.top + sr.height / 2,
        },
      };
    })()`);

    await cdp.ctrlWheel(initialMetrics.center, -120);
    await cdp.ctrlWheel(initialMetrics.center, -120);

    const zoomedPercentStr = await cdp.waitFor<string | null>(
      `(() => {
        const z = document.querySelector('[data-testid="pdf-viewer-viewport"]')?.getAttribute("data-zoom");
        return z && Number(z) > ${initialMetrics.zoom} ? z : null;
      })()`,
      { description: "PDF zoom increased after Ctrl+Wheel" },
    );
    const zoomedPercent = Number.parseInt(zoomedPercentStr, 10);
    expect(zoomedPercent).toBeGreaterThan(initialMetrics.zoom);

    const zoomedWidth = await cdp.evaluate<number>(
      `document.querySelector('[data-testid="pdf-page"][data-page-index="0"]').getBoundingClientRect().width`,
    );
    expect(zoomedWidth).toBeGreaterThan(initialMetrics.pageWidth);

    await cdp.pressShortcut("0", { ctrl: true });
    await cdp.waitFor(
      `Math.abs(document.querySelector('[data-testid="pdf-page"][data-page-index="0"]').getBoundingClientRect().width - ${initialMetrics.pageWidth}) < 2`,
      { description: "PDF zoom reset via Ctrl+0" },
    );

    // 4. Open contextual PDF Annotation strip, add a Highlight with attached Note, and pin a standalone Note.
    await cdp.clickButton("View", { exact: true });
    await cdp.clickButton("Annotate PDF", { role: "menuitemcheckbox" });
    await cdp.waitFor(
      `Boolean(document.querySelector('[data-testid="pdf-annotation-strip"]'))`,
      { description: "PDF annotation strip opened" },
    );

    // Select a real text span on page 0 and trigger mouseup so PdfViewer captures the selection.
    await cdp.evaluate(`(() => {
      const spans = Array.from(
        document.querySelectorAll('[data-testid="pdf-page"][data-page-index="0"] [data-testid="pdf-text-span"]'),
      );
      const targetSpan = spans.find((s) => (s.textContent ?? "").includes("Highlight")) ?? spans[0];
      const range = document.createRange();
      range.selectNodeContents(targetSpan);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
      document
        .querySelector('[data-testid="pdf-scroll-container"]')
        ?.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    })()`);

    await cdp.clickButton("Highlight", { exact: true });
    await cdp.waitFor(
      `Boolean(document.querySelector('[data-testid="pdf-annotation"][data-annotation-kind="highlight"]'))`,
      { description: "Highlight annotation created" },
    );

    // Attach a Note to the Highlight.
    await cdp.clickSelector('[data-testid="pdf-annotation"][data-annotation-kind="highlight"]');
    await cdp.clickSelector('[data-testid="pdf-annotation-popover"] textarea[aria-label="Annotation note"]');
    await cdp.typeText("E2E highlight note");
    await cdp.clickButton("Save Note", { exact: true });

    await cdp.waitFor(
      `Boolean(document.querySelector('[data-testid="highlight-note-badge"]'))`,
      { description: "Attached note badge visible on Highlight" },
    );

    // Pin a standalone Note on page 0 inside the visible viewport area.
    await cdp.clickButton("Pin Note", { exact: true });
    await cdp.waitFor(
      `Array.from(document.querySelectorAll('[data-testid="pdf-annotation-strip"] button[aria-pressed="true"]')).some((b) => b.textContent?.trim() === "Pin Note")`,
      { description: "Pin Note tool active" },
    );
    const pinTarget = await cdp.evaluate<Point>(`(() => {
      const scroller = document.querySelector('[data-testid="pdf-scroll-container"]');
      const page = document.querySelector('[data-testid="pdf-page"][data-page-index="0"]');
      const sr = scroller.getBoundingClientRect();
      const pr = page.getBoundingClientRect();
      const visibleTop = Math.max(sr.top + 20, pr.top + 20);
      const visibleBottom = Math.min(sr.bottom - 20, pr.bottom - 20);
      return {
        x: pr.left + pr.width * 0.72,
        y: visibleTop + (visibleBottom - visibleTop) * 0.45,
      };
    })()`);
    await cdp.clickPoint(pinTarget);

    await cdp.clickSelector('[data-testid="pdf-annotation-popover"] textarea[aria-label="Annotation note"]');
    await cdp.typeText("E2E standalone pinned note");
    await cdp.clickButton("Save Note", { exact: true });

    await cdp.waitFor(
      `Boolean(document.querySelector('[data-testid="pdf-annotation"][data-annotation-kind="note"]'))`,
      { description: "Standalone pinned Note created" },
    );

    // 5. Open Bookmarks & Notes drawer and add a Bookmark.
    await cdp.clickButton("View", { exact: true });
    await cdp.clickButton("Bookmarks & Notes", { role: "menuitemcheckbox" });
    await cdp.waitFor(
      `Boolean(document.querySelector('[data-testid="pdf-bookmarks-drawer"]'))`,
      { description: "Bookmarks & Notes drawer opened" },
    );
    await cdp.clickButton("Add Bookmark", { exact: true });
    await cdp.waitFor(
      `document.querySelectorAll('[data-testid="pdf-bookmarks-drawer"] [role="treeitem"]').length >= 1`,
      { description: "Bookmark added to outline tree" },
    );

    // 6. Save to PDF Overlay and verify source .pdf on disk is NOT mutated.
    await cdp.clickButton("File", { exact: true });
    await cdp.clickButton("Save to PDF Overlay", { role: "menuitem" });
    await cdp.waitFor(
      `document.body.innerText.includes("PDF Overlay active")`,
      { description: "PDF Overlay active banner shown" },
    );
    expect(sha256File(pdfPath)).toBe(originalSha256);

    // 7. Embed PDF Overlay into the .pdf file and verify disk mutation.
    await cdp.clickButton("Embed into PDF", { exact: true });
    await cdp.waitFor(
      `!document.body.innerText.includes("PDF Overlay active")`,
      { description: "PDF Overlay banner dismissed after embed" },
    );
    const embeddedSha256 = sha256File(pdfPath);
    expect(embeddedSha256).not.toBe(originalSha256);
    expect(fs.readFileSync(pdfPath).subarray(0, 5).toString("ascii")).toBe("%PDF-");

    // Verify zero CSP violation errors across the entire PDF Document journey.
    expect(await cdp.getCspViolations()).toEqual([]);

    await app.closeCleanly();

    // 8. Reopen the embedded .pdf in a fresh launch and verify Highlight, Note, and Bookmark persist via real PDFium.
    const reopened = await workspace.launch([pdfPath]);
    await waitForPdfPageImage(reopened.cdp, 0, "Reopened embedded PDF rendered");
    await reopened.cdp.waitFor(
      `Boolean(document.querySelector('[data-testid="pdf-annotation"][data-annotation-kind="highlight"]')) && Boolean(document.querySelector('[data-testid="pdf-annotation"][data-annotation-kind="note"]'))`,
      { timeoutMs: 15_000, description: "Embedded Highlight and Note reloaded from PDF" },
    );

    await reopened.cdp.clickButton("View", { exact: true });
    await reopened.cdp.clickButton("Bookmarks & Notes", { role: "menuitemcheckbox" });
    await reopened.cdp.waitFor(
      `document.querySelectorAll('[data-testid="pdf-bookmarks-drawer"] [role="treeitem"]').length >= 1`,
      { description: "Embedded Bookmark reloaded in outline tree" },
    );

    expect(await reopened.cdp.getCspViolations()).toEqual([]);

    await reopened.closeCleanly();
  });

  it("restores unsaved edits from Recovery Cache with non-blocking Save / Discard banner after a simulated crash", async () => {
    workspace = new JazzDocsE2eWorkspace();
    const draftPath = path.join(workspace.docsDir, "crash-draft.md");
    fs.writeFileSync(draftPath, "Initial saved paragraph", "utf8");

    // 1. Launch with real .md file and make unsaved edits.
    const app = await workspace.launch([draftPath]);
    await waitForMarkdownEditorText(
      app.cdp,
      "Initial saved paragraph",
      "Markdown draft loaded",
    );

    await app.cdp.clickSelector(MARKDOWN_EDITOR_SELECTOR);
    await app.cdp.typeText(" — unsaved crash payload");

    await waitForMarkdownEditorText(
      app.cdp,
      "unsaved crash payload",
      "Unsaved edit present in editor",
    );

    // Wait for Recovery Cache snapshot to flush to disk (debounced in App.svelte).
    const recoverySnapshotPath = path.join(workspace.appDataDir, "recovery", "snapshot.json");
    await waitForFile(
      recoverySnapshotPath,
      (buf) => buf.toString("utf8").includes("unsaved crash payload"),
      15_000,
    );
    await sleep(200);

    // 2. Simulate an unclean crash (force-kill without clean shutdown).
    await app.killUncleanly();

    // Confirm disk file still has only the original saved content.
    expect(fs.readFileSync(draftPath, "utf8")).toBe("Initial saved paragraph");

    // 3. Relaunch compiled binary against the same isolated AppData directory.
    const recovered = await workspace.launch();
    await recovered.cdp.waitFor(
      `Boolean(document.querySelector('[data-testid="recovery-banner"]'))`,
      { timeoutMs: 20_000, description: "Recovery Cache banner displayed" },
    );

    const bannerInfo = await recovered.cdp.evaluate<{
      role: string | null;
      text: string;
      hasSave: boolean;
      hasDiscard: boolean;
    }>(`(() => {
      const banner = document.querySelector('[data-testid="recovery-banner"]');
      const buttons = Array.from(banner?.querySelectorAll('button') ?? []).map((b) => (b.textContent ?? "").trim());
      return {
        role: banner?.getAttribute("role") ?? null,
        text: (banner?.textContent ?? "").trim(),
        hasSave: buttons.includes("Save"),
        hasDiscard: buttons.includes("Discard"),
      };
    })()`);
    expect(bannerInfo.role).toBe("status");
    expect(bannerInfo.hasSave).toBe(true);
    expect(bannerInfo.hasDiscard).toBe(true);
    expect(bannerInfo.text).toContain("crash-draft.md");

    await waitForMarkdownEditorText(
      recovered.cdp,
      "unsaved crash payload",
      "Unsaved Markdown content restored from Recovery Cache",
    );

    // Confirm the banner is non-blocking: the user can still edit while it is visible.
    await recovered.cdp.clickSelector(MARKDOWN_EDITOR_SELECTOR);
    await recovered.cdp.typeText(" (edited while banner visible)");
    await waitForMarkdownEditorText(
      recovered.cdp,
      "(edited while banner visible)",
      "Editor remains interactive while recovery banner is displayed",
    );

    // 4. Click Save in the non-blocking recovery banner and verify disk persistence.
    await recovered.cdp.clickButton("Save", { exact: true });
    await recovered.cdp.waitFor(
      `!document.querySelector('[data-testid="recovery-banner"]')`,
      { description: "Recovery banner dismissed after Save" },
    );

    await waitForFile(
      draftPath,
      (buf) => buf.toString("utf8").includes("(edited while banner visible)"),
    );
    const persisted = fs.readFileSync(draftPath, "utf8");
    expect(persisted).toContain("unsaved crash payload");
    expect(persisted).toContain("(edited while banner visible)");

    await recovered.closeCleanly();
  });
});
