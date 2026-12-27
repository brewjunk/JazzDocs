import { render, screen, waitFor, within } from "@testing-library/svelte";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import App from "./App.svelte";
import { createFakeIpc } from "./test/fakeIpc";

const REPORT = "C:/Docs/report.pdf";
const OTHER = "C:/Docs/other.pdf";
const NOTES = "C:/Docs/notes.md";

function openFormField() {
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

async function openReport() {
  const user = userEvent.setup();
  const fake = createFakeIpc({
    files: { [NOTES]: "# Notes" },
    pdfs: {
      [REPORT]: {
        pages: [{ text: "Quarterly report" }, { text: "Second page" }],
        formFields: [openFormField()],
      },
      [OTHER]: { pages: [{ text: "Another document" }], formFields: [openFormField()] },
    },
    nextOpenPath: REPORT,
  });
  render(App, { props: { ipc: fake.ipc } });
  await user.click(screen.getByRole("button", { name: "Open Document" }));
  await screen.findByRole("img", { name: /Page 1 of 2/i });
  return { user, fake };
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

describe("PDF Document Viewer — unique Bookmarks", () => {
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

    let finishApplying!: () => void;
    const applying = new Promise<void>((resolve) => (finishApplying = resolve));
    const apply = fake.ipc.applyPdfTextEdits.bind(fake.ipc);
    fake.ipc.applyPdfTextEdits = async (docId, textEdits) => {
      await applying;
      await apply(docId, textEdits);
    };
    await opened.user.click(screen.getByRole("tab", { name: /other\.pdf/ }));
    void fake.triggerWindowCloseRequest();
    finishApplying();

    expect(await screen.findByTestId("unsaved-changes-modal")).toHaveTextContent("report.pdf");
    expect(fake.windowActions).not.toContain("close");
  });
});
