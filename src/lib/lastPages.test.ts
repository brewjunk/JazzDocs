import { flushSync } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { withEffects } from "../test/effects.svelte";
import { createFakeAppHost } from "../test/fakeAppHost";
import type { FakeIpcOptions } from "../test/fakeIpc";
import { LastPages } from "./lastPages.svelte";
import { OpenDocuments } from "./openDocuments.svelte";

const NOTES = "C:/Docs/notes.md";
const BOOK = "C:/Docs/textbook.pdf";
const PAPER = "C:/Docs/paper.pdf";
const LOCKED = "C:/Docs/locked.pdf";

function setUp(options: FakeIpcOptions = {}) {
  const pages = Array.from({ length: 300 }, (_, i) => ({ text: `Page ${i + 1}` }));
  const app = createFakeAppHost({
    files: { [NOTES]: "# Notes" },
    pdfs: { [BOOK]: { pages }, [PAPER]: { pages }, [LOCKED]: { pages, password: "secret" } },
    ...options,
  });
  const { documents, lastPages } = withEffects(() => {
    const documents = new OpenDocuments(app.host);
    return { documents, lastPages: new LastPages(app.host, documents) };
  });
  const load = async (path: string) => (await documents.load(path))!.id;
  const show = async (path: string) => {
    const id = await load(path);
    documents.activate(id);
    flushSync();
    return id;
  };
  const session = (id: string) => {
    const tab = documents.find(id);
    if (tab?.kind !== "pdf") throw new Error("Not a PDF Document");
    return tab.session;
  };
  const goTo = (id: string, page: number) => {
    session(id).pageNumber = page;
    flushSync();
  };
  return { ...app, documents, lastPages, load, show, session, goTo };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("The last page of a PDF Document", () => {
  it("is stored once, shortly after the user stops moving", async () => {
    const { fake, show, goTo } = setUp();
    const book = await show(BOOK);
    for (const page of [20, 21, 22, 23]) {
      goTo(book, page);
      await vi.advanceTimersByTimeAsync(100);
    }
    expect(fake.lastPageSaves).toEqual([]);
    await vi.advanceTimersByTimeAsync(2000);
    expect(fake.lastPageSaves).toEqual([{ path: BOOK, page: 23 }]);
  });

  it("is stored at once when the tab closes, and found when it opens again right away", async () => {
    const { fake, documents, show, session, goTo } = setUp();
    const book = await show(BOOK);
    goTo(book, 240);
    documents.close(book);
    expect(fake.lastPageSaves).toEqual([{ path: BOOK, page: 240 }]);
    expect(session(await show(BOOK)).pageNumber).toBe(240);
  });

  it("is stored even if the user shows another Document before that", async () => {
    const { fake, show, goTo } = setUp();
    goTo(await show(BOOK), 240);
    await show(NOTES);
    await vi.advanceTimersByTimeAsync(2000);
    expect(fake.lastPageSaves).toEqual([{ path: BOOK, page: 240 }]);
  });

  it("is stored for each PDF Document that the user was in when the window closes", async () => {
    const { fake, host, lastPages, show, load, goTo } = setUp();
    goTo(await show(BOOK), 240);
    goTo(await show(PAPER), 5);
    await load(LOCKED);
    lastPages.storeNow();
    await host.ipc.writesFinished();
    expect(fake.lastPageSaves).toEqual([
      { path: BOOK, page: 240 },
      { path: PAPER, page: 5 },
    ]);
  });

  it("marks a PDF Document as used when it is shown, but not when it only has a tab", async () => {
    const { fake, documents, show, load } = setUp({ initialLastPages: { [BOOK]: 12, [PAPER]: 5 } });
    documents.close(await load(PAPER));
    await show(BOOK);
    await vi.advanceTimersByTimeAsync(2000);
    expect(fake.lastPageSaves).toEqual([{ path: BOOK, page: 12 }]);
  });

  it("is not stored again when it is the same", async () => {
    const { fake, documents, show, goTo } = setUp();
    const book = await show(BOOK);
    goTo(book, 7);
    await vi.advanceTimersByTimeAsync(2000);
    documents.close(book);
    expect(fake.lastPageSaves).toHaveLength(1);
  });

  it("is stored when the tab closes if that failed before", async () => {
    const { fake, documents, shell, show, goTo } = setUp();
    const save = fake.ipc.saveLastPage;
    fake.ipc.saveLastPage = () => Promise.reject(new Error("locked"));
    const book = await show(BOOK);
    goTo(book, 7);
    await vi.advanceTimersByTimeAsync(2000);
    expect(shell.error).toBeNull();

    fake.ipc.saveLastPage = save;
    documents.close(book);
    expect(fake.lastPageSaves).toEqual([{ path: BOOK, page: 7 }]);
  });
});
