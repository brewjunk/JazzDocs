import { flushSync } from "svelte";
import { describe, expect, it } from "vitest";
import { withEffects } from "../test/effects.svelte";
import { createFakeAppHost } from "../test/fakeAppHost";
import type { FakeIpcOptions } from "../test/fakeIpc";
import { createReadingModules } from "../test/readingModules.svelte";
import { OpenDocuments } from "./openDocuments.svelte";
import { RecentDocuments } from "./recentDocuments.svelte";

const PDF = "C:/Docs/spec.pdf";
const COPY = "C:/Docs/spec-copy.pdf";

async function setUp(options: FakeIpcOptions = {}) {
  const app = createFakeAppHost({
    pdfs: { [PDF]: { pages: [{ text: "Page 1" }] } },
    nextSavePdfPath: COPY,
    ...options,
  });
  const modules = withEffects(() => {
    const documents = new OpenDocuments(app.host);
    const recent = new RecentDocuments(app.host.ipc);
    return { documents, ...createReadingModules(app.host, documents, recent) };
  });
  modules.documents.activate((await modules.documents.load(PDF))!.id);
  const tab = modules.documents.activePdf!;
  const change = (title = "New") => {
    tab.session.setBookmarks([{ id: "b", title, pageIndex: 0, yPt: null, children: [] }]);
    flushSync();
  };
  return { ...app, ...modules, tab, change };
}

describe("The question about editing a copy", () => {
  it("comes with the first change, and holds nothing back in the normal view", async () => {
    const { copyQuestion, tab, change } = await setUp();
    expect(copyQuestion.shownTab).toBeNull();
    change();
    expect(copyQuestion.shownTab?.id).toBe(tab.id);
    expect(copyQuestion.isDue(tab)).toBe(false);
  });

  it("has to be answered once Reading Mode has hidden it", async () => {
    const { copyQuestion, reading, tab, change } = await setUp();
    reading.start();
    expect(copyQuestion.isDue(tab)).toBe(false);
    change();
    expect(copyQuestion.isDue(tab)).toBe(true);
    reading.leave();
    expect(copyQuestion.isDue(tab)).toBe(true);
    copyQuestion.editOriginal();
    expect(copyQuestion.shownTab).toBeNull();
    expect(copyQuestion.isDue(tab)).toBe(false);
    change("Newer");
    expect(copyQuestion.shownTab).toBeNull();
  });

  it("is not needed in Overlay Mode", async () => {
    const { copyQuestion, reading, tab, change } = await setUp();
    await tab.session.toggleOverlayMode();
    reading.start();
    change();
    expect(copyQuestion.isDue(tab)).toBe(false);
    expect(copyQuestion.shownTab).toBeNull();
  });

  it("leaves a change by another program to its own question", async () => {
    const { copyQuestion, documents, reading, tab, change } = await setUp();
    reading.start();
    change();
    documents.takeInPdfChange({ docId: tab.session.docId! });
    expect(copyQuestion.isDue(tab)).toBe(false);
  });

  it("comes for recovered changes only after Reading Mode has hidden their banner", async () => {
    const { copyQuestion, reading, tab, change } = await setUp();
    change();
    tab.session.recovered = true;
    expect(copyQuestion.shownTab).toBeNull();
    expect(copyQuestion.isDue(tab)).toBe(false);
    reading.start();
    flushSync();
    expect(copyQuestion.isDue(tab)).toBe(true);
    reading.leave();
    expect(copyQuestion.shownTab?.id).toBe(tab.id);
  });

  it("goes on with the copy, which has what the user was still typing", async () => {
    const { copyQuestion, documents, shell, fake, tab, change } = await setUp();
    change();
    shell.onCommit = async () => {
      if (documents.find(tab.id)) change("Typed");
    };
    await copyQuestion.editCopy();
    expect(fake.savedPdfCopies[0]?.data.bookmarks[0]?.title).toBe("Typed");
    expect(documents.all.map((t) => t.kind === "pdf" && t.session.path)).toEqual([COPY]);
    documents.activePdf!.session.setBookmarks([]);
    expect(copyQuestion.shownTab).toBeNull();
  });

  it("stays open when the user picks no path for the copy", async () => {
    const { copyQuestion, tab, change } = await setUp({ nextSavePdfPath: null });
    change();
    await copyQuestion.editCopy();
    expect(copyQuestion.shownTab?.id).toBe(tab.id);
  });

  it("stays open when the copy cannot be opened", async () => {
    const { copyQuestion, fake, reading, shell, tab, change } = await setUp();
    reading.start();
    change();
    reading.leave();
    // Another program takes the copy away before JazzDocs can open it.
    fake.ipc.savePdfCopy = async () => {};
    await copyQuestion.editCopy();
    expect(shell.error).not.toBeNull();
    expect(copyQuestion.shownTab?.id).toBe(tab.id);
    expect(copyQuestion.isDue(tab)).toBe(true);
  });

  it("puts the changes in a PDF Overlay when the user wants one", async () => {
    const { copyQuestion, fake, tab, change } = await setUp();
    change();
    await copyQuestion.useOverlay();
    expect(tab.session.overlayMode).toBe(true);
    expect(fake.savedPdfOverlays).toHaveLength(1);
    expect(copyQuestion.shownTab).toBeNull();
  });
});
