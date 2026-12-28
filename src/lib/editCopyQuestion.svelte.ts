import type { AppHost } from "./appHost";
import type { DocumentOpening } from "./documentOpening.svelte";
import type { OpenDocuments, OpenDocumentTab, PdfTab } from "./openDocuments.svelte";
import type { ReadingMode } from "./readingMode.svelte";

interface EditCopyQuestionModules {
  documents: OpenDocuments;
  opening: DocumentOpening;
  reading: ReadingMode;
}

/**
 * Asks whether to save and edit a copy of a changed PDF Document, so that saving does not
 * overwrite the original. In the normal view the user can see the question and may go on without
 * an answer. Reading Mode hides it, so nothing is saved after that until the user has answered.
 * Create it while the app initializes.
 */
export class EditCopyQuestion {
  private readonly host: AppHost;
  private readonly modules: EditCopyQuestionModules;
  /** By tab id: the question has been hidden behind the book, or the user has answered it. */
  private readonly progress = $state<Record<string, "hidden" | "answered">>({});

  /** The PDF Document to ask about in the normal view. */
  readonly shownTab = $derived.by(() => {
    const tab = this.modules.documents.activePdf;
    if (!tab || !this.isOpen(tab)) return null;
    // The banner about recovered changes comes first.
    return tab.session.recovered && this.progress[tab.id] !== "hidden" ? null : tab;
  });

  constructor(host: AppHost, modules: EditCopyQuestionModules) {
    this.host = host;
    this.modules = modules;
    modules.documents.onClosed((id) => delete this.progress[id]);
    $effect(() => {
      const tab = modules.documents.activePdf;
      if (tab && modules.reading.isOn && this.isOpen(tab)) this.progress[tab.id] = "hidden";
    });
  }

  /** Whether a Document must not be saved before the user has answered. */
  isDue(tab: OpenDocumentTab): boolean {
    // A change by another program has a question of its own, which stops saving, too.
    if (tab.kind !== "pdf" || !this.isOpen(tab) || tab.session.changedOnDisk) return false;
    const { documents, reading } = this.modules;
    return (
      this.progress[tab.id] === "hidden" || (reading.isOn && documents.activeId === tab.id)
    );
  }

  /** Shows the Document in the normal view, where the user can see the question. */
  ask(tab: OpenDocumentTab): void {
    this.modules.documents.activate(tab.id);
    this.modules.reading.leave();
  }

  editCopy = async (): Promise<void> => {
    const tab = this.shownTab;
    if (!tab) return;
    const { documents, opening } = this.modules;
    await this.host.commitPendingEdits();
    const copyPath = await tab.session.saveCopy();
    if (!copyPath) return;
    await opening.open(copyPath);
    const copy = documents.findByPath(copyPath);
    // If the copy did not open, the user still has to choose about the original.
    if (!copy) return;
    this.progress[copy.id] = "answered";
    if (copy.id !== tab.id) documents.close(tab.id);
  };

  editOriginal = (): void => {
    if (this.shownTab) this.progress[this.shownTab.id] = "answered";
  };

  useOverlay = async (): Promise<void> => {
    const tab = this.shownTab;
    if (!tab) return;
    await this.host.commitPendingEdits();
    if (!this.modules.documents.find(tab.id)) return;
    this.progress[tab.id] = "answered";
    if (!tab.session.overlayMode) await tab.session.toggleOverlayMode();
  };

  private isOpen({ id, session }: PdfTab): boolean {
    return (
      !session.locked &&
      session.docId !== null &&
      session.isDirty &&
      !session.overlayMode &&
      this.progress[id] !== "answered"
    );
  }
}
