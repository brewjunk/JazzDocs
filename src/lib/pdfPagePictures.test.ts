import { fromPartial } from "@total-typescript/shoehorn";
import { afterEach, describe, expect, it, vi } from "vitest";
import { withEffects } from "../test/effects.svelte";
import { createFakeAppHost } from "../test/fakeAppHost";
import { fakePageDecoding } from "../test/fakePageDecoding";
import { OpenDocuments } from "./openDocuments.svelte";
import type { PdfAnnotationEditing } from "./pdfAnnotationEditing.svelte";
import { paperShape, paperSize } from "./pdfBook";
import type { PdfFormFilling } from "./pdfFormFilling.svelte";
import type { PdfImageEditing } from "./pdfImageEditing.svelte";
import { type BookView, PdfPagePictures } from "./pdfPagePictures.svelte";

const PDF = "C:/Docs/textbook.pdf";
const PAGE_COUNT = 100;

const noMarks = {
  annotations: fromPartial<PdfAnnotationEditing>({ onPage: () => [] }),
  images: fromPartial<PdfImageEditing>({ onPage: () => [] }),
  forms: fromPartial<PdfFormFilling>({ onPage: () => [] }),
};

afterEach(() => {
  vi.unstubAllGlobals();
  Reflect.deleteProperty(URL, "revokeObjectURL");
});

const A4 = { widthPt: 595, heightPt: 842 };

/** The pictures for a book of 100 pages. The test changes `view` to move the book. */
async function picturesAt(spread: number, page = A4, screen = { width: 1600, height: 900 }) {
  const pages = Array.from({ length: PAGE_COUNT }, () => ({ ...page, text: "" }));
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
    turningScale: 1,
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

  it("are rendered for the zoom, those in view first", async () => {
    const { ipc, pictures, view } = await picturesAt(10);
    await pictures.prepare();
    ipc.renderPdfPage.mockClear();
    view.pictureZoom = 2;
    await pictures.prepare();
    expect(ipc.renderPdfPage.mock.calls.map(([, page]) => page)).toEqual([19, 20, 21, 22, 17, 18]);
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
    pictures.useCurl(fromPartial({ forget, setPicture: vi.fn() }));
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

const MB = 1024 * 1024;
const LETTER = { widthPt: 612, heightPt: 792 };
const LANDSCAPE = { widthPt: 842, heightPt: 595 };
const FULL_HD = { width: 1920, height: 1080 };
const UHD = { width: 3840, height: 2160 };

/** A book to zoom. Gives the sizes of all pictures once it rests at a zoom. */
async function zoomableBook(page: typeof A4, screen: typeof UHD, pixelRatio = 1, turningScale = 1) {
  vi.stubGlobal("devicePixelRatio", pixelRatio);
  const { curl, turning, decodable } = fakePageDecoding();
  const css = { width: screen.width / pixelRatio, height: screen.height / pixelRatio };
  const { ipc, pictures, view } = await picturesAt(10, page, css);
  view.turningScale = turningScale;
  const shown = new Map<number, { width: number; height: number }>();
  const render = decodable(ipc.renderPdfPage.getMockImplementation()!);
  ipc.renderPdfPage.mockImplementation(async (...request) => {
    const rendered = await render(...request);
    shown.set(request[1], rendered);
    return rendered as Awaited<ReturnType<typeof ipc.renderPdfPage>>;
  });
  pictures.useCurl(curl);
  await pictures.prepare();
  const sizesAt = async (zoom: number) => {
    view.pictureZoom = zoom;
    view.paper = paperSize(view.shape, css, zoom);
    await pictures.prepare();
    const inView = [shown.get(19)!, shown.get(20)!];
    const all = [...inView, ...turning.values()];
    const bytes = all.reduce((sum, { width, height }) => sum + width * height * 4, 0);
    return { inView, turning, bytes };
  };
  return { sizesAt, view, pictures };
}

describe("The memory for page pictures", () => {
  const zooms = Array.from({ length: 25 }, (_, index) => 1 + index / 8);
  const shapes = [
    ["A4", A4],
    ["Letter", LETTER],
    ["landscape", LANDSCAPE],
    ["very tall", { widthPt: 200, heightPt: 1000 }],
  ] as const;
  const screens = [
    ["Full HD", FULL_HD, 1],
    ["4K", UHD, 1],
    ["4K at 150%", UHD, 1.5],
  ] as const;

  it.each(
    shapes.flatMap(([shape, page]) =>
      screens.map(([name, screen, ratio]) => [shape, name, page, screen, ratio] as const),
    ),
  )("stays within the limit for %s pages on %s", async (_, __, page, screen, ratio) => {
    const { sizesAt } = await zoomableBook(page, screen, ratio);
    for (const zoom of zooms) {
      const { turning, bytes } = await sizesAt(zoom);
      expect(turning.size).toBe(6);
      expect(bytes / MB, `at zoom ${zoom}`).toBeLessThanOrEqual(96);
      // Still a picture that can be recognized.
      expect(Math.min(...[...turning.values()].map(({ height }) => height))).toBeGreaterThan(500);
    }
  });

  it("still stays within the limit when a slow PC lowers the resolution", async () => {
    const { sizesAt } = await zoomableBook(A4, UHD, 1, 0.75);
    expect((await sizesAt(1)).turning.get(20)!.width).toBe(1122);
    // Here the limit asks for less.
    expect((await sizesAt(2)).turning.get(20)!.width).toBe(748);
    expect((await sizesAt(4)).bytes / MB).toBeLessThanOrEqual(96);
  });

  it("changes no picture to another size while a page turns", async () => {
    const { sizesAt, view, pictures } = await zoomableBook(A4, FULL_HD);
    const { turning } = await sizesAt(1);
    const before = new Map(turning);
    Object.assign(view, { turningTo: 11, isMoving: true, turningScale: 0.5, pictureZoom: 2 });
    await pictures.prepare();
    expect(turning).toEqual(before);

    // Not even one that was being prepared when the turn started.
    view.isMoving = false;
    const work = pictures.prepare();
    view.isMoving = true;
    await work;
    expect(turning).toEqual(before);

    view.isMoving = false;
    await pictures.prepare();
    expect(new Set([...turning.values()].map(({ width }) => width))).toEqual(new Set([366]));
  });

  it("goes to the pages in view first", async () => {
    const { inView, turning } = await (await zoomableBook(A4, UHD)).sizesAt(4);
    expect(inView.map(({ width }) => width)).toEqual([2240, 2240]);
    expect(turning.get(20)!.width).toBeLessThan(1496);
    expect(turning.get(20)!.width).toBeGreaterThan(1000);
  });

  it.each([1, 1.2, 1.4])("turns pages as sharp as they rest at zoom %s", async (zoom) => {
    const { inView, turning } = await (await zoomableBook(A4, { width: 3440, height: 1440 })).sizesAt(zoom);
    const widths = [...turning.values()].map(({ width }) => width);
    expect(new Set(widths)).toEqual(new Set([inView[0]!.width]));
  });

  // The sizes are exactly those of the screen, unless a limit asks for less.
  it.each([
    ["A4 on Full HD", A4, FULL_HD, 1, 732, 732],
    ["zoomed A4 on Full HD", A4, FULL_HD, 3.5, 2240, 881],
    ["zoomed A4 on 4K", A4, UHD, 2, 2240, 748],
    ["zoomed Letter on 4K", LETTER, UHD, 3, 2240, 1227],
    ["zoomed landscape on 4K", LANDSCAPE, UHD, 4, 2240, 1885],
  ] as const)("leaves the size as it was with enough room: %s", async (_, page, screen, zoom, shown, turned) => {
    const { inView, turning } = await (await zoomableBook(page, screen)).sizesAt(zoom);
    expect(inView.map(({ width }) => width)).toEqual([shown, shown]);
    expect([19, 20].map((shownPage) => turning.get(shownPage)!.width)).toEqual([turned, turned]);
  });
});
