import type { DocumentOpening } from "./documentOpening.svelte";
import type { OpenDocuments, OpenDocumentTab, PdfTab } from "./openDocuments.svelte";
import type { PdfDocumentSession } from "./pdfSession.svelte";
import type { ReadingMode } from "./readingMode.svelte";

interface EditCopyQuestionModules {
  documents: OpenDocuments;
  opening: DocumentOpening;
  reading: ReadingMode;
  /** The PDF Document with everything the user is typing, or null if it has closed meanwhile. */
  committedPdf: (tab: PdfTab) => Promise<PdfDocumentSession | null>;
}

/**
 * Asks whether to save and edit a copy of a changed PDF Document, so that saving does not
 * overwrite the original. In the normal view the user can see the question and may go on without
 * an answer. Reading Mode hides it, so nothing that was changed there is saved until the user has
 * answered. Create it while the app initializes.
 */
export class EditCopyQuestion {
  private readonly modules: EditCopyQuestionModules;
  /** By tab id: the user has to answer before anything is saved, or has done so. */
  private readonly progress = $state<Record<string, "required" | "answered">>({});
  /** The edits that the PDF Document had when the user started to read it. */
  private revisionAtStart: string | null = null;

  /** The PDF Document to ask about in the normal view. */
  readonly shownTab = $derived.by(() => {
    const tab = this.modules.documents.activePdf;
    if (!tab || !this.isOpen(tab)) return null;
    if (this.progress[tab.id] === "required") return tab;
    // Recovered changes have a banner of their own.
    return tab.session.isDirty && !tab.session.recovered ? tab : null;
  });

  constructor(modules: EditCopyQuestionModules) {
    this.modules = modules;
    modules.documents.onClosed((id) => delete this.progress[id]);
    $effect(() => this.requireAfterChangeInBook());
    $effect(() => this.forgetWithoutChanges());
  }

  /** Whether a Document must not be saved before the user has answered. */
  isDue(tab: OpenDocumentTab): boolean {
    // A change by another program has a question of its own, which stops saving, too.
    if (tab.kind !== "pdf" || !this.isOpen(tab) || tab.session.changedOnDisk) return false;
    return this.progress[tab.id] === "required" || this.isRead(tab);
  }

  /**
   * Call this before saving a Document. If the user has to answer first, shows the question in
   * the normal view and returns true. The Document must not be saved then.
   */
  askIfDue(tab: OpenDocumentTab): boolean {
    if (!this.isDue(tab)) return false;
    this.progress[tab.id] = "required";
    this.modules.documents.activate(tab.id);
    this.modules.reading.leave();
    return true;
  }

  editCopy = async (): Promise<void> => {
    const tab = this.shownTab;
    if (!tab) return;
    const { committedPdf, documents, opening } = this.modules;
    const copyPath = await (await committedPdf(tab))?.saveCopy();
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
    const session = await this.modules.committedPdf(tab);
    if (!session) return;
    this.progress[tab.id] = "answered";
    if (!session.overlayMode) await session.toggleOverlayMode();
  };

  private requireAfterChangeInBook(): void {
    const tab = this.modules.documents.activePdf;
    if (!tab || !this.isRead(tab)) {
      this.revisionAtStart = null;
      return;
    }
    const { editRevision, isDirty } = tab.session;
    this.revisionAtStart ??= editRevision;
    if (editRevision !== this.revisionAtStart && isDirty && this.isOpen(tab)) {
      this.progress[tab.id] = "required";
    }
  }

  /** Changes that the user makes in the normal view after that need no answer. */
  private forgetWithoutChanges(): void {
    for (const tab of this.modules.documents.all) {
      if (tab.kind !== "pdf" || this.progress[tab.id] !== "required") continue;
      if (!this.hasChanges(tab) && !this.isRead(tab)) delete this.progress[tab.id];
    }
  }

  private isRead(tab: PdfTab): boolean {
    const { documents, reading } = this.modules;
    return reading.isOn && documents.activeId === tab.id;
  }

  /** Saving also puts the changes of a PDF Overlay into the original. */
  private hasChanges({ session }: PdfTab): boolean {
    return session.isDirty || session.hasOverlay;
  }

  private isOpen(tab: PdfTab): boolean {
    const { session } = tab;
    return (
      !session.locked &&
      session.docId !== null &&
      this.hasChanges(tab) &&
      !session.overlayMode &&
      this.progress[tab.id] !== "answered"
    );
  }
}
