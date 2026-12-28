import type { AppHost } from "../lib/appHost";
import { DocumentOpening } from "../lib/documentOpening.svelte";
import { EditCopyQuestion } from "../lib/editCopyQuestion.svelte";
import type { OpenDocuments } from "../lib/openDocuments.svelte";
import { ReadingMode } from "../lib/readingMode.svelte";
import type { RecentDocuments } from "../lib/recentDocuments.svelte";

/** Reading Mode and what goes with it, as in the app. Create it inside `withEffects`. */
export function createReadingModules(
  host: AppHost,
  documents: OpenDocuments,
  recent: RecentDocuments,
) {
  const shell = {
    isFullscreen: false,
    /** Each time Reading Mode switched the full screen on or off. */
    fullscreenChanges: [] as boolean[],
  };
  const attention = $state({ isNeeded: false });
  const reading = new ReadingMode(host, {
    documents,
    fullscreen: {
      isOn: () => shell.isFullscreen,
      set: async (next) => {
        if (next !== shell.isFullscreen) shell.fullscreenChanges.push(next);
        shell.isFullscreen = next;
      },
    },
    needsAttention: () => attention.isNeeded,
  });
  const opening = new DocumentOpening(host, { documents, recent });
  const copyQuestion = new EditCopyQuestion(host, { documents, opening, reading });
  return { window: shell, attention, reading, opening, copyQuestion };
}
