import { flushSync } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { withEffects } from "../test/effects.svelte";
import { createFakeAppHost } from "../test/fakeAppHost";
import { createReadingModules } from "../test/readingModules.svelte";
import { OpenDocuments } from "./openDocuments.svelte";
import { RecentDocuments } from "./recentDocuments.svelte";

const BOOK = "C:/Docs/book.pdf";
const OTHER = "C:/Docs/other.pdf";

async function setUp() {
  const app = createFakeAppHost({
    pdfs: { [BOOK]: { pages: [{ text: "One" }] }, [OTHER]: { pages: [{ text: "Two" }] } },
  });
  const modules = withEffects(() => {
    const documents = new OpenDocuments(app.host);
    const recent = new RecentDocuments(app.host.ipc);
    return { documents, ...createReadingModules(app.host, documents, recent) };
  });
  const open = async (path: string) => {
    const { id } = (await modules.documents.load(path))!;
    modules.documents.activate(id);
    flushSync();
    return id;
  };
  return { ...app, ...modules, open, bookId: await open(BOOK) };
}

/** Another window has the same stored choices, but not the state of this one. */
const anotherWindow = setUp;

beforeEach(() => window.localStorage.clear());
afterEach(() => vi.restoreAllMocks());

describe("The question about Reading Mode", () => {
  it("comes when a PDF Document is opened, and goes when the user starts reading", async () => {
    const { reading, bookId } = await setUp();
    expect(reading.isAsking).toBe(false);
    reading.offer(bookId);
    expect(reading.isAsking).toBe(true);
    expect(reading.isOn).toBe(false);

    reading.start();
    expect(reading.isOn).toBe(true);
    expect(reading.isAsking).toBe(false);
    reading.leave();
    expect(reading.isAsking).toBe(false);
  });

  it("goes when the user declines, and comes again with the next PDF Document", async () => {
    const { reading, bookId, open } = await setUp();
    reading.offer(bookId);
    reading.decline();
    expect(reading.isAsking).toBe(false);
    expect(reading.isOn).toBe(false);
    reading.offer(await open(OTHER));
    expect(reading.isAsking).toBe(true);
  });

  it("goes for good when the user shows another tab", async () => {
    const { reading, documents, bookId, open } = await setUp();
    reading.offer(bookId);
    await open(OTHER);
    expect(reading.isAsking).toBe(false);
    documents.activate(bookId);
    flushSync();
    expect(reading.isAsking).toBe(false);
  });

  it("stays away after Don't ask again, in every window, until it is turned on again", async () => {
    const { reading, bookId } = await setUp();
    reading.offer(bookId);
    reading.dontAskAgain();
    expect(reading.isAsking).toBe(false);
    expect(reading.asks).toBe(false);

    const other = await anotherWindow();
    other.reading.offer(other.bookId);
    expect(other.reading.isAsking).toBe(false);

    other.reading.toggleAsks();
    reading.offer(bookId);
    expect(reading.asks).toBe(true);
    expect(reading.isAsking).toBe(true);
  });
});

describe("Leaving Reading Mode", () => {
  it("restores the window, or the full screen that was on before", async () => {
    const { reading, window: appWindow } = await setUp();
    reading.start();
    expect(appWindow.isFullscreen).toBe(true);
    reading.leave();
    expect(appWindow.isFullscreen).toBe(false);

    appWindow.isFullscreen = true;
    reading.start();
    reading.toggleFullscreen();
    expect(appWindow.isFullscreen).toBe(false);
    reading.leave();
    expect(appWindow.isFullscreen).toBe(true);
  });

  it("happens when JazzDocs needs an answer, and does not undo itself afterwards", async () => {
    const { reading, attention, window: appWindow } = await setUp();
    reading.start();
    attention.isNeeded = true;
    flushSync();
    expect(reading.isOn).toBe(false);
    expect(appWindow.isFullscreen).toBe(false);

    attention.isNeeded = false;
    flushSync();
    expect(reading.isOn).toBe(false);
    expect(appWindow.fullscreenChanges).toEqual([true, false]);
  });

  it("happens when the PDF Document closes or another one is shown", async () => {
    const { reading, documents, bookId, open, window: appWindow } = await setUp();
    reading.start();
    await open(OTHER);
    expect(reading.isOn).toBe(false);

    documents.activate(bookId);
    reading.start();
    expect(reading.isOn).toBe(true);
    documents.close(bookId);
    flushSync();
    expect(reading.isOn).toBe(false);
    expect(appWindow.isFullscreen).toBe(false);
  });
});

describe("Reading in the window instead of the full screen", () => {
  it("is remembered for the next time", async () => {
    const { reading } = await setUp();
    reading.start();
    reading.toggleFullscreen();

    const next = await anotherWindow();
    next.reading.start();
    expect(next.window.fullscreenChanges).toEqual([]);
    next.reading.toggleFullscreen();
    next.reading.leave();
    next.reading.start();
    expect(next.window.isFullscreen).toBe(true);
  });
});

describe("Reading Mode without storage", () => {
  it("still works, and keeps the choice about the question for the window", async () => {
    const blocked = () => {
      throw new Error("blocked");
    };
    for (const method of ["getItem", "setItem", "removeItem"] as const) {
      vi.spyOn(Storage.prototype, method).mockImplementation(blocked);
    }
    const { reading, bookId, window: appWindow } = await setUp();
    reading.offer(bookId);
    expect(reading.isAsking).toBe(true);
    reading.start();
    expect(appWindow.isFullscreen).toBe(true);
    reading.toggleFullscreen();
    expect(reading.isOn).toBe(true);
    expect(appWindow.isFullscreen).toBe(false);
    reading.leave();

    reading.dontAskAgain();
    reading.offer(bookId);
    expect(reading.isAsking).toBe(false);
    reading.toggleAsks();
    reading.offer(bookId);
    expect(reading.isAsking).toBe(true);
  });
});
