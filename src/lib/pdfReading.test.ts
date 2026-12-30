import { fromPartial } from "@total-typescript/shoehorn";
import { flushSync } from "svelte";
import { afterEach, describe, expect, it, vi } from "vitest";
import { withEffects } from "../test/effects.svelte";
import { createFakeAppHost } from "../test/fakeAppHost";
import { fakePageDecoding } from "../test/fakePageDecoding";
import * as motion from "./motion";
import { OpenDocuments } from "./openDocuments.svelte";
import type { PdfAnnotationEditing } from "./pdfAnnotationEditing.svelte";
import type { PdfFormFilling } from "./pdfFormFilling.svelte";
import type { PdfImageEditing } from "./pdfImageEditing.svelte";
import { PdfPageCurl } from "./pdfPageCurl";
import { PdfReading } from "./pdfReading.svelte";
import { spreadOfPage } from "./pdfSpreads";

const PDF = "C:/Docs/textbook.pdf";
const LAST = 300;
/** Longer than a turn waits for its pictures before it starts. */
const QUIET_MS = 600;

const noMarks = {
  annotations: fromPartial<PdfAnnotationEditing>({ onPage: () => [] }),
  images: fromPartial<PdfImageEditing>({ onPage: () => [] }),
  forms: fromPartial<PdfFormFilling>({ onPage: () => [] }),
};

/** An open book of 600 pages that rests on a spread, with its pictures ready. */
async function openBook(spread = 0, decoding?: ReturnType<typeof fakePageDecoding>) {
  const pages = Array.from({ length: 600 }, () => ({ widthPt: 595, heightPt: 842, text: "" }));
  const { fake, host } = createFakeAppHost({ pdfs: { [PDF]: { pages } } });
  const documents = withEffects(() => new OpenDocuments(host));
  const tab = documents.find((await documents.load(PDF))!.id);
  if (tab?.kind !== "pdf") throw new Error("Not a PDF Document");
  const { session } = tab;
  const renderPdfPage = decoding?.decodable(host.ipc.renderPdfPage) ?? host.ipc.renderPdfPage;
  const ipc = { ...host.ipc, renderPdfPage };
  const book = withEffects(
    () => new PdfReading({ ipc, session }, noMarks, Math.max(0, spread * 2 - 1)),
  );
  book.resize(1600, 900);
  flushSync();
  const kept = () => pages.filter((_, index) => book.pictureUrl(index) !== null).length;
  await vi.waitFor(() => expect(book.pictureUrl(spread * 2 - (spread === LAST ? 1 : 0))).not.toBeNull());
  await new Promise((resolve) => setTimeout(resolve, 20));

  /** Follows the book until it rests. Says where it stopped, and the most pictures it kept. */
  async function rest() {
    const stops: number[] = [];
    let mostKept = 0;
    let quietSince = performance.now();
    while (performance.now() - quietSince < QUIET_MS) {
      if (book.isTurning) quietSince = performance.now();
      if (book.destination !== stops.at(-1)) stops.push(book.destination);
      mostKept = Math.max(mostKept, kept());
      await new Promise((resolve) => setTimeout(resolve, 4));
    }
    return { stops, mostKept, at: book.destination };
  }
  /** Presses the arrow keys in one go: ">" for the next page, "<" for the previous one. */
  function press(keys: string) {
    for (const key of keys) book.step(key === ">" ? 1 : -1);
  }
  return { fake, book, press, rest };
}

describe("Quick key presses in Reading Mode", () => {
  it.each([
    ["more than three", 0, ">>>>>>", 6],
    ["very many", 0, ">".repeat(40), 40],
    ["back", 60, "<".repeat(10), 50],
    ["mixed, with many waiting", 0, ">>>>>>>><<", 6],
    ["mixed, ending the other way", 20, ">><<<<<", 17],
    ["as many both ways", 20, ">>>><<<<", 20],
    ["past the first page, then on", 1, "<<<<<<>", 1],
    ["past the last page, then back", LAST - 1, ">>>>>><", LAST - 1],
    ["past the last page from further away", LAST - 4, `${">".repeat(20)}<`, LAST - 1],
  ])("turn as many pages: %s", async (_, from, keys, expected) => {
    const { press, rest } = await openBook(from);
    press(keys);
    expect((await rest()).at).toBe(expected);
  });

  it("count while a page is moving, too", async () => {
    const { book, press, rest } = await openBook(20);
    press(">");
    await vi.waitFor(() => expect(book.isTurning).toBe(true));
    press(">>>>>>");
    press("<");
    expect((await rest()).at).toBe(26);
  });

  it("are caught up in a few turns, without loading the pages in between", async () => {
    const { fake, press, rest } = await openBook();
    press(">".repeat(40));
    const { stops, mostKept, at } = await rest();
    expect(at).toBe(40);
    expect(stops.length).toBeLessThanOrEqual(5);
    const between = fake.renderedPdfPages.filter((r) => r.pageIndex > 8 && r.pageIndex < 70);
    expect(between).toEqual([]);
    expect(mostKept).toBeLessThanOrEqual(6);
  });

  it("come after going to a page", async () => {
    const { book, press, rest } = await openBook();
    press(">");
    book.goToPage(100);
    press(">>>>>");
    expect((await rest()).at).toBe(55);
  });

  it("do not pile up while a key is held down", async () => {
    const { book, rest } = await openBook();
    book.step(1);
    for (let i = 0; i < 30; i += 1) book.step(1, true);
    expect((await rest()).at).toBe(2);
  });

  it("count from the page that stays when the user lets go of the next one early", async () => {
    const { book, press, rest } = await openBook(20);
    book.startDrag(1200, 400);
    book.moveDrag(1150, 400, 0);
    book.endDrag(1000);
    press(">>");
    expect((await rest()).at).toBe(22);
  });
});

/** Drags the page from one side to the other, and looks at the book after each step. */
function dragAcross(book: PdfReading, look: () => void) {
  const spread = book.spread;
  // Frames run at once, so that every step shows.
  const frames = vi.spyOn(window, "requestAnimationFrame").mockImplementation((run) => {
    queueMicrotask(() => run(performance.now()));
    return 1;
  });
  return async (direction: 1 | -1) => {
    book.startDrag(800 + direction * 300, 400);
    for (let moved = 20; moved <= 1200; moved += 20) {
      book.moveDrag(800 + direction * (300 - moved), 400, moved);
      await Promise.resolve();
      look();
    }
    frames.mockRestore();
    expect(book.destination).toBe(spread + direction);
  };
}

describe("Dragging the zoomed book", () => {
  function drag(book: PdfReading, dx: number, dy = 0) {
    book.startDrag(800, 400);
    for (let step = 1; step <= 10; step += 1) {
      book.moveDrag(800 + (dx * step) / 10, 400 + (dy * step) / 10, step * 16);
    }
    book.endDrag(160);
  }

  it.each([
    ["forward", -400, 21],
    ["back", 400, 19],
  ])("turns the page %s when its edge can be seen", async (_, dx, expected) => {
    const { book, rest } = await openBook(20);
    book.zoomTo(1.2);
    drag(book, dx);
    expect((await rest()).at).toBe(expected);
    expect(book.zoom).toBe(1.2);
  });

  it("moves the book first when more of the page lies beside the screen", async () => {
    const { book, rest } = await openBook(20);
    book.zoomTo(3);
    drag(book, -400);
    expect(book.pan.x).toBe(-400);
    expect(book.isTurning).toBe(false);
    drag(book, -5000);
    expect(book.destination).toBe(20);
    drag(book, -600);
    expect((await rest()).at).toBe(21);
  });

  it("moves the book up and down, and at the last page", async () => {
    const { book, rest } = await openBook(LAST);
    book.zoomTo(1.2);
    drag(book, 20, -60);
    expect(book.pan.y).toBeLessThan(0);
    drag(book, -400);
    expect((await rest()).at).toBe(LAST);
  });
});

describe("A turn that fades", () => {
  it.each([
    ["from the cover", 0, 1, -0.5, 0],
    ["to the cover", 1, -1, 0, -0.5],
    ["to a single last page", LAST - 1, 1, 0, 0.5],
    ["from a single last page", LAST, -1, 0.5, 0],
  ] as const)("goes %s without sliding", async (_, from, direction, before, after) => {
    const { book } = await openBook(from);
    const seen: Array<{ spread: number; shift: number; opacity: number }> = [];
    await dragAcross(book, () =>
      seen.push({
        spread: book.spread,
        shift: book.shift / book.paper.width,
        opacity: book.fade.book,
      }),
    )(direction);
    const leaving = seen.filter(({ spread }) => spread === from);
    const arriving = seen.filter(({ spread }) => spread !== from);
    expect(new Set(leaving.map(({ shift }) => shift))).toEqual(new Set([before]));
    expect(new Set(arriving.map(({ shift }) => shift))).toEqual(new Set([after]));
    // It changes place while it cannot be seen.
    expect(leaving.at(-1)!.opacity).toBeLessThan(0.05);
    expect(arriving[0]!.opacity).toBeLessThan(0.05);
  });

  it("only fades the pages while the book stays in place", async () => {
    const { book } = await openBook(20);
    const seen: Array<{ shift: number; book: number; pages: number }> = [];
    await dragAcross(book, () => seen.push({ shift: book.shift, ...book.fade }))(1);
    expect(seen.every(({ shift, book: whole }) => shift === 0 && whole === 1)).toBe(true);
    expect(Math.min(...seen.map(({ pages }) => pages))).toBeLessThan(0.05);
  });
});

describe("A turn with the curl", () => {
  it("still slides the book between the cover and the first two pages", async () => {
    // The tests otherwise run as if animations were off.
    const animations = vi.spyOn(motion, "prefersReducedMotion").mockReturnValue(false);
    const draw = vi.fn<PdfPageCurl["draw"]>();
    const curl = { draw, setPicture: vi.fn(), forget: vi.fn(), dispose: vi.fn() };
    const create = vi
      .spyOn(PdfPageCurl, "create")
      .mockReturnValue(fromPartial(curl));
    const { book } = await openBook();
    book.canvas = document.createElement("canvas");
    flushSync();
    // Pictures cannot be decoded here, so the page turns blank.
    await new Promise((resolve) => setTimeout(resolve, 50));
    await dragAcross(book, () => {})(1);
    create.mockRestore();
    animations.mockRestore();
    const shifts = draw.mock.calls.map(([{ center }]) => (center.x - 800) / book.paper.width);
    expect(shifts[0]).toBeCloseTo(-0.5, 1);
    expect(shifts.at(-1)).toBeCloseTo(0, 1);
    expect(new Set(shifts).size).toBeGreaterThan(10);
    expect(shifts).toEqual([...shifts].sort((a, b) => a - b));
    expect(book.fade).toEqual({ pages: 1, book: 1 });
  });
});

describe("A turn on a slow PC", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  /** An open book with the curl, whose frames come when the test says so. */
  async function openCurlingBook() {
    vi.spyOn(motion, "prefersReducedMotion").mockReturnValue(false);
    const decoding = fakePageDecoding();
    const { curl, turning } = decoding;
    vi.spyOn(PdfPageCurl, "create").mockReturnValue(curl);
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((run) => frames.push(run));
    const { fake, book } = await openBook(20, decoding);
    book.canvas = document.createElement("canvas");
    flushSync();

    let now = 1000;
    const settled = () => new Promise((resolve) => setTimeout(resolve, 20));
    await settled();
    /** How wide the pictures of these spreads are, or of all of them. */
    const widths = (spreads?: number[]) => {
      const shown = [...turning].filter(([page]) => spreads?.includes(spreadOfPage(page)) ?? true);
      return [...new Set(shown.map(([, { width }]) => width))];
    };
    /** Runs the frames until the page rests. Says how wide the pictures were in each of them. */
    async function finish(gap: number, spreads?: number[]) {
      const seen = new Set<number>();
      while (frames.length > 0) {
        frames.shift()!((now += gap));
        for (const width of widths(spreads)) seen.add(width);
        await Promise.resolve();
      }
      await settled();
      return [...seen];
    }
    async function turnPage(gap: number) {
      book.step(1);
      await vi.waitFor(() => expect(frames).toHaveLength(1));
      return finish(gap);
    }
    return { fake, book, frames, widths, finish, turnPage, settled };
  }

  it("makes the next turns use smaller pictures, and leaves the resting pages sharp", async () => {
    const { fake, book, widths, turnPage } = await openCurlingBook();
    const at = (scale: number) => [Math.round(book.paper.width * scale)];
    const full = widths();
    // It never changes while a page turns.
    expect(await turnPage(40)).toEqual(full);
    expect(widths()).toEqual(at(0.75));
    expect(await turnPage(40)).toEqual(at(0.75));
    expect(await turnPage(40)).toEqual(at(0.5));
    expect(widths()).toEqual(at(0.5));
    expect(book.destination).toBe(23);
    expect(new Set(fake.renderedPdfPages.map(({ pixelWidth }) => pixelWidth)).size).toBe(1);
  });

  it("uses smaller pictures at once when the next turn already waits", async () => {
    const { book, frames, widths, finish } = await openCurlingBook();
    book.step(1);
    book.step(1);
    await vi.waitFor(() => expect(frames).toHaveLength(1));
    await finish(60);
    // The second turn is about to start.
    await vi.waitFor(() => expect(frames).toHaveLength(1));
    const smaller = [Math.round(book.paper.width * 0.75)];
    expect(widths([21, 22])).toEqual(smaller);
    expect(await finish(16, [21, 22])).toEqual(smaller);
    expect(book.destination).toBe(22);
  });

  it("changes nothing on a PC that keeps up, or while the user holds a page", async () => {
    const { book, frames, widths, finish, turnPage } = await openCurlingBook();
    const full = widths();
    await turnPage(16);
    book.startDrag(1100, 400);
    for (let x = 1090; x > 700; x -= 10) {
      book.moveDrag(x, 400, 0);
      await finish(300);
    }
    book.endDrag(1000);
    await finish(16);
    expect(widths()).toEqual(full);
    // Nothing is drawn while the user reads.
    expect(frames).toEqual([]);
  });
});
