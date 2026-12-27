import { describe, expect, it } from "vitest";
import type {
  PdfAnnotation,
  PdfBookmarkItem,
  PdfDocumentInfo,
  PdfFormFieldInfo,
  PdfImagePlacement,
} from "./ipc";
import { PDF_IMAGE_BEING_SAVED_MESSAGE, PdfDocumentSession } from "./pdfSession.svelte";
import { createFakeIpc } from "../test/fakeIpc";

const PATH = "C:/Docs/spec.pdf";
const placed = { left: 0.1, top: 0.2, width: 0.3, height: 0.05 };

const bookmark = (id: string, title: string): PdfBookmarkItem => ({
  id,
  title,
  pageIndex: 0,
  yPt: 700,
  children: [],
});
const note = (id: string, text: string): PdfAnnotation => ({
  id,
  kind: "note",
  pageIndex: 0,
  rects: [placed],
  color: "#F4D06F",
  quotedText: "",
  note: text,
});
const field = (id: string, name: string): PdfFormFieldInfo => ({
  id,
  name,
  pageIndex: 0,
  kind: "text",
  rect: placed,
  value: "",
  checked: false,
  options: [],
  exportValue: "",
  multiline: false,
  readOnly: false,
});
const image = (id: string): PdfImagePlacement => ({
  id,
  pageIndex: 0,
  rect: placed,
  imageDataUrl: "data:image/png;base64,",
});

/** Numbers everything by its position in the PDF Document, like the backend does. */
function withPositionIds(document: PdfDocumentInfo): PdfDocumentInfo {
  let nextBookmark = 1;
  const numbered = (items: PdfBookmarkItem[]): PdfBookmarkItem[] =>
    items.map((item) => ({
      ...item,
      id: `bm-${nextBookmark++}`,
      children: numbered(item.children),
    }));
  // Form fields come first in the list of the page here, and Annotations after them.
  const fields = document.formFields ?? [];
  return {
    ...document,
    bookmarks: numbered(document.bookmarks),
    formFields: fields.map((item, index) => ({ ...item, id: `form-p0-${index}` })),
    annotations: document.annotations.map((item, index) =>
      item.id.startsWith("annot-p")
        ? { ...item, id: `annot-p0-${fields.length + index}` }
        : item,
    ),
  };
}

async function openSession() {
  const errors: Array<string | null> = [];
  const fake = createFakeIpc({
    pdfs: {
      [PATH]: {
        pages: [{ text: "Page 1" }, { text: "Page 2" }, { text: "Page 3" }],
        bookmarks: [bookmark("bm-1", "One"), bookmark("bm-2", "Two"), bookmark("bm-3", "Three")],
        annotations: [note("annot-p0-2", "A"), note("annot-p0-3", "B"), note("annot-p0-4", "C")],
        formFields: [field("form-p0-0", "city"), field("form-p0-1", "street")],
      },
    },
  });
  const opened = await fake.ipc.openPdfDocument(PATH);
  if (opened.status !== "opened") throw new Error("Expected PDF Document to open");
  const session = PdfDocumentSession.fromOpened(opened.document, {
    ipc: fake.ipc,
    onError: (message) => errors.push(message),
  });

  /** Runs `action` after the backend got the edits, but before the session gets the result. */
  const whileEmbedding = (action: () => void) => {
    const embed = fake.ipc.embedPdfDocument.bind(fake.ipc);
    fake.ipc.embedPdfDocument = async (docId, data) => {
      fake.ipc.embedPdfDocument = embed;
      const result = await embed(docId, data);
      action();
      return result.status === "embedded"
        ? { status: "embedded", document: withPositionIds(result.document) }
        : result;
    };
  };
  return { fake, session, errors, whileEmbedding };
}

const titles = (session: PdfDocumentSession) => session.bookmarks.map((item) => item.title);
const notes = (session: PdfDocumentSession) => session.annotations.map((item) => item.note);

describe("PdfDocumentSession — edits made during a save", () => {
  it("keeps a Bookmark added during an embed as unsaved, and writes it with the next save", async () => {
    const { fake, session, whileEmbedding } = await openSession();
    session.setBookmarks(session.bookmarks.slice(1));
    whileEmbedding(() => session.setBookmarks([...session.bookmarks, bookmark("bm-user-1", "New")]));
    await session.save();

    expect(titles(session)).toEqual(["Two", "Three", "New"]);
    expect(session.isDirty).toBe(true);

    await session.save();
    expect(fake.embeddedPdfDocuments[1].data.bookmarks.map(({ id, title }) => [id, title])).toEqual([
      ["bm-1", "Two"],
      ["bm-2", "Three"],
      ["bm-user-1", "New"],
    ]);
    expect(session.isDirty).toBe(false);
  });

  it("keeps renamed, moved and deleted Bookmarks when their ids have moved", async () => {
    const { session, whileEmbedding } = await openSession();
    session.setBookmarks(session.bookmarks.slice(1));
    whileEmbedding(() => {
      const [two, three] = session.bookmarks;
      session.setBookmarks([three, { ...two, title: "Second" }]);
      session.setBookmarks([session.bookmarks[1]]);
    });
    await session.save();
    expect(session.bookmarks.map(({ id, title }) => [id, title])).toEqual([["bm-1", "Second"]]);

    await session.applyHistoryStep("undo");
    expect(titles(session)).toEqual(["Three", "Second"]);
    await session.applyHistoryStep("undo");
    expect(titles(session)).toEqual(["Two", "Three"]);
    expect(session.isDirty).toBe(false);
    await session.applyHistoryStep("undo");
    expect(titles(session)).toEqual(["Two", "Three"]);
  });

  it("keeps added, changed and deleted Annotations on the right ones when their ids have moved", async () => {
    const { fake, session, whileEmbedding } = await openSession();
    session.setAnnotations(session.annotations.slice(1));
    whileEmbedding(() => {
      const [b] = session.annotations;
      session.setAnnotations([{ ...b, note: "B2" }, note("ann-1", "New")]);
    });
    await session.save();
    expect(session.annotations.map(({ id, note }) => [id, note])).toEqual([
      ["annot-p0-2", "B2"],
      ["ann-1", "New"],
    ]);
    expect(session.isDirty).toBe(true);

    await session.applyHistoryStep("undo");
    expect(notes(session)).toEqual(["B", "C"]);
    expect(session.isDirty).toBe(false);
    await session.applyHistoryStep("redo");
    await session.save();
    expect(fake.embeddedPdfDocuments[1].data.annotations.map((item) => item.note)).toEqual([
      "B2",
      "New",
    ]);
  });

  it("keeps form fields filled in during an embed", async () => {
    const { session, whileEmbedding } = await openSession();
    session.setFormFields(
      session.formFields.map((item) => ({ ...item, value: `old ${item.name}` })),
    );
    whileEmbedding(() => {
      const [city, street] = session.formFields;
      session.setFormFields([city, { ...street, value: "Main Street" }]);
    });
    await session.save();
    expect(session.formFields.map((item) => item.value)).toEqual(["old city", "Main Street"]);
    expect(session.isDirty).toBe(true);
  });

  it("keeps an image added during an embed, without showing the embedded one again", async () => {
    const { fake, session, whileEmbedding } = await openSession();
    session.setImages([image("img-1")]);
    whileEmbedding(() => session.setImages([...session.images, image("img-2")]));
    await session.save();
    expect(session.images.map((item) => item.id)).toEqual(["img-2"]);
    expect(session.isDirty).toBe(true);

    await session.applyHistoryStep("undo");
    expect(session.images).toEqual([]);
    await session.applyHistoryStep("undo");
    expect(session.images).toEqual([]);
    await session.applyHistoryStep("redo");
    await session.save();
    expect(fake.embeddedPdfDocuments[1].data.images.map((item) => item.id)).toEqual(["img-2"]);
  });

  it("says that an image can't be changed while it becomes part of the page", async () => {
    const { session, errors, whileEmbedding } = await openSession();
    session.setImages([image("img-1")]);
    whileEmbedding(() => {
      session.setImages([]);
      expect(errors.at(-1)).toBe(PDF_IMAGE_BEING_SAVED_MESSAGE);
      session.setImages([{ ...session.images[0], pageIndex: 1 }]);
      expect(session.images).toEqual([image("img-1")]);
    });
    await session.save();
    expect(session.images).toEqual([]);
    expect(session.isDirty).toBe(false);
  });

  it("lets the user change an image again when the embed has failed", async () => {
    const { fake, session } = await openSession();
    session.setImages([image("img-1")]);
    fake.ipc.embedPdfDocument = async () => {
      throw new Error("Disk full");
    };
    await session.save();
    session.setImages([]);
    expect(session.images).toEqual([]);
  });

  it("embeds a text edit that was still being applied when the save started", async () => {
    const { fake, session } = await openSession();
    const edit = { pageIndex: 0, objectIndex: 0, text: "Revised", originalText: "Page 1" };
    await Promise.all([session.editText(edit), session.save()]);
    expect(fake.embeddedPdfDocuments[0].data.textEdits).toEqual([edit]);
  });

  it("keeps Overlay Mode when it is turned on during an embed", async () => {
    const { session, whileEmbedding } = await openSession();
    session.setAnnotations([]);
    whileEmbedding(() => void session.toggleOverlayMode());
    await session.save();
    expect(session.overlayMode).toBe(true);
  });

  it("does not put an image twice into a copy that is saved during an embed", async () => {
    const { fake, session, whileEmbedding } = await openSession();
    const copied: string[][] = [];
    const saveCopy = fake.ipc.savePdfCopy.bind(fake.ipc);
    fake.ipc.savePdfCopy = (docId, path, data) => {
      copied.push(data.images.map((item) => item.id));
      return saveCopy(docId, path, data);
    };
    fake.setNextSavePdfPath("C:/Docs/copy.pdf");
    session.setImages([image("img-1")]);
    let copying: Promise<string | null> | undefined;
    whileEmbedding(() => {
      session.setImages([...session.images, image("img-2")]);
      copying = session.saveCopy();
    });
    // The embed takes longer than choosing where to save the copy.
    const embed = fake.ipc.embedPdfDocument;
    fake.ipc.embedPdfDocument = async (docId, data) => {
      const result = await embed(docId, data);
      await new Promise((resolve) => setTimeout(resolve, 10));
      return result;
    };
    await session.save();
    expect(await copying).toBe("C:/Docs/copy.pdf");
    expect(copied).toEqual([["img-2"]]);
  });

  /** Runs `action` before Keep Overlay has finished. */
  function whileKeeping(fake: ReturnType<typeof createFakeIpc>, action: () => void) {
    const keep = fake.ipc.keepPdfOverlay.bind(fake.ipc);
    fake.ipc.keepPdfOverlay = async (docId, data) => {
      const kept = await keep(docId, data);
      action();
      return kept;
    };
  }

  it("keeps everything the user does during Keep Overlay as unsaved", async () => {
    const { session, fake } = await openSession();
    session.setImages([image("img-1"), image("img-2")]);
    whileKeeping(fake, () => {
      session.setImages([{ ...session.images[1], pageIndex: 1 }, image("img-3")]);
      session.setBookmarks([...session.bookmarks, bookmark("bm-user-1", "New")]);
      session.setAnnotations(session.annotations.slice(1));
      session.setFormFields(session.formFields.map((item) => ({ ...item, value: "Lyon" })));
    });
    await session.keepOverlay();

    expect(session.hasOverlay).toBe(true);
    expect(session.images.map(({ id, pageIndex }) => [id, pageIndex])).toEqual([
      ["img-2", 1],
      ["img-3", 0],
    ]);
    expect(titles(session)).toEqual(["One", "Two", "Three", "New"]);
    expect(notes(session)).toEqual(["B", "C"]);
    expect(session.formFields.map((item) => item.value)).toEqual(["Lyon", "Lyon"]);
    expect(session.isDirty).toBe(true);

    for (let step = 0; step < 4; step += 1) await session.applyHistoryStep("undo");
    expect(session.images.map((item) => item.id)).toEqual(["img-1", "img-2"]);
    expect(session.isDirty).toBe(false);
  });

  it("puts newer edits on the page they were made on when Keep Overlay drops the page plan", async () => {
    const { session, fake } = await openSession();
    await session.deletePages([0]);
    const keep = fake.ipc.keepPdfOverlay.bind(fake.ipc);
    fake.ipc.keepPdfOverlay = async (docId, data) => {
      const kept = await keep(docId, { ...data, pageSpecs: null });
      session.setAnnotations([...session.annotations, note("ann-1", "On the old page 2")]);
      return kept;
    };
    await session.keepOverlay();
    expect(session.pages).toHaveLength(3);
    expect(session.annotations.find((item) => item.id === "ann-1")?.pageIndex).toBe(1);
  });
});
