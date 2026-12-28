import { afterEach, describe, expect, it, vi } from "vitest";
import { withEffects } from "../test/effects.svelte";
import { createFakeAppHost } from "../test/fakeAppHost";
import { OpenDocuments } from "./openDocuments.svelte";
import type { PdfAnnotationEditing } from "./pdfAnnotationEditing.svelte";
import { paperShape, paperSize } from "./pdfBook";
import type { PdfFormFilling } from "./pdfFormFilling.svelte";
import type { PdfImageEditing } from "./pdfImageEditing.svelte";
import type { PdfPageCurl } from "./pdfPageCurl";
import { type BookView, PdfPagePictures } from "./pdfPagePictures.svelte";

const PDF = "C:/Docs/textbook.pdf";
const PAGE_COUNT = 100;

const noMarks = {
  annotations: { onPage: () => [] } as unknown as PdfAnnotationEditing,
  images: { onPage: () => [] } as unknown as PdfImageEditing,
  forms: { onPage: () => [] } as unknown as PdfFormFilling,
};

afterEach(() => {
  Reflect.deleteProperty(URL, "revokeObjectURL");
});

/** The pictures for a book of 100 pages. The test changes `view` to move the book. */
async function picturesAt(spread: number) {
  const pages = Array.from({ length: PAGE_COUNT }, () => ({
    widthPt: 595,
    heightPt: 842,
    text: "",
  }));
  const { fake, host } = createFakeAppHost({ pdfs: { [PDF]: { pages } } });
  const documents = withEffects(() => new OpenDocuments(host));
  const tab = documents.find((await documents.load(PDF))!.id);
  if (tab?.kind !== "pdf") throw new Error("Not a PDF Document");

  const asked: number[] = [];
  const released: string[] = [];
  const render = fake.ipc.renderPdfPage.bind(fake.ipc);
  const ipc = {
    ...fake.ipc,
    renderPdfPage: vi.fn(async (docId: string, pageIndex: number, pixelWidth: number) => {
      asked.push(pageIndex);
      const page = await render(docId, pageIndex, pixelWidth);
      return { ...page, dataUrl: `blob:page-${pageIndex}` };
    }),
  };
  // jsdom does not have it.
  URL.revokeObjectURL = (url) => void released.push(url);

  const screen = { width: 1600, height: 900 };
  const shape = paperShape(pages);
  const view: BookView = {
    screen,
    shape,
    paper: paperSize(shape, screen, 1),
    pictureZoom: 1,
    spread,
    destination: spread,
    turningTo: null,
    isMoving: false,
    goal: null,
    waitingFor: null,
  };
  const pictures = new PdfPagePictures(
    { ipc, session: tab.session },
    noMarks,
    () => view,
    () => {},
  );
  const kept = () => pages.flatMap((_, page) => (pictures.url(page) === null ? [] : [page]));
  return { ipc, view, pictures, asked, released, kept };
}

describe("The page pictures of Reading Mode", () => {
  it("come for the pages in view first, then the next and then the previous ones", async () => {
    const { pictures, asked } = await picturesAt(10);
    await pictures.prepare();
    expect(asked).toEqual([19, 20, 21, 22, 17, 18]);
  });

  it("are rendered once", async () => {
    const { pictures, asked } = await picturesAt(10);
    await pictures.prepare();
    await pictures.prepare();
    expect(asked).toHaveLength(6);
  });

  it("are given up when the book has moved on", async () => {
    const { pictures, view, asked, released, kept } = await picturesAt(10);
    await pictures.prepare();
    asked.length = 0;
    view.spread = view.destination = 11;
    await pictures.prepare();
    expect(asked).toEqual([23, 24]);
    expect(kept()).toEqual([19, 20, 21, 22, 23, 24]);
    expect(released).toEqual(["blob:page-17", "blob:page-18"]);
  });

  it("come only for the page the user goes to, not for those around it", async () => {
    const { pictures, view, asked, kept } = await picturesAt(10);
    view.goal = view.turningTo = 40;
    await pictures.prepare();
    expect(asked).toEqual([19, 20, 79, 80]);
    expect(kept()).toEqual([19, 20, 79, 80]);
  });

  it("come for the next waiting turn, not for the pages in between", async () => {
    const { pictures, view, asked } = await picturesAt(10);
    view.turningTo = 11;
    view.waitingFor = 30;
    await pictures.prepare();
    expect(asked).toEqual([19, 20, 21, 22, 59, 60]);
  });

  it("are rendered for the zoom only when they are in view", async () => {
    const { ipc, pictures, view } = await picturesAt(10);
    await pictures.prepare();
    ipc.renderPdfPage.mockClear();
    view.pictureZoom = 2;
    await pictures.prepare();
    expect(ipc.renderPdfPage.mock.calls.map(([, page]) => page)).toEqual([19, 20]);
  });

  it("are not asked for again and again when a page cannot be rendered", async () => {
    const { ipc, pictures, kept } = await picturesAt(10);
    ipc.renderPdfPage.mockRejectedValue(new Error("Damaged page"));
    await pictures.prepare();
    await pictures.prepare();
    expect(ipc.renderPdfPage).toHaveBeenCalledTimes(6);
    expect(kept()).toEqual([]);
    // The page then turns blank, instead of never.
    expect(pictures.isReady([10])).toBe(true);
  });

  it("are all given up when Reading Mode ends", async () => {
    const { pictures, released, kept } = await picturesAt(10);
    const forget = vi.fn();
    pictures.useCurl({ forget, setPicture: vi.fn() } as unknown as PdfPageCurl);
    await pictures.prepare();
    pictures.dispose();
    expect(kept()).toEqual([]);
    expect(released).toHaveLength(6);
    expect(forget.mock.calls.flat().sort()).toEqual([17, 18, 19, 20, 21, 22]);
  });

  it("are given up when they arrive after Reading Mode has ended", async () => {
    const { pictures, asked, released, kept } = await picturesAt(10);
    const work = pictures.prepare();
    pictures.dispose();
    await work;
    expect(asked).toEqual([19]);
    expect(released).toEqual(["blob:page-19"]);
    expect(kept()).toEqual([]);
  });
});
