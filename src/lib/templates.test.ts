import { describe, expect, it } from "vitest";
import { createFakeAppHost } from "../test/fakeAppHost";
import { withEffects } from "../test/effects.svelte";
import type { JazzDocsIpc, MarkdownTemplateInfo } from "./ipc";
import { OpenDocuments } from "./openDocuments.svelte";
import { RecentDocuments } from "./recentDocuments.svelte";
import { Templates } from "./templates.svelte";

const builtin: MarkdownTemplateInfo = {
  id: "builtin:notes.md",
  name: "Notes",
  category: "Everyday",
  description: "For notes",
  defaultFilename: "notes.md",
  source: "builtin",
  body: "# {{title}} {{date}}\n",
};
const own: MarkdownTemplateInfo = {
  ...builtin,
  id: "custom:Report.md",
  name: "Report",
  category: "Custom",
  source: "custom",
};

function setup(commands: Partial<JazzDocsIpc> = {}) {
  const { fake, host, shell } = createFakeAppHost({ markdownTemplates: [builtin, own] }, commands);
  return withEffects(() => {
    const documents = new OpenDocuments(host);
    const templates = new Templates(host, { documents, recent: new RecentDocuments(host.ipc) });
    const show = (content: string) =>
      documents.activate(
        documents.addMarkdown({ path: "C:/Docs/weekly-plan.md", title: "weekly-plan.md", content }),
      );
    const stored = async () => (await fake.ipc.listMarkdownTemplates()).templates;
    return { fake, shell, documents, templates, show, stored };
  });
}

describe("Templates", () => {
  it("stores the Markdown Document that is shown, exactly as it is", async () => {
    const { templates, show, stored } = setup();
    const body = "---\nname: x\n---\n\n# {{title}}\n";
    show(body);
    await templates.saveActiveDocument();
    expect(templates.form?.draft).toEqual({
      name: "weekly-plan",
      category: "Custom",
      description: "",
      body,
    });
    expect(templates.categories).toEqual(["Everyday", "Custom"]);

    await templates.save();
    expect(templates.form).toBeNull();
    expect(templates.notice).toBe("Saved as template");
    expect((await stored()).at(-1)).toMatchObject({ name: "weekly-plan", source: "custom", body });
  });

  it("offers nothing without a Markdown Document", async () => {
    const { templates } = setup();
    await templates.saveActiveDocument();
    expect(templates.form).toBeNull();
  });

  it("needs a name and a category", async () => {
    const { templates, show } = setup();
    show("x");
    await templates.saveActiveDocument();
    templates.form!.draft.name = "  ";
    expect(templates.canSave).toBe(false);
    templates.form!.draft.name = "Plan";
    templates.form!.draft.category = "";
    expect(templates.canSave).toBe(false);
    templates.form!.draft.category = "Client Work";
    expect(templates.canSave).toBe(true);
  });

  it("asks before replacing a template with the same name", async () => {
    const { templates, show, stored } = setup();
    show("new");
    await templates.saveActiveDocument();
    templates.form!.draft.name = "report";
    await templates.save();
    expect(templates.nameTaken).toBe("Report");
    expect((await stored()).find((t) => t.id === own.id)?.body).toBe(own.body);

    templates.cancel();
    expect(templates.nameTaken).toBeNull();
    expect(templates.form?.draft.body).toBe("new");

    await templates.save();
    await templates.replace();
    const customs = (await stored()).filter((t) => t.source === "custom");
    expect(customs.map((t) => t.body)).toEqual(["new"]);
  });

  it("edits a template and selects it", async () => {
    const { templates, stored } = setup();
    await templates.openPicker();
    templates.edit(own);
    expect(templates.form?.draft.body).toContain("{{date}}");
    templates.form!.draft.name = "Monthly Report";
    await templates.save();
    expect(templates.selectedId).toBe("custom:Monthly Report.md");
    expect((await stored()).map((t) => t.name)).toEqual(["Notes", "Monthly Report"]);
  });

  it("edits a copy of a built-in template", async () => {
    const { templates, stored } = setup();
    await templates.openPicker();
    templates.edit(builtin);
    expect(templates.form).toMatchObject({ mode: "copy", templateId: null });
    await templates.save();
    expect((await stored()).map((t) => t.name)).toEqual(["Notes", "Report", "Notes Copy"]);
  });

  it("asks before losing changes, but only when there are any", async () => {
    const { templates } = setup();
    await templates.openPicker();
    templates.edit(own);
    expect(templates.holdsWindowOpen()).toBe(false);
    templates.cancel();
    expect(templates.form).toBeNull();
    expect(templates.isPickerOpen).toBe(true);

    templates.edit(own);
    templates.form!.draft.body = "changed";
    templates.cancel();
    expect(templates.isAskingToDiscard).toBe(true);
    templates.cancel();
    expect(templates.form?.draft.body).toBe("changed");

    expect(templates.holdsWindowOpen()).toBe(true);
    templates.discard();
    expect(templates.form).toBeNull();
    expect(templates.isPickerOpen).toBe(true);

    templates.edit(own);
    templates.form!.draft.body = "changed";
    templates.closePicker();
    expect(templates.isPickerOpen).toBe(true);
    templates.discard();
    expect(templates.isPickerOpen).toBe(false);
  });

  it("keeps the form when saving fails", async () => {
    const { templates } = setup({
      saveMarkdownTemplate: () => Promise.reject(new Error("Disk full")),
    });
    await templates.openPicker();
    templates.edit(own);
    templates.form!.draft.body = "changed";
    await templates.save();
    expect(templates.error).toBe("Disk full");
    expect(templates.form?.draft.body).toBe("changed");
  });

  it("deletes only the user's own templates, and asks first", async () => {
    const { templates, stored } = setup();
    await templates.openPicker();
    templates.askToDelete(builtin);
    expect(templates.toDelete).toBeNull();
    templates.askToDelete(own);
    templates.cancel();
    expect(await stored()).toHaveLength(2);
    templates.askToDelete(own);
    await templates.deleteAsConfirmed();
    expect(templates.list.map((t) => t.name)).toEqual(["Notes"]);
  });
});
