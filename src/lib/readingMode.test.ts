import { flushSync } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { withEffects } from "../test/effects.svelte";
import { createFakeAppHost } from "../test/fakeAppHost";
import { createReadingModules } from "../test/readingModules.svelte";

const BOOK = "C:/Docs/book.pdf";
const OTHER = "C:/Docs/other.pdf";
const LOCKED = "C:/Docs/locked.pdf";
const TYPED = { id: "typed", title: "Typed", pageIndex: 0, yPt: null, children: [] };

async function setUp() {
  const app = createFakeAppHost({
    pdfs: {
      [BOOK]: { pages: [{ text: "One" }] },
      [OTHER]: { pages: [{ text: "Two" }] },
      [LOCKED]: { password: "secret", pages: [{ text: "Three" }] },
    },
  });
  const modules = withEffects(() => createReadingModules(app.host));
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

describe("The question about a locked PDF Document", () => {
  async function openLocked() {
    const modules = await setUp();
    await modules.opening.open(LOCKED);
    flushSync();
    const tab = modules.documents.activePdf!;
    const unlock = async (password = "secret") => {
      await modules.opening.unlock(tab, password);
      flushSync();
    };
    return { ...modules, tab, unlock };
  }

  it("waits for the right password", async () => {
    const { reading, unlock } = await openLocked();
    expect(reading.isAsking).toBe(false);
    await unlock("wrong");
    expect(reading.isAsking).toBe(false);
    await unlock();
    expect(reading.isAsking).toBe(true);
  });

  it("stays away when the user turns it off in the View menu while it is locked", async () => {
    const { reading, unlock } = await openLocked();
    reading.toggleAsks();
    await unlock();
    expect(reading.isAsking).toBe(false);
  });

  it("stays away after Don't ask again in another window while it is locked", async () => {
    const { reading, unlock } = await openLocked();
    const other = await anotherWindow();
    other.reading.offer(other.bookId);
    other.reading.dontAskAgain();
    await unlock();
    expect(reading.isAsking).toBe(false);
  });

  it("goes for good when the user shows another tab before it is unlocked", async () => {
    const { reading, documents, bookId, tab, unlock } = await openLocked();
    const unlocked = unlock();
    documents.activate(bookId);
    flushSync();
    await unlocked;
    expect(reading.isAsking).toBe(false);
    documents.activate(tab.id);
    flushSync();
    expect(tab.session.locked).toBe(false);
    expect(reading.isAsking).toBe(false);
  });

  it("goes when the user closes the tab before it is unlocked", async () => {
    const { reading, documents, tab, unlock } = await openLocked();
    const unlocked = unlock();
    documents.close(tab.id);
    flushSync();
    await unlocked;
    expect(documents.activePdf).not.toBeNull();
    expect(reading.isAsking).toBe(false);
  });
});

describe("Starting Reading Mode while JazzDocs asks something", () => {
  it("does nothing until the Close JazzDocs question is answered", async () => {
    const { reading, closing, appWindow, bookId } = await setUp();
    reading.offer(bookId);
    closing.askToCloseWindow();
    reading.start();
    flushSync();
    expect(reading.isOn).toBe(false);
    expect(closing.isAskingToCloseWindow).toBe(true);
    expect(appWindow.fullscreenChanges).toEqual([]);

    closing.cancel();
    flushSync();
    expect(reading.isOn).toBe(false);
    expect(reading.isAsking).toBe(true);
    reading.start();
    expect(reading.isOn).toBe(true);
  });

  it("says why it does not start after a change on disk, until that is resolved", async () => {
    const { reading, documents, shell, appWindow, bookId } = await setUp();
    const { session } = documents.activePdf!;
    reading.offer(bookId);
    session.markExternalChange();
    reading.start();
    flushSync();
    expect(reading.isOn).toBe(false);
    expect(shell.error).toMatch(/changed outside JazzDocs/);
    expect(appWindow.fullscreenChanges).toEqual([]);

    await session.clearOverlay();
    flushSync();
    expect(reading.isOn).toBe(false);
    expect(reading.isAsking).toBe(true);
    reading.start();
    flushSync();
    expect(reading.isOn).toBe(true);
    expect(appWindow.fullscreenChanges).toEqual([true]);
  });

  it("does not wait for an old message", async () => {
    const { reading, host, shell } = await setUp();
    host.showError("The printer is offline");
    reading.start();
    flushSync();
    expect(reading.isOn).toBe(true);
    expect(shell.error).toBeNull();
  });
});

describe("What the user was doing when Reading Mode starts", () => {
  it("keeps the text being typed, and leaves Edit Mode after that", async () => {
    const { reading, documents, shell } = await setUp();
    const { session } = documents.activePdf!;
    session.annotationStripOpen = true;
    shell.onCommit = async () => {
      if (session.annotationStripOpen) session.setBookmarks([TYPED]);
    };
    shell.onLeaveEditMode = () => (session.annotationStripOpen = false);
    reading.start();
    flushSync();
    expect(reading.isOn).toBe(true);
    expect(session.bookmarks).toEqual([TYPED]);
    expect(session.annotationStripOpen).toBe(false);
  });

  it("goes on when Reading Mode does not start", async () => {
    const { reading, documents, closing, shell } = await setUp();
    const { session } = documents.activePdf!;
    session.annotationStripOpen = true;
    const commits = shell.commits;
    closing.askToCloseWindow();
    reading.start();
    closing.cancel();
    session.markExternalChange();
    reading.start();
    expect(session.annotationStripOpen).toBe(true);
    expect(shell.commits).toBe(commits);
  });
});

describe("Leaving Reading Mode", () => {
  it("restores the window, or the full screen that was on before", async () => {
    const { reading, appWindow } = await setUp();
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
    const { reading, closing, documents, appWindow } = await setUp();
    documents.activePdf!.session.setBookmarks([TYPED]);
    reading.start();
    await closing.request({ kind: "window" });
    flushSync();
    expect(closing.isAsking).toBe(true);
    expect(reading.isOn).toBe(false);
    expect(appWindow.isFullscreen).toBe(false);

    closing.cancel();
    flushSync();
    expect(reading.isOn).toBe(false);
    expect(appWindow.fullscreenChanges).toEqual([true, false]);
  });

  it("happens when the PDF Document closes or another one is shown", async () => {
    const { reading, documents, bookId, open, appWindow } = await setUp();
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
    expect(next.appWindow.fullscreenChanges).toEqual([]);
    next.reading.toggleFullscreen();
    next.reading.leave();
    next.reading.start();
    expect(next.appWindow.isFullscreen).toBe(true);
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
    const { reading, bookId, appWindow } = await setUp();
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
