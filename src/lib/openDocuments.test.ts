import { afterEach, describe, expect, it, vi } from "vitest";
import type { FakeIpcOptions } from "../test/fakeIpc";
import { createFakeAppHost } from "../test/fakeAppHost";
import { type MarkdownTab, OpenDocuments, tabTitle } from "./openDocuments.svelte";

const A = "C:/Docs/a.md";
const B = "C:/Docs/b.md";
const PDF = "C:/Docs/spec.pdf";

function openDocuments(options: FakeIpcOptions = {}) {
  const app = createFakeAppHost({
    files: { [A]: "# A", [B]: "# B" },
    pdfs: { [PDF]: { pages: [{ text: "Page 1" }] } },
    ...options,
  });
  const documents = new OpenDocuments(app.host);
  const show = async (path: string) => {
    const loaded = await documents.load(path);
    documents.activate(loaded!.id);
    return loaded!.id;
  };
  return { ...app, documents, show };
}

describe("Open Documents", () => {
  afterEach(() => vi.restoreAllMocks());

  it("shows the next Document when the one that is shown closes", async () => {
    const { documents, show } = openDocuments();
    const a = await show(A);
    const b = await show(B);
    const pdf = await show(PDF);

    documents.activate(a);
    documents.close(a);
    expect(documents.activeId).toBe(b);

    documents.activate(pdf);
    documents.close(pdf);
    expect(documents.activeId).toBe(b);

    documents.close(b);
    expect(documents.activeId).toBeNull();
    expect(documents.active).toBeNull();
  });

  it("keeps showing the same Document when another one closes", async () => {
    const { documents, show } = openDocuments();
    const a = await show(A);
    const b = await show(B);
    documents.close(a);
    expect(documents.activeId).toBe(b);
  });

  it("remembers the open Documents for the next Session, without untitled drafts", async () => {
    const { documents, show, fake } = openDocuments();
    await show(A);
    await show(PDF);
    documents.activate(documents.addMarkdown({ path: null, title: "Untitled.md", content: "" }));
    documents.persistSession();
    await vi.waitFor(() =>
      expect(fake.sessionSaves.at(-1)).toEqual({ openPaths: [A, PDF], activePath: null }),
    );
  });

  it("does not replace the Session from an empty secondary window", async () => {
    const { documents, host, fake } = openDocuments({ isSecondaryWindow: true });
    documents.persistSession();
    await host.ipc.writesFinished();
    expect(fake.sessionSaves).toEqual([]);
  });

  it("finds an open Document whatever way its path is written", async () => {
    const { documents, show } = openDocuments();
    const a = await show(A);
    expect(documents.findByPath("c:\\docs\\A.md")?.id).toBe(a);
    expect(documents.findByPath(B)).toBeUndefined();
  });

  it("keeps two Documents on Linux apart whose names differ only in case", async () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (X11; Linux x86_64)");
    const { host, documents, show } = openDocuments({
      files: { "/docs/notes.md": "# Lower", "/docs/Notes.md": "# Upper" },
    });
    const lower = documents.find(await show("/docs/notes.md")) as MarkdownTab;
    lower.content = "# Unsaved";
    expect(documents.findByPath("/docs/Notes.md")).toBeUndefined();

    documents.showCreated(await host.ipc.openMarkdownDocument("/docs/Notes.md"));
    expect(documents.all).toHaveLength(2);
    expect(lower.content).toBe("# Unsaved");
  });

  it("asks for what the user is typing before it shows another Document", async () => {
    const { documents, show, shell } = openDocuments();
    const pdf = await show(PDF);
    const before = shell.commits;
    documents.activate(pdf);
    expect(shell.commits).toBe(before);

    let shownWhenAsked: string | null = null;
    shell.onCommit = async () => {
      shownWhenAsked = documents.activeId;
    };
    await show(A);
    expect(shownWhenAsked).toBe(pdf);
  });

  it("stops watching a Markdown Document and releases a PDF Document when they close", async () => {
    const { documents, show, host, fake } = openDocuments();
    const a = await show(A);
    const pdf = await show(PDF);
    documents.close(a);
    documents.close(pdf);
    await host.ipc.writesFinished();
    expect(fake.unwatchedPaths).toEqual([A]);
    expect(fake.closedPdfDocIds).toHaveLength(1);
  });

  it("ends one watch for each time a Markdown Document was opened", async () => {
    const { documents, show, host, fake } = openDocuments();
    const first = await show(A);
    const second = await show(A);
    documents.close(first);
    documents.close(second);
    await host.ipc.writesFinished();
    expect(fake.unwatchedPaths).toEqual([A, A]);

    await show(B);
    // Creating a Document opens it, but here a tab has it already.
    documents.showCreated({ path: B, title: "b.md", content: "# New" });
    await host.ipc.writesFinished();
    expect(fake.unwatchedPaths).toEqual([A, A, B]);
  });

  it("releases a PDF Document that was loaded too late", async () => {
    const { documents, host, fake } = openDocuments();
    expect(await documents.load(PDF, () => true)).toBeNull();
    await host.ipc.writesFinished();
    expect(documents.all).toHaveLength(0);
    expect(fake.closedPdfDocIds).toHaveLength(1);
  });

  it("keeps a locked PDF Document open until the user unlocks it", async () => {
    const { documents } = openDocuments({
      pdfs: { [PDF]: { password: "secret", pages: [{ text: "Page 1" }] } },
    });
    const loaded = await documents.load(PDF);
    expect(loaded?.opened).toBe(false);
    documents.activate(loaded!.id);
    expect(documents.activePdf?.session.locked).toBe(true);
    expect(tabTitle(documents.active!)).toBe("spec.pdf");
  });

  it("takes in a change on disk, but never over unsaved changes", async () => {
    const { documents, show } = openDocuments();
    await show(A);
    documents.takeInMarkdownChange({ path: A, content: "# Newer" });
    expect(documents.activeMarkdown?.content).toBe("# Newer");

    documents.activeMarkdown!.content = "# Mine";
    documents.takeInMarkdownChange({ path: A, content: "# Theirs" });
    expect(documents.activeMarkdown?.content).toBe("# Mine");
    expect(documents.activeMarkdown?.externalChangeContent).toBe("# Theirs");
  });

  it("shows a created Markdown Document in the tab that already has its path", async () => {
    const { documents, show } = openDocuments();
    const a = await show(A);
    await show(B);
    documents.showCreated({ path: A, title: "a.md", content: "# From template" });
    expect(documents.all).toHaveLength(2);
    expect(documents.activeId).toBe(a);
    expect(documents.activeMarkdown?.content).toBe("# From template");
  });
});
