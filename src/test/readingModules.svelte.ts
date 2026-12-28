import type { AppHost } from "../lib/appHost";
import { DocumentClosing } from "../lib/documentClosing.svelte";
import { DocumentOpening } from "../lib/documentOpening.svelte";
import { DocumentSaving } from "../lib/documentSaving.svelte";
import { EditCopyQuestion } from "../lib/editCopyQuestion.svelte";
import { LastPages } from "../lib/lastPages.svelte";
import { OpenDocuments } from "../lib/openDocuments.svelte";
import { Preferences } from "../lib/preferences.svelte";
import { ReadingMode } from "../lib/readingMode.svelte";
import { RecentDocuments } from "../lib/recentDocuments.svelte";

/**
 * Opening, reading, saving and closing Documents, connected as in the app. Create it inside
 * `withEffects`.
 */
export function createReadingModules(appHost: AppHost, isRunning: () => boolean = () => true) {
  const appWindow = {
    isFullscreen: false,
    /** Each time Reading Mode switched the full screen on or off. */
    fullscreenChanges: [] as boolean[],
  };
  /** The message that the app shell shows. */
  const message = $state({ text: null as string | null });
  const host: AppHost = {
    ...appHost,
    showError: (text) => {
      message.text = text;
      appHost.showError(text);
    },
  };
  const documents = new OpenDocuments(host);
  const preferences = new Preferences(host);
  const recent = new RecentDocuments(host.ipc);
  const reading = new ReadingMode(host, {
    documents,
    fullscreen: {
      isOn: () => appWindow.isFullscreen,
      set: async (next) => {
        if (next !== appWindow.isFullscreen) appWindow.fullscreenChanges.push(next);
        appWindow.isFullscreen = next;
      },
    },
    isAskingToClose: () => closing.isAsking,
    hasMessage: () => message.text !== null,
  });
  const opening = new DocumentOpening(host, {
    documents,
    recent,
    onPdfOpened: (tabId) => reading.offer(tabId),
  });
  const copyQuestion = new EditCopyQuestion({
    documents,
    opening,
    reading,
    committedPdf: (tab) => saving.committedPdf(tab),
  });
  const saving: DocumentSaving = new DocumentSaving(host, {
    documents,
    preferences,
    recent,
    copyQuestion,
    isRunning,
  });
  const lastPages = new LastPages(host, documents);
  const closing: DocumentClosing = new DocumentClosing(host, {
    documents,
    preferences,
    recent,
    saving,
    copyQuestion,
    lastPages,
  });
  return {
    host,
    appWindow,
    documents,
    preferences,
    recent,
    reading,
    opening,
    copyQuestion,
    saving,
    closing,
  };
}
