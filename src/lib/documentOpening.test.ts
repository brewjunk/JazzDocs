import { describe, expect, it } from "vitest";
import { createFakeAppHost } from "../test/fakeAppHost";
import { DocumentOpening } from "./documentOpening.svelte";
import type { JazzDocsIpc } from "./ipc";
import { OpenDocuments } from "./openDocuments.svelte";
import { RecentDocuments } from "./recentDocuments.svelte";

const A = "C:/Docs/a.md";
const PDF = "C:/Docs/spec.pdf";

function setUp(commands: Partial<JazzDocsIpc> = {}) {
  const app = createFakeAppHost(
    {
      files: { [A]: "# A" },
      pdfs: { [PDF]: { password: "secret", pages: [{ text: "Page 1" }] } },
    },
    commands,
  );
  const documents = new OpenDocuments(app.host);
  const recent = new RecentDocuments(app.host.ipc);
  const opening = new DocumentOpening(app.host, { documents, recent });
  return { ...app, documents, recent, opening };
}

describe("Opening a Document", () => {
  it("shows progress until the Document is there", async () => {
    const { documents, recent, opening } = setUp();
    const opened = opening.open(A);
    expect(opening.current).toMatchObject({ title: "a.md", path: A });
    await opened;
    expect(opening.current).toBeNull();
    expect(documents.activeMarkdown?.path).toBe(A);
    expect(recent.list[0]?.path).toBe(A);
  });

  it("shows the tab that already has the Document", async () => {
    const { documents, opening } = setUp();
    await opening.open(A);
    const first = documents.activeId;
    documents.activate(documents.addMarkdown({ path: null, title: "Untitled.md", content: "" }));
    await opening.open("c:\\docs\\a.md");
    expect(documents.all).toHaveLength(2);
    expect(documents.activeId).toBe(first);
  });

  it("says why a Document cannot be opened", async () => {
    const { documents, opening, shell } = setUp({
      openMarkdownDocument: () => Promise.reject(new Error("not found")),
    });
    await opening.open(A);
    expect(shell.error).toBe("not found");
    expect(opening.current).toBeNull();
    expect(documents.all).toHaveLength(0);
  });
});

describe("Unlocking a PDF Document", () => {
  it("asks again after a wrong password", async () => {
    const { documents, opening } = setUp();
    await opening.open(PDF);
    const tab = documents.activePdf!;
    await opening.unlock(tab, "wrong");
    expect(tab.session).toMatchObject({ locked: true, incorrectPassword: true });
    await opening.unlock(tab, "secret");
    expect(tab.session.locked).toBe(false);
  });

  it("releases it when the user closed the tab in the meantime", async () => {
    const { documents, opening, host, fake } = setUp();
    await opening.open(PDF);
    const tab = documents.activePdf!;
    const unlocked = opening.unlock(tab, "secret");
    documents.close(tab.id);
    await unlocked;
    await host.ipc.writesFinished();
    expect(fake.closedPdfDocIds).toHaveLength(1);
  });
});
