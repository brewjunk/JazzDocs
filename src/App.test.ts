import { render, screen, waitFor, within } from "@testing-library/svelte";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import App from "./App.svelte";
import { replaceRawPaneText } from "./test/editorHelpers";
import { createFakeIpc } from "./test/fakeIpc";

async function editViaSplitPane(
  user: ReturnType<typeof userEvent.setup>,
  nextMarkdown: string,
) {
  let rawPane = screen.queryByRole("textbox", {
    name: /Raw Markdown split pane/i,
  });
  if (!rawPane) {
    await user.click(screen.getByRole("button", { name: "View" }));
    await user.click(
      screen.getByRole("menuitemcheckbox", { name: /Split View/i }),
    );
    rawPane = await screen.findByRole("textbox", {
      name: /Raw Markdown split pane/i,
    });
  }
  replaceRawPaneText(rawPane, nextMarkdown);
}

describe("JazzDocs Shell & Theme", () => {
  it("renders integrated titlebar menus, right-side Theme toggle, and no bottom status bar", async () => {
    const fake = createFakeIpc({ initialTheme: "light" });
    render(App, { props: { ipc: fake.ipc } });

    expect(screen.getByRole("button", { name: "File" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Edit" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "View" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Share" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Switch to Dark Mode/i })).toBeInTheDocument();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: /Switch to Dark Mode/i }));

    await waitFor(() => {
      expect(fake.themeChanges).toEqual(["dark"]);
      expect(document.documentElement.classList.contains("dark")).toBe(true);
      expect(document.documentElement.style.colorScheme).toBe("dark");
    });
    expect(screen.getByRole("button", { name: /Switch to Light Mode/i })).toBeInTheDocument();
  });

  it("applies persisted Dark Mode on startup independently of OS theme", async () => {
    document.documentElement.classList.remove("dark");
    const fake = createFakeIpc({ initialTheme: "dark" });
    render(App, { props: { ipc: fake.ipc } });

    await waitFor(() => {
      expect(document.documentElement.classList.contains("dark")).toBe(true);
      expect(document.documentElement.style.colorScheme).toBe("dark");
    });
    expect(screen.getByRole("button", { name: /Switch to Light Mode/i })).toBeInTheDocument();
  });
});

describe("Start View & Markdown Document Authoring", () => {
  it("shows New Markdown, Open Document, and Recent Documents when no Document is open", async () => {
    const fake = createFakeIpc({
      initialRecent: [
        { path: "C:/Docs/notes.md", title: "notes.md", kind: "markdown" },
      ],
      files: {
        "C:/Docs/notes.md": "# Hello JazzDocs",
      },
    });
    render(App, { props: { ipc: fake.ipc } });

    expect(screen.getByRole("button", { name: "New Markdown" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open Document" })).toBeInTheDocument();
    const recentBtn = await screen.findByRole("button", { name: /notes\.md/i });
    expect(recentBtn).toBeInTheDocument();

    const user = userEvent.setup();
    await user.click(recentBtn);

    const editor = await screen.findByRole("textbox", { name: /Markdown Document editor/i });
    await waitFor(() => {
      expect(editor.querySelector("h1")).toHaveTextContent("Hello JazzDocs");
    });
    expect(screen.getByText("notes.md")).toBeInTheDocument();
  });

  it("creates a blank Markdown Document, edits text, and saves via Ctrl+S prompting for a path on untitled", async () => {
    const fake = createFakeIpc({ nextSavePath: "C:/Docs/brand-new.md" });
    render(App, { props: { ipc: fake.ipc } });
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "New Markdown" }));

    const editor = await screen.findByRole("textbox", { name: /Markdown Document editor/i });
    expect(editor.textContent?.trim()).toBe("");
    expect(screen.getByText("Untitled.md")).toBeInTheDocument();

    await editViaSplitPane(user, "# New Draft");
    expect(await screen.findByLabelText("Unsaved changes")).toBeInTheDocument();

    await user.keyboard("{Control>}s{/Control}");

    await waitFor(() => {
      expect(fake.savedFiles["C:/Docs/brand-new.md"]).toBe("# New Draft");
    });
    expect(screen.getByText("brand-new.md")).toBeInTheDocument();
    expect(screen.queryByLabelText("Unsaved changes")).not.toBeInTheDocument();

    // Subsequent Ctrl+S saves directly without prompting for a new path
    fake.setNextSavePath("C:/Docs/should-not-be-used.md");
    await editViaSplitPane(user, "# New Draft\n\nSecond line");
    await user.keyboard("{Control>}s{/Control}");

    await waitFor(() => {
      expect(fake.savedFiles["C:/Docs/brand-new.md"]).toBe("# New Draft\n\nSecond line");
    });
    expect(fake.savedFiles["C:/Docs/should-not-be-used.md"]).toBeUndefined();
  });

  it("opens an existing Markdown Document via File -> Open and saves a copy via File -> Save As", async () => {
    const fake = createFakeIpc({
      files: { "C:/Docs/existing.md": "Original text" },
      nextOpenPath: "C:/Docs/existing.md",
      nextSavePath: "C:/Docs/copy.md",
    });
    render(App, { props: { ipc: fake.ipc } });
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "File" }));
    await user.click(screen.getByRole("menuitem", { name: /Open/i }));

    const editor = await screen.findByRole("textbox", { name: /Markdown Document editor/i });
    await waitFor(() => {
      expect(editor).toHaveTextContent("Original text");
    });

    await editViaSplitPane(user, "Original text updated");
    await user.click(screen.getByRole("button", { name: "File" }));
    await user.click(screen.getByRole("menuitem", { name: /^Save As…/i }));

    await waitFor(() => {
      expect(fake.savedFiles["C:/Docs/copy.md"]).toBe("Original text updated");
    });
    expect(screen.getByText("copy.md")).toBeInTheDocument();
  });

  it("opens a dropped Markdown Document via drag-and-drop and updates Recent Documents", async () => {
    const fake = createFakeIpc({
      files: { "C:/Docs/dropped.md": "# Dropped Content" },
    });
    render(App, { props: { ipc: fake.ipc } });

    await waitFor(() => {
      fake.triggerFileDrop(["C:/Docs/dropped.md"]);
    });

    const editor = await screen.findByRole("textbox", { name: /Markdown Document editor/i });
    await waitFor(() => {
      expect(editor.querySelector("h1")).toHaveTextContent("Dropped Content");
    });
    expect(screen.getByText("dropped.md")).toBeInTheDocument();

    // Closing returns to Start view where Recent Documents now includes dropped.md
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "File" }));
    await user.click(screen.getByRole("menuitem", { name: /Close Document/i }));

    expect(await screen.findByRole("button", { name: /dropped\.md/i })).toBeInTheDocument();
  });
});

describe("Inline Tabs", () => {
  it("shows inline titlebar tabs with dirty indicators and close controls for 2+ Documents, and hides tabs when closing back to 1", async () => {
    const fake = createFakeIpc({
      files: {
        "C:/Docs/alpha.md": "# Alpha",
        "C:/Docs/beta.md": "# Beta",
      },
      nextOpenPath: "C:/Docs/alpha.md",
    });
    render(App, { props: { ipc: fake.ipc } });
    const user = userEvent.setup();

    // Open first Document: styled tablist appears with 1 tab
    await user.click(screen.getByRole("button", { name: "Open Document" }));
    const editor = await screen.findByRole("textbox", { name: /Markdown Document editor/i });
    await waitFor(() => {
      expect(editor.querySelector("h1")).toHaveTextContent("Alpha");
    });
    expect(screen.getByRole("tablist")).toBeInTheDocument();
    expect(screen.getAllByRole("tab")).toHaveLength(1);
    expect(screen.getByText("alpha.md")).toBeInTheDocument();

    // Make alpha.md dirty
    await editViaSplitPane(user, "# Alpha edited");
    expect(await screen.findByLabelText("Unsaved changes")).toBeInTheDocument();

    // Open second Document: inline tablist appears with both tabs
    fake.setNextOpenPath("C:/Docs/beta.md");
    await user.click(screen.getByRole("button", { name: "File" }));
    await user.click(screen.getByRole("menuitem", { name: /Open/i }));

    await waitFor(() => {
      expect(screen.getByRole("tablist")).toBeInTheDocument();
    });
    const tabs = screen.getAllByRole("tab");
    expect(tabs).toHaveLength(2);
    expect(tabs[0]).toHaveTextContent("alpha.md");
    expect(tabs[0]).toHaveAttribute("aria-selected", "false");
    expect(tabs[1]).toHaveTextContent("beta.md");
    expect(tabs[1]).toHaveAttribute("aria-selected", "true");
    await waitFor(() => {
      expect(
        screen.getByRole("textbox", { name: /Markdown Document editor/i }).querySelector("h1"),
      ).toHaveTextContent("Beta");
    });
    // alpha.md tab still shows dirty indicator
    expect(screen.getByLabelText("Unsaved changes")).toBeInTheDocument();

    // Switching back to alpha.md restores its edited content
    await user.click(tabs[0]);
    expect(tabs[0]).toHaveAttribute("aria-selected", "true");
    await waitFor(() => {
      expect(
        screen.getByRole("textbox", { name: /Markdown Document editor/i }).querySelector("h1"),
      ).toHaveTextContent("Alpha edited");
    });

    // Closing beta.md keeps the styled tab bar visible for alpha.md; closing alpha.md hides it
    await user.click(screen.getByRole("button", { name: "Close beta.md" }));
    await waitFor(() => {
      expect(screen.getAllByRole("tab")).toHaveLength(1);
    });
    expect(screen.getByRole("tab")).toHaveTextContent("alpha.md");
    expect(fake.unwatchedPaths).toContain("C:/Docs/beta.md");

    await user.click(screen.getByRole("button", { name: "Close alpha.md" }));
    const closePrompt = await screen.findByTestId("unsaved-changes-modal");
    expect(closePrompt).toHaveTextContent(
      "Wait! You have modified the opened document(s).",
    );
    await user.click(
      within(closePrompt).getByRole("button", { name: "Ignore Changes" }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("tablist")).not.toBeInTheDocument();
    });
  });
});

describe("New Windows & Session Startup Preference", () => {
  it("opens an independent window via File -> New Window", async () => {
    const fake = createFakeIpc();
    render(App, { props: { ipc: fake.ipc } });
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "File" }));
    await user.click(screen.getByRole("menuitem", { name: /New Window/i }));

    expect(fake.newWindowCalls).toBe(1);
  });

  it("shows start view by default on startup, toggles Reopen Last Session, and reopens saved tabs when enabled", async () => {
    const files = {
      "C:/Docs/one.md": "# First",
      "C:/Docs/two.md": "# Second",
    };

    // Default (reopenLastSession = false): shows start view even with a saved session
    const firstRun = createFakeIpc({
      initialReopenLastSession: false,
      initialSession: {
        openPaths: ["C:/Docs/one.md", "C:/Docs/two.md"],
        activePath: "C:/Docs/two.md",
      },
      files,
    });
    const { unmount } = render(App, { props: { ipc: firstRun.ipc } });
    const user = userEvent.setup();

    expect(screen.getByRole("button", { name: "New Markdown" })).toBeInTheDocument();
    expect(screen.queryByRole("tablist")).not.toBeInTheDocument();

    // Toggle menu setting on
    await user.click(screen.getByRole("button", { name: "File" }));
    const toggle = screen.getByRole("menuitemcheckbox", {
      name: /Reopen Last Session on Startup/i,
    });
    expect(toggle).toHaveAttribute("aria-checked", "false");
    await user.click(toggle);

    await waitFor(() => {
      expect(firstRun.reopenLastSessionChanges).toEqual([true]);
    });

    // Open a document and verify session is persisted
    firstRun.setNextOpenPath("C:/Docs/one.md");
    await user.click(screen.getByRole("button", { name: "Open Document" }));
    await waitFor(() => {
      expect(firstRun.sessionSaves.at(-1)).toEqual({
        openPaths: ["C:/Docs/one.md"],
        activePath: "C:/Docs/one.md",
      });
    });

    unmount();

    // Next normal startup with reopenLastSession = true reopens the saved session tabs
    const secondRun = createFakeIpc({
      initialReopenLastSession: true,
      initialSession: {
        openPaths: ["C:/Docs/one.md", "C:/Docs/two.md"],
        activePath: "C:/Docs/two.md",
      },
      files,
    });
    render(App, { props: { ipc: secondRun.ipc } });

    await waitFor(() => {
      const tabs = screen.getAllByRole("tab");
      expect(tabs).toHaveLength(2);
      expect(tabs[1]).toHaveAttribute("aria-selected", "true");
    });
    const tabs = screen.getAllByRole("tab");
    expect(tabs[0]).toHaveTextContent("one.md");
    expect(tabs[1]).toHaveTextContent("two.md");
    expect(tabs[1]).toHaveAttribute("aria-selected", "true");
    await waitFor(() => {
      expect(
        screen.getByRole("textbox", { name: /Markdown Document editor/i }).querySelector("h1"),
      ).toHaveTextContent("Second");
    });
  });
});

describe("External Markdown Document Reload", () => {
  it("silently reloads a clean open Markdown Document when modified externally", async () => {
    const fake = createFakeIpc({
      files: { "C:/Docs/live.md": "# Version 1" },
      nextOpenPath: "C:/Docs/live.md",
    });
    render(App, { props: { ipc: fake.ipc } });
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Open Document" }));
    const editor = await screen.findByRole("textbox", { name: /Markdown Document editor/i });
    await waitFor(() => {
      expect(editor.querySelector("h1")).toHaveTextContent("Version 1");
    });

    await waitFor(() => {
      fake.triggerExternalChange("C:/Docs/live.md", "# Version 2");
    });

    await waitFor(() => {
      expect(editor.querySelector("h1")).toHaveTextContent("Version 2");
    });
    expect(screen.queryByRole("button", { name: "Reload" })).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Unsaved changes")).not.toBeInTheDocument();
  });

  it("shows a non-blocking banner with Reload, Keep mine, and Save As when a dirty Markdown Document is modified externally", async () => {
    const fake = createFakeIpc({
      files: { "C:/Docs/conflict.md": "# Original" },
      nextOpenPath: "C:/Docs/conflict.md",
    });
    render(App, { props: { ipc: fake.ipc } });
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Open Document" }));
    const editor = await screen.findByRole("textbox", { name: /Markdown Document editor/i });
    await editViaSplitPane(user, "# Original local");
    await waitFor(() => {
      expect(editor.querySelector("h1")).toHaveTextContent("Original local");
    });

    // External change on dirty document shows banner with all 3 actions
    fake.triggerExternalChange("C:/Docs/conflict.md", "# From Disk");
    expect(await screen.findByRole("button", { name: "Reload" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Keep mine" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save As" })).toBeInTheDocument();
    expect(editor.querySelector("h1")).toHaveTextContent("Original local");

    // 1. Reload replaces content with disk version and clears banner + dirty state
    await user.click(screen.getByRole("button", { name: "Reload" }));
    await waitFor(() => {
      expect(editor.querySelector("h1")).toHaveTextContent("From Disk");
    });
    expect(screen.queryByRole("button", { name: "Reload" })).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Unsaved changes")).not.toBeInTheDocument();

    // 2. Keep mine dismisses banner while preserving local edits (still dirty)
    await editViaSplitPane(user, "# From Disk mine");
    fake.triggerExternalChange("C:/Docs/conflict.md", "# Disk Again");
    expect(await screen.findByRole("button", { name: "Keep mine" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Keep mine" }));
    expect(screen.queryByRole("button", { name: "Keep mine" })).not.toBeInTheDocument();
    expect(editor.querySelector("h1")).toHaveTextContent("From Disk mine");
    expect(screen.getByLabelText("Unsaved changes")).toBeInTheDocument();

    // 3. Save As saves local edits to a new path and clears banner
    fake.setNextSavePath("C:/Docs/branched.md");
    fake.triggerExternalChange("C:/Docs/conflict.md", "# Disk v3");
    expect(await screen.findByRole("button", { name: "Save As" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Save As" }));

    await waitFor(() => {
      expect(fake.savedFiles["C:/Docs/branched.md"]).toBe("# From Disk mine");
    });
    expect(screen.queryByRole("button", { name: "Save As" })).not.toBeInTheDocument();
    expect(screen.getByText("branched.md")).toBeInTheDocument();
    expect(fake.unwatchedPaths).toContain("C:/Docs/conflict.md");
  });
});

describe("Markdown Document PDF Export & Printing", () => {
  it("exports an active Markdown Document via File -> Save as PDF even in Dark Mode", async () => {
    const fake = createFakeIpc({
      initialTheme: "dark",
      files: {
        "C:/Docs/guide.md": "# Guide\n\n- [x] Export to PDF",
      },
      nextOpenPath: "C:/Docs/guide.md",
      nextSavePdfPath: "C:/Exports/guide.pdf",
    });
    render(App, { props: { ipc: fake.ipc } });
    const user = userEvent.setup();

    // On Start View, Save as PDF is disabled
    await user.click(screen.getByRole("button", { name: "File" }));
    expect(
      screen.getByRole("menuitem", { name: /Save as PDF/i }),
    ).toBeDisabled();

    // Open Markdown Document
    await user.click(screen.getByRole("menuitem", { name: /Open/i }));
    const editor = await screen.findByRole("textbox", {
      name: /Markdown Document editor/i,
    });
    await waitFor(() => {
      expect(editor.querySelector("h1")).toHaveTextContent("Guide");
      expect(document.documentElement.classList.contains("dark")).toBe(true);
    });

    // Trigger File -> Save as PDF...
    await user.click(screen.getByRole("button", { name: "File" }));
    const savePdfItem = screen.getByRole("menuitem", { name: /Save as PDF/i });
    expect(savePdfItem).toBeEnabled();
    await user.click(savePdfItem);

    await waitFor(() => {
      expect(fake.exportedMarkdownPdfs).toEqual([
        {
          content: "# Guide\n\n- [x] Export to PDF",
          sourcePath: "C:/Docs/guide.md",
          outputPath: "C:/Exports/guide.pdf",
        },
      ]);
    });
    expect(fake.lastSavePdfDefaultName).toBe("guide.pdf");

    // Cancelling the save dialog does not export
    fake.setNextSavePdfPath(null);
    await user.click(screen.getByRole("button", { name: "File" }));
    await user.click(screen.getByRole("menuitem", { name: /Save as PDF/i }));
    expect(fake.exportedMarkdownPdfs).toHaveLength(1);
  });

  it("exports the Document that Save as PDF was chosen for when another one opens meanwhile", async () => {
    const fake = createFakeIpc({
      files: { "C:/Docs/alpha.md": "# Alpha", "C:/Docs/beta.md": "# Beta" },
      nextOpenPath: "C:/Docs/alpha.md",
    });
    let pickPath!: (path: string) => void;
    fake.ipc.pickSavePdfPath = () => new Promise((resolve) => (pickPath = resolve));
    render(App, { props: { ipc: fake.ipc } });
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Open Document" }));
    await screen.findByRole("textbox", { name: /Markdown Document editor/i });

    await user.click(screen.getByRole("button", { name: "File" }));
    await user.click(screen.getByRole("menuitem", { name: /Save as PDF/i }));
    fake.triggerOpenDocuments(["C:/Docs/beta.md"]);
    await waitFor(() =>
      expect(screen.getByRole("tab", { name: /beta\.md/ })).toHaveAttribute("aria-selected", "true"),
    );
    pickPath("C:/Exports/alpha.pdf");

    await waitFor(() =>
      expect(fake.exportedMarkdownPdfs).toEqual([
        {
          content: "# Alpha",
          sourcePath: "C:/Docs/alpha.md",
          outputPath: "C:/Exports/alpha.pdf",
        },
      ]),
    );
  });

  it("prints an active Markdown Document via Ctrl+P and File -> Print", async () => {
    const fake = createFakeIpc({
      files: {
        "C:/Docs/memo.md": "# Memo\n\nPrint-ready content.",
      },
      nextOpenPath: "C:/Docs/memo.md",
    });
    render(App, { props: { ipc: fake.ipc } });
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Open Document" }));
    await screen.findByRole("textbox", { name: /Markdown Document editor/i });

    // Ctrl+P prints active Markdown Document
    await user.keyboard("{Control>}p{/Control}");
    await waitFor(() => {
      expect(fake.printedMarkdownDocuments).toEqual([
        {
          content: "# Memo\n\nPrint-ready content.",
          sourcePath: "C:/Docs/memo.md",
          title: "memo.md",
        },
      ]);
    });

    // File -> Print... is enabled and also triggers printing
    await user.click(screen.getByRole("button", { name: "File" }));
    const printItem = screen.getByRole("menuitem", { name: /Print/i });
    expect(printItem).toBeEnabled();
    await user.click(printItem);

    await waitFor(() => {
      expect(fake.printedMarkdownDocuments).toHaveLength(2);
    });
  });
});

describe("A damaged PDF Overlay", () => {
  it("is reported for its own PDF Document, which still opens", async () => {
    const fake = createFakeIpc({
      pdfs: {
        "C:/Docs/damaged.pdf": { pages: [{ text: "Still here" }], overlayDamaged: true },
        "C:/Docs/fine.pdf": { pages: [{ text: "Fine" }] },
      },
      initialLaunchPaths: ["C:/Docs/damaged.pdf", "C:/Docs/fine.pdf"],
    });
    render(App, { props: { ipc: fake.ipc } });
    const user = userEvent.setup();
    await screen.findByRole("tab", { name: /fine\.pdf/ });
    expect(screen.queryByTestId("overlay-damaged-banner")).not.toBeInTheDocument();

    // Opening the other one must not have hidden it.
    await user.click(screen.getByRole("tab", { name: /damaged\.pdf/ }));
    const banner = await screen.findByTestId("overlay-damaged-banner");
    expect(banner).toHaveTextContent("The PDF Overlay of damaged.pdf is damaged");
    await user.click(within(banner).getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByTestId("overlay-damaged-banner")).not.toBeInTheDocument();
  });
});

describe("Markdown Document characters that a PDF cannot show", () => {
  it("are named after exporting and after printing", async () => {
    const fake = createFakeIpc({
      files: { "C:/Docs/memo.md": "Shalom שלום" },
      nextOpenPath: "C:/Docs/memo.md",
      nextSavePdfPath: "C:/Exports/memo.pdf",
      unsupportedCharacters: ["ש"],
    });
    render(App, { props: { ipc: fake.ipc } });
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Open Document" }));
    await screen.findByRole("textbox", { name: /Markdown Document editor/i });

    await user.click(screen.getByRole("button", { name: "File" }));
    await user.click(screen.getByRole("menuitem", { name: /Save as PDF/i }));
    expect(await screen.findByText(/can't be shown in the PDF.*ש/)).toBeInTheDocument();

    await user.keyboard("{Control>}p{/Control}");
    expect(await screen.findByText(/can't be printed.*ש/)).toBeInTheDocument();
  });
});

describe("Recovery Cache, Crash Restoration & Auto-Save", () => {
  it("snapshots unsaved Markdown Documents, untitled drafts, and pending PDF edits to Recovery Cache, and restores them after an unclean exit with a non-blocking Save / Discard banner", async () => {
    const fake = createFakeIpc({
      files: {
        "C:/Docs/notes.md": "# Original Notes",
      },
      pdfs: {
        "C:/Docs/report.pdf": {
          pages: [{ text: "Quarterly Report Page 1" }],
        },
      },
      nextOpenPath: "C:/Docs/notes.md",
    });

    const first = render(App, { props: { ipc: fake.ipc } });
    const user = userEvent.setup();

    // 1. Open an existing Markdown Document and make unsaved edits
    await user.click(screen.getByRole("button", { name: "Open Document" }));
    await screen.findByRole("textbox", { name: /Markdown Document editor/i });
    await editViaSplitPane(user, "# Recovered Notes");

    // 2. Create a brand-new untitled Markdown draft with unsaved text
    await user.click(screen.getByRole("button", { name: "File" }));
    await user.click(screen.getByRole("menuitem", { name: /New Markdown/i }));
    await editViaSplitPane(user, "# Brand-New Untitled Draft");

    // 3. Open a PDF Document and add a pending Bookmark (unsaved)
    fake.setNextOpenPath("C:/Docs/report.pdf");
    await user.click(screen.getByRole("button", { name: "File" }));
    await user.click(screen.getByRole("menuitem", { name: /Open/i }));
    await screen.findByTestId("pdf-viewer-viewport");

    await user.click(screen.getByRole("button", { name: "View" }));
    await user.click(
      screen.getByRole("menuitemcheckbox", { name: /Bookmarks & Notes/i }),
    );
    await user.click(screen.getAllByRole("button", { name: /Add Bookmark/i })[0]);
    expect(await screen.findByText("Page 1")).toBeInTheDocument();

    // Wait for Recovery Cache snapshot to capture all 3 tabs with unsaved state
    await waitFor(() => {
      const latest = fake.recoverySnapshots[fake.recoverySnapshots.length - 1];
      expect(latest).toBeDefined();
      expect(latest.tabs).toHaveLength(3);
      const mdTab = latest.tabs.find(
        (t) => t.kind === "markdown" && t.path === "C:/Docs/notes.md",
      );
      const untitledTab = latest.tabs.find(
        (t) => t.kind === "markdown" && t.path === null,
      );
      const pdfTab = latest.tabs.find((t) => t.kind === "pdf");
      expect(mdTab?.kind === "markdown" && mdTab.content).toBe("# Recovered Notes");
      expect(untitledTab?.kind === "markdown" && untitledTab.content).toBe(
        "# Brand-New Untitled Draft",
      );
      expect(
        pdfTab?.kind === "pdf" &&
          pdfTab.pendingOverlay.bookmarks.some((b) => b.title === "Page 1"),
      ).toBe(true);
    });

    // Simulate unclean crash: unmount WITHOUT clicking Close
    first.unmount();

    // Relaunch JazzDocs against the same storage
    render(App, { props: { ipc: fake.ipc } });

    // All 3 tabs are automatically restored with a non-blocking Save / Discard banner (no modal)
    await waitFor(() => {
      expect(screen.getByRole("tab", { name: /notes\.md/i })).toBeInTheDocument();
      expect(screen.getByRole("tab", { name: /Untitled\.md/i })).toBeInTheDocument();
      expect(screen.getByRole("tab", { name: /report\.pdf/i })).toBeInTheDocument();
    });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    const banner = await screen.findByTestId("recovery-banner");
    expect(banner).toHaveTextContent(/Recovered unsaved changes/i);
    expect(screen.getByRole("button", { name: "Save" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Discard" })).toBeInTheDocument();

    // Active tab is report.pdf with recovered Bookmark; verify in drawer then Discard
    await user.click(screen.getByRole("button", { name: "View" }));
    await user.click(
      screen.getByRole("menuitemcheckbox", { name: /Bookmarks & Notes/i }),
    );
    expect(await screen.findByText("Page 1")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Discard" }));
    await waitFor(() => {
      expect(screen.queryByText("Page 1")).not.toBeInTheDocument();
    });

    // Switch to notes.md: exact unsaved content restored; Save writes it to disk
    await user.click(screen.getByRole("tab", { name: /notes\.md/i }));
    const notesEditor = await screen.findByRole("textbox", {
      name: /Markdown Document editor/i,
    });
    await waitFor(() => {
      expect(notesEditor.querySelector("h1")).toHaveTextContent("Recovered Notes");
    });
    expect(screen.getByTestId("recovery-banner")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => {
      expect(fake.savedFiles["C:/Docs/notes.md"]).toBe("# Recovered Notes");
    });

    // Switch to Untitled.md: exact unsaved draft restored; Discard closes the untitled draft
    await user.click(screen.getByRole("tab", { name: /Untitled\.md/i }));
    const untitledEditor = await screen.findByRole("textbox", {
      name: /Markdown Document editor/i,
    });
    await waitFor(() => {
      expect(untitledEditor.querySelector("h1")).toHaveTextContent(
        "Brand-New Untitled Draft",
      );
    });
    expect(screen.getByTestId("recovery-banner")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Discard" }));
    await waitFor(() => {
      expect(
        screen.queryByRole("tab", { name: /Untitled\.md/i }),
      ).not.toBeInTheDocument();
      expect(screen.queryByTestId("recovery-banner")).not.toBeInTheDocument();
    });
  });

  it("clears the crash marker on clean shutdown so relaunch follows the normal startup setting", async () => {
    const fake = createFakeIpc({
      initialReopenLastSession: false,
      files: {
        "C:/Docs/clean.md": "# Clean",
      },
      nextOpenPath: "C:/Docs/clean.md",
    });

    const first = render(App, { props: { ipc: fake.ipc } });
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Open Document" }));
    await screen.findByRole("textbox", { name: /Markdown Document editor/i });
    await editViaSplitPane(user, "# Unsaved before clean close");

    // Wait for Recovery Cache to snapshot
    await waitFor(() => {
      expect(fake.recoverySnapshots.length).toBeGreaterThan(0);
    });

    // Cleanly close the window (ignoring unsaved changes in the prompt)
    await user.click(screen.getByRole("button", { name: "Close" }));
    const closePrompt = await screen.findByTestId("unsaved-changes-modal");
    await user.click(
      within(closePrompt).getByRole("button", { name: "Ignore Changes" }),
    );
    await waitFor(() => {
      expect(fake.cleanShutdowns).toBe(1);
      expect(fake.windowActions).toContain("close");
    });

    first.unmount();

    // Normal relaunch follows user's startup setting (Start View, no recovery banner)
    render(App, { props: { ipc: fake.ipc } });
    expect(
      await screen.findByRole("button", { name: "New Markdown" }),
    ).toBeInTheDocument();
    expect(screen.queryByTestId("recovery-banner")).not.toBeInTheDocument();
    expect(screen.queryByRole("tab")).not.toBeInTheDocument();
  });

  it("Auto-Save menu toggle defaults OFF, persists across launches, writes Markdown Documents to disk, keeps untitled drafts in Recovery Cache, and writes PDF edits to PDF Overlay", async () => {
    const fake = createFakeIpc({
      files: {
        "C:/Docs/auto.md": "# Initial",
      },
      pdfs: {
        "C:/Docs/deck.pdf": {
          pages: [{ text: "Slide 1" }],
        },
      },
      nextOpenPath: "C:/Docs/auto.md",
      nextSavePath: "C:/Docs/should-never-auto-prompt.md",
    });

    const first = render(App, { props: { ipc: fake.ipc } });
    const user = userEvent.setup();

    // Verify Auto-Save defaults to OFF in the titlebar toggle (and not in File menu)
    const autoSaveSwitch = screen.getByRole("switch", { name: /Auto-Save/i });
    expect(autoSaveSwitch).toHaveAttribute("aria-checked", "false");

    // Enable Auto-Save
    await user.click(autoSaveSwitch);
    await waitFor(() => {
      expect(fake.autoSaveChanges).toEqual([true]);
    });

    // 1. Saved Markdown Document auto-saves directly to disk without Ctrl+S
    await user.click(screen.getByRole("button", { name: "Open Document" }));
    await screen.findByRole("textbox", { name: /Markdown Document editor/i });
    await editViaSplitPane(user, "# Auto-Saved to Disk");

    await waitFor(() => {
      expect(fake.savedFiles["C:/Docs/auto.md"]).toBe("# Auto-Saved to Disk");
    });

    // 2. Untitled Markdown draft stays in Recovery Cache (never auto-saved to disk)
    await user.click(screen.getByRole("button", { name: "File" }));
    await user.click(screen.getByRole("menuitem", { name: /New Markdown/i }));
    await editViaSplitPane(user, "# Untitled Draft In Cache");

    await waitFor(() => {
      const latest = fake.recoverySnapshots[fake.recoverySnapshots.length - 1];
      const untitled = latest?.tabs.find(
        (t) => t.kind === "markdown" && t.path === null,
      );
      expect(untitled?.kind === "markdown" && untitled.content).toBe(
        "# Untitled Draft In Cache",
      );
    });
    expect(fake.savedFiles["C:/Docs/should-never-auto-prompt.md"]).toBeUndefined();

    // 3. PDF Document edits auto-save to PDF Overlay instead of rewriting the source PDF
    fake.setNextOpenPath("C:/Docs/deck.pdf");
    await user.click(screen.getByRole("button", { name: "File" }));
    await user.click(screen.getByRole("menuitem", { name: /Open/i }));
    await screen.findByTestId("pdf-viewer-viewport");

    await user.click(screen.getByRole("button", { name: "View" }));
    await user.click(
      screen.getByRole("menuitemcheckbox", { name: /Bookmarks & Notes/i }),
    );
    await user.click(screen.getAllByRole("button", { name: /Add Bookmark/i })[0]);

    await waitFor(() => {
      expect(fake.savedPdfOverlays.length).toBeGreaterThanOrEqual(1);
      const lastOverlay = fake.savedPdfOverlays[fake.savedPdfOverlays.length - 1];
      expect(lastOverlay.path).toBe("C:/Docs/deck.pdf");
      expect(lastOverlay.data.bookmarks.some((b) => b.title === "Page 1")).toBe(
        true,
      );
    });
    // Source PDF binary was NOT rewritten
    expect(fake.embeddedPdfDocuments).toHaveLength(0);

    // Cleanly close and relaunch: untitled draft prompts on close; Auto-Save preference persists as ON
    await user.click(screen.getByRole("button", { name: "Close" }));
    const untitledPrompt = await screen.findByTestId("unsaved-changes-modal");
    await user.click(
      within(untitledPrompt).getByRole("button", { name: "Ignore Changes" }),
    );
    await waitFor(() => {
      expect(fake.cleanShutdowns).toBe(1);
    });
    first.unmount();

    render(App, { props: { ipc: fake.ipc } });
    await waitFor(() => {
      expect(
        screen.getByRole("switch", { name: /Auto-Save/i }),
      ).toHaveAttribute("aria-checked", "true");
    });
  });

  it("preserves keystrokes typed during an in-flight Markdown Auto-Save and does not clear crash marker when closing a secondary window", async () => {
    const fake = createFakeIpc({
      initialAutoSave: true,
      files: {
        "C:/Docs/race.md": "# Start",
      },
      nextOpenPath: "C:/Docs/race.md",
    });

    // Gate the first saveMarkdownDocument IPC call to simulate an in-flight write
    const originalSave = fake.ipc.saveMarkdownDocument;
    let releaseFirstSave: (() => void) | null = null;
    let saveCalls = 0;
    fake.ipc.saveMarkdownDocument = async (...args) => {
      saveCalls += 1;
      if (saveCalls === 1) {
        await new Promise<void>((resolve) => {
          releaseFirstSave = resolve;
        });
      }
      return originalSave(...args);
    };

    render(App, { props: { ipc: fake.ipc } });
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Open Document" }));
    await screen.findByRole("textbox", { name: /Markdown Document editor/i });

    await editViaSplitPane(user, "# First Edit");
    await waitFor(() => {
      expect(releaseFirstSave).not.toBeNull();
    });

    // Type newer edits while the first Auto-Save is still in flight
    await editViaSplitPane(user, "# First Edit Plus Newer Typing");

    // Finish the first in-flight save; newer typing must NOT be wiped and must trigger a follow-up save
    releaseFirstSave!();

    await waitFor(() => {
      expect(fake.savedFiles["C:/Docs/race.md"]).toBe(
        "# First Edit Plus Newer Typing",
      );
    });

    // Closing a secondary window must NOT wipe the primary crash marker
    const secondaryFake = createFakeIpc({ isSecondaryWindow: true });
    const secondary = render(App, { props: { ipc: secondaryFake.ipc } });
    const closeButtons = screen.getAllByRole("button", { name: "Close" });
    await user.click(closeButtons[closeButtons.length - 1]);
    await waitFor(() => {
      expect(secondaryFake.windowActions).toContain("close");
    });
    expect(secondaryFake.cleanShutdowns).toBe(0);
    secondary.unmount();
  });
});

describe("Never replacing newer work", () => {
  const PATH = "C:/Docs/shared.md";

  async function openDocument(fake: ReturnType<typeof createFakeIpc>) {
    const view = render(App, { props: { ipc: fake.ipc } });
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Open Document" }));
    await screen.findByRole("textbox", { name: /Markdown Document editor/i });
    return { view, user };
  }

  function latestRecoveredContent(fake: ReturnType<typeof createFakeIpc>) {
    const tab = fake.recoverySnapshots[fake.recoverySnapshots.length - 1]?.tabs[0];
    return tab?.kind === "markdown" ? tab.content : undefined;
  }

  async function findHeading(text: string) {
    await waitFor(() => {
      const editor = screen.getByRole("textbox", { name: /Markdown Document editor/i });
      expect(editor.querySelector("h1")).toHaveTextContent(text);
    });
  }

  it("shows the current Markdown Document after an unclean exit without unsaved changes, and Auto-Save leaves it alone", async () => {
    const fake = createFakeIpc({
      initialAutoSave: true,
      files: { [PATH]: "# Before exit" },
      nextOpenPath: PATH,
    });
    const { view } = await openDocument(fake);
    await waitFor(() => expect(latestRecoveredContent(fake)).toBe("# Before exit"));
    view.unmount();
    fake.savedFiles[PATH] = "# Changed while closed";

    render(App, { props: { ipc: fake.ipc } });
    await screen.findByRole("textbox", { name: /Markdown Document editor/i });
    // Longer than Auto-Save waits before it writes.
    await new Promise((resolve) => setTimeout(resolve, 1200));

    expect(fake.savedFiles[PATH]).toBe("# Changed while closed");
    await findHeading("Changed while closed");
    expect(screen.queryByTestId("recovery-banner")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Unsaved changes")).not.toBeInTheDocument();
  });

  it("asks before recovered changes replace a Markdown Document that changed while closed", async () => {
    const fake = createFakeIpc({ files: { [PATH]: "# Before exit" }, nextOpenPath: PATH });
    const { view, user } = await openDocument(fake);
    await editViaSplitPane(user, "# Recovered");
    await waitFor(() => expect(latestRecoveredContent(fake)).toBe("# Recovered"));
    view.unmount();
    fake.savedFiles[PATH] = "# Changed while closed";

    render(App, { props: { ipc: fake.ipc } });
    await findHeading("Recovered");
    expect(screen.getByRole("button", { name: "Keep mine" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText(/has newer changes on disk/i);
    expect(fake.savedFiles[PATH]).toBe("# Changed while closed");

    await user.click(screen.getByRole("button", { name: "Discard" }));
    await findHeading("Changed while closed");
    expect(screen.queryByRole("button", { name: "Keep mine" })).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Unsaved changes")).not.toBeInTheDocument();
  });

  it("does not save over changes it has not shown yet", async () => {
    const fake = createFakeIpc({ files: { [PATH]: "# Original" }, nextOpenPath: PATH });
    const { user } = await openDocument(fake);
    await editViaSplitPane(user, "# Mine");
    // Another window or program wrote the Document, and nothing has been reported yet.
    fake.savedFiles[PATH] = "# Theirs";

    await user.keyboard("{Control>}s{/Control}");
    await screen.findByText(/has newer changes on disk/i);
    expect(fake.savedFiles[PATH]).toBe("# Theirs");
    await findHeading("Mine");

    await user.click(screen.getByRole("button", { name: "Keep mine" }));
    await user.keyboard("{Control>}s{/Control}");
    await waitFor(() => expect(fake.savedFiles[PATH]).toBe("# Mine"));
    expect(screen.queryByLabelText("Unsaved changes")).not.toBeInTheDocument();
  });

  it("updates an open Markdown Document that Save a Copy replaces", async () => {
    const other = "C:/Docs/other.md";
    const fake = createFakeIpc({
      files: { [PATH]: "# Original", [other]: "# Other" },
      nextOpenPath: other,
    });
    const { user } = await openDocument(fake);
    fake.triggerOpenDocuments([PATH]);
    await findHeading("Original");
    await editViaSplitPane(user, "# Copied");
    fake.setNextSavePath(other);
    await user.click(screen.getByRole("button", { name: /Close shared\.md/i }));
    const prompt = await screen.findByTestId("unsaved-changes-modal");
    await user.click(within(prompt).getByRole("button", { name: "Save a Copy" }));

    await findHeading("Copied");
    expect(screen.getByText("other.md")).toBeInTheDocument();
    expect(fake.savedFiles).toMatchObject({ [PATH]: "# Original", [other]: "# Copied" });
    expect(screen.queryByLabelText("Unsaved changes")).not.toBeInTheDocument();
  });

  it("does not report a conflict when the reported change matches what is shown", async () => {
    const fake = createFakeIpc({ files: { [PATH]: "# Original" }, nextOpenPath: PATH });
    const { user } = await openDocument(fake);
    await editViaSplitPane(user, "# Same");
    fake.triggerExternalChange(PATH, "# Same");
    await waitFor(() =>
      expect(screen.queryByLabelText("Unsaved changes")).not.toBeInTheDocument(),
    );
    expect(screen.queryByRole("button", { name: "Keep mine" })).not.toBeInTheDocument();
  });

  it("does not mistake its own save for someone else's when two saves overlap", async () => {
    const fake = createFakeIpc({ files: { [PATH]: "# Original" }, nextOpenPath: PATH });
    const { user } = await openDocument(fake);
    const save = fake.ipc.saveMarkdownDocument;
    fake.ipc.saveMarkdownDocument = async (...args) => {
      const result = await save(...args);
      await new Promise((resolve) => setTimeout(resolve, 50));
      return result;
    };
    await editViaSplitPane(user, "# One");
    await user.keyboard("{Control>}s{/Control}");
    await editViaSplitPane(user, "# Two");
    await user.keyboard("{Control>}s{/Control}");
    await waitFor(() => expect(fake.savedFiles[PATH]).toBe("# Two"));
    await waitFor(() =>
      expect(screen.queryByLabelText("Unsaved changes")).not.toBeInTheDocument(),
    );
    expect(screen.queryByText(/has newer changes on disk/i)).not.toBeInTheDocument();
  });
});

describe("Zero-Auth Local-First Email Sharing (Outlook & Gmail)", () => {
  it("disables Share actions on Start View and shares a saved Markdown Document via Outlook and Gmail with a non-blocking paste hint", async () => {
    const fake = createFakeIpc({
      files: {
        "C:/Docs/brief.md": "# Project Brief\n\nReady to send.",
      },
      nextOpenPath: "C:/Docs/brief.md",
    });

    render(App, { props: { ipc: fake.ipc } });
    const user = userEvent.setup();

    // No open Document: Share menu item is disabled (Gmail only)
    await user.click(screen.getByRole("button", { name: "Share" }));
    expect(
      screen.queryByRole("menuitem", { name: /Outlook/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("menuitem", { name: /Email via Gmail/i }),
    ).toBeDisabled();

    // Open saved Markdown Document
    await user.click(screen.getByRole("button", { name: "Open Document" }));
    await screen.findByRole("textbox", { name: /Markdown Document editor/i });

    // Share -> Email via Gmail shows explicit confirmation dialog before opening Gmail
    await user.click(screen.getByRole("button", { name: "Share" }));
    await user.click(
      screen.getByRole("menuitem", { name: /Email via Gmail/i }),
    );

    const dialog = await screen.findByTestId("share-dialog");
    expect(dialog).toHaveTextContent(/Ctrl\+V/i);
    await user.click(within(dialog).getByRole("button", { name: /Copy & Open Gmail/i }));

    await waitFor(() => {
      expect(fake.sharedDocuments).toHaveLength(1);
    });
    expect(fake.sharedDocuments[0].request.channel).toBe("gmail");
    expect(fake.sharedDocuments[0].request.path).toBe("C:/Docs/brief.md");
    expect(screen.queryByTestId("share-dialog")).not.toBeInTheDocument();
  });

  it("blocks sharing untitled and dirty Markdown Documents, prompting the user to save first", async () => {
    const fake = createFakeIpc({
      nextSavePath: "C:/Docs/saved-draft.md",
    });

    render(App, { props: { ipc: fake.ipc } });
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "New Markdown" }));
    await screen.findByRole("textbox", { name: /Markdown Document editor/i });

    // Attempt to share untitled Document
    await user.click(screen.getByRole("button", { name: "Share" }));
    await user.click(
      screen.getByRole("menuitem", { name: /Email via Gmail/i }),
    );

    const promptBanner = await screen.findByTestId("share-blocked-banner");
    expect(promptBanner).toHaveTextContent(/save/i);
    expect(fake.sharedDocuments[0].response.status).toBe("blocked");

    // Save from the prompt banner
    await user.click(within(promptBanner).getByRole("button", { name: /^Save$/i }));
    await waitFor(() => {
      expect(fake.savedFiles["C:/Docs/saved-draft.md"]).toBeDefined();
    });
    expect(screen.queryByTestId("share-blocked-banner")).not.toBeInTheDocument();

    // Make the saved Document dirty and try Gmail share
    await editViaSplitPane(user, "# Updated Draft");

    await user.click(screen.getByRole("button", { name: "Share" }));
    await user.click(
      screen.getByRole("menuitem", { name: /Email via Gmail/i }),
    );

    const dirtyBanner = await screen.findByTestId("share-blocked-banner");
    expect(dirtyBanner).toHaveTextContent(/save/i);
    expect(screen.queryByTestId("share-dialog")).not.toBeInTheDocument();

    // Save from the prompt banner, then Gmail share succeeds after confirmation
    await user.click(within(dirtyBanner).getByRole("button", { name: /^Save$/i }));
    await waitFor(() => {
      expect(fake.savedFiles["C:/Docs/saved-draft.md"]).toContain("# Updated Draft");
    });

    await user.click(screen.getByRole("button", { name: "Share" }));
    await user.click(
      screen.getByRole("menuitem", { name: /Email via Gmail/i }),
    );
    const gmailDialog = await screen.findByTestId("share-dialog");
    await user.click(within(gmailDialog).getByRole("button", { name: /Copy & Open Gmail/i }));
    await waitFor(() => {
      expect(fake.sharedDocuments.at(-1)?.response.status).toBe("shared");
    });
  });

  it("blocks sharing a PDF Document with an un-embedded PDF Overlay and allows sharing after embedding", async () => {
    const fake = createFakeIpc({
      pdfs: {
        "C:/Docs/spec.pdf": {
          pages: [{ text: "Page 1 content" }],
        },
      },
      nextOpenPath: "C:/Docs/spec.pdf",
    });

    render(App, { props: { ipc: fake.ipc } });
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Open Document" }));
    await screen.findByTestId("pdf-viewer-viewport");

    // Save a PDF Overlay (non-destructive)
    await user.click(screen.getByRole("button", { name: "File" }));
    await user.click(
      screen.getByRole("menuitem", { name: /Save to PDF Overlay/i }),
    );
    await waitFor(() => {
      expect(fake.savedPdfOverlays).toHaveLength(1);
    });

    // Attempt to share while PDF Overlay is un-embedded
    await user.click(screen.getByRole("button", { name: "Share" }));
    await user.click(
      screen.getByRole("menuitem", { name: /Email via Gmail/i }),
    );

    const promptBanner = await screen.findByTestId("share-blocked-banner");
    expect(promptBanner).toHaveTextContent(/embed/i);
    expect(fake.sharedDocuments[0].response.status).toBe("blocked");

    // Click Embed into PDF in the prompt banner
    await user.click(
      within(promptBanner).getByRole("button", { name: /Embed into PDF/i }),
    );
    await waitFor(() => {
      expect(fake.embeddedPdfDocuments).toHaveLength(1);
    });
    expect(screen.queryByTestId("share-blocked-banner")).not.toBeInTheDocument();

    // Sharing now succeeds after confirming Gmail dialog
    await user.click(screen.getByRole("button", { name: "Share" }));
    await user.click(
      screen.getByRole("menuitem", { name: /Email via Gmail/i }),
    );
    const gmailDialog = await screen.findByTestId("share-dialog");
    await user.click(
      within(gmailDialog).getByRole("button", { name: /Copy & Open Gmail/i }),
    );
    await waitFor(() => {
      expect(fake.sharedDocuments).toHaveLength(2);
    });
    expect(fake.sharedDocuments[1].response.status).toBe("shared");
    expect(fake.sharedDocuments[1].request.channel).toBe("gmail");
    expect(fake.sharedDocuments[1].request.path).toBe("C:/Docs/spec.pdf");
  });
});

describe("CLI Launch & Single-Instance Routing", () => {
  it("opens initial CLI Document paths on startup in the primary window", async () => {
    const fake = createFakeIpc({
      initialLaunchPaths: ["C:/Docs/startup.md"],
      files: {
        "C:/Docs/startup.md": "# Launched from Explorer",
      },
    });

    render(App, { props: { ipc: fake.ipc } });

    const editor = await screen.findByRole("textbox", {
      name: /Markdown Document editor/i,
    });
    await waitFor(() => {
      expect(editor.querySelector("h1")).toHaveTextContent(
        "Launched from Explorer",
      );
    });
    expect(screen.getByText("startup.md")).toBeInTheDocument();
  });

  it("opens Documents routed from a second instance as new tabs without duplicating already-open tabs", async () => {
    const fake = createFakeIpc({
      initialLaunchPaths: ["C:/Docs/first.md"],
      files: {
        "C:/Docs/first.md": "# First Doc",
      },
      pdfs: {
        "C:/Docs/second.pdf": {
          pages: [{ text: "Second PDF content" }],
        },
      },
    });

    render(App, { props: { ipc: fake.ipc } });

    await screen.findByRole("textbox", { name: /Markdown Document editor/i });

    // Second instance sends a PDF Document path
    fake.triggerOpenDocuments(["C:/Docs/second.pdf"]);

    await screen.findByTestId("pdf-viewer-viewport");
    const tabs = await screen.findAllByRole("tab");
    expect(tabs).toHaveLength(2);
    expect(tabs[0]).toHaveTextContent("first.md");
    expect(tabs[1]).toHaveTextContent("second.pdf");
    expect(tabs[1]).toHaveAttribute("aria-selected", "true");

    // Re-routing first.md (even with Windows backslashes) focuses the existing tab rather than opening a duplicate
    fake.triggerOpenDocuments(["C:\\Docs\\first.md"]);
    fake.triggerOpenDocuments(["C:/Docs/first.md"]);
    await waitFor(() => {
      const updatedTabs = screen.getAllByRole("tab");
      expect(updatedTabs).toHaveLength(2);
      expect(updatedTabs[0]).toHaveAttribute("aria-selected", "true");
    });
  });

  it("keeps File -> New Window independent and does not consume primary startup launch paths in secondary windows", async () => {
    const fake = createFakeIpc({
      isSecondaryWindow: true,
      initialLaunchPaths: ["C:/Docs/primary-only.md"],
      files: {
        "C:/Docs/primary-only.md": "# Primary Only",
      },
    });

    render(App, { props: { ipc: fake.ipc } });
    const user = userEvent.setup();

    // Secondary window stays on Start View and does not open primary-only launch paths
    expect(await screen.findByRole("button", { name: "New Markdown" })).toBeInTheDocument();
    expect(screen.queryByText("primary-only.md")).not.toBeInTheDocument();

    // File -> New Window still opens a separate window cleanly
    await user.click(screen.getByRole("button", { name: "File" }));
    await user.click(screen.getByRole("menuitem", { name: /New Window/i }));
    await waitFor(() => {
      expect(fake.newWindowCalls).toBe(1);
    });
  });
});

describe("Titlebar Polish, Help Menu, About Modal & Jazz Branding", () => {
  it("switches open menus on hover, opens Help & About modals, and renders Jazz logo and watermark", async () => {
    const fake = createFakeIpc({
      files: { "C:/Docs/note.md": "# Hello" },
      nextOpenPath: "C:/Docs/note.md",
    });
    render(App, { props: { ipc: fake.ipc } });
    const user = userEvent.setup();

    expect(screen.getByTestId("titlebar-app-logo")).toHaveAttribute("alt", "JazzDocs");
    expect(screen.getByTestId("jazz-watermark")).toBeInTheDocument();

    // Open File menu, then hover Edit -> Edit menu opens automatically
    await user.click(screen.getByRole("button", { name: "File" }));
    expect(screen.getByRole("menuitem", { name: /New Markdown/i })).toBeInTheDocument();
    await user.hover(screen.getByRole("button", { name: "Edit" }));
    expect(screen.getByRole("menuitem", { name: /Undo/i })).toBeInTheDocument();

    // Hover Help -> open Quick Guide modal
    await user.hover(screen.getByRole("button", { name: "Help" }));
    await user.click(screen.getByRole("menuitem", { name: /Quick Guide/i }));
    expect(screen.getByTestId("help-modal")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.queryByTestId("help-modal")).not.toBeInTheDocument();

    // Open About JazzDocs modal and click Report a Bug
    await user.click(screen.getByRole("button", { name: "Help" }));
    await user.click(screen.getByRole("menuitem", { name: /About JazzDocs/i }));
    const aboutModal = screen.getByTestId("about-modal");
    expect(aboutModal).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Report a Bug" }));
    expect(fake.openedExternalUrls).toContain("https://github.com/brewjunk/JazzDocs/issues");
    await user.click(within(aboutModal).getByRole("button", { name: "Close" }));
    expect(screen.queryByTestId("about-modal")).not.toBeInTheDocument();

    // Opening a Markdown document updates the titlebar logo badge to MD
    await user.click(screen.getByRole("button", { name: "Open Document" }));
    await screen.findByRole("textbox", { name: /Markdown Document editor/i });
    expect(screen.getByTestId("titlebar-app-logo")).toHaveAttribute("alt", "JazzDocs Markdown");
  });

  it("offers to be the default app until that is turned off, and keeps it in the Help menu", async () => {
    window.localStorage.removeItem("jazzdocs.hideDefaultAppPrompt");
    const fake = createFakeIpc();
    render(App, { props: { ipc: fake.ipc } });
    const user = userEvent.setup();

    const banner = await screen.findByTestId("default-app-banner");
    await user.click(within(banner).getByRole("button", { name: "Don't show again" }));
    expect(screen.queryByTestId("default-app-banner")).not.toBeInTheDocument();
    expect(window.localStorage.getItem("jazzdocs.hideDefaultAppPrompt")).toBe("1");
    expect(fake.defaultAppsSettingsCalls).toBe(0);

    await user.click(screen.getByRole("button", { name: "Help" }));
    await user.click(screen.getByRole("menuitem", { name: /Set as Default App/i }));
    expect(fake.defaultAppsSettingsCalls).toBe(1);
    expect(screen.queryByRole("menuitem", { name: /Set as Default App/i })).not.toBeInTheDocument();
  });

  it("does not offer printing and Share on Linux, where they do not work yet", async () => {
    const userAgent = vi.spyOn(navigator, "userAgent", "get");
    onTestFinished(() => userAgent.mockRestore());
    userAgent.mockReturnValue("Mozilla/5.0 (X11; Linux x86_64)");
    const fake = createFakeIpc();
    render(App, { props: { ipc: fake.ipc } });
    const user = userEvent.setup();
    await user.keyboard("{Control>}n{/Control}");
    await screen.findByRole("textbox", { name: /Markdown Document editor/i });

    await user.keyboard("{Control>}p{/Control}");
    expect(fake.printedMarkdownDocuments).toHaveLength(0);
    expect(screen.queryByRole("button", { name: "Share" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "File" }));
    expect(screen.getByRole("menuitem", { name: /Save as Template/i })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: /Print/i })).not.toBeInTheDocument();
  });

  it("shows an explicit confirmation dialog with Show in Folder before opening Gmail", async () => {
    const fake = createFakeIpc({
      files: { "C:/Docs/share.md": "# Share me" },
      nextOpenPath: "C:/Docs/share.md",
    });
    render(App, { props: { ipc: fake.ipc } });
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Open Document" }));
    await screen.findByRole("textbox", { name: /Markdown Document editor/i });

    await user.click(screen.getByRole("button", { name: "Share" }));
    await user.click(screen.getByRole("menuitem", { name: /Email via Gmail/i }));

    const dialog = await screen.findByTestId("share-dialog");
    expect(dialog).toHaveTextContent(/Ctrl\+V/i);
    await user.click(within(dialog).getByRole("button", { name: "Show in Folder" }));
    expect(fake.revealedPaths).toEqual(["C:/Docs/share.md"]);
    await user.click(within(dialog).getByRole("button", { name: /Copy & Open Gmail/i }));
    await waitFor(() => {
      expect(fake.sharedDocuments).toHaveLength(1);
    });
  });

  it("shows floating Zoom Slider by default, hides via X, reopens via View menu, and supports PDF Full Screen with hover exit", async () => {
    window.localStorage.removeItem("jazzdocs.seenPdfAnnotateTip");
    const fake = createFakeIpc({
      pdfs: {
        "C:/Docs/slide.pdf": {
          pages: [{ text: "Page 1" }],
        },
      },
      nextOpenPath: "C:/Docs/slide.pdf",
    });
    render(App, { props: { ipc: fake.ipc } });
    const user = userEvent.setup();

    // Segmented Dark | Light toggle disables the active theme button
    expect(screen.getByRole("button", { name: "Switch to Light Mode" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Switch to Dark Mode" })).toBeEnabled();

    // Open PDF: first-time tip appears once, floating zoom slider is visible
    await user.click(screen.getByRole("button", { name: "Open Document" }));
    await screen.findByRole("img", { name: /Page 1 of 1/i });
    // The tip waits for the question about Reading Mode
    expect(screen.queryByTestId("pdf-first-time-tip")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Normal View" }));
    expect(screen.getByTestId("pdf-first-time-tip")).toHaveTextContent(/Ctrl\+Shift\+A/i);
    await user.click(screen.getByRole("button", { name: "Got it" }));
    expect(screen.queryByTestId("pdf-first-time-tip")).not.toBeInTheDocument();

    // Floating zoom slider can be dismissed and reopened from View menu
    expect(screen.getByTestId("floating-zoom-slider")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Hide Zoom Slider" }));
    expect(screen.queryByTestId("floating-zoom-slider")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "View" }));
    await user.click(screen.getByRole("menuitemcheckbox", { name: "Zoom Slider" }));
    expect(screen.getByTestId("floating-zoom-slider")).toBeInTheDocument();

    // Enter Full Screen from View menu, hover top bar, and click Exit Full Screen
    await user.click(screen.getByRole("button", { name: "View" }));
    await user.click(screen.getByRole("menuitem", { name: /Full Screen/i }));
    expect(fake.fullscreenStates).toEqual([true]);
    expect(screen.queryByTestId("exit-fullscreen-btn")).not.toBeInTheDocument();

    await user.hover(screen.getByTestId("fullscreen-top-hover-zone"));
    const exitBtn = await screen.findByTestId("exit-fullscreen-btn");
    await user.click(exitBtn);
    expect(fake.fullscreenStates).toEqual([true, false]);
  });

  it("shows a loading screen with percentage progress bar while opening a Document from Recent Documents", async () => {
    const fake = createFakeIpc({
      initialRecent: [
        {
          path: "C:/Docs/large-report.pdf",
          title: "large-report.pdf",
          kind: "pdf",
        },
      ],
      pdfs: {
        "C:/Docs/large-report.pdf": {
          pages: [{ text: "Large report page 1" }],
        },
      },
    });

    // Defer openPdfDocument so we can inspect the loading screen while opening
    let resolveOpen!: (value: Awaited<ReturnType<typeof fake.ipc.openPdfDocument>>) => void;
    const origOpenPdf = fake.ipc.openPdfDocument.bind(fake.ipc);
    fake.ipc.openPdfDocument = (path, password) =>
      new Promise((resolve) => {
        resolveOpen = resolve;
        void origOpenPdf(path, password);
      });

    render(App, { props: { ipc: fake.ipc } });
    const user = userEvent.setup();

    const recentBtn = await screen.findByRole("button", { name: /large-report\.pdf/i });
    expect(recentBtn.className).toContain("cursor-pointer");
    await user.click(recentBtn);

    const loadingScreen = await screen.findByTestId("document-loading-screen");
    expect(loadingScreen).toHaveTextContent(/Opening Document/i);
    expect(loadingScreen).toHaveTextContent("large-report.pdf");
    expect(screen.getByRole("progressbar", { name: /Opening Document progress/i })).toBeInTheDocument();
    expect(screen.getByTestId("document-loading-percent")).toHaveTextContent(/%$/);

    // Resolve IPC open -> loading screen disappears and PDF renders
    const actualOpened = await origOpenPdf("C:/Docs/large-report.pdf");
    resolveOpen(actualOpened);

    await waitFor(() => {
      expect(screen.queryByTestId("document-loading-screen")).not.toBeInTheDocument();
    });
    expect(await screen.findByTestId("pdf-viewer-viewport")).toBeInTheDocument();
  });
});

describe("New from Template (Markdown)", () => {
  it("opens Template Picker, navigates with keyboard, live-previews title/date, creates file, and protects against overwrite", async () => {
    const fake = createFakeIpc({
      files: {
        "C:/Docs/existing.md": "# Existing Content\n",
      },
      nextSavePath: "C:/Docs/existing.md",
    });
    render(App, { props: { ipc: fake.ipc } });
    const user = userEvent.setup();

    // Open from Start View button
    await user.click(screen.getByRole("button", { name: "New from Template" }));

    const modal = await screen.findByTestId("template-picker-modal");
    expect(within(modal).getByText("AI & Agent Workflows")).toBeInTheDocument();
    expect(within(modal).getByText("Specs & Planning")).toBeInTheDocument();
    expect(within(modal).getByText("Everyday & General Notes")).toBeInTheDocument();

    // Keyboard ArrowDown moves selection from AGENTS.md to Feature Spec / PRD
    const searchInput = within(modal).getByTestId("template-search-input");
    await user.click(searchInput);
    await user.keyboard("{ArrowDown}");

    const preview = within(modal).getByTestId("template-preview");
    expect(preview).toHaveTextContent("# Feature Spec: Feature Spec");

    // Typing a custom title updates live preview immediately
    const titleInput = within(modal).getByTestId("template-title-input");
    await user.type(titleInput, "Offline Sync");
    expect(preview).toHaveTextContent("# Feature Spec: Offline Sync");

    // Open Custom Folder button triggers IPC
    await user.click(within(modal).getByTestId("open-templates-folder-btn"));
    expect(fake.openedCustomTemplatesDirs).toHaveLength(1);

    // Pressing Enter creates document -> hits existing.md collision -> does NOT overwrite
    await user.click(titleInput);
    await user.keyboard("{Enter}");

    const collisionBanner = await within(modal).findByTestId("template-collision-banner");
    expect(collisionBanner).toHaveTextContent("existing.md");
    expect(fake.savedFiles["C:/Docs/existing.md"]).toBe("# Existing Content\n");

    // Click "Save as existing-2.md" -> creates safe copy and opens immediately in editor
    await user.click(within(modal).getByTestId("template-collision-save-copy"));

    await waitFor(() => {
      expect(screen.queryByTestId("template-picker-modal")).not.toBeInTheDocument();
    });
    expect(fake.savedFiles["C:/Docs/existing.md"]).toBe("# Existing Content\n");
    expect(fake.savedFiles["C:/Docs/existing-2.md"]).toContain("# Feature Spec: Offline Sync");

    const editor = await screen.findByRole("textbox", { name: /Markdown Document editor/i });
    await waitFor(() => {
      expect(editor.textContent).toContain("Feature Spec: Offline Sync");
    });
  });

  it("opens Template Picker via Ctrl+Shift+T, defaults save path to active Document folder, and closes on Escape", async () => {
    const fake = createFakeIpc({
      files: {
        "C:/Projects/Alpha/notes.md": "# Alpha Notes",
      },
      initialRecent: [
        { path: "C:/Projects/Alpha/notes.md", title: "notes.md", kind: "markdown" },
      ],
      nextSavePath: "C:/Projects/Alpha/AGENTS.md",
    });
    render(App, { props: { ipc: fake.ipc } });
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: /notes\.md/i }));
    await screen.findByRole("textbox", { name: /Markdown Document editor/i });

    // Open via Ctrl+Shift+T
    await user.keyboard("{Control>}{Shift>}T{/Shift}{/Control}");
    expect(await screen.findByTestId("template-picker-modal")).toBeInTheDocument();

    // Press Escape to close
    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(screen.queryByTestId("template-picker-modal")).not.toBeInTheDocument();
    });

    // Open via File -> New from Template… and create
    await user.click(screen.getByRole("button", { name: "File" }));
    await user.click(screen.getByRole("menuitem", { name: /New from Template/i }));
    const reopened = await screen.findByTestId("template-picker-modal");
    await user.click(within(reopened).getByTestId("template-create-btn"));

    await waitFor(() => {
      expect(fake.lastSaveMarkdownDefaultName).toBe("C:/Projects/Alpha/AGENTS.md");
      expect(fake.savedFiles["C:/Projects/Alpha/AGENTS.md"]).toContain("# AGENTS.md");
    });
  });
});

describe("Save as Template", () => {
  it("saves the shown Markdown Document, then edits and deletes the template", async () => {
    const path = "C:/Docs/plan.md";
    const fake = createFakeIpc({ files: { [path]: "# Plan" }, nextOpenPath: path });
    render(App, { props: { ipc: fake.ipc } });
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "File" }));
    expect(screen.getByRole("menuitem", { name: /Save as Template/i })).toBeDisabled();
    await user.click(screen.getByRole("menuitem", { name: /^Open…/ }));
    await screen.findByRole("textbox", { name: /Markdown Document editor/i });
    fake.triggerExternalChange(path, "# Plan {{date}}");

    await user.click(screen.getByRole("button", { name: "File" }));
    const items = screen.getAllByRole("menuitem").map((item) => item.textContent?.trim());
    expect(items.indexOf("Save as Template…")).toBe(items.indexOf("Save as PDF…") + 1);
    await user.click(screen.getByRole("menuitem", { name: /Save as Template/i }));

    const popup = await screen.findByTestId("save-template-modal");
    const name = within(popup).getByLabelText("Template name");
    expect(name).toHaveValue("plan");
    expect(name).toHaveFocus();
    expect(within(popup).getByTestId("save-template-preview")).toHaveTextContent(
      "# Plan {{date}}",
    );
    await user.selectOptions(within(popup).getByLabelText("Category"), "New category…");
    expect(within(popup).getByRole("button", { name: "Save Template" })).toBeDisabled();
    await user.keyboard("Client Work");
    await user.type(within(popup).getByLabelText(/Description/), "For clients{Enter}");

    expect(await screen.findByText("Saved as template")).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.queryByTestId("save-template-modal")).not.toBeInTheDocument();
    });

    await user.keyboard("{Control>}{Shift>}T{/Shift}{/Control}");
    const picker = await screen.findByTestId("template-picker-modal");
    expect(await within(picker).findByText("Client Work")).toBeInTheDocument();
    await user.click(within(picker).getByRole("option", { name: /For clients/ }));
    await user.click(within(picker).getByRole("button", { name: "Edit" }));

    const text = within(picker).getByLabelText("Template Markdown");
    expect(text).toHaveValue("# Plan {{date}}");
    expect(within(picker).getByTestId("template-create-btn")).toBeDisabled();
    await user.click(text);
    await user.keyboard("{Control>}{End}{/Control}{Enter}More{Control>}s{/Control}");
    await waitFor(() => {
      expect(within(picker).queryByTestId("template-form")).not.toBeInTheDocument();
    });
    const saved = (await fake.ipc.listMarkdownTemplates()).templates.at(-1);
    expect(saved?.body).toBe("# Plan {{date}}\nMore");
    expect(saved?.category).toBe("Client Work");
    expect(fake.savedFiles[path]).toBe("# Plan {{date}}");

    await user.click(within(picker).getByRole("button", { name: "Delete" }));
    await user.click(within(picker).getByRole("button", { name: "Move to Recycle Bin" }));
    await waitFor(() => {
      expect(within(picker).queryByText("Client Work")).not.toBeInTheDocument();
    });
  });

  it("asks before closing the window would lose changes to a template", async () => {
    const fake = createFakeIpc();
    render(App, { props: { ipc: fake.ipc } });
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "New from Template" }));
    const picker = await screen.findByTestId("template-picker-modal");
    await user.click(await within(picker).findByRole("button", { name: "Edit a Copy" }));
    await user.type(within(picker).getByLabelText("Template Markdown"), "changed");

    expect(await fake.triggerWindowCloseRequest()).toBe(false);
    expect(await within(picker).findByText(/Discard your changes/)).toBeInTheDocument();
    expect(fake.windowActions).not.toContain("close");
    await user.click(within(picker).getByRole("button", { name: "Discard Changes" }));
    expect(within(picker).getByTestId("template-preview")).toBeInTheDocument();
  });
});

describe("Unsaved Changes Close Prompt", () => {
  it("closes unmodified Markdown Documents, unmodified PDF Documents, blank untitled drafts, and already-saved Documents without prompting", async () => {
    const fake = createFakeIpc({
      files: {
        "C:/Docs/clean.md": "# Untouched Markdown",
      },
      pdfs: {
        "C:/Docs/clean.pdf": {
          pages: [{ text: "Untouched PDF Page" }],
        },
      },
      nextOpenPath: "C:/Docs/clean.md",
    });
    render(App, { props: { ipc: fake.ipc } });
    const user = userEvent.setup();

    // 1. Unmodified Markdown Document closes without prompting
    await user.click(screen.getByRole("button", { name: "Open Document" }));
    await screen.findByRole("textbox", { name: /Markdown Document editor/i });
    await user.keyboard("{Control>}w{/Control}");
    await waitFor(() => {
      expect(screen.queryByRole("tab")).not.toBeInTheDocument();
    });
    expect(screen.queryByTestId("unsaved-changes-modal")).not.toBeInTheDocument();

    // 2. Unmodified blank Untitled.md closes without prompting
    await user.click(screen.getByRole("button", { name: "New Markdown" }));
    await screen.findByRole("textbox", { name: /Markdown Document editor/i });
    await user.click(screen.getByRole("button", { name: "Close Untitled.md" }));
    await waitFor(() => {
      expect(screen.queryByRole("tab")).not.toBeInTheDocument();
    });
    expect(screen.queryByTestId("unsaved-changes-modal")).not.toBeInTheDocument();

    // 3. Unmodified PDF Document closes without prompting
    fake.setNextOpenPath("C:/Docs/clean.pdf");
    await user.click(screen.getByRole("button", { name: "Open Document" }));
    await screen.findByTestId("pdf-viewer-viewport");
    await user.click(screen.getByRole("button", { name: "Close clean.pdf" }));
    await waitFor(() => {
      expect(screen.queryByRole("tab")).not.toBeInTheDocument();
    });
    expect(screen.queryByTestId("unsaved-changes-modal")).not.toBeInTheDocument();

    // 4. Modified Markdown Document saved via Ctrl+S closes without prompting
    fake.setNextOpenPath("C:/Docs/clean.md");
    await user.click(screen.getByRole("button", { name: "Open Document" }));
    await screen.findByRole("textbox", { name: /Markdown Document editor/i });
    await editViaSplitPane(user, "# Saved Before Close");
    await user.keyboard("{Control>}s{/Control}");
    await waitFor(() => {
      expect(fake.savedFiles["C:/Docs/clean.md"]).toBe("# Saved Before Close");
    });
    await user.click(screen.getByRole("button", { name: "Close clean.md" }));
    await waitFor(() => {
      expect(screen.queryByRole("tab")).not.toBeInTheDocument();
    });
    expect(screen.queryByTestId("unsaved-changes-modal")).not.toBeInTheDocument();
  });

  it("prompts on closing a modified Markdown Document (Save Now, Save a Copy, Ignore Changes, and Escape to cancel)", async () => {
    const fake = createFakeIpc({
      files: {
        "C:/Docs/draft.md": "# Original Draft",
      },
      nextOpenPath: "C:/Docs/draft.md",
      nextSavePath: "C:/Docs/draft-copy.md",
    });
    render(App, { props: { ipc: fake.ipc } });
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Open Document" }));
    await screen.findByRole("textbox", { name: /Markdown Document editor/i });
    await editViaSplitPane(user, "# Modified Draft");

    // Attempt Ctrl+W -> prompt appears; Escape cancels and keeps Document open
    await user.keyboard("{Control>}w{/Control}");
    let modal = await screen.findByTestId("unsaved-changes-modal");
    expect(modal).toHaveTextContent(
      "Wait! You have modified the opened document(s).",
    );
    expect(within(modal).getByRole("button", { name: "Save Now" })).toBeInTheDocument();
    expect(within(modal).getByRole("button", { name: "Save a Copy" })).toBeInTheDocument();
    expect(within(modal).getByRole("button", { name: "Ignore Changes" })).toBeInTheDocument();

    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(screen.queryByTestId("unsaved-changes-modal")).not.toBeInTheDocument();
    });
    expect(screen.getByRole("tab", { name: /draft\.md/i })).toBeInTheDocument();

    // Save a Copy writes copy without modifying original file, then closes the tab
    await user.click(screen.getByRole("button", { name: "Close draft.md" }));
    modal = await screen.findByTestId("unsaved-changes-modal");
    await user.click(within(modal).getByRole("button", { name: "Save a Copy" }));

    await waitFor(() => {
      expect(screen.queryByRole("tab", { name: /draft\.md/i })).not.toBeInTheDocument();
    });
    expect(fake.lastSaveMarkdownDefaultName).toBe("draft-copy.md");
    expect(fake.savedFiles["C:/Docs/draft.md"]).toBe("# Original Draft");
    expect(fake.savedFiles["C:/Docs/draft-copy.md"]).toBe("# Modified Draft");

    // Reopen draft.md, modify again, and choose Save Now -> updates original file and closes
    fake.setNextOpenPath("C:/Docs/draft.md");
    await user.click(screen.getByRole("button", { name: "Open Document" }));
    await screen.findByRole("textbox", { name: /Markdown Document editor/i });
    await editViaSplitPane(user, "# Saved Directly On Close");

    await user.click(screen.getByRole("button", { name: "Close draft.md" }));
    modal = await screen.findByTestId("unsaved-changes-modal");
    await user.click(within(modal).getByRole("button", { name: "Save Now" }));

    await waitFor(() => {
      expect(screen.queryByRole("tab", { name: /draft\.md/i })).not.toBeInTheDocument();
    });
    expect(fake.savedFiles["C:/Docs/draft.md"]).toBe("# Saved Directly On Close");
  });

  it("prompts on closing a modified PDF Document or OS window close request, supporting Save a Copy and Save Now", async () => {
    const fake = createFakeIpc({
      pdfs: {
        "C:/Docs/contract.pdf": {
          pages: [{ text: "Clause 1" }],
        },
      },
      nextOpenPath: "C:/Docs/contract.pdf",
      nextSavePdfPath: "C:/Docs/contract-copy.pdf",
    });
    render(App, { props: { ipc: fake.ipc } });
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Open Document" }));
    await screen.findByTestId("pdf-viewer-viewport");

    // Modify PDF Document by adding a Bookmark (Auto-Save is OFF)
    await user.click(screen.getByRole("button", { name: "View" }));
    await user.click(
      screen.getByRole("menuitemcheckbox", { name: /Bookmarks & Notes/i }),
    );
    await user.click(screen.getAllByRole("button", { name: /Add Bookmark/i })[0]);
    expect(await screen.findByText("Page 1")).toBeInTheDocument();

    // Simulate OS window close (e.g. Alt+F4) -> intercepted and shows prompt
    const allowedImmediateClose = await fake.triggerWindowCloseRequest();
    expect(allowedImmediateClose).toBe(false);
    expect(fake.windowActions).not.toContain("close");

    const modal = await screen.findByTestId("unsaved-changes-modal");
    expect(modal).toHaveTextContent(
      "Wait! You have modified the opened document(s).",
    );
    expect(within(modal).getByText("contract.pdf")).toBeInTheDocument();

    // Choose Save a Copy -> writes copy PDF, leaves original un-embedded, and finishes closing window
    await user.click(within(modal).getByRole("button", { name: "Save a Copy" }));

    await waitFor(() => {
      expect(fake.savedPdfCopies).toHaveLength(1);
      expect(fake.savedPdfCopies[0].outputPath).toBe("C:/Docs/contract-copy.pdf");
      expect(fake.embeddedPdfDocuments).toHaveLength(0);
      expect(fake.cleanShutdowns).toBe(1);
      expect(fake.windowActions).toContain("close");
    });
  });

  it("flushes pending Auto-Save edits without prompting when closing a saved Document while Auto-Save is enabled", async () => {
    const fake = createFakeIpc({
      initialAutoSave: true,
      files: {
        "C:/Docs/instant-close.md": "# Before",
      },
      nextOpenPath: "C:/Docs/instant-close.md",
    });
    render(App, { props: { ipc: fake.ipc } });
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Open Document" }));
    await screen.findByRole("textbox", { name: /Markdown Document editor/i });

    // Edit and immediately close tab BEFORE the 450ms Auto-Save timer fires
    await editViaSplitPane(user, "# Auto-flushed on immediate close");
    await user.click(
      screen.getByRole("button", { name: "Close instant-close.md" }),
    );

    await waitFor(() => {
      expect(screen.queryByRole("tab")).not.toBeInTheDocument();
    });
    expect(screen.queryByTestId("unsaved-changes-modal")).not.toBeInTheDocument();
    expect(fake.savedFiles["C:/Docs/instant-close.md"]).toBe(
      "# Auto-flushed on immediate close",
    );
  });

  it("closes JazzDocs from the File menu once the user says yes", async () => {
    const fake = createFakeIpc({});
    render(App, { props: { ipc: fake.ipc } });
    const user = userEvent.setup();
    const ask = async () => {
      await user.click(screen.getByRole("button", { name: "File" }));
      await user.click(screen.getByRole("menuitem", { name: "Close JazzDocs" }));
      return screen.findByRole("dialog", { name: "Are you sure you want to close JazzDocs?" });
    };

    await user.click(within(await ask()).getByRole("button", { name: "No" }));
    await waitFor(() => expect(screen.queryByTestId("close-app-modal")).not.toBeInTheDocument());
    await ask();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByTestId("close-app-modal")).not.toBeInTheDocument());
    expect(fake.windowActions).not.toContain("close");

    await user.click(within(await ask()).getByRole("button", { name: "Yes" }));
    await waitFor(() => expect(fake.windowActions).toContain("close"));
  });

  it("still asks about unsaved changes after the user says yes to closing JazzDocs", async () => {
    const fake = createFakeIpc({
      files: { "C:/Docs/unsaved.md": "# Before" },
      nextOpenPath: "C:/Docs/unsaved.md",
    });
    render(App, { props: { ipc: fake.ipc } });
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Open Document" }));
    await screen.findByRole("textbox", { name: /Markdown Document editor/i });
    await editViaSplitPane(user, "# Not saved yet");

    await user.click(screen.getByRole("button", { name: "File" }));
    await user.click(screen.getByRole("menuitem", { name: "Close JazzDocs" }));
    await user.click(await screen.findByRole("button", { name: "Yes" }));
    expect(await screen.findByTestId("unsaved-changes-modal")).toBeInTheDocument();
    expect(fake.windowActions).not.toContain("close");
  });
});
