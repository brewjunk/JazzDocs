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
});
