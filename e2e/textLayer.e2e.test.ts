import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { JazzDocsE2eWorkspace } from "./appHarness";
import type { CdpClient, Point } from "./cdpClient";
import { buildDensePdfBytes, DENSE_PDF, densePdfWord, PAGE_WIDTH_PT } from "./pdfFixture";

const SCROLL_STEPS = 5;

async function openDensePdf(workspace: JazzDocsE2eWorkspace) {
  const pdfPath = path.join(workspace.docsDir, "dense.pdf");
  fs.writeFileSync(pdfPath, buildDensePdfBytes(4));
  const app = await workspace.launch([pdfPath]);
  await waitForSettledTextLayer(app.cdp);
  return app;
}

/**
 * Waits until at least 2,000 spans are shown, every page on screen has its text, and the page has
 * stopped laying out. The text arrives one page at a time, so a pause does not mean it is all there.
 */
async function waitForSettledTextLayer(cdp: CdpClient): Promise<void> {
  await cdp.waitFor(
    `document.querySelectorAll('[data-testid="pdf-text-span"]').length >= 2000 &&
      Array.from(document.querySelectorAll('[data-testid="pdf-page"]')).every((page) =>
        page.querySelector('[data-testid="pdf-text-span"]'))`,
    { timeoutMs: 60_000, description: "at least 2,000 text spans, and text on every page" },
  );
  let previous = -1;
  await expect
    .poll(
      async () => {
        const current = await cdp.getLayoutCount();
        const settled = current === previous;
        previous = current;
        return settled;
      },
      { timeout: 60_000, interval: 500 },
    )
    .toBe(true);
}

interface HorizontalExtent {
  leftPt: number;
  rightPt: number;
}

/** Where the PDF itself draws characters `from` to `to` of a word on the first page. */
function drawnExtent(column: number, from: number, to: number): HorizontalExtent {
  const wordLeft = DENSE_PDF.marginPt + column * DENSE_PDF.columnStepPt;
  return {
    leftPt: wordLeft + from * DENSE_PDF.charWidthPt,
    rightPt: wordLeft + to * DENSE_PDF.charWidthPt,
  };
}

/** Allows for the blank edges of a letter, and for proportional letters in the text layer. */
function expectAligned(actual: HorizontalExtent, expected: HorizontalExtent, what: string) {
  const tolerancePt = DENSE_PDF.charWidthPt;
  expect(Math.abs(actual.leftPt - expected.leftPt), `${what} left`).toBeLessThan(tolerancePt);
  expect(Math.abs(actual.rightPt - expected.rightPt), `${what} right`).toBeLessThan(tolerancePt);
}

/** Script defining `extentPt(rect)`: a client rect's extent in points on the first page. */
const EXTENT_PT = `
  const pageRect = document
    .querySelector('[data-testid="pdf-page"][data-page-index="0"]')
    .getBoundingClientRect();
  const toPt = (x) => ((x - pageRect.left) / pageRect.width) * ${PAGE_WIDTH_PT};
  const extentPt = (rect) => ({ leftPt: toPt(rect.left), rightPt: toPt(rect.right) });
`;

function elementExtent(cdp: CdpClient, selector: string): Promise<HorizontalExtent> {
  return cdp.waitFor<HorizontalExtent | null>(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    ${EXTENT_PT}
    return extentPt(el.getBoundingClientRect());
  })()`);
}

describe("Compiled-Binary PDF Text Layer Suite", () => {
  let workspace: JazzDocsE2eWorkspace | null = null;

  afterEach(async () => {
    await workspace?.dispose();
    workspace = null;
  });

  it("scrolls pages already on screen without re-measuring their text or freezing", async () => {
    workspace = new JazzDocsE2eWorkspace();
    const app = await openDensePdf(workspace);
    const { cdp } = app;

    const layoutsBefore = await cdp.getLayoutCount();
    const scroll = await cdp.evaluate<{
      scrolledPx: number;
      samePages: boolean;
      measuredTexts: number;
      freezesMs: number[];
    }>(`(async () => {
      const shownPages = () => Array.from(
        document.querySelectorAll('[data-testid="pdf-page"]'),
        (p) => p.dataset.pageIndex,
      ).join();
      let measuredTexts = 0;
      const canvas = OffscreenCanvasRenderingContext2D.prototype;
      const measureText = canvas.measureText;
      canvas.measureText = function (text) {
        measuredTexts += 1;
        return measureText.call(this, text);
      };
      const freezesMs = [];
      // The browser reports a "longtask" for anything that blocks the UI for over 50 ms.
      const observer = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) freezesMs.push(entry.duration);
      });
      observer.observe({ type: "longtask" });

      const scroller = document.querySelector('[data-testid="pdf-scroll-container"]');
      const startTop = scroller.scrollTop;
      const startPages = shownPages();
      for (let i = 0; i < ${SCROLL_STEPS}; i++) {
        scroller.scrollTop += 60;
        await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 50)));
      }
      await new Promise((r) => setTimeout(r, 500));
      observer.disconnect();
      canvas.measureText = measureText;
      return {
        scrolledPx: scroller.scrollTop - startTop,
        samePages: shownPages() === startPages,
        measuredTexts,
        freezesMs,
      };
    })()`);
    const layouts = (await cdp.getLayoutCount()) - layoutsBefore;

    expect(scroll.scrolledPx).toBe(SCROLL_STEPS * 60);
    expect(scroll.samePages).toBe(true);
    expect(scroll.measuredTexts).toBe(0);
    // A few layouts per step are normal; re-measuring costs at least one per span.
    expect(layouts).toBeLessThan(SCROLL_STEPS * 10);
    expect(scroll.freezesMs).toEqual([]);

    await app.closeCleanly();
  });

  it("keeps selection, copy, Highlights and search on the text at several zoom levels", async () => {
    workspace = new JazzDocsE2eWorkspace();
    const app = await openDensePdf(workspace);
    const { cdp } = app;
    const zoomPercent = () =>
      cdp.evaluate<number>(
        `Number(document.querySelector('[data-testid="pdf-viewer-viewport"]').dataset.zoom)`,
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
      `Boolean(document.querySelector('[data-testid="pdf-annotation-strip"]')) &&
        document.getAnimations().length === 0`,
      { description: "PDF annotation strip opened and at rest" },
    );

    const seenZooms = new Set<number>();
    for (const [row, wheelDelta] of [0, 480, -960].entries()) {
      if (wheelDelta !== 0) {
        const before = await zoomPercent();
        const center = await cdp.evaluate<Point>(`(() => {
          const r = document
            .querySelector('[data-testid="pdf-scroll-container"]')
            .getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        })()`);
        await cdp.ctrlWheel(center, wheelDelta);
        await expect.poll(zoomPercent).not.toBe(before);
        await waitForSettledTextLayer(cdp);
      }
      const zoom = await zoomPercent();
      seenZooms.add(zoom);

      // Every stem, so both narrow and wide letters are checked.
      for (const column of [0, 3, 6, 9]) {
        const word = densePdfWord(0, row, column);
        const selected = await cdp.evaluate<{ copied: string; extent: HorizontalExtent }>(`(() => {
          const span = Array.from(document.querySelectorAll('[data-testid="pdf-text-span"]'))
            .find((s) => s.textContent.trim() === ${JSON.stringify(word)});
          getSelection().selectAllChildren(span);
          ${EXTENT_PT}
          return {
            copied: getSelection().toString().trim(),
            extent: extentPt(getSelection().getRangeAt(0).getBoundingClientRect()),
          };
        })()`);
        expect(selected.copied).toBe(word);
        expectAligned(selected.extent, drawnExtent(column, 0, word.length), `${word} at ${zoom}%`);
      }

      // Highlight only the letters before the digits: a Highlight on part of a word takes
      // its position from the text layer, while one on a whole word does not.
      const word = densePdfWord(0, row, 9);
      const stem = word.replace(/\d+$/, "");
      await cdp.evaluate(`(() => {
        const span = Array.from(document.querySelectorAll('[data-testid="pdf-text-span"]'))
          .find((s) => s.textContent.trim() === ${JSON.stringify(word)});
        getSelection().setBaseAndExtent(span.firstChild, 0, span.firstChild, ${stem.length});
        document
          .querySelector('[data-testid="pdf-scroll-container"]')
          .dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
      })()`);
      await cdp.clickButton("Highlight", { exact: true });
      expectAligned(
        await elementExtent(cdp, `[data-annotation-kind="highlight"][aria-label*="${stem}"]`),
        drawnExtent(9, 0, stem.length),
        `Highlight at ${zoom}%`,
      );
      // Return to plain selection for the next zoom level.
      await cdp.clickButton("Close annotation popover", { exact: true });

      await cdp.pressShortcut("f", { ctrl: true });
      await cdp.clickSelector('input[aria-label="Find"]');
      await cdp.typeText(word);
      expectAligned(
        await elementExtent(cdp, '[data-testid="pdf-search-match"][data-active="true"]'),
        drawnExtent(9, 0, word.length),
        `search match at ${zoom}%`,
      );
      await cdp.clickButton("Close find bar", { exact: true });
      await cdp.evaluate(
        `document.querySelector('[data-testid="pdf-scroll-container"]').scrollTop = 0`,
      );
    }
    expect(seenZooms.size).toBe(3);

    await app.closeCleanly();
  });
});
