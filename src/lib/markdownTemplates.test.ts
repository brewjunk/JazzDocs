import { describe, expect, it } from "vitest";
import type { MarkdownTemplateInfo } from "./ipc";
import {
  buildDefaultTemplateSavePath,
  directoryFromPath,
  fileNameFromPath,
  groupTemplatesByCategory,
  localDateIso,
  renderTemplatePreview,
  titleFromFilename,
} from "./markdownTemplates";

describe("markdownTemplates pure helpers", () => {
  it("formats localDateIso as YYYY-MM-DD", () => {
    expect(localDateIso(new Date(2026, 0, 5))).toBe("2026-01-05");
    expect(localDateIso(new Date(2026, 11, 26))).toBe("2026-12-26");
  });

  it("derives readable titles from filenames while preserving acronyms", () => {
    expect(titleFromFilename("AGENTS.md")).toBe("AGENTS");
    expect(titleFromFilename("C:\\Repo\\README.md")).toBe("README");
    expect(titleFromFilename("feature-spec-prd.md")).toBe("Feature Spec Prd");
    expect(titleFromFilename("/docs/my_weekly_sync.markdown")).toBe("My Weekly Sync");
  });

  it("extracts directory and builds default save path in active document folder", () => {
    expect(directoryFromPath("C:\\Docs\\Specs\\spec.md")).toBe("C:\\Docs\\Specs");
    expect(directoryFromPath("C:\\spec.md")).toBe("C:\\");
    expect(directoryFromPath("/Users/alex/notes/a.md")).toBe("/Users/alex/notes");
    expect(directoryFromPath(null)).toBeNull();

    expect(
      buildDefaultTemplateSavePath("C:\\Docs\\Specs\\spec.md", "meeting-notes.md"),
    ).toBe("C:\\Docs\\Specs\\meeting-notes.md");
    expect(buildDefaultTemplateSavePath(null, "AGENTS.md")).toBe("AGENTS.md");
    expect(fileNameFromPath("C:\\Docs\\meeting-notes-2.md")).toBe("meeting-notes-2.md");
  });

  it("renders {{title}} and {{date}} tokens in preview", () => {
    const out = renderTemplatePreview(
      "# {{title}}\nDate: {{date}}\nAgain: {{title}}",
      "Q3 Roadmap",
      "2026-07-15",
    );
    expect(out).toBe("# Q3 Roadmap\nDate: 2026-07-15\nAgain: Q3 Roadmap");
  });

  it("groups and filters templates by category", () => {
    const templates: MarkdownTemplateInfo[] = [
      {
        id: "builtin:ai-agents/agents.md",
        name: "AGENTS.md (Project Rules)",
        category: "AI & Agent Workflows",
        description: "Repo rules and commands",
        defaultFilename: "AGENTS.md",
        source: "builtin",
        body: "# AGENTS",
      },
      {
        id: "builtin:everyday-notes/meeting-notes.md",
        name: "Meeting Notes",
        category: "Everyday & General Notes",
        description: "Agenda and action items",
        defaultFilename: "meeting-notes.md",
        source: "builtin",
        body: "# Meeting",
      },
    ];

    const allGroups = groupTemplatesByCategory(templates, "");
    expect(allGroups.map((g) => g.category)).toEqual([
      "AI & Agent Workflows",
      "Everyday & General Notes",
    ]);

    const filtered = groupTemplatesByCategory(templates, "agenda");
    expect(filtered).toHaveLength(1);
    expect(filtered[0].templates.map((t) => t.id)).toEqual([
      "builtin:everyday-notes/meeting-notes.md",
    ]);
  });
});
