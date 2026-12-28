import { type AppHost, formatError } from "./appHost";
import type { MarkdownTemplateDraft, MarkdownTemplateInfo } from "./ipc";
import {
  buildDefaultTemplateSavePath,
  CUSTOM_CATEGORY,
  templateCategories,
} from "./markdownTemplates";
import { type OpenDocuments, tabPath, tabTitle } from "./openDocuments.svelte";
import type { RecentDocuments } from "./recentDocuments.svelte";

const NOTICE_MS = 3000;

export interface TemplateCollision {
  template: MarkdownTemplateInfo;
  title: string;
  date: string;
  path: string;
  suggestedPath: string;
}

/** What the user fills in to store a template. */
export interface TemplateForm {
  /** `save` stores the shown Markdown Document, `copy` a changed built-in template. */
  mode: "save" | "edit" | "copy";
  /** The template that is edited, or null for a new one. */
  templateId: string | null;
  draft: MarkdownTemplateDraft;
}

interface TemplateModules {
  documents: OpenDocuments;
  recent: RecentDocuments;
}

/** The list of templates, creating a Markdown Document from one, and the user's own templates. */
export class Templates {
  private readonly host: AppHost;
  private readonly modules: TemplateModules;
  private catalog = $state.raw<MarkdownTemplateInfo[]>([]);
  private folder = $state("");
  private pickerOpen = $state(false);
  private loading = $state(false);
  private busy = $state(false);
  private message = $state<string | null>(null);
  private pathCollision = $state.raw<TemplateCollision | null>(null);
  private shownForm = $state<TemplateForm | null>(null);
  private untouched: MarkdownTemplateDraft | null = null;
  private takenName = $state<string | null>(null);
  /** What happens once the user agrees to lose their changes. */
  private discarding = $state<"form" | "picker" | null>(null);
  private deleting = $state.raw<MarkdownTemplateInfo | null>(null);
  private shownNotice = $state<string | null>(null);
  private noticeTimer: ReturnType<typeof setTimeout> | null = null;

  /** The template that is picked in the list. */
  selectedId = $state<string | null>(null);

  readonly categories = $derived.by(() => templateCategories(this.catalog));
  readonly canSave = $derived.by(() => {
    const draft = this.shownForm?.draft;
    return !this.busy && !!draft && draft.name.trim() !== "" && draft.category.trim() !== "";
  });

  constructor(host: AppHost, modules: TemplateModules) {
    this.host = host;
    this.modules = modules;
  }

  get list(): MarkdownTemplateInfo[] {
    return this.catalog;
  }

  get customDir(): string {
    return this.folder;
  }

  get isPickerOpen(): boolean {
    return this.pickerOpen;
  }

  get isLoading(): boolean {
    return this.loading;
  }

  /** Whether something is being created, saved or deleted. */
  get isBusy(): boolean {
    return this.busy;
  }

  get error(): string | null {
    return this.message;
  }

  /** The Document that creating from a template would have replaced. */
  get collision(): TemplateCollision | null {
    return this.pathCollision;
  }

  get form(): TemplateForm | null {
    return this.shownForm;
  }

  /** The name of the template that saving the form would replace. */
  get nameTaken(): string | null {
    return this.takenName;
  }

  get isAskingToDiscard(): boolean {
    return this.discarding !== null;
  }

  /** The template that the user is asked about deleting. */
  get toDelete(): MarkdownTemplateInfo | null {
    return this.deleting;
  }

  get notice(): string | null {
    return this.shownNotice;
  }

  openPicker = async (): Promise<void> => {
    this.host.closeMenu();
    if (this.pickerOpen || this.shownForm) return;
    this.host.showError(null);
    this.pathCollision = null;
    this.pickerOpen = true;
    await this.refresh();
  };

  /** Closes the list, but asks first if that would lose changes to a template. */
  closePicker = (): void => {
    if (this.busy) return;
    if (this.isEdited()) {
      this.deleting = null;
      this.discarding = "picker";
      return;
    }
    this.closeForm();
    this.deleting = null;
    this.pathCollision = null;
    this.message = null;
    this.pickerOpen = false;
  };

  /** Takes back the question or form on top, or closes the list. */
  cancel = (): void => {
    if (this.busy) return;
    if (this.discarding) this.discarding = null;
    else if (this.deleting) this.deleting = null;
    else if (this.takenName !== null) this.takenName = null;
    else if (this.isEdited()) this.discarding = "form";
    else if (this.shownForm) this.closeForm();
    else this.closePicker();
  };

  /** Loses the changes that the user was asked about. */
  discard = (): void => {
    const target = this.discarding;
    if (!target) return;
    this.closeForm();
    if (target === "picker") this.closePicker();
  };

  /** Whether the window has to stay open for a changed template, which the user is then asked about. */
  holdsWindowOpen = (): boolean => {
    if (!this.isEdited()) return false;
    if (!this.busy) this.discarding ??= "form";
    return true;
  };

  refresh = async (): Promise<void> => {
    this.loading = true;
    this.message = null;
    try {
      const { templates, customDir } = await this.host.ipc.listMarkdownTemplates();
      this.catalog = templates;
      this.folder = customDir;
    } catch (err) {
      this.message = formatError(err);
    } finally {
      this.loading = false;
    }
  };

  openCustomFolder = async (): Promise<void> => {
    this.message = null;
    try {
      this.folder = (await this.host.ipc.openCustomTemplatesDir()) || this.folder;
    } catch (err) {
      this.message = formatError(err);
    }
  };

  /** Asks where to store a new Markdown Document, and creates it. */
  create = async (template: MarkdownTemplateInfo, title: string, date: string): Promise<void> => {
    this.pathCollision = null;
    this.message = null;
    const { active } = this.modules.documents;
    const path = await this.host.ipc.pickSaveMarkdownPath(
      buildDefaultTemplateSavePath(active ? tabPath(active) : null, template.defaultFilename),
    );
    if (path) await this.createAt(template, path, title, date, false);
  };

  createCopy = (): Promise<void> => this.resolveCollision(false);

  overwrite = (): Promise<void> => this.resolveCollision(true);

  clearCollision = (): void => {
    this.pathCollision = null;
  };

  /** Offers to store the Markdown Document that is shown, with its unsaved changes. */
  saveActiveDocument = async (): Promise<void> => {
    this.host.closeMenu();
    const tab = this.modules.documents.activeMarkdown;
    if (!tab || this.pickerOpen || this.shownForm) return;
    this.openForm("save", null, {
      name: tabTitle(tab).replace(/\.(md|markdown)$/i, ""),
      category: CUSTOM_CATEGORY,
      description: "",
      body: tab.content,
    });
    // For the categories.
    await this.refresh();
  };

  /** Edits a template of the user's own, or a copy of a built-in one. */
  edit = (template: MarkdownTemplateInfo): void => {
    if (this.busy || this.shownForm) return;
    this.pathCollision = null;
    this.deleting = null;
    this.message = null;
    const { name, category, description, body } = template;
    if (template.source === "custom") {
      this.openForm("edit", template.id, { name, category, description, body });
    } else {
      this.openForm("copy", null, { name: `${name} Copy`, category, description, body });
    }
  };

  save = (): Promise<void> => this.saveForm(false);

  /** Saves over the other template that has the name. */
  replace = (): Promise<void> => this.saveForm(true);

  askToDelete = (template: MarkdownTemplateInfo): void => {
    if (this.busy || this.shownForm || template.source !== "custom") return;
    this.pathCollision = null;
    this.deleting = template;
  };

  deleteAsConfirmed = async (): Promise<void> => {
    const template = this.deleting;
    if (!template || this.busy) return;
    this.busy = true;
    this.message = null;
    try {
      await this.host.ipc.deleteMarkdownTemplate(template.id);
      await this.refresh();
    } catch (err) {
      this.message = formatError(err);
    } finally {
      this.deleting = null;
      this.busy = false;
    }
  };

  private openForm(
    mode: TemplateForm["mode"],
    templateId: string | null,
    draft: MarkdownTemplateDraft,
  ): void {
    this.untouched = { ...draft };
    this.shownForm = { mode, templateId, draft };
  }

  private closeForm(): void {
    this.shownForm = null;
    this.untouched = null;
    this.takenName = null;
    this.discarding = null;
    this.message = null;
  }

  /** Whether closing would lose changes to a template. A Document being saved as one stays open. */
  private isEdited(): boolean {
    const { shownForm: form, untouched } = this;
    if (!form || !untouched || form.mode === "save") return false;
    return (
      form.draft.name !== untouched.name ||
      form.draft.category !== untouched.category ||
      form.draft.description !== untouched.description ||
      form.draft.body !== untouched.body
    );
  }

  private async saveForm(allowReplace: boolean): Promise<void> {
    const form = this.shownForm;
    if (!form || !this.canSave) return;
    this.busy = true;
    this.message = null;
    this.takenName = null;
    this.discarding = null;
    try {
      const result = await this.host.ipc.saveMarkdownTemplate(
        form.templateId,
        { ...form.draft },
        allowReplace,
      );
      if (result.status === "alreadyExists") {
        this.takenName = result.name;
        return;
      }
      this.closeForm();
      if (form.mode === "save") {
        this.showNotice("Saved as template");
      } else {
        await this.refresh();
        this.selectedId = result.templateId;
      }
    } catch (err) {
      this.message = formatError(err);
    } finally {
      this.busy = false;
    }
  }

  private showNotice(text: string): void {
    this.shownNotice = text;
    if (this.noticeTimer !== null) clearTimeout(this.noticeTimer);
    this.noticeTimer = setTimeout(() => {
      this.shownNotice = null;
      this.noticeTimer = null;
    }, NOTICE_MS);
  }

  private async resolveCollision(overwrite: boolean): Promise<void> {
    const collision = this.pathCollision;
    if (!collision) return;
    const { template, title, date, path, suggestedPath } = collision;
    await this.createAt(template, overwrite ? path : suggestedPath, title, date, overwrite);
  }

  private async createAt(
    template: MarkdownTemplateInfo,
    targetPath: string,
    title: string,
    date: string,
    allowOverwrite: boolean,
  ): Promise<void> {
    this.busy = true;
    this.message = null;
    try {
      const result = await this.host.ipc.createMarkdownFromTemplate(
        template.id,
        targetPath,
        title.trim() || null,
        date,
        allowOverwrite,
      );
      if (result.status === "alreadyExists") {
        const { path, suggestedPath } = result;
        this.pathCollision = { template, title, date, path, suggestedPath };
        return;
      }
      this.pathCollision = null;
      this.pickerOpen = false;
      this.modules.documents.showCreated(result.document);
      await this.modules.recent.refresh();
    } catch (err) {
      this.message = formatError(err);
    } finally {
      this.busy = false;
    }
  }
}
