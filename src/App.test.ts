import { render, screen, waitFor } from "@testing-library/svelte";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import App from "./App.svelte";
import { createFakeIpc } from "./test/fakeIpc";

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
  it("shows New Markdown, Open File, and Recent Documents when no Document is open", async () => {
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
    expect(screen.getByRole("button", { name: "Open File" })).toBeInTheDocument();
    const recentBtn = await screen.findByRole("button", { name: /notes\.md/i });
    expect(recentBtn).toBeInTheDocument();

    const user = userEvent.setup();
    await user.click(recentBtn);

    const editor = await screen.findByRole("textbox", { name: /Markdown Document editor/i });
    expect(editor).toHaveValue("# Hello JazzDocs");
    expect(screen.getByText("notes.md")).toBeInTheDocument();
  });

  it("creates a blank Markdown Document, edits text, and saves via Ctrl+S prompting for a path on untitled", async () => {
    const fake = createFakeIpc({ nextSavePath: "C:/Docs/brand-new.md" });
    render(App, { props: { ipc: fake.ipc } });
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "New Markdown" }));

    const editor = await screen.findByRole("textbox", { name: /Markdown Document editor/i });
    expect(editor).toHaveValue("");
    expect(screen.getByText("Untitled.md")).toBeInTheDocument();

    await user.type(editor, "# New Draft");
    expect(screen.getByLabelText("Unsaved changes")).toBeInTheDocument();

    await user.keyboard("{Control>}s{/Control}");

    await waitFor(() => {
      expect(fake.savedFiles["C:/Docs/brand-new.md"]).toBe("# New Draft");
    });
    expect(screen.getByText("brand-new.md")).toBeInTheDocument();
    expect(screen.queryByLabelText("Unsaved changes")).not.toBeInTheDocument();

    // Subsequent Ctrl+S saves directly without prompting for a new path
    fake.setNextSavePath("C:/Docs/should-not-be-used.md");
    await user.type(editor, "\nSecond line");
    await user.keyboard("{Control>}s{/Control}");

    await waitFor(() => {
      expect(fake.savedFiles["C:/Docs/brand-new.md"]).toBe("# New Draft\nSecond line");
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
    expect(editor).toHaveValue("Original text");

    await user.type(editor, " updated");
    await user.click(screen.getByRole("button", { name: "File" }));
    await user.click(screen.getByRole("menuitem", { name: /Save As/i }));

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
    expect(editor).toHaveValue("# Dropped Content");
    expect(screen.getByText("dropped.md")).toBeInTheDocument();

    // Closing returns to Start view where Recent Documents now includes dropped.md
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "File" }));
    await user.click(screen.getByRole("menuitem", { name: /Close Document/i }));

    expect(await screen.findByRole("button", { name: /dropped\.md/i })).toBeInTheDocument();
  });
});
