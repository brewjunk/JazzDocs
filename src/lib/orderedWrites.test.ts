import { describe, expect, it } from "vitest";
import { createFakeIpc } from "../test/fakeIpc";
import type { RecoverySnapshot } from "./ipc";
import { withOrderedWrites } from "./orderedWrites";

/** A disk on which each save waits until the test lets it finish. */
function slowDisk() {
  const fake = createFakeIpc();
  const started: string[] = [];
  const release: Array<(error?: Error) => void> = [];
  const wait = (name: string) => {
    started.push(name);
    return new Promise<void>((resolve, reject) => {
      release.push((error) => (error ? reject(error) : resolve()));
    });
  };
  const save = fake.ipc.saveMarkdownDocument;
  fake.ipc.saveMarkdownDocument = async (path, content, expected) => {
    await wait(`${path}: ${content}`);
    return save(path, content, expected);
  };
  fake.ipc.saveRecoverySnapshot = (snapshot) => wait(`snapshot ${snapshot.activeTabId}`);
  fake.ipc.clearRecoveryCache = () => wait("clear");
  return { fake, ipc: withOrderedWrites(fake.ipc), started, release };
}

function snapshot(activeTabId: string): RecoverySnapshot {
  return { version: 1, activeTabId, tabs: [] };
}

async function settle() {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("withOrderedWrites", () => {
  it("saves to the same file one after the other, however the path is written", async () => {
    const { fake, ipc, started, release } = slowDisk();
    const first = ipc.saveMarkdownDocument("C:/Docs/a.md", "one", null);
    const second = ipc.saveMarkdownDocument("c:\\docs\\A.md", "two", null);
    await settle();
    expect(started).toEqual(["C:/Docs/a.md: one"]);

    release[0]();
    await first;
    await settle();
    expect(started).toEqual(["C:/Docs/a.md: one", "c:\\docs\\A.md: two"]);
    release[1]();
    await second;
    expect(fake.savedFiles["c:\\docs\\A.md"]).toBe("two");
  });

  it("does not let a slow save hold up another file", () => {
    const { ipc, started } = slowDisk();
    void ipc.saveMarkdownDocument("C:/Docs/a.md", "one", null);
    void ipc.saveMarkdownDocument("C:/Docs/b.md", "two", null);
    expect(started).toEqual(["C:/Docs/a.md: one", "C:/Docs/b.md: two"]);
  });

  it("goes on after a failed save and reports the failure to its caller only", async () => {
    const { ipc, release } = slowDisk();
    const first = ipc.saveMarkdownDocument("C:/Docs/a.md", "one", null);
    const second = ipc.saveMarkdownDocument("C:/Docs/a.md", "two", null);
    release[0](new Error("disk full"));
    await expect(first).rejects.toThrow("disk full");
    await settle();
    release[1]();
    await expect(second).resolves.toMatchObject({ status: "saved" });
  });

  it("skips snapshots that are outdated before their turn, but never past a clear", async () => {
    const { ipc, started, release } = slowDisk();
    void ipc.saveRecoverySnapshot(snapshot("1"));
    void ipc.saveRecoverySnapshot(snapshot("2"));
    void ipc.saveRecoverySnapshot(snapshot("3"));
    void ipc.clearRecoveryCache();
    void ipc.saveRecoverySnapshot(snapshot("4"));
    for (let i = 0; i < 4; i += 1) {
      release[i]();
      await settle();
    }
    expect(started).toEqual(["snapshot 1", "snapshot 3", "clear", "snapshot 4"]);
  });

  it("tells when all writes have finished, including failed and later ones", async () => {
    const { ipc, release } = slowDisk();
    ipc.saveMarkdownDocument("C:/Docs/a.md", "one", null).catch(() => {});
    let isFinished = false;
    const finished = ipc.writesFinished().then(() => {
      isFinished = true;
    });
    void ipc.saveMarkdownDocument("C:/Docs/b.md", "two", null);
    release[0](new Error("disk full"));
    await settle();
    expect(isFinished).toBe(false);
    release[1]();
    await finished;
  });

  it("serializes beginRecoverySession on the recovery queue before markCleanShutdown", async () => {
    const { fake, ipc, started, release } = slowDisk();
    const begin = fake.ipc.beginRecoverySession;
    fake.ipc.beginRecoverySession = async () => {
      started.push("begin");
      await new Promise<void>((resolve) => {
        release.push(() => resolve());
      });
      return begin();
    };
    fake.ipc.markCleanShutdown = async () => {
      started.push("clean");
    };

    const beginPromise = ipc.beginRecoverySession();
    const cleanPromise = ipc.markCleanShutdown();
    let isFinished = false;
    const finished = ipc.writesFinished().then(() => {
      isFinished = true;
    });
    await settle();
    expect(started).toEqual(["begin"]);
    expect(isFinished).toBe(false);

    release[0]();
    await Promise.all([beginPromise, cleanPromise, finished]);
    expect(started).toEqual(["begin", "clean"]);
    expect(isFinished).toBe(true);
  });

  it("waits for savePdfCopy and extractPdfPages before closing the same PDF Document", async () => {
    const { fake, ipc, started, release } = slowDisk();
    const wait = (name: string) => {
      started.push(name);
      return new Promise<void>((resolve) => {
        release.push(() => resolve());
      });
    };
    fake.ipc.savePdfCopy = (_docId, outputPath) => wait(`copy:${outputPath}`);
    fake.ipc.extractPdfPages = (_docId, _pages, outputPath) => wait(`extract:${outputPath}`);
    fake.ipc.closePdfDocument = (docId) => {
      started.push(`close:${docId}`);
      return Promise.resolve();
    };

    const emptyOverlay = {
      overlayMode: false,
      annotations: [],
      bookmarks: [],
      formFields: [],
      images: [],
      textEdits: [],
      pageSpecs: null,
    };
    const copy = ipc.savePdfCopy("doc-1", "C:/Docs/copy.pdf", emptyOverlay);
    const extract = ipc.extractPdfPages("doc-1", [0], "C:/Docs/extract.pdf");
    const close = ipc.closePdfDocument("doc-1");
    await settle();
    expect(started).toEqual(["copy:C:/Docs/copy.pdf"]);

    release[0]();
    await copy;
    await settle();
    expect(started).toEqual(["copy:C:/Docs/copy.pdf", "extract:C:/Docs/extract.pdf"]);

    release[1]();
    await Promise.all([extract, close]);
    expect(started).toEqual([
      "copy:C:/Docs/copy.pdf",
      "extract:C:/Docs/extract.pdf",
      "close:doc-1",
    ]);
  });
});
