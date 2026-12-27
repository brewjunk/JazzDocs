import { render, screen, waitFor, within } from "@testing-library/svelte";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import App from "./App.svelte";
import { createFakeIpc } from "./test/fakeIpc";

const REPORT = "C:/Docs/report.pdf";
const OTHER = "C:/Docs/other.pdf";
const NOTES = "C:/Docs/notes.md";

function cityField() {
  return {
    id: "form-p0-0",
    name: "city",
    pageIndex: 0,
    kind: "text" as const,
    rect: { left: 0.1, top: 0.5, width: 0.3, height: 0.04 },
    value: "",
    checked: false,
    options: [],
    exportValue: "",
    multiline: false,
    readOnly: false,
  };
}

async function openReport(options: Parameters<typeof createFakeIpc>[0] = {}) {
  const user = userEvent.setup();
  const fake = createFakeIpc({
    files: { [NOTES]: "# Notes" },
    pdfs: {
      [REPORT]: {
        pages: [{ text: "Quarterly report" }, { text: "Second page" }],
        formFields: [cityField()],
      },
      [OTHER]: { pages: [{ text: "Another document" }], formFields: [cityField()] },
    },
    nextOpenPath: REPORT,
    ...options,
  });
  // The app copies the commands when it starts, so this has to be in place before that.
  const backend = { beforeTextEdits: async () => {} };
  const apply = fake.ipc.applyPdfTextEdits.bind(fake.ipc);
  fake.ipc.applyPdfTextEdits = async (docId, textEdits) => {
    await backend.beforeTextEdits();
    await apply(docId, textEdits);
  };
  render(App, { props: { ipc: fake.ipc } });
  await user.click(screen.getByRole("button", { name: "Open Document" }));
  await screen.findByRole("img", { name: /Page 1 of 2/i });
  return { user, fake, backend };
}

type Opened = Awaited<ReturnType<typeof openReport>>;

async function typeIntoTextBlock({ user }: Opened, text: string) {
  await user.keyboard("{Control>}{Shift>}a{/Shift}{/Control}");
  await user.click(screen.getByRole("button", { name: "Edit Text" }));
  await user.click(await screen.findByRole("button", { name: /Quarterly report/ }));
  const editor = await screen.findByTestId("pdf-text-block-editor");
  await user.clear(editor);
  await user.type(editor, text);
}

async function dropDocument({ fake }: Opened, path: string) {
  const name = path.split("/").pop()!;
  fake.triggerFileDrop([path]);
  await screen.findByRole("tab", { name: new RegExp(name) });
  await waitFor(() => {
    expect(screen.getByRole("tab", { name: new RegExp(name) })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });
}

/** Makes the next text edits take until the returned function is called. */
function holdTextEdits({ backend }: Opened): () => void {
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  backend.beforeTextEdits = () => released;
  return release;
}

describe("PDF Document Viewer — Bookmarks", () => {
  it("undoes one Bookmark change at a time", async () => {
    const { user } = await openReport();
    await user.keyboard("{Control>}b{/Control}");
    const drawer = within(screen.getByTestId("pdf-bookmarks-drawer"));
    await user.click(drawer.getAllByRole("button", { name: "Add Bookmark" })[0]);
    await user.click(await drawer.findByRole("button", { name: "Rename Page 1" }));
    const input = await drawer.findByRole("textbox", { name: "Rename bookmark" });
    await user.clear(input);
    await user.type(input, "Summary{Enter}");
    expect(await drawer.findByRole("button", { name: /^Summary/ })).toBeInTheDocument();

    await user.keyboard("{Control>}z{/Control}");
    expect(await drawer.findByRole("button", { name: /^Page 1/ })).toBeInTheDocument();
    await user.keyboard("{Control>}z{/Control}");
    expect(await drawer.findByText("No bookmarks yet.")).toBeInTheDocument();
  });

  it("keeps Bookmarks independent after switching tabs and after reopening a PDF Overlay", async () => {
    const opened = await openReport();
    const { user, fake } = opened;
    await user.keyboard("{Control>}b{/Control}");
    const drawer = () => within(screen.getByTestId("pdf-bookmarks-drawer"));
    const addBookmark = async (title: string) => {
      await user.click(drawer().getAllByRole("button", { name: "Add Bookmark" })[0]);
      await user.click(await drawer().findByRole("button", { name: "Rename Page 1" }));
      const input = await drawer().findByRole("textbox", { name: "Rename bookmark" });
      await user.clear(input);
      await user.type(input, `${title}{Enter}`);
    };

    await addBookmark("First");
    await dropDocument(opened, NOTES);
    await user.click(screen.getByRole("tab", { name: /report\.pdf/ }));
    await addBookmark("Second");

    await user.click(screen.getByRole("button", { name: "File" }));
    await user.click(screen.getByRole("menuitem", { name: /Save to PDF Overlay/i }));
    await waitFor(() => expect(fake.savedPdfOverlays).toHaveLength(1));
    await user.keyboard("{Control>}w{/Control}");
    await waitFor(() => expect(fake.closedPdfDocIds).toHaveLength(1));
    fake.triggerFileDrop([REPORT]);
    await screen.findByRole("img", { name: /Page 1 of 2/i });
    await addBookmark("Third");

    await user.click(drawer().getByRole("button", { name: "Delete First" }));
    expect(drawer().queryByRole("button", { name: /^First/ })).not.toBeInTheDocument();
    expect(drawer().getByRole("button", { name: /^Second/ })).toBeInTheDocument();
    expect(drawer().getByRole("button", { name: /^Third/ })).toBeInTheDocument();
  });
});

describe("PDF Document Viewer — printing", () => {
  it("prints edits that are not saved yet, including text still being typed", async () => {
    const opened = await openReport();
    const { user, fake } = opened;
    await typeIntoTextBlock(opened, "Yearly report");
    await user.type(await screen.findByRole("textbox", { name: /city/i }), "Lyon");

    await user.keyboard("{Control>}p{/Control}");

    await waitFor(() => expect(fake.printedPdfDocuments).toHaveLength(1));
    const { data } = fake.printedPdfDocuments[0];
    expect(data.formFields[0].value).toBe("Lyon");
    expect(data.textEdits.map((edit) => edit.text)).toEqual(["Yearly report"]);
    expect(fake.embeddedPdfDocuments).toHaveLength(0);
    expect(fake.savedPdfOverlays).toHaveLength(0);
  });

  it("waits for a change that the open document does not have yet", async () => {
    const opened = await openReport();
    const { user, fake } = opened;
    await typeIntoTextBlock(opened, "Yearly report");
    const release = holdTextEdits(opened);

    await user.keyboard("{Control>}p{/Control}");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(fake.printedPdfDocuments).toHaveLength(0);

    release();
    await waitFor(() => expect(fake.printedPdfDocuments).toHaveLength(1));
  });

  it("names the characters of text boxes that could not be printed", async () => {
    const { user } = await openReport({ unsupportedCharacters: ["ש"] });
    await user.keyboard("{Control>}p{/Control}");
    expect(await screen.findByText(/Some characters can't be printed.*ש/)).toBeInTheDocument();
  });

  it("asks what to do when another program has just changed the PDF Document", async () => {
    const { user, fake } = await openReport({ printPdfConflict: true });
    await user.keyboard("{Control>}p{/Control}");
    expect(await screen.findByText(/Choose what to do in the banner first/)).toBeInTheDocument();
    expect(fake.printedPdfDocuments).toHaveLength(0);
  });
});

describe("PDF Document Viewer — text being edited is kept", () => {
  const waysToLeave: Array<[string, (opened: Opened) => Promise<void>]> = [
    [
      "switching to another tab",
      async ({ user }) => user.click(screen.getByRole("tab", { name: /other\.pdf/ })),
    ],
    [
      "opening another Document",
      (opened) => dropDocument(opened, NOTES),
    ],
    [
      "starting a new Markdown Document",
      async ({ user }) => {
        await user.keyboard("{Control>}n{/Control}");
        await screen.findByRole("tab", { name: /Untitled/ });
      },
    ],
  ];

  it.each(waysToLeave)("when %s", async (_way, leave) => {
    const opened = await openReport();
    const { user, fake } = opened;
    await dropDocument(opened, OTHER);
    await user.click(screen.getByRole("tab", { name: /report\.pdf/ }));
    await screen.findByRole("img", { name: /Page 1 of 2/i });
    await typeIntoTextBlock(opened, "Annual report");

    await leave(opened);
    await user.click(screen.getByRole("tab", { name: /report\.pdf/ }));
    await waitFor(() => {
      expect(screen.getAllByTestId("pdf-text-layer")[0]).toHaveTextContent("Annual report");
    });
    await user.keyboard("{Control>}s{/Control}");
    await waitFor(() => expect(fake.embeddedPdfDocuments).toHaveLength(1));
    expect(fake.embeddedPdfDocuments[0].path).toBe(REPORT);
    expect(fake.embeddedPdfDocuments[0].pages[0].text).toBe("Annual report");
  });

  it("when a form field still has the focus while another Document opens", async () => {
    const opened = await openReport();
    const { user, fake } = opened;
    await user.type(screen.getByRole("textbox", { name: "city" }), "Wellington");
    await dropDocument(opened, OTHER);
    expect(screen.getByRole("textbox", { name: "city" })).toHaveValue("");

    await user.click(screen.getByRole("tab", { name: /report\.pdf/ }));
    await waitFor(() => {
      expect(screen.getByRole("textbox", { name: "city" })).toHaveValue("Wellington");
    });
    await user.keyboard("{Control>}s{/Control}");
    await waitFor(() => expect(fake.embeddedPdfDocuments).toHaveLength(1));
    expect(fake.embeddedPdfDocuments[0].data.formFields[0].value).toBe("Wellington");
  });

  it("when the user goes on to manage pages", async () => {
    const opened = await openReport();
    const { user, fake } = opened;
    await typeIntoTextBlock(opened, "Annual report");
    await user.click(screen.getByRole("button", { name: "View" }));
    await user.click(screen.getByRole("menuitemcheckbox", { name: /Manage Pages/i }));
    await user.click(await screen.findByRole("checkbox", { name: "Select page 2" }));
    await user.click(screen.getByRole("button", { name: "Rotate 90° CW" }));
    await waitFor(() => expect(fake.appliedPdfTextEdits.at(-1)?.textEdits).toHaveLength(1));
    expect(fake.appliedPdfTextEdits.at(-1)!.textEdits[0].text).toBe("Annual report");
  });

  it("asks before closing the window when a text edit is still being applied to a tab in the background", async () => {
    const opened = await openReport();
    const { fake } = opened;
    await dropDocument(opened, OTHER);
    await opened.user.click(screen.getByRole("tab", { name: /report\.pdf/ }));
    await screen.findByRole("img", { name: /Page 1 of 2/i });
    await typeIntoTextBlock(opened, "Annual report");

    const finishApplying = holdTextEdits(opened);
    await opened.user.click(screen.getByRole("tab", { name: /other\.pdf/ }));
    void fake.triggerWindowCloseRequest();
    finishApplying();

    expect(await screen.findByTestId("unsaved-changes-modal")).toHaveTextContent("report.pdf");
    expect(fake.windowActions).not.toContain("close");
  });

  it("in the same Document when the user shows another one before a save has started", async () => {
    const opened = await openReport();
    const { user, fake } = opened;
    await dropDocument(opened, OTHER);
    await user.click(screen.getByRole("tab", { name: /report\.pdf/ }));
    await screen.findByRole("img", { name: /Page 1 of 2/i });
    await typeIntoTextBlock(opened, "Annual report");

    const finishApplying = holdTextEdits(opened);
    await user.keyboard("{Control>}s{/Control}");
    await user.click(screen.getByRole("tab", { name: /other\.pdf/ }));
    finishApplying();
    await waitFor(() => expect(fake.embeddedPdfDocuments).toHaveLength(1));
    expect(fake.embeddedPdfDocuments[0].path).toBe(REPORT);
  });

  it("in a form field when an undo finishes in the meantime", async () => {
    const opened = await openReport();
    const { user, fake } = opened;
    await typeIntoTextBlock(opened, "Annual report{Enter}");
    await waitFor(() => expect(fake.appliedPdfTextEdits).toHaveLength(1));
    await user.click(screen.getByRole("button", { name: "Select" }));

    const finishApplying = holdTextEdits(opened);
    await user.keyboard("{Control>}z{/Control}");
    await user.type(screen.getByRole("textbox", { name: "city" }), "Wellington");
    finishApplying();
    await waitFor(() => expect(fake.appliedPdfTextEdits).toHaveLength(2));
    await waitFor(() => {
      expect(screen.getAllByTestId("pdf-text-layer")[0]).toHaveTextContent("Quarterly report");
    });
    expect(screen.getByRole("textbox", { name: "city" })).toHaveValue("Wellington");
  });

  it("when a text edit cannot be applied, so that the user can try again", async () => {
    const opened = await openReport();
    const { user, fake, backend } = opened;
    await typeIntoTextBlock(opened, "Annual report");
    backend.beforeTextEdits = async () => {
      throw new Error("The PDF Document cannot be read");
    };
    await user.keyboard("{Enter}");
    expect(await screen.findByRole("alert")).toHaveTextContent("cannot be read");
    expect(await screen.findByTestId("pdf-text-block-editor")).toHaveValue("Annual report");

    backend.beforeTextEdits = async () => {};
    await user.click(screen.getByRole("button", { name: "Apply" }));
    await waitFor(() => expect(fake.appliedPdfTextEdits.at(-1)?.textEdits).toHaveLength(1));
  });

  it("in open search results, which follow a text edit and its undo", async () => {
    const opened = await openReport();
    const { user } = opened;
    await user.keyboard("{Control>}f{/Control}");
    await user.type(await screen.findByRole("textbox", { name: "Find" }), "Annual");
    (document.activeElement as HTMLElement).blur();
    await typeIntoTextBlock(opened, "Annual report{Enter}");
    await waitFor(() => expect(screen.getAllByTestId("pdf-search-match")).toHaveLength(1));
    await user.click(screen.getByRole("button", { name: "Select" }));
    await user.keyboard("{Control>}z{/Control}");
    await waitFor(() => {
      expect(screen.queryByTestId("pdf-search-match")).not.toBeInTheDocument();
    });
  });
});

describe("PDF Document Viewer — typing while saving", () => {
  const storedNote = (id: string, note: string, top: number) => ({
    id,
    kind: "note" as const,
    pageIndex: 0,
    rects: [{ left: 0.1, top, width: 0.03, height: 0.03 }],
    color: "#F4D06F",
    quotedText: "",
    note,
  });

  /** Opens a PDF Document where saving takes until `finishSave` and moves ids like the backend. */
  async function openWithSlowSave() {
    const user = userEvent.setup();
    const fake = createFakeIpc({
      pdfs: {
        [REPORT]: {
          pages: [{ text: "Quarterly report" }],
          bookmarks: ["One", "Two", "Three"].map((title, index) => ({
            id: `bm-${index + 1}`, title, pageIndex: 0, yPt: 700, children: [],
          })),
          annotations: [
            storedNote("annot-p0-0", "First", 0.1),
            storedNote("annot-p0-1", "Second", 0.3),
            storedNote("annot-p0-2", "Third", 0.5),
          ],
          formFields: [
            { ...cityField(), id: "form-p0-3" },
            { ...cityField(), id: "form-p0-4", name: "street" },
          ],
        },
      },
      nextOpenPath: REPORT,
    });
    let finishSave!: () => void;
    const finished = new Promise<void>((resolve) => (finishSave = resolve));
    const embed = fake.ipc.embedPdfDocument.bind(fake.ipc);
    fake.ipc.embedPdfDocument = async (docId, data) => {
      const result = await embed(docId, data);
      await finished;
      if (result.status !== "embedded") return result;
      const { document } = result;
      return {
        status: "embedded",
        document: {
          ...document,
          bookmarks: document.bookmarks.map((item, i) => ({ ...item, id: `bm-${i + 1}` })),
          annotations: document.annotations.map((item, i) => ({ ...item, id: `annot-p0-${i}` })),
          formFields: document.formFields!.map((item, i) => ({
            ...item,
            id: `form-p0-${document.annotations.length + i}`,
          })),
        },
      };
    };
    render(App, { props: { ipc: fake.ipc } });
    await user.click(screen.getByRole("button", { name: "Open Document" }));
    await screen.findByRole("img", { name: /Page 1 of 1/i });
    await user.keyboard("{Control>}b{/Control}");
    const drawer = within(screen.getByTestId("pdf-bookmarks-drawer"));
    return { user, fake, drawer, finishSave };
  }

  it("renames the Bookmark that the user chose, although its id has moved", async () => {
    const { user, fake, drawer, finishSave } = await openWithSlowSave();
    await user.click(drawer.getByRole("button", { name: "Delete One" }));
    await user.keyboard("{Control>}s{/Control}");
    await waitFor(() => expect(fake.embeddedPdfDocuments).toHaveLength(1));
    await user.click(drawer.getByRole("button", { name: "Rename Two" }));
    const input = await drawer.findByRole("textbox", { name: "Rename bookmark" });
    await user.clear(input);
    await user.type(input, "Second");
    finishSave();
    await waitFor(() => expect(input).not.toBeInTheDocument());
    await waitFor(() =>
      expect(drawer.getByRole("textbox", { name: "Rename bookmark" })).toHaveFocus(),
    );
    await user.keyboard("{Control>}s{/Control}");

    await waitFor(() => expect(fake.embeddedPdfDocuments).toHaveLength(2));
    expect(fake.embeddedPdfDocuments[1].data.bookmarks.map((item) => item.title)).toEqual([
      "Second",
      "Three",
    ]);
  });

  it("puts typed text into the Annotation that the user chose, although its id has moved", async () => {
    const { user, fake, finishSave } = await openWithSlowSave();
    const pins = () => screen.getAllByTestId("pdf-annotation");
    await user.click(pins()[0]);
    await user.click(await screen.findByRole("button", { name: /^Delete Annotation/i }));
    await user.keyboard("{Control>}s{/Control}");
    await waitFor(() => expect(fake.embeddedPdfDocuments).toHaveLength(1));
    await user.click(pins()[0]);
    const input = await screen.findByDisplayValue("Second");
    await user.type(input, " thought");
    finishSave();
    await waitFor(() =>
      expect(pins()[0]).toHaveAttribute("data-annotation-id", "annot-p0-0"),
    );
    await user.keyboard("{Control>}s{/Control}");

    await waitFor(() => expect(fake.embeddedPdfDocuments).toHaveLength(2));
    expect(fake.embeddedPdfDocuments[1].data.annotations.map((item) => item.note)).toEqual([
      "Second thought",
      "Third",
    ]);
  });

  it("lets the user type on in the same form field, although its id has moved", async () => {
    const { user, fake, finishSave } = await openWithSlowSave();
    await user.click(screen.getAllByTestId("pdf-annotation")[0]);
    await user.click(await screen.findByRole("button", { name: /^Delete Annotation/i }));
    await user.keyboard("{Control>}s{/Control}");
    await waitFor(() => expect(fake.embeddedPdfDocuments).toHaveLength(1));
    await user.click(screen.getByRole("textbox", { name: "city" }));
    await user.keyboard("Lyn{ArrowLeft}");
    finishSave();
    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: "city" })).toHaveAttribute(
        "data-field-id",
        "form-p0-2",
      ),
    );
    await waitFor(() => expect(screen.getByRole("textbox", { name: "city" })).toHaveFocus());
    await user.keyboard("o{Control>}s{/Control}");

    await waitFor(() => expect(fake.embeddedPdfDocuments).toHaveLength(2));
    expect(fake.embeddedPdfDocuments[1].data.formFields.map((item) => item.value)).toEqual([
      "Lyon",
      "",
    ]);
  });
});
