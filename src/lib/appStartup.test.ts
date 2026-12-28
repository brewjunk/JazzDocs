import { describe, expect, it, vi } from "vitest";
import { withEffects } from "../test/effects.svelte";
import { createFakeAppHost } from "../test/fakeAppHost";
import type { FakeIpcOptions } from "../test/fakeIpc";
import { createReadingModules } from "../test/readingModules.svelte";
import { AppStartup } from "./appStartup.svelte";
import { DocumentClosing } from "./documentClosing.svelte";
import { DocumentRecovery } from "./documentRecovery.svelte";
import { DocumentSaving } from "./documentSaving.svelte";
import type { AppPreferences, JazzDocsIpc, RecoverySnapshot } from "./ipc";
import { LastPages } from "./lastPages.svelte";
import { OpenDocuments, tabPath } from "./openDocuments.svelte";
import { Preferences } from "./preferences.svelte";
import { RecentDocuments } from "./recentDocuments.svelte";

const A = "C:/Docs/a.md";
const B = "C:/Docs/b.md";
const C = "C:/Docs/c.md";

const SNAPSHOT: RecoverySnapshot = {
  version: 1,
  activeTabId: "old",
  tabs: [
    {
      kind: "markdown",
      tabId: "old",
      path: A,
      title: "a.md",
      content: "# Unsaved",
      diskContent: "# A",
      hasUnsavedChanges: true,
    },
  ],
};
const SESSION = { openPaths: [A, B], activePath: B };

function setUp(options: FakeIpcOptions = {}, commands: Partial<JazzDocsIpc> = {}) {
  const app = createFakeAppHost(
    { files: { [A]: "# A", [B]: "# B", [C]: "# C" }, ...options },
    commands,
  );
  const { host } = app;
  const modules = withEffects(() => {
    const documents = new OpenDocuments(host);
    const preferences = new Preferences(host);
    const recent = new RecentDocuments(host.ipc);
    const isRunning = () => false;
    const { opening, copyQuestion } = createReadingModules(host, documents, recent);
    const saving = new DocumentSaving(host, {
      documents,
      preferences,
      recent,
      copyQuestion,
      isRunning,
    });
    const lastPages = new LastPages(host, documents);
    const closing = new DocumentClosing(host, {
      documents,
      preferences,
      recent,
      saving,
      copyQuestion,
      lastPages,
    });
    const recovery = new DocumentRecovery(host, { documents, saving, isRunning });
    const startup = new AppStartup(host, {
      documents,
      preferences,
      recent,
      opening,
      recovery,
      closing,
    });
    return { documents, preferences, startup };
  });
  const start = async () => {
    const stop = modules.startup.start();
    await vi.waitFor(() => expect(modules.startup.isReady).toBe(true));
    return stop;
  };
  const openPaths = () => modules.documents.all.map((t) => tabPath(t));
  return { ...app, ...modules, start, openPaths };
}

describe("Starting JazzDocs", () => {
  it("shows no Document by default", async () => {
    const { start, openPaths } = setUp({ initialSession: SESSION });
    await start();
    expect(openPaths()).toEqual([]);
  });

  it("reopens the last Session when the user wants that", async () => {
    const { start, openPaths, documents } = setUp({
      initialSession: SESSION,
      initialReopenLastSession: true,
    });
    await start();
    expect(openPaths()).toEqual([A, B]);
    expect(documents.activeMarkdown?.path).toBe(B);
  });

  it("skips Documents of the last Session that are gone", async () => {
    const { start, openPaths, documents } = setUp({
      files: { [A]: "# A" },
      initialSession: SESSION,
      initialReopenLastSession: true,
    });
    await start();
    expect(openPaths()).toEqual([A]);
    expect(documents.activeMarkdown?.path).toBe(A);
  });

  it("brings back unsaved changes instead of the last Session", async () => {
    const { start, openPaths, documents } = setUp({
      initialRecoverySnapshot: SNAPSHOT,
      initialSession: SESSION,
      initialReopenLastSession: true,
    });
    await start();
    expect(openPaths()).toEqual([A]);
    expect(documents.activeMarkdown?.content).toBe("# Unsaved");
  });

  it("opens what it is started with after what was open before", async () => {
    const { start, openPaths, documents } = setUp({
      initialSession: SESSION,
      initialReopenLastSession: true,
      initialLaunchPaths: [C],
    });
    await start();
    expect(openPaths()).toEqual([A, B, C]);
    expect(documents.activeMarkdown?.path).toBe(C);
  });

  it("leaves all of that to the primary window", async () => {
    const { start, openPaths, preferences } = setUp({
      isSecondaryWindow: true,
      initialTheme: "dark",
      initialRecoverySnapshot: SNAPSHOT,
      initialSession: SESSION,
      initialReopenLastSession: true,
      initialLaunchPaths: [C],
    });
    await start();
    expect(openPaths()).toEqual([]);
    expect(preferences.theme).toBe("dark");
  });

  it.each([
    "getPreferences",
    "listRecentDocuments",
    "beginRecoverySession",
    "getSession",
  ] as const)("still opens what it is started with when %s fails", async (command) => {
    const damaged = vi.fn(() => Promise.reject(new Error("damaged")));
    const { start, openPaths } = setUp(
      { initialReopenLastSession: true, initialLaunchPaths: [C] },
      { [command]: damaged },
    );
    await start();
    expect(damaged).toHaveBeenCalled();
    expect(openPaths()).toEqual([C]);
  });
});

describe("Documents that are passed on", () => {
  it("wait until the start is finished, and open in order", async () => {
    let finishRead!: (stored: AppPreferences) => void;
    const { startup, openPaths, documents, fake } = setUp(
      { initialLaunchPaths: [A] },
      {
        getPreferences: () =>
          new Promise((resolve) => {
            finishRead = resolve;
          }),
      },
    );
    startup.start();
    await vi.waitFor(() => expect(finishRead).toBeDefined());
    fake.triggerOpenDocuments([B]);
    fake.triggerFileDrop([C]);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(openPaths()).toEqual([]);

    finishRead({ theme: "light", reopenLastSession: false, autoSave: false });
    await vi.waitFor(() => expect(openPaths()).toEqual([A, B, C]));
    expect(documents.activeMarkdown?.path).toBe(C);
  });

  it("are not opened if the window goes away while they wait", async () => {
    const { start, openPaths, fake } = setUp();
    const stop = await start();
    fake.triggerOpenDocuments([A]);
    stop();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(openPaths()).toEqual([]);
  });

  it("are ignored once the window is gone", async () => {
    const { start, openPaths, fake } = setUp();
    const stop = await start();
    stop();
    fake.triggerOpenDocuments([A]);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(openPaths()).toEqual([]);
  });
});
