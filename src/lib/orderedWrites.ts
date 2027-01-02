import type { JazzDocsIpc } from "./ipc";
import { normalizePathKey } from "./paths";

export interface OrderedIpc extends JazzDocsIpc {
  /** Resolves once no write is running or waiting, whether or not the writes worked. */
  writesFinished(): Promise<void>;
}

interface Write {
  run: () => Promise<unknown>;
  /** Whether a newer write of the same kind makes this one pointless. */
  isReplaceable: boolean;
  result: Promise<unknown>;
  start: () => void;
}

/**
 * Commands run in the background and may overtake each other. This sends the writes to one file
 * one after the other, in the order they were made. Writes to different files do not wait for
 * each other.
 */
export function withOrderedWrites(ipc: JazzDocsIpc): OrderedIpc {
  /** The writes waiting for each file. A file is listed while a write to it is running. */
  const waiting = new Map<string, Write[]>();
  const unfinished = new Set<Promise<unknown>>();

  function startNext(file: string) {
    const next = waiting.get(file)?.shift();
    if (next) {
      next.start();
    } else {
      waiting.delete(file);
    }
  }

  function enqueue<T>(file: string, run: () => Promise<T>, isReplaceable = false): Promise<T> {
    const queue = waiting.get(file);
    const last = queue?.at(-1);
    if (last && isReplaceable && last.isReplaceable) {
      last.run = run;
      return last.result as Promise<T>;
    }

    let resolve!: (value: Promise<unknown>) => void;
    const result = new Promise<unknown>((r) => {
      resolve = r;
    });
    const write: Write = {
      run,
      isReplaceable,
      result,
      start: () => resolve(write.run()),
    };
    unfinished.add(result);
    const finish = () => {
      unfinished.delete(result);
      startNext(file);
    };
    result.then(finish, finish);

    if (queue) {
      queue.push(write);
    } else {
      waiting.set(file, []);
      write.start();
    }
    return result as Promise<T>;
  }

  const fileKey = (path: string) => `file:${normalizePathKey(path)}`;
  const pdfKey = (docId: string) => `pdf:${docId}`;

  return {
    ...ipc,
    setTheme: (theme) => enqueue("preferences", () => ipc.setTheme(theme)),
    setReopenLastSession: (enabled) =>
      enqueue("preferences", () => ipc.setReopenLastSession(enabled)),
    setAutoSave: (enabled) => enqueue("preferences", () => ipc.setAutoSave(enabled)),
    saveSession: (session) => enqueue("session", () => ipc.saveSession(session), true),
    clearRecentDocuments: () => enqueue("recent", () => ipc.clearRecentDocuments()),
    // A list read before the clear must not arrive after it.
    listRecentDocuments: () => enqueue("recent", () => ipc.listRecentDocuments()),
    saveLastPage: (path, page) => enqueue("lastPages", () => ipc.saveLastPage(path, page)),
    // A PDF Document that was just closed may still be waiting to have its page stored.
    getLastPage: (path) => enqueue("lastPages", () => ipc.getLastPage(path)),

    // Each snapshot holds everything, so a slow disk only has to keep up with the latest.
    beginRecoverySession: () => enqueue("recovery", () => ipc.beginRecoverySession()),
    saveRecoverySnapshot: (snapshot) =>
      enqueue("recovery", () => ipc.saveRecoverySnapshot(snapshot), true),
    clearRecoveryCache: () => enqueue("recovery", () => ipc.clearRecoveryCache()),
    markCleanShutdown: () => enqueue("recovery", () => ipc.markCleanShutdown()),

    saveMarkdownDocument: (path, content, expectedContent) =>
      enqueue(fileKey(path), () => ipc.saveMarkdownDocument(path, content, expectedContent)),
    // Saving starts to watch the Document, so this has to wait for a save in progress.
    unwatchMarkdownDocument: (path) =>
      enqueue(fileKey(path), () => ipc.unwatchMarkdownDocument(path)),
    createMarkdownFromTemplate: (templateId, targetPath, ...rest) =>
      enqueue(fileKey(targetPath), () =>
        ipc.createMarkdownFromTemplate(templateId, targetPath, ...rest),
      ),
    // One template can replace or rename another, so they all share a queue.
    saveMarkdownTemplate: (templateId, draft, allowReplace) =>
      enqueue("templates", () => ipc.saveMarkdownTemplate(templateId, draft, allowReplace)),
    deleteMarkdownTemplate: (templateId) =>
      enqueue("templates", () => ipc.deleteMarkdownTemplate(templateId)),
    exportMarkdownToPdf: (content, sourcePath, outputPath) =>
      enqueue(fileKey(outputPath), () => ipc.exportMarkdownToPdf(content, sourcePath, outputPath)),
    extractPdfPages: (docId, pageIndices, outputPath) =>
      enqueue(pdfKey(docId), () =>
        enqueue(fileKey(outputPath), () => ipc.extractPdfPages(docId, pageIndices, outputPath)),
      ),
    savePdfCopy: (docId, outputPath, data) =>
      enqueue(pdfKey(docId), () =>
        enqueue(fileKey(outputPath), () => ipc.savePdfCopy(docId, outputPath, data)),
      ),

    savePdfOverlay: (docId, data) =>
      enqueue(pdfKey(docId), () => ipc.savePdfOverlay(docId, data)),
    embedPdfDocument: (docId, data) =>
      enqueue(pdfKey(docId), () => ipc.embedPdfDocument(docId, data)),
    keepPdfOverlay: (docId, data) =>
      enqueue(pdfKey(docId), () => ipc.keepPdfOverlay(docId, data)),
    clearPdfOverlay: (docId) => enqueue(pdfKey(docId), () => ipc.clearPdfOverlay(docId)),
    // Closing makes a save that is still waiting fail, so it waits for its turn as well.
    closePdfDocument: (docId) => enqueue(pdfKey(docId), () => ipc.closePdfDocument(docId)),

    async writesFinished() {
      while (unfinished.size > 0) {
        await Promise.allSettled(unfinished);
      }
    },
  };
}
