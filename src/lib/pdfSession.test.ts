import { describe, expect, it } from "vitest";
import {
  PDF_CHANGED_ON_DISK_MESSAGE,
  PDF_EDITS_NOT_KEPT_MESSAGE,
  PdfDocumentSession,
} from "./pdfSession.svelte";
import { createFakeIpc } from "../test/fakeIpc";

describe("PdfDocumentSession (direct seam tests)", () => {
  async function openSampleSession(options?: {
    onError?: (msg: string | null) => void;
  }) {
    const fake = createFakeIpc({
      pdfs: {
        "C:/Docs/spec.pdf": {
          pages: [
            { text: "Page 1" },
            { text: "Page 2" },
            { text: "Page 3" },
          ],
          bookmarks: [
            { id: "bm-1", title: "Chapter 1", pageIndex: 0, yPt: 700, children: [] },
            { id: "bm-2", title: "Chapter 2", pageIndex: 2, yPt: 700, children: [] },
          ],
          annotations: [
            {
              id: "an-1",
              kind: "highlight",
              pageIndex: 2,
              rects: [{ left: 0.1, top: 0.2, width: 0.3, height: 0.05 }],
              color: "#F4D06F",
              quotedText: "Page 3",
              note: "Keep",
            },
          ],
        },
      },
    });
    const res = await fake.ipc.openPdfDocument("C:/Docs/spec.pdf");
    if (res.status !== "opened") {
      throw new Error("Expected PDF Document to open");
    }
    const session = PdfDocumentSession.fromOpened(res.document, {
      ipc: fake.ipc,
      onError: options?.onError,
    });
    return { fake, session };
  }

  it("remaps bookmarks and annotations across page operations, supports undo/redo, and embeds atomically", async () => {
    const { fake, session } = await openSampleSession();

    expect(session.isDirty).toBe(false);
    expect(session.pages).toHaveLength(3);

    // Delete page 1 (index 1): page 2 shifts to index 1
    await session.deletePages([1]);
    expect(session.pages).toHaveLength(2);
    expect(session.isDirty).toBe(true);
    expect(session.bookmarks[1].pageIndex).toBe(1);
    expect(session.annotations[0].pageIndex).toBe(1);

    // Undo restores all 3 pages and original bookmark/annotation indices
    await session.applyHistoryStep("undo");
    expect(session.pages).toHaveLength(3);
    expect(session.bookmarks[1].pageIndex).toBe(2);
    expect(session.annotations[0].pageIndex).toBe(2);
    expect(session.isDirty).toBe(false);

    // Redo reapplies the deletion and remapping
    await session.applyHistoryStep("redo");
    expect(session.pages).toHaveLength(2);
    expect(session.annotations[0].pageIndex).toBe(1);

    // Single atomic save persists both page structure and remapped bookmarks/annotations
    await session.save();
    expect(fake.embeddedPdfDocuments).toHaveLength(1);
    expect(fake.embeddedPdfDocuments[0].pages).toHaveLength(2);
    expect(fake.embeddedPdfDocuments[0].data.bookmarks[1].pageIndex).toBe(1);
    expect(fake.embeddedPdfDocuments[0].data.annotations[0].pageIndex).toBe(1);
    expect(session.isDirty).toBe(false);
  });

  it("turns Annotations, images and form fields together with their page", async () => {
    const { session } = await openSampleSession();
    const placed = { left: 0.1, top: 0.2, width: 0.3, height: 0.05 };
    session.setAnnotations([
      {
        ...session.annotations[0],
        inkStrokes: [[{ x: 0.1, y: 0.2 }]],
      },
    ]);
    session.setImages([
      { id: "img-1", pageIndex: 2, rect: placed, imageDataUrl: "data:image/png;base64," },
      { id: "img-2", pageIndex: 0, rect: placed, imageDataUrl: "data:image/png;base64," },
    ]);
    session.setFormFields([
      {
        id: "form-p2-0", name: "field", pageIndex: 2, kind: "text", rect: placed, value: "",
        checked: false, options: [], exportValue: "", multiline: false, readOnly: false,
      },
    ]);

    await session.rotatePages([2], 90);
    const turned = { left: 0.75, top: 0.1, width: 0.05, height: 0.3 };
    for (const rect of [
      session.annotations[0].rects[0],
      session.images[0].rect,
      session.formFields[0].rect,
    ]) {
      for (const key of ["left", "top", "width", "height"] as const) {
        expect(rect[key]).toBeCloseTo(turned[key], 6);
      }
    }
    expect(session.annotations[0].textRotation).toBe(90);
    expect(session.annotations[0].inkStrokes![0][0].x).toBeCloseTo(0.8, 6);
    expect(session.images[1].rect).toEqual(placed);
    // The picture turns with its box instead of being squashed into it.
    expect(session.images.map((image) => image.rotation ?? 0)).toEqual([90, 0]);

    await session.applyHistoryStep("undo");
    expect(session.annotations[0].rects[0]).toEqual(placed);
    expect(session.formFields[0].rect).toEqual(placed);

    // Moving a page that is already turned must not turn its contents again.
    await session.applyHistoryStep("redo");
    await session.movePages([2], "up");
    expect(session.images[0].pageIndex).toBe(1);
    expect(session.images[0].rect.left).toBeCloseTo(turned.left, 6);
  });

  it("does not persist an empty PDF Overlay when toggling Overlay Mode on a clean Document, and guards saves during hash mismatch", async () => {
    const errors: Array<string | null> = [];
    const { fake, session } = await openSampleSession({
      onError: (msg) => errors.push(msg),
    });

    // Toggling Overlay Mode on a clean Document must not create an empty overlay
    await session.toggleOverlayMode();
    expect(session.overlayMode).toBe(true);
    expect(session.hasOverlay).toBe(false);
    expect(session.hasUnembeddedOverlay).toBe(false);
    expect(fake.savedPdfOverlays).toHaveLength(0);

    // Making an edit and saving in Overlay Mode writes to PDF Overlay without embedding
    session.setBookmarks([
      ...session.bookmarks,
      { id: "bm-3", title: "Appendix", pageIndex: 1, yPt: 600, children: [] },
    ]);
    await session.save();
    expect(fake.savedPdfOverlays).toHaveLength(1);
    expect(fake.embeddedPdfDocuments).toHaveLength(0);
    expect(session.hasOverlay).toBe(true);
    expect(session.isDirty).toBe(false);

    // Simulate external hash mismatch: save, saveToOverlay, and embed are all guarded
    session.changedOnDisk = true;
    await session.save();
    await session.embed();
    expect(fake.savedPdfOverlays).toHaveLength(1);
    expect(fake.embeddedPdfDocuments).toHaveLength(0);
    expect(errors.at(-1)).toBe(PDF_CHANGED_ON_DISK_MESSAGE);
  });

  it("keeps the edits and asks for a choice when embedding finds a newer PDF Document on disk", async () => {
    const errors: Array<string | null> = [];
    const { fake, session } = await openSampleSession({
      onError: (msg) => errors.push(msg),
    });
    session.setBookmarks([]);
    // The change is newer than the last check, so no event has arrived yet.
    fake.triggerExternalPdfChange(session.path);
    expect(session.changedOnDisk).toBe(false);

    await session.save();
    expect(fake.embeddedPdfDocuments).toHaveLength(0);
    expect(session.changedOnDisk).toBe(true);
    expect(session.hasOverlay).toBe(false);
    expect(session.isDirty).toBe(true);
    expect(errors.at(-1)).toBe(PDF_CHANGED_ON_DISK_MESSAGE);
  });

  it("says so when page changes no longer fit the newer PDF Document", async () => {
    const errors: Array<string | null> = [];
    const { fake, session } = await openSampleSession({
      onError: (msg) => errors.push(msg),
    });
    await session.deletePages([2]);
    const keep = fake.ipc.keepPdfOverlay.bind(fake.ipc);
    fake.ipc.keepPdfOverlay = (docId, data) => keep(docId, { ...data, pageSpecs: null });

    await session.keepOverlay();
    expect(session.pages).toHaveLength(3);
    expect(errors.at(-1)).toBe(PDF_EDITS_NOT_KEPT_MESSAGE);
  });

  it("emits pageSpecs and persists deletion when deleting the trailing page", async () => {
    const { fake, session } = await openSampleSession();

    // Delete the last page (index 2 of 3): remaining specs are [original(0), original(1)]
    await session.deletePages([2]);
    expect(session.pages).toHaveLength(2);
    expect(session.buildOverlayData().pageSpecs).toHaveLength(2);

    await session.save();
    expect(fake.embeddedPdfDocuments).toHaveLength(1);
    expect(fake.embeddedPdfDocuments[0].data.pageSpecs).toHaveLength(2);
    expect(fake.embeddedPdfDocuments[0].pages).toHaveLength(2);
    expect(session.pages).toHaveLength(2);
    expect(session.isDirty).toBe(false);
  });

  const revisedTitle = {
    pageIndex: 0,
    objectIndex: 0,
    text: "Revised title",
    originalText: "Page 1",
  };

  it("keeps earlier text edits on the page, in search and in Extract Pages when a page operation is undone", async () => {
    const { fake, session } = await openSampleSession();
    await session.editText(revisedTitle);
    await session.rotatePages([1], 90);
    await session.applyHistoryStep("undo");

    expect(session.textEdits).toEqual([revisedTitle]);
    const shown = await fake.ipc.getPdfPageText(session.docId!, 0);
    expect(shown.map((span) => span.text)).toEqual(["Revised title"]);
    expect(await fake.ipc.searchPdfDocument(session.docId!, "Revised", false)).toHaveLength(1);
    fake.setNextSavePdfPath("C:/Docs/part.pdf");
    await session.extractPages([0]);
    expect(fake.extractedPdfs[0].pages[0].text).toBe("Revised title");
  });

  it("restores the text edits of the PDF Overlay when recovered changes are discarded", async () => {
    const { fake, session: earlier } = await openSampleSession();
    await earlier.editText(revisedTitle);
    await earlier.saveToOverlay();
    await earlier.deletePages([2]);
    const pending = earlier.buildRecoveryOverlay();

    const reopened = await fake.ipc.openPdfDocument("C:/Docs/spec.pdf");
    if (reopened.status !== "opened") throw new Error("Expected PDF Document to open");
    const session = PdfDocumentSession.fromOpened(reopened.document, { ipc: fake.ipc });
    await session.applyRecoveredOverlay(pending);
    expect(session.pages).toHaveLength(2);

    await session.discardRecovered();
    expect(session.pages).toHaveLength(3);
    expect(session.isDirty).toBe(false);
    const shown = await fake.ipc.getPdfPageText(session.docId!, 0);
    expect(shown.map((span) => span.text)).toEqual(["Revised title"]);
  });

  it("does not show text edits of the PDF Overlay that the recovered changes had removed", async () => {
    const { fake, session: earlier } = await openSampleSession();
    await earlier.editText(revisedTitle);
    await earlier.saveToOverlay();
    await earlier.applyHistoryStep("undo");
    const pending = earlier.buildRecoveryOverlay();

    const reopened = await fake.ipc.openPdfDocument("C:/Docs/spec.pdf");
    if (reopened.status !== "opened") throw new Error("Expected PDF Document to open");
    const session = PdfDocumentSession.fromOpened(reopened.document, { ipc: fake.ipc });
    await session.applyRecoveredOverlay(pending);
    const shown = await fake.ipc.getPdfPageText(session.docId!, 0);
    expect(shown.map((span) => span.text)).toEqual(["Page 1"]);
  });

  it("gives each Bookmark change its own undo step and leaves other Bookmarks alone", async () => {
    const { session } = await openSampleSession();
    const [first, second] = session.bookmarks;
    const titles = () => session.bookmarks.map((bookmark) => bookmark.title);

    session.setBookmarks([{ ...first, title: "Overview" }, second]);
    session.setAnnotations([]);
    session.setBookmarks([session.bookmarks[0]]);
    expect(titles()).toEqual(["Overview"]);

    await session.applyHistoryStep("undo");
    expect(titles()).toEqual(["Overview", "Chapter 2"]);
    expect(session.annotations).toHaveLength(0);

    await session.applyHistoryStep("undo");
    expect(titles()).toEqual(["Overview", "Chapter 2"]);
    expect(session.annotations).toHaveLength(1);

    await session.applyHistoryStep("undo");
    expect(titles()).toEqual(["Chapter 1", "Chapter 2"]);
    expect(session.isDirty).toBe(false);

    await session.applyHistoryStep("redo");
    expect(titles()).toEqual(["Overview", "Chapter 2"]);
  });

  /** Runs `action` while the next text edits are being applied, which takes a while in real life. */
  function whileApplyingTextEdits(fake: ReturnType<typeof createFakeIpc>, action: () => void) {
    const apply = fake.ipc.applyPdfTextEdits.bind(fake.ipc);
    fake.ipc.applyPdfTextEdits = async (docId, textEdits) => {
      fake.ipc.applyPdfTextEdits = apply;
      await apply(docId, textEdits);
      action();
    };
  }

  it("keeps what the user does while a text edit is still being applied", async () => {
    const { fake, session } = await openSampleSession();
    whileApplyingTextEdits(fake, () => session.setAnnotations([]));
    await session.editText(revisedTitle);

    await session.applyHistoryStep("undo");
    expect(session.textEdits).toEqual([]);
    expect(session.annotations).toHaveLength(0);
    await session.applyHistoryStep("undo");
    expect(session.annotations).toHaveLength(1);
  });

  it("keeps what the user does while an undo is still being applied", async () => {
    const { fake, session } = await openSampleSession();
    await session.editText(revisedTitle);
    whileApplyingTextEdits(fake, () => session.setAnnotations([]));
    await session.applyHistoryStep("undo");

    expect(session.annotations).toHaveLength(0);
    const shown = await fake.ipc.getPdfPageText(session.docId!, 0);
    expect(shown.map((span) => span.text)).toEqual(["Revised title"]);
    await session.applyHistoryStep("undo");
    expect(session.annotations).toHaveLength(1);
    expect(session.textEdits).toEqual([revisedTitle]);
  });

  it("goes back to the state before when a page operation cannot be finished", async () => {
    const errors: Array<string | null> = [];
    const { fake, session } = await openSampleSession({ onError: (msg) => errors.push(msg) });
    await session.editText(revisedTitle);
    whileApplyingTextEdits(fake, () => {
      throw new Error("Text object 0 not found on page 1");
    });

    await session.movePages([0], "down");
    expect(errors.at(-1)).toBe("Text object 0 not found on page 1");
    expect(session.pageSpecs[0].source).toEqual({ kind: "original", pageIndex: 0 });
    expect(session.textEdits).toEqual([revisedTitle]);
    const shown = await fake.ipc.getPdfPageText(session.docId!, 0);
    expect(shown.map((span) => span.text)).toEqual(["Revised title"]);
  });

  it("keeps both text edits when the second is made before the first is applied", async () => {
    const { session } = await openSampleSession();
    const secondEdit = { ...revisedTitle, pageIndex: 1, text: "Revised body", originalText: "Page 2" };
    await Promise.all([session.editText(revisedTitle), session.editText(secondEdit)]);
    expect(session.textEdits).toEqual([revisedTitle, secondEdit]);

    await session.applyHistoryStep("undo");
    expect(session.textEdits).toEqual([revisedTitle]);
  });

  it("stays locked until recovered changes are applied, so that no edit is made too early", async () => {
    const { fake, session: earlier } = await openSampleSession();
    await earlier.editText(revisedTitle);
    const reopened = await fake.ipc.openPdfDocument("C:/Docs/spec.pdf");
    if (reopened.status !== "opened") throw new Error("Expected PDF Document to open");
    const session = PdfDocumentSession.fromLocked("C:/Docs/spec.pdf", "spec.pdf", false, {
      ipc: fake.ipc,
    });
    session.deferredRecoveryOverlay = earlier.buildRecoveryOverlay();

    let wasLocked = false;
    whileApplyingTextEdits(fake, () => (wasLocked = session.locked));
    await session.unlockWithDocument(reopened.document);
    expect(wasLocked).toBe(true);
    expect(session.locked).toBe(false);
    expect(session.textEdits).toEqual([revisedTitle]);
  });

  it("does not let other changes in while it reads a PDF Document to merge", async () => {
    const { fake, session } = await openSampleSession();
    fake.setNextOpenPdfPath("C:/Docs/spec.pdf");
    const inspect = fake.ipc.inspectPdfPages.bind(fake.ipc);
    let isBusy = false;
    fake.ipc.inspectPdfPages = async (path) => {
      isBusy = session.pageOperationBusy;
      return inspect(path);
    };
    await session.mergePdf(0);
    expect(isBusy).toBe(true);
    expect(session.pages).toHaveLength(6);
  });
});
