import { flushSync } from "svelte";
import { describe, expect, it } from "vitest";
import { withEffects } from "../test/effects.svelte";
import { createFakeAppHost } from "../test/fakeAppHost";
import { limitScrolling } from "../test/scrolling";
import { OpenDocuments } from "./openDocuments.svelte";
import { PdfPageView } from "./pdfPageView.svelte";

const PDF = "C:/Docs/slides.pdf";
const HEIGHT = 950;

type Size = [widthPt: number, heightPt: number];

const slides = (count: number): Size[] => Array.from({ length: count }, () => [720, 540]);

/** A page view with a page area that stops at the end of its content. */
async function setUp(sizes: Size[]) {
  const resize = limitScrolling(HEIGHT);
  const { host } = createFakeAppHost({
    pdfs: { [PDF]: { pages: sizes.map(([widthPt, heightPt]) => ({ widthPt, heightPt, text: "" })) } },
  });
  const documents = withEffects(() => new OpenDocuments(host));
  const tab = documents.find((await documents.load(PDF))!.id);
  if (tab?.kind !== "pdf") throw new Error("Not a PDF Document");
  const { session } = tab;
  const view = withEffects(() => new PdfPageView({ ipc: host.ipc, session }, () => null));

  /** Shows a new page area, as the viewer does after Reading Mode. */
  function showArea(): HTMLDivElement {
    const area = document.createElement("div");
    area.dataset.testid = "pdf-scroll-container";
    const stage = area.appendChild(document.createElement("div"));
    stage.style.height = `${view.layout.totalHeight}px`;
    area.addEventListener("scroll", view.handleScroll);
    view.scrollContainer = area;
    flushSync();
    return area;
  }
  /** Starts Reading Mode, reads these pages, and leaves it on the last one. */
  async function read(...pageNumbers: number[]): Promise<HTMLDivElement> {
    view.lend();
    view.scrollContainer = null;
    flushSync();
    for (const page of pageNumbers) view.pageRead(page - 1);
    const area = showArea();
    view.takeBack(pageNumbers.at(-1)! - 1);
    await settled();
    return area;
  }
  const area = showArea();
  await settled();
  return { view, session, resize, area, read };
}

/** Scroll events come later than the scrolling. */
async function settled(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 5));
  flushSync();
}

describe("Coming back from Reading Mode", () => {
  it.each<[string, Size[], number]>([
    ["a last page shorter than the page area", slides(40), 40],
    ["one page", slides(1), 1],
    ["pages of different sizes", [[595, 842], [595, 842], [842, 595], [300, 100]], 4],
    ["short pages that all fit", Array.from({ length: 5 }, (): Size => [300, 60]), 4],
  ])("stays on the page that was read, with %s", async (_, sizes, page) => {
    const { view, session, read } = await setUp(sizes);
    await read(1, page);
    expect(view.shownPageNumber).toBe(page);
    expect(view.location()?.pageIndex).toBe(page - 1);
    expect(session.pageNumber).toBe(page);

    // Reading Mode starts there again, and leaving it at once changes nothing.
    await read(page);
    expect(view.shownPageNumber).toBe(page);
  });

  it("follows the page again as soon as the user scrolls", async () => {
    const { view, read } = await setUp(slides(40));
    const area = await read(1, 40);
    expect(view.shownPageNumber).toBe(40);
    area.scrollTop -= 5;
    await settled();
    expect(view.shownPageNumber).toBe(39);
  });

  it("returns to exactly where it was from the pages where the user started", async () => {
    const { view, session, area, read } = await setUp(slides(40));
    area.scrollTop = 1700;
    await settled();
    const page = view.shownPageNumber!;
    expect(page).toBe(3);
    const next = await read(2, 4, 2);
    expect(next.scrollTop).toBe(1700);
    expect(view.shownPageNumber).toBe(page);
    expect(session.pageNumber).toBe(page);
  });

  it("gets there once the window is small again after the full screen", async () => {
    const { view, resize, area, read } = await setUp(slides(40));
    area.scrollTop = 1e9;
    await settled();
    const end = area.scrollTop;
    const page = view.shownPageNumber;
    view.scrollContainer = null;
    flushSync();
    resize(1400);
    const next = await read(page!);
    expect(next.scrollTop).toBeLessThan(end);
    resize(HEIGHT);
    await settled();
    expect(next.scrollTop).toBe(end);
    expect(view.shownPageNumber).toBe(page);
  });

  it("keeps the page when the window grows", async () => {
    const { view, resize, read } = await setUp(slides(40));
    await read(1, 40);
    resize(1400);
    await settled();
    expect(view.shownPageNumber).toBe(40);
  });

  it("keeps the page when the scroll event comes before the new size", async () => {
    const { view, read } = await setUp(slides(40));
    const area = await read(1, 40);
    Object.defineProperty(area, "clientHeight", { value: 1400 });
    area.scrollTop -= 450;
    await settled();
    expect(view.shownPageNumber).toBe(40);
  });
});
