import { flushSync } from "svelte";
import { describe, expect, it, vi } from "vitest";
import { withEffects } from "../test/effects.svelte";
import { createFakeAppHost } from "../test/fakeAppHost";
import type { FakeIpcOptions } from "../test/fakeIpc";
import { createReadingModules } from "../test/readingModules.svelte";

const A = "C:/Docs/a.md";
const B = "C:/Docs/b.md";
const COPY = "C:/Docs/copy.md";
const PDF = "C:/Docs/spec.pdf";
const WINDOW = { kind: "window" } as const;

async function setUp(paths: string[], options: FakeIpcOptions = {}) {
  const app = createFakeAppHost({
    files: { [A]: "# A", [B]: "# B" },
    pdfs: { [PDF]: { pages: [{ text: "Page 1" }] } },
    ...options,
  });
  const modules = withEffects(() => createReadingModules(app.host));
  const { documents } = modules;
  for (const path of paths) documents.activate((await documents.load(path))!.id);
  const edit = (path: string, content: string) => {
    const tab = documents.findByPath(path);
    if (tab?.kind !== "markdown") throw new Error(`${path} is not open`);
    tab.content = content;
    return { kind: "tab", tabId: tab.id } as const;
  };
  return { ...app, ...modules, edit };
}

describe("Closing a Document", () => {
  it("stores the last page of a PDF Document before the window closes", async () => {
    const { closing, documents, fake } = await setUp([PDF]);
    flushSync();
    documents.activePdf!.session.pageNumber = 7;
    await closing.request(WINDOW);
    await vi.waitFor(() => expect(fake.windowActions).toEqual(["close"]));
    expect(fake.lastPageSaves).toEqual([{ path: PDF, page: 7 }]);
  });

  it("closes at once without unsaved changes", async () => {
    const { closing, documents } = await setUp([A]);
    await closing.request({ kind: "tab", tabId: documents.activeId! });
    expect(documents.all).toHaveLength(0);
    expect(closing.isAsking).toBe(false);
  });

  it("asks about unsaved changes and keeps the Document when the user cancels", async () => {
    const { closing, documents, edit } = await setUp([A]);
    await closing.request(edit(A, "# Changed"));
    expect(closing.unsavedTabs.map((t) => t.title)).toEqual(["a.md"]);
    closing.cancel();
    expect(closing.isAsking).toBe(false);
    expect(documents.all).toHaveLength(1);
  });

  it("saves, saves a copy or drops the changes, as the user chooses", async () => {
    const saved = await setUp([A]);
    await saved.closing.request(saved.edit(A, "# Changed"));
    await saved.closing.saveNow();
    expect(saved.fake.savedFiles[A]).toBe("# Changed");
    expect(saved.documents.all).toHaveLength(0);

    const copied = await setUp([A], { nextSavePath: COPY });
    await copied.closing.request(copied.edit(A, "# Changed"));
    await copied.closing.saveCopy();
    expect(copied.fake.savedFiles).toMatchObject({ [A]: "# A", [COPY]: "# Changed" });
    expect(copied.documents.all).toHaveLength(0);

    const dropped = await setUp([A]);
    await dropped.closing.request(dropped.edit(A, "# Changed"));
    dropped.closing.ignoreChanges();
    expect(dropped.fake.savedFiles[A]).toBe("# A");
    expect(dropped.documents.all).toHaveLength(0);
  });

  it("stops asking when the Document closes another way", async () => {
    const { closing, documents, edit } = await setUp([A]);
    const target = edit(A, "# Changed");
    await closing.request(target);
    documents.close(target.tabId);
    expect(closing.isAsking).toBe(false);
  });

  it("keeps the Document open when saving it fails", async () => {
    const { closing, documents, edit, fake, shell } = await setUp([A]);
    fake.ipc.saveMarkdownDocument = () => Promise.reject(new Error("disk full"));
    await closing.request(edit(A, "# Changed"));
    await closing.saveNow();
    expect(documents.all).toHaveLength(1);
    expect(shell.error).toBe("disk full");
    expect(closing.isAsking).toBe(false);
    expect(closing.isBusy).toBe(false);
  });

  it("saves without asking when Auto-Save is on", async () => {
    const { closing, documents, preferences, edit, fake } = await setUp([A]);
    preferences.use({ theme: "light", reopenLastSession: false, autoSave: true });
    await closing.request(edit(A, "# Changed"));
    expect(fake.savedFiles[A]).toBe("# Changed");
    expect(documents.all).toHaveLength(0);
  });

  it("asks about text the user was still typing into a PDF Document", async () => {
    const { closing, documents, shell } = await setUp([PDF]);
    const { session } = documents.activePdf!;
    shell.onCommit = async () =>
      session.setBookmarks([{ id: "b", title: "Typed", pageIndex: 0, yPt: null, children: [] }]);
    await closing.request({ kind: "tab", tabId: documents.activeId! });
    expect(closing.unsavedTabs).toHaveLength(1);
  });
});

describe("Closing a PDF Document that was changed in Reading Mode", () => {
  async function changeInReadingMode(autoSave: boolean) {
    const app = await setUp([A, PDF]);
    app.preferences.use({ theme: "light", reopenLastSession: false, autoSave });
    const tab = app.documents.activePdf!;
    app.reading.start();
    flushSync();
    tab.session.setBookmarks([
      { id: "b", title: "New", pageIndex: 0, yPt: null, children: [] },
    ]);
    flushSync();
    return { ...app, tab };
  }

  it("asks about a copy first while Auto-Save waits, also from another tab", async () => {
    const { closing, copyQuestion, documents, fake, reading, tab } =
      await changeInReadingMode(true);
    documents.activate(documents.findByPath(A)!.id);
    await closing.request(WINDOW);
    expect(copyQuestion.shownTab?.id).toBe(tab.id);
    expect(reading.isOn).toBe(false);
    expect(closing.isAsking).toBe(false);
    expect(closing.isClosing).toBe(false);
    expect(fake.savedPdfOverlays).toEqual([]);

    copyQuestion.editOriginal();
    await closing.request({ kind: "tab", tabId: tab.id });
    expect(fake.savedPdfOverlays).toHaveLength(1);
    expect(documents.find(tab.id)).toBeUndefined();
  });

  it("asks about a copy when the user wants to save the unsaved changes", async () => {
    const { closing, copyQuestion, documents, fake, tab } = await changeInReadingMode(false);
    await closing.request(WINDOW);
    expect(closing.unsavedTabs.map((t) => t.id)).toEqual([tab.id]);
    await closing.saveNow();
    expect(copyQuestion.shownTab?.id).toBe(tab.id);
    expect(closing.isAsking).toBe(false);
    expect(documents.all).toHaveLength(2);
    expect(fake.embeddedPdfDocuments).toEqual([]);
  });
});

describe("The Close JazzDocs question", () => {
  it("leaves everything open when the user says no", async () => {
    const { closing, documents, fake } = await setUp([A]);
    closing.askToCloseWindow();
    expect(closing.isAskingToCloseWindow).toBe(true);
    expect(closing.isAsking).toBe(true);
    closing.cancel();
    expect(closing.isAskingToCloseWindow).toBe(false);
    expect(closing.isAsking).toBe(false);
    expect(documents.all).toHaveLength(1);
    expect(fake.windowActions).toEqual([]);
  });

  it("closes the window when the user says yes", async () => {
    const { closing, fake } = await setUp([A]);
    closing.askToCloseWindow();
    await closing.closeWindowAsConfirmed();
    expect(closing.isAskingToCloseWindow).toBe(false);
    await vi.waitFor(() => expect(fake.windowActions).toEqual(["close"]));
  });

  it("is followed by the one about unsaved changes", async () => {
    const { closing, edit, fake } = await setUp([A]);
    edit(A, "# Changed");
    closing.askToCloseWindow();
    expect(closing.unsavedTabs).toEqual([]);
    await closing.closeWindowAsConfirmed();
    expect(closing.isAskingToCloseWindow).toBe(false);
    expect(closing.unsavedTabs.map((t) => t.title)).toEqual(["a.md"]);
    expect(fake.windowActions).toEqual([]);
  });

  it("is on top of the one about unsaved changes, so No only answers this one", async () => {
    const { closing, edit } = await setUp([A]);
    closing.askToCloseWindow();
    await closing.request(edit(A, "# Changed"));
    closing.cancel();
    expect(closing.isAskingToCloseWindow).toBe(false);
    expect(closing.unsavedTabs).toHaveLength(1);
    closing.cancel();
    expect(closing.isAsking).toBe(false);
  });
});

describe("Closing the window", () => {
  it("asks about every Document with unsaved changes", async () => {
    const { closing, edit, fake } = await setUp([A, B, PDF]);
    edit(A, "# Changed");
    edit(B, "# Changed too");
    await closing.request(WINDOW);
    expect(closing.unsavedTabs.map((t) => t.title)).toEqual(["a.md", "b.md"]);
    expect(closing.isClosing).toBe(false);
    expect(fake.windowActions).toEqual([]);
  });

  it("marks the shutdown as clean only after the last write", async () => {
    const { closing, host, fake } = await setUp([A]);
    const steps: string[] = [];
    let finishWrite!: () => void;
    fake.ipc.saveRecoverySnapshot = () =>
      new Promise<void>((resolve) => {
        finishWrite = () => {
          steps.push("written");
          resolve();
        };
      });
    fake.ipc.markCleanShutdown = async () => {
      steps.push("clean");
    };
    void host.ipc.saveRecoverySnapshot({ version: 1, activeTabId: null, tabs: [] });

    await closing.request(WINDOW);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(closing.isClosing).toBe(true);
    expect(fake.windowActions).toEqual([]);

    finishWrite();
    await vi.waitFor(() => expect(fake.windowActions).toEqual(["close"]));
    expect(steps).toEqual(["written", "clean"]);
  });

  it("holds Windows back until everything is saved, even if the shutdown cannot be marked", async () => {
    const { closing, fake } = await setUp([A]);
    fake.ipc.markCleanShutdown = () => Promise.reject(new Error("locked"));
    expect(closing.onWindowCloseRequested()).toBe(false);
    await vi.waitFor(() => expect(fake.windowActions).toEqual(["close"]));
    expect(closing.onWindowCloseRequested()).toBe(true);
  });
});
