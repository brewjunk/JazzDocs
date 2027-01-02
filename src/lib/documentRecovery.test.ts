import { describe, expect, it, vi } from "vitest";
import { withEffects } from "../test/effects.svelte";
import { createFakeAppHost } from "../test/fakeAppHost";
import type { FakeIpcOptions } from "../test/fakeIpc";
import { createReadingModules } from "../test/readingModules.svelte";
import { DocumentRecovery } from "./documentRecovery.svelte";
import type { RecoveryMarkdownTab, RecoveryPdfTab, RecoveryTab } from "./ipc";
import { isTabDirty } from "./openDocuments.svelte";

const A = "C:/Docs/a.md";
const PDF = "C:/Docs/spec.pdf";
const BOOKMARK = { id: "b", title: "Recovered", pageIndex: 0, yPt: null, children: [] };

function setUp(options: FakeIpcOptions = {}) {
  const app = createFakeAppHost({
    files: { [A]: "# A" },
    pdfs: { [PDF]: { pages: [{ text: "Page 1" }] } },
    ...options,
  });
  const window = { isRunning: true };
  const modules = withEffects(() => {
    const isRunning = () => window.isRunning;
    const { host, documents, preferences, saving } = createReadingModules(app.host, isRunning);
    return {
      documents,
      preferences,
      recovery: new DocumentRecovery(host, { documents, preferences, saving, isRunning }),
    };
  });
  const restore = (tabs: RecoveryTab[], activeTabId: string | null = null) =>
    modules.recovery.restore({ version: 1, activeTabId, tabs }, () => false);
  return { ...app, ...modules, window, restore };
}

const markdown = (changes: Partial<RecoveryMarkdownTab> = {}): RecoveryMarkdownTab => ({
  kind: "markdown",
  tabId: "old-1",
  path: A,
  title: "a.md",
  content: "# Unsaved",
  diskContent: "# A",
  hasUnsavedChanges: true,
  ...changes,
});
const draft = markdown({
  tabId: "old-2",
  path: null,
  title: "Untitled.md",
  content: "Draft",
  diskContent: "",
});
const pdf: RecoveryPdfTab = {
  kind: "pdf",
  tabId: "old-3",
  path: PDF,
  title: "spec.pdf",
  hasUnsavedChanges: true,
  pendingOverlay: {
    overlayMode: false,
    bookmarks: [BOOKMARK],
    annotations: [],
    pageSpecs: null,
    textEdits: [],
    images: [],
    formFields: [],
  },
};

describe("Restoring the Recovery Cache", () => {
  it("brings back unsaved changes, drafts and PDF edits, and the tab that was shown", async () => {
    const { documents, recovery, restore } = setUp();
    const shown = await restore([markdown(), draft, pdf], "old-2");
    expect(documents.all.map((t) => isTabDirty(t))).toEqual([true, true, true]);
    expect(shown).toBe(documents.all[1].id);
    expect(recovery.recoveredTabs).toHaveLength(3);
  });

  it("shows the Document on disk when it had no unsaved changes", async () => {
    const { documents, recovery, restore } = setUp();
    await restore([markdown({ content: "# Old", diskContent: "# Old", hasUnsavedChanges: false })]);
    expect(documents.all[0]).toMatchObject({ content: "# A", diskContent: "# A" });
    expect(recovery.recoveredTabs).toHaveLength(0);
  });

  it("keeps unsaved Markdown changes when the Document is gone, and skips a missing PDF Document", async () => {
    const { documents, restore } = setUp({ files: {}, pdfs: {} });
    await restore([markdown(), pdf]);
    expect(documents.all).toHaveLength(1);
    expect(documents.all[0]).toMatchObject({ path: A, content: "# Unsaved" });
  });

  it("holds the edits of a locked PDF Document until it is unlocked", async () => {
    const { documents, recovery, restore, host } = setUp({
      pdfs: { [PDF]: { password: "secret", pages: [{ text: "Page 1" }] } },
    });
    await restore([pdf]);
    const [tab] = documents.all;
    expect(tab.kind === "pdf" && tab.session.deferredRecoveryOverlay?.bookmarks).toEqual([BOOKMARK]);
    expect(recovery.recoveredTabs).toHaveLength(1);

    const unlocked = await host.ipc.openPdfDocument(PDF, "secret");
    if (tab.kind !== "pdf" || unlocked.status !== "opened") throw new Error("Expected it to open");
    await tab.session.unlockWithDocument(unlocked.document);
    expect(tab.session.bookmarks).toEqual([BOOKMARK]);
    expect(recovery.recoveredTabs).toHaveLength(1);
  });

  it("stops when the window is gone", async () => {
    const { documents, recovery } = setUp();
    await recovery.restore({ version: 1, activeTabId: null, tabs: [markdown()] }, () => true);
    expect(documents.all).toHaveLength(0);
  });
});

describe("Recovered Documents", () => {
  it("are saved one at a time while one is shown", async () => {
    const { documents, recovery, restore, fake } = setUp();
    await restore([markdown(), pdf]);
    documents.activate(documents.all[0].id);
    expect(recovery.shownTab?.id).toBe(documents.all[0].id);
    await recovery.save();
    expect(fake.savedFiles[A]).toBe("# Unsaved");
    expect(recovery.recoveredTabs.map((t) => t.kind)).toEqual(["pdf"]);
  });

  it("are all discarded when none is shown, which empties the Recovery Cache", async () => {
    const { documents, recovery, restore, fake } = setUp();
    await restore([draft]);
    expect(recovery.shownTab).toBeNull();
    await recovery.discard();
    expect(documents.all).toHaveLength(0);
    expect(fake.recoveryClears).toBe(1);
  });

  it("show the version on disk again after discarding", async () => {
    const { documents, recovery, restore } = setUp();
    await restore([markdown()]);
    documents.activate(documents.all[0].id);
    await recovery.discard();
    expect(documents.activeMarkdown).toMatchObject({ content: "# A", recovered: false });
  });
});

describe("Recovered Documents with Auto-Save on", () => {
  function setUpAutoSave(options: FakeIpcOptions = {}) {
    const app = setUp(options);
    app.preferences.use({ theme: "light", reopenLastSession: false, autoSave: true });
    return app;
  }

  it("are saved without asking when the Document is still as it was", async () => {
    const { documents, recovery, restore, fake } = setUpAutoSave();
    await restore([markdown()]);
    expect(recovery.recoveredTabs).toHaveLength(0);
    await vi.waitFor(() => expect(isTabDirty(documents.all[0])).toBe(false));
    expect(fake.savedFiles[A]).toBe("# Unsaved");
  });

  it.each([
    ["changed meanwhile", { files: { [A]: "# Theirs" } }, markdown()],
    ["is gone", { files: {} }, markdown()],
    ["was never saved", {}, draft],
    ["is a PDF Document", {}, pdf],
  ])("wait for the user when the Document %s", async (_, options: FakeIpcOptions, tab) => {
    const { recovery, restore, fake } = setUpAutoSave(options);
    const before = { ...fake.savedFiles };
    await restore([tab]);
    // Longer than Auto-Save waits before it writes.
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(fake.savedFiles).toEqual(before);
    expect(fake.savedPdfOverlays).toHaveLength(0);
    expect(recovery.recoveredTabs).toHaveLength(1);
  });
});

describe("Snapshots for the Recovery Cache", () => {
  it("follow each edit while the window is running", async () => {
    const { documents, fake } = setUp();
    documents.activate((await documents.load(A))!.id);
    documents.activeMarkdown!.content = "# Changed";
    await vi.waitFor(() =>
      expect(fake.recoverySnapshots.at(-1)).toMatchObject({
        activeTabId: documents.activeId,
        tabs: [{ path: A, content: "# Changed", diskContent: "# A", hasUnsavedChanges: true }],
      }),
    );
  });

  it("are also taken while the author types without a pause", async () => {
    const { documents, fake } = setUp();
    documents.activate((await documents.load(A))!.id);
    for (let typed = 1; typed <= 30; typed += 1) {
      documents.activeMarkdown!.content = `# ${typed}`;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect(fake.recoverySnapshots.at(-1)?.tabs[0]).toMatchObject({ hasUnsavedChanges: true });
  });

  it("are taken right after an Auto-Save, so that they never hold older changes for long", async () => {
    const { documents, preferences, fake } = setUp();
    preferences.use({ theme: "light", reopenLastSession: false, autoSave: true });
    documents.activate((await documents.load(A))!.id);
    documents.activeMarkdown!.content = "# Changed";
    await vi.waitFor(() => expect(isTabDirty(documents.all[0])).toBe(false), { interval: 5 });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(fake.recoverySnapshots.at(-1)?.tabs[0]).toMatchObject({ hasUnsavedChanges: false });
  });

  it("are not taken before the start is finished, which would replace the last ones", async () => {
    const { documents, window, fake } = setUp();
    window.isRunning = false;
    await documents.load(A);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(fake.recoverySnapshots).toEqual([]);
  });
});
