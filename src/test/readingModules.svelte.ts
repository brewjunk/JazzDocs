import type { AppHost } from "../lib/appHost";
import { DocumentOpening } from "../lib/documentOpening.svelte";
import { DocumentSaving } from "../lib/documentSaving.svelte";
import { EditCopyQuestion } from "../lib/editCopyQuestion.svelte";
import { OpenDocuments } from "../lib/openDocuments.svelte";
import { Preferences } from "../lib/preferences.svelte";
import { ReadingMode } from "../lib/readingMode.svelte";
import { RecentDocuments } from "../lib/recentDocuments.svelte";

/**
 * Opening, reading and saving Documents, connected as in the app. Create it inside `withEffects`.
 */
export function createReadingModules(host: AppHost, isRunning: () => boolean = () => true) {
  const appWindow = {
    isFullscreen: false,
    /** Each time Reading Mode switched the full screen on or off. */
    fullscreenChanges: [] as boolean[],
  };
  const attention = $state({ isNeeded: false });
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
    needsAttention: () => attention.isNeeded,
  });
  const opening = new DocumentOpening(host, { documents, recent });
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
  return {
    appWindow,
    attention,
    documents,
    preferences,
    recent,
    reading,
    opening,
    copyQuestion,
    saving,
  };
}
