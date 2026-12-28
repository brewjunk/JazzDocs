import { flushSync } from "svelte";
import { describe, expect, it } from "vitest";
import { withEffects } from "../test/effects.svelte";
import { createFakeAppHost } from "../test/fakeAppHost";
import type { FakeIpcOptions } from "../test/fakeIpc";
import { createReadingModules } from "../test/readingModules.svelte";

const PDF = "C:/Docs/spec.pdf";
const COPY = "C:/Docs/spec-copy.pdf";

async function setUp(options: FakeIpcOptions = {}) {
  const app = createFakeAppHost({
    pdfs: { [PDF]: { pages: [{ text: "Page 1" }] } },
    nextSavePdfPath: COPY,
    ...options,
  });
  const modules = withEffects(() => createReadingModules(app.host));
  modules.documents.activate((await modules.documents.load(PDF))!.id);
  const tab = modules.documents.activePdf!;
  const change = (title = "New") => {
    tab.session.setBookmarks([{ id: "b", title, pageIndex: 0, yPt: null, children: [] }]);
    flushSync();
  };
  const read = () => {
    modules.reading.start();
    flushSync();
  };
  const leave = () => {
    modules.reading.leave();
    flushSync();
  };
  return { ...app, ...modules, tab, change, read, leave };
}

describe("The question about editing a copy", () => {
  it("comes with the first change, and holds nothing back in the normal view", async () => {
    const { copyQuestion, tab, change } = await setUp();
    expect(copyQuestion.shownTab).toBeNull();
    change();
    expect(copyQuestion.shownTab?.id).toBe(tab.id);
    expect(copyQuestion.isDue(tab)).toBe(false);
  });

  it("has to be answered after a change in Reading Mode", async () => {
    const { copyQuestion, tab, change, read, leave } = await setUp();
    read();
    expect(copyQuestion.isDue(tab)).toBe(false);
    change();
    expect(copyQuestion.isDue(tab)).toBe(true);
    leave();
    expect(copyQuestion.isDue(tab)).toBe(true);
    copyQuestion.editOriginal();
    expect(copyQuestion.shownTab).toBeNull();
    expect(copyQuestion.isDue(tab)).toBe(false);
    change("Newer");
    expect(copyQuestion.shownTab).toBeNull();
  });

  it("is not needed in Overlay Mode", async () => {
    const { copyQuestion, tab, change, read } = await setUp();
    await tab.session.toggleOverlayMode();
    read();
    change();
    expect(copyQuestion.isDue(tab)).toBe(false);
    expect(copyQuestion.shownTab).toBeNull();
  });

  it("leaves a change by another program to its own question", async () => {
    const { copyQuestion, documents, tab, change, read } = await setUp();
    read();
    change();
    documents.takeInPdfChange({ docId: tab.session.docId! });
    expect(copyQuestion.isDue(tab)).toBe(false);
  });

  it("holds nothing back afterwards when the user only read", async () => {
    const { copyQuestion, read, leave, tab, change } = await setUp();
    change();
    read();
    expect(copyQuestion.isDue(tab)).toBe(true);
    leave();
    expect(copyQuestion.shownTab?.id).toBe(tab.id);
    expect(copyQuestion.isDue(tab)).toBe(false);
  });

  it("holds nothing back any more once the changes are undone", async () => {
    const { copyQuestion, read, leave, tab, change } = await setUp();
    read();
    change();
    await tab.session.applyHistoryStep("undo");
    leave();
    change("In the normal view");
    expect(copyQuestion.shownTab?.id).toBe(tab.id);
    expect(copyQuestion.isDue(tab)).toBe(false);
  });

  it("still has to be answered after the changes went to a PDF Overlay", async () => {
    const { copyQuestion, fake, read, leave, saving, tab, change } = await setUp();
    read();
    change();
    leave();
    await tab.session.saveToOverlay();
    flushSync();
    expect(copyQuestion.shownTab?.id).toBe(tab.id);
    await saving.save(tab);
    expect(fake.embeddedPdfDocuments).toEqual([]);
  });

  it("comes before a PDF Overlay is saved into the original from Reading Mode", async () => {
    const { copyQuestion, fake, read, reading, saving, tab, change } = await setUp();
    change();
    await tab.session.saveToOverlay();
    flushSync();
    expect(copyQuestion.shownTab).toBeNull();
    read();
    await saving.save(tab);
    expect(reading.isOn).toBe(false);
    expect(copyQuestion.shownTab?.id).toBe(tab.id);
    expect(fake.embeddedPdfDocuments).toEqual([]);
  });

  it("comes for recovered changes when the user saves them from Reading Mode", async () => {
    const { copyQuestion, fake, read, leave, saving, tab, change } = await setUp();
    change();
    tab.session.recovered = true;
    read();
    leave();
    expect(copyQuestion.shownTab).toBeNull();
    expect(copyQuestion.isDue(tab)).toBe(false);

    read();
    await saving.save(tab);
    expect(copyQuestion.shownTab?.id).toBe(tab.id);
    expect(fake.embeddedPdfDocuments).toEqual([]);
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
    const { copyQuestion, fake, shell, tab, change, read, leave } = await setUp();
    read();
    change();
    leave();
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
