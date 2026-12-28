import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { withEffects } from "../test/effects.svelte";
import { createFakeAppHost } from "../test/fakeAppHost";
import type { FakeIpcOptions } from "../test/fakeIpc";
import { createReadingModules } from "../test/readingModules.svelte";
import { DocumentSaving } from "./documentSaving.svelte";
import type { JazzDocsIpc } from "./ipc";
import { isTabDirty, OpenDocuments } from "./openDocuments.svelte";
import { Preferences } from "./preferences.svelte";
import { RecentDocuments } from "./recentDocuments.svelte";

const A = "C:/Docs/a.md";
const COPY = "C:/Docs/copy.md";
const PDF = "C:/Docs/spec.pdf";
const TYPED = { id: "typed", title: "Typed", pageIndex: 0, yPt: null, children: [] };
const AUTO_SAVE_WAIT_MS = 450;

function setUp(options: FakeIpcOptions = {}, commands: Partial<JazzDocsIpc> = {}) {
  const app = createFakeAppHost(
    {
      files: { [A]: "# A" },
      pdfs: { [PDF]: { pages: [{ text: "Page 1" }] } },
      ...options,
    },
    commands,
  );
  const window = { isRunning: true };
  const modules = withEffects(() => {
    const documents = new OpenDocuments(app.host);
    const preferences = new Preferences(app.host);
    const recent = new RecentDocuments(app.host.ipc);
    const { reading, copyQuestion } = createReadingModules(app.host, documents, recent);
    const saving = new DocumentSaving(app.host, {
      documents,
      preferences,
      recent,
      copyQuestion,
      isRunning: () => window.isRunning,
    });
    return { documents, preferences, recent, saving, reading, copyQuestion };
  });
  const openMarkdown = async () => {
    const loaded = await modules.documents.load(A);
    modules.documents.activate(loaded!.id);
    return modules.documents.activeMarkdown!;
  };
  const openPdf = async () => {
    const loaded = await modules.documents.load(PDF);
    modules.documents.activate(loaded!.id);
    return modules.documents.activePdf!;
  };
  return { ...app, ...modules, window, openMarkdown, openPdf };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("Saving a Document", () => {
  it("writes a Markdown Document and puts it in the recent list", async () => {
    const { saving, openMarkdown, fake, recent } = setUp();
    const tab = await openMarkdown();
    tab.content = "# Changed";
    await saving.save(tab);
    expect(fake.savedFiles[A]).toBe("# Changed");
    expect(isTabDirty(tab)).toBe(false);
    expect(recent.list[0]?.path).toBe(A);
  });

  it("asks where to save an untitled draft, and keeps it unsaved when the user cancels", async () => {
    const { saving, documents, fake } = setUp({ nextSavePath: null });
    documents.activate(documents.addMarkdown({ path: null, title: "Untitled.md", content: "" }));
    const tab = documents.activeMarkdown!;
    tab.content = "Draft";
    await saving.save(tab);
    expect(isTabDirty(tab)).toBe(true);

    fake.setNextSavePath(COPY);
    await saving.save(tab);
    expect(tab.path).toBe(COPY);
    expect(fake.savedFiles[COPY]).toBe("Draft");
  });

  it("saves the Document that Save As was chosen for, even if another one opens meanwhile", async () => {
    let pick!: (path: string) => void;
    const { saving, documents, openMarkdown, openPdf, fake } = setUp(
      {},
      {
        pickSaveMarkdownPath: () =>
          new Promise((resolve) => {
            pick = resolve;
          }),
      },
    );
    const tab = await openMarkdown();
    const saved = saving.saveAs(tab);
    await openPdf();
    pick(COPY);
    await saved;
    expect(fake.savedFiles[COPY]).toBe("# A");
    expect(tab.path).toBe(COPY);
    expect(documents.activePdf).not.toBeNull();
  });

  it("never replaces a version on disk that the author has not seen", async () => {
    const { saving, openMarkdown, host, shell } = setUp();
    const tab = await openMarkdown();
    await host.ipc.saveMarkdownDocument(A, "# Theirs", null);
    tab.content = "# Mine";
    await saving.save(tab);
    expect(tab.content).toBe("# Mine");
    expect(tab.externalChangeContent).toBe("# Theirs");
    expect(shell.error).toContain("has newer changes on disk");
  });

  it("saves a PDF Document together with what the user is typing", async () => {
    const { saving, openPdf, shell, fake } = setUp();
    const tab = await openPdf();
    shell.onCommit = async () => {
      await tab.session.toggleOverlayMode();
      tab.session.setBookmarks([TYPED]);
    };
    await saving.save(tab);
    expect(fake.savedPdfOverlays.at(-1)?.data.bookmarks[0]?.title).toBe("Typed");
  });

  it("asks about a copy before it saves what the user typed or painted in Reading Mode", async () => {
    const { saving, openPdf, reading, copyQuestion, shell, fake } = setUp();
    const tab = await openPdf();
    reading.start();
    shell.onCommit = async () => tab.session.setBookmarks([TYPED]);
    await saving.save(tab);
    expect(reading.isOn).toBe(false);
    expect(copyQuestion.shownTab?.id).toBe(tab.id);
    expect(fake.embeddedPdfDocuments).toEqual([]);

    copyQuestion.editOriginal();
    reading.start();
    await saving.save(tab);
    expect(reading.isOn).toBe(true);
    expect(fake.embeddedPdfDocuments[0]?.data.bookmarks[0]?.title).toBe("Typed");
  });

  it("saves changes made in the normal view while the question can be seen", async () => {
    const { saving, openPdf, copyQuestion, fake } = setUp();
    const tab = await openPdf();
    tab.session.setBookmarks([TYPED]);
    expect(copyQuestion.shownTab?.id).toBe(tab.id);
    await saving.save(tab);
    expect(fake.embeddedPdfDocuments).toHaveLength(1);
  });

  it("does not save a PDF Document that closed while its text was handed over", async () => {
    const { saving, documents, openPdf, shell } = setUp();
    const tab = await openPdf();
    shell.onCommit = async () => documents.close(tab.id);
    expect(await saving.committedPdf()).toBeNull();
  });
});

describe("Saving a copy of a Markdown Document", () => {
  it("leaves the original unsaved", async () => {
    const { saving, openMarkdown, fake } = setUp({ nextSavePath: COPY });
    const tab = await openMarkdown();
    tab.content = "# Changed";
    expect(await saving.copyMarkdown(tab)).toBe(true);
    expect(fake.savedFiles[COPY]).toBe("# Changed");
    expect(tab.path).toBe(A);
    expect(isTabDirty(tab)).toBe(true);
  });

  it("ends the watch of the copy even if a tab shows the Document it replaced", async () => {
    const { saving, documents, openMarkdown, host, fake } = setUp({
      files: { [A]: "# A", [COPY]: "# Old copy" },
      nextSavePath: COPY,
    });
    await documents.load(COPY);
    expect(await saving.copyMarkdown(await openMarkdown())).toBe(true);
    await host.ipc.writesFinished();
    expect(fake.unwatchedPaths).toEqual([COPY]);
  });

  it("refuses to replace the original", async () => {
    const { saving, openMarkdown, shell, fake } = setUp({ nextSavePath: "c:\\docs\\a.md" });
    const tab = await openMarkdown();
    tab.content = "# Changed";
    expect(await saving.copyMarkdown(tab)).toBe(false);
    expect(shell.error).toContain("Choose a different path");
    expect(fake.savedFiles[A]).toBe("# A");
  });
});

describe("Auto-Save", () => {
  async function editWithAutoSave(commands: Partial<JazzDocsIpc> = {}) {
    const app = setUp({}, commands);
    app.preferences.use({ theme: "light", reopenLastSession: false, autoSave: true });
    const tab = await app.openMarkdown();
    tab.content = "# One";
    await vi.advanceTimersByTimeAsync(0);
    return { ...app, tab };
  }

  it("saves a changed Markdown Document soon after the last edit", async () => {
    const { tab, fake } = await editWithAutoSave();
    await vi.advanceTimersByTimeAsync(AUTO_SAVE_WAIT_MS - 50);
    tab.content = "# Two";
    await vi.advanceTimersByTimeAsync(AUTO_SAVE_WAIT_MS - 50);
    expect(fake.savedFiles[A]).toBe("# A");
    await vi.advanceTimersByTimeAsync(50);
    expect(fake.savedFiles[A]).toBe("# Two");
    expect(isTabDirty(tab)).toBe(false);
  });

  it("saves again when the author typed during a save", async () => {
    const { tab, fake } = await editWithAutoSave();
    const save = fake.ipc.saveMarkdownDocument;
    fake.ipc.saveMarkdownDocument = async (...args) => {
      fake.ipc.saveMarkdownDocument = save;
      tab.content = "# Two";
      await new Promise((resolve) => setTimeout(resolve, 2 * AUTO_SAVE_WAIT_MS));
      return save(...args);
    };
    await vi.advanceTimersByTimeAsync(4 * AUTO_SAVE_WAIT_MS);
    expect(fake.savedFiles[A]).toBe("# Two");
    expect(isTabDirty(tab)).toBe(false);
  });

  it("saves what the author typed while a slow recent list held up the last save", async () => {
    const { tab, fake } = await editWithAutoSave({
      listRecentDocuments: () =>
        new Promise((resolve) => setTimeout(() => resolve([]), 3 * AUTO_SAVE_WAIT_MS)),
    });
    await vi.advanceTimersByTimeAsync(AUTO_SAVE_WAIT_MS);
    expect(fake.savedFiles[A]).toBe("# One");
    tab.content = "# Two";
    await vi.advanceTimersByTimeAsync(2 * AUTO_SAVE_WAIT_MS);
    expect(fake.savedFiles[A]).toBe("# One");
    await vi.advanceTimersByTimeAsync(2 * AUTO_SAVE_WAIT_MS);
    expect(fake.savedFiles[A]).toBe("# Two");
  });

  it("writes PDF edits to a PDF Overlay", async () => {
    const { openPdf, fake } = await editWithAutoSave();
    const pdf = await openPdf();
    pdf.session.setBookmarks([TYPED]);
    await vi.advanceTimersByTimeAsync(AUTO_SAVE_WAIT_MS);
    expect(fake.savedPdfOverlays).toHaveLength(1);
    expect(fake.embeddedPdfDocuments).toHaveLength(0);
  });

  it("waits with changes made in Reading Mode until the user has answered", async () => {
    const { openPdf, reading, copyQuestion, fake } = await editWithAutoSave();
    const pdf = await openPdf();
    reading.start();
    pdf.session.setBookmarks([TYPED]);
    await vi.advanceTimersByTimeAsync(2 * AUTO_SAVE_WAIT_MS);
    reading.leave();
    await vi.advanceTimersByTimeAsync(2 * AUTO_SAVE_WAIT_MS);
    expect(fake.savedPdfOverlays).toEqual([]);

    copyQuestion.editOriginal();
    await vi.advanceTimersByTimeAsync(AUTO_SAVE_WAIT_MS);
    expect(fake.savedPdfOverlays).toHaveLength(1);
  });

  it("does nothing while it is off or the window is closing", async () => {
    const { preferences, window, tab, fake } = await editWithAutoSave();
    preferences.use({ theme: "light", reopenLastSession: false, autoSave: false });
    await vi.advanceTimersByTimeAsync(2 * AUTO_SAVE_WAIT_MS);
    expect(fake.savedFiles[A]).toBe("# A");

    preferences.use({ theme: "light", reopenLastSession: false, autoSave: true });
    window.isRunning = false;
    tab.content = "# Two";
    await vi.advanceTimersByTimeAsync(2 * AUTO_SAVE_WAIT_MS);
    expect(fake.savedFiles[A]).toBe("# A");
  });

  it("leaves everything alone that the author has to decide about", async () => {
    const { saving, documents, openMarkdown, openPdf } = setUp();
    const tab = await openMarkdown();
    tab.content = "# Mine";
    expect(saving.canAutoSave(tab)).toBe(true);
    tab.recovered = true;
    expect(saving.canAutoSave(tab)).toBe(false);
    tab.recovered = false;
    documents.takeInMarkdownChange({ path: A, content: "# Theirs" });
    expect(saving.canAutoSave(tab)).toBe(false);

    documents.activate(documents.addMarkdown({ path: null, title: "Untitled.md", content: "" }));
    documents.activeMarkdown!.content = "Draft";
    expect(saving.canAutoSave(documents.activeMarkdown!)).toBe(false);

    const pdf = await openPdf();
    pdf.session.setBookmarks([TYPED]);
    expect(saving.canAutoSave(pdf)).toBe(true);
    documents.takeInPdfChange({ docId: pdf.session.docId! });
    expect(saving.canAutoSave(pdf)).toBe(false);
  });
});
