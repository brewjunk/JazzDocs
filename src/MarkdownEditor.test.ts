import { EditorView } from "@codemirror/view";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/svelte";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import App from "./App.svelte";
import { replaceRawPaneText } from "./test/editorHelpers";
import { createFakeIpc } from "./test/fakeIpc";

const FULL_GFM_DOC = [
  "# JazzDocs Title",
  "",
  "Some **bold**, *italic*, ~~struck~~, and [link](https://jazzdocs.dev).",
  "",
  "- Bullet item",
  "",
  "- [ ] Pending task",
  "- [x] Done task",
  "",
  "| Col A | Col B |",
  "| --- | --- |",
  "| One | Two |",
  "",
  "> Quoted thought",
  "",
  "```ts",
  "const answer = 42;",
  "```",
  "",
  "![Diagram](./images/diagram.png)",
].join("\n");

describe("Live Inline GFM Markdown Editor", () => {
  it("renders headings, formatting, lists, task checklists, tables, blockquotes, links, syntax-highlighted code blocks, and resolved local images", async () => {
    const fake = createFakeIpc({
      files: { "C:/Docs/guide.md": FULL_GFM_DOC },
      nextOpenPath: "C:/Docs/guide.md",
    });
    render(App, { props: { ipc: fake.ipc } });
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Open Document" }));

    const inlineEditor = await screen.findByRole("textbox", {
      name: /Markdown Document editor/i,
    });
    await waitFor(() => {
      expect(inlineEditor.querySelector("h1")?.textContent).toBe("JazzDocs Title");
    });

    expect(inlineEditor.querySelector("strong")?.textContent).toBe("bold");
    expect(inlineEditor.querySelector("em")?.textContent).toBe("italic");
    expect(inlineEditor.querySelector("s")?.textContent).toBe("struck");
    expect(inlineEditor.querySelector("a")?.getAttribute("href")).toBe(
      "https://jazzdocs.dev",
    );
    expect(inlineEditor.querySelector("ul li")?.textContent).toContain("Bullet item");

    const checkboxes = inlineEditor.querySelectorAll<HTMLInputElement>(
      'ul[data-type="taskList"] input[type="checkbox"]',
    );
    expect(checkboxes).toHaveLength(2);
    expect(checkboxes[0].checked).toBe(false);
    expect(checkboxes[1].checked).toBe(true);

    expect(inlineEditor.querySelectorAll("table th")).toHaveLength(2);
    expect(inlineEditor.querySelectorAll("table td")).toHaveLength(2);
    expect(inlineEditor.querySelector("blockquote")?.textContent).toContain(
      "Quoted thought",
    );

    const codeBlock = inlineEditor.querySelector("pre code");
    expect(codeBlock).not.toBeNull();
    expect(codeBlock?.textContent).toContain("const answer = 42;");
    // lowlight adds hljs-* spans for syntax highlighting
    expect(codeBlock?.querySelector('[class^="hljs-"]')).not.toBeNull();

    const img = screen.getByAltText("Diagram") as HTMLImageElement;
    expect(img).toBeInTheDocument();
    expect(img.getAttribute("src")).toBe(
      `http://localimage.localhost/${encodeURIComponent("C:/Docs/images/diagram.png")}`,
    );

    // Toggling a task checklist item updates the serialized Markdown cleanly on save
    await user.click(checkboxes[0]);
    await user.keyboard("{Control>}s{/Control}");

    await waitFor(() => {
      expect(fake.savedFiles["C:/Docs/guide.md"]).toContain("- [x] Pending task");
      expect(fake.savedFiles["C:/Docs/guide.md"]).toContain(
        "![Diagram](./images/diagram.png)",
      );
    });
  });

  it("toggles a synchronized side-by-side Split View and syncs edits in both directions", async () => {
    const fake = createFakeIpc({
      files: { "C:/Docs/split.md": "# Heading\n\n- [ ] Task A" },
      nextOpenPath: "C:/Docs/split.md",
    });
    render(App, { props: { ipc: fake.ipc } });
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Open Document" }));
    const inlineEditor = await screen.findByRole("textbox", {
      name: /Markdown Document editor/i,
    });
    expect(
      screen.queryByRole("textbox", { name: /Split View/i }),
    ).not.toBeInTheDocument();

    // Open split pane via View menu
    await user.click(screen.getByRole("button", { name: "View" }));
    await user.click(screen.getByRole("menuitemcheckbox", { name: /Split View/i }));

    const rawPane = await screen.findByRole("textbox", {
      name: /Split View/i,
    });
    expect(rawPane.textContent).toContain("# Heading");
    expect(rawPane.textContent).toContain("- [ ] Task A");

    // Place cursor after "- [ ] " in the raw pane, then perform an inline edit and verify cursor stays mapped
    const view = EditorView.findFromDOM(rawPane)!;
    const taskALocation = view.state.doc.toString().indexOf("Task A");
    view.dispatch({ selection: { anchor: taskALocation } });

    // Inline edit (check task) syncs to raw pane while keeping cursor anchored on "Task A"
    const checkbox = inlineEditor.querySelector<HTMLInputElement>(
      'input[type="checkbox"]',
    )!;
    await user.click(checkbox);

    await waitFor(() => {
      expect(rawPane.textContent).toContain("- [x] Task A");
    });
    expect(view.state.doc.sliceString(view.state.selection.main.head)).toBe("Task A");

    // Raw pane edit syncs back to inline rendered DOM
    replaceRawPaneText(rawPane, "## Updated Heading\n\n**Bold** text");

    await waitFor(() => {
      expect(inlineEditor.querySelector("h2")?.textContent).toBe("Updated Heading");
      expect(inlineEditor.querySelector("strong")?.textContent).toBe("Bold");
    });

    // Closing split pane hides raw pane while keeping content
    await user.click(screen.getByRole("button", { name: "View" }));
    await user.click(screen.getByRole("menuitemcheckbox", { name: /Split View/i }));
    expect(
      screen.queryByRole("textbox", { name: /Split View/i }),
    ).not.toBeInTheDocument();
    expect(inlineEditor.querySelector("h2")?.textContent).toBe("Updated Heading");
  });

  it("toggles Split View from the titlebar and the right-click menu", async () => {
    const fake = createFakeIpc({
      files: { "C:/Docs/split.md": "# Heading" },
      nextOpenPath: "C:/Docs/split.md",
    });
    render(App, { props: { ipc: fake.ipc } });
    const user = userEvent.setup();
    expect(fake.contextMenuItem).toBeNull();
    expect(screen.queryByRole("switch", { name: "Split View" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Open Document" }));
    const splitView = await screen.findByRole("switch", { name: "Split View" });
    expect(fake.contextMenuItem).toEqual({ label: "Split View", checked: false });

    await user.click(splitView);
    expect(await screen.findByRole("textbox", { name: /Split View/i })).toBeInTheDocument();
    expect(fake.contextMenuItem).toEqual({ label: "Split View", checked: true });

    fake.pickContextMenuItem();
    await waitFor(() => expect(splitView).not.toBeChecked());
    expect(screen.queryByRole("textbox", { name: /Split View/i })).not.toBeInTheDocument();
  });

  it("supports multi-step Ctrl+Z / Ctrl+Y Undo and Redo across inline and split-pane edits", async () => {
    const fake = createFakeIpc({
      files: { "C:/Docs/history.md": "- [ ] First\n- [ ] Second" },
      nextOpenPath: "C:/Docs/history.md",
    });
    render(App, { props: { ipc: fake.ipc } });
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Open Document" }));
    const inlineEditor = await screen.findByRole("textbox", {
      name: /Markdown Document editor/i,
    });

    // Step 1: Inline edit (check first task)
    const checkboxes = inlineEditor.querySelectorAll<HTMLInputElement>(
      'input[type="checkbox"]',
    );
    await user.click(checkboxes[0]);
    await waitFor(() => {
      expect(
        inlineEditor.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')[0]
          .checked,
      ).toBe(true);
    });

    // Open split pane and make Step 2: Raw edit (check second task via raw pane)
    await user.click(screen.getByRole("button", { name: "View" }));
    await user.click(screen.getByRole("menuitemcheckbox", { name: /Split View/i }));
    const rawPane = await screen.findByRole("textbox", {
      name: /Split View/i,
    });
    replaceRawPaneText(rawPane, "- [x] First\n- [x] Second");

    await waitFor(() => {
      expect(
        inlineEditor.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')[1]
          .checked,
      ).toBe(true);
    });

    // Undo Step 2 (raw edit) via Ctrl+Z
    await user.keyboard("{Control>}z{/Control}");
    await waitFor(() => {
      const cbs = inlineEditor.querySelectorAll<HTMLInputElement>(
        'input[type="checkbox"]',
      );
      expect(cbs[0].checked).toBe(true);
      expect(cbs[1].checked).toBe(false);
      expect(rawPane.textContent).toContain("- [x] First");
      expect(rawPane.textContent).toContain("- [ ] Second");
    });

    // Undo Step 1 (inline edit) via Ctrl+Z
    await user.keyboard("{Control>}z{/Control}");
    await waitFor(() => {
      const cbs = inlineEditor.querySelectorAll<HTMLInputElement>(
        'input[type="checkbox"]',
      );
      expect(cbs[0].checked).toBe(false);
      expect(cbs[1].checked).toBe(false);
    });

    // Redo Step 1 via Ctrl+Y
    await user.keyboard("{Control>}y{/Control}");
    await waitFor(() => {
      const cbs = inlineEditor.querySelectorAll<HTMLInputElement>(
        'input[type="checkbox"]',
      );
      expect(cbs[0].checked).toBe(true);
      expect(cbs[1].checked).toBe(false);
    });

    // Redo Step 2 via Ctrl+Y
    await user.keyboard("{Control>}y{/Control}");
    await waitFor(() => {
      const cbs = inlineEditor.querySelectorAll<HTMLInputElement>(
        'input[type="checkbox"]',
      );
      expect(cbs[0].checked).toBe(true);
      expect(cbs[1].checked).toBe(true);
    });
  });

  it("supports floating Ctrl+F Find and Ctrl+H Find & Replace across the active Markdown Document", async () => {
    const fake = createFakeIpc({
      files: {
        "C:/Docs/search.md": "Jazz is great. JazzDocs loves jazz.",
      },
      nextOpenPath: "C:/Docs/search.md",
    });
    render(App, { props: { ipc: fake.ipc } });
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Open Document" }));
    const inlineEditor = await screen.findByRole("textbox", {
      name: /Markdown Document editor/i,
    });

    // Ctrl+F opens Find bar
    await user.keyboard("{Control>}f{/Control}");
    const findInput = await screen.findByRole("textbox", { name: /Find/i });
    await user.type(findInput, "jazz");

    await waitFor(() => {
      expect(screen.getByText("1 of 3")).toBeInTheDocument();
      expect(
        inlineEditor.querySelectorAll(".jazz-search-match, .jazz-search-match-active")
          .length,
      ).toBeGreaterThanOrEqual(3);
    });

    // Next match advances counter
    await user.click(screen.getByRole("button", { name: /Next match/i }));
    expect(screen.getByText("2 of 3")).toBeInTheDocument();

    // Ctrl+H opens Replace mode
    await user.keyboard("{Control>}h{/Control}");
    const replaceInput = await screen.findByRole("textbox", { name: /Replace/i });
    await user.type(replaceInput, "Swing");

    // Replace All updates the active Markdown Document and syncs to inline editor
    await user.click(screen.getByRole("button", { name: "Replace All" }));
    await waitFor(() => {
      expect(inlineEditor.textContent).toContain(
        "Swing is great. SwingDocs loves Swing.",
      );
    });

    // Escape closes the floating Find & Replace bar
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("textbox", { name: /Find/i })).not.toBeInTheDocument();

    // Ctrl+Z undoes the Replace All
    await user.keyboard("{Control>}z{/Control}");
    await waitFor(() => {
      expect(inlineEditor.textContent).toContain(
        "Jazz is great. JazzDocs loves jazz.",
      );
    });
  });

  it("goes to the end on a click in a margin below the text, but not beside it or after a drag", async () => {
    const fake = createFakeIpc({
      files: { "C:/Docs/margins.md": "First line\n\nLast line" },
      nextOpenPath: "C:/Docs/margins.md",
    });
    render(App, { props: { ipc: fake.ipc } });
    await userEvent.setup().click(screen.getByRole("button", { name: "Open Document" }));
    const text = await screen.findByRole("textbox", { name: /Markdown Document editor/i });
    await waitFor(() => expect(text).toHaveTextContent("Last line"));
    text.lastElementChild!.getBoundingClientRect = () => new DOMRect(0, 370, 500, 30);
    const canvas = screen.getByTestId("markdown-editor-canvas");
    const press = async (fromY: number, toY: number) => {
      await fireEvent.mouseDown(canvas, { clientY: fromY });
      await fireEvent.click(canvas, { clientY: toY });
      await new Promise((resolve) => requestAnimationFrame(resolve));
    };

    await press(200, 200);
    await press(100, 200);
    await press(100, 450);
    expect(text).not.toHaveFocus();

    await press(450, 450);
    await waitFor(() => expect(text).toHaveFocus());
  });

  it("supports smooth Ctrl+Wheel zoom (50%-250%), Ctrl+0 reset, and an auto-fading zoom pill with no permanent status bar", async () => {
    const fake = createFakeIpc({
      files: { "C:/Docs/zoom.md": "# Zoom Test" },
      nextOpenPath: "C:/Docs/zoom.md",
    });
    render(App, { props: { ipc: fake.ipc } });
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Open Document" }));
    const editorRegion = await screen.findByTestId("markdown-editor-viewport");
    const editorCanvas = screen.getByTestId("markdown-editor-canvas");
    expect(editorCanvas.style.maxWidth).toBe("calc(54rem * var(--md-zoom, 1))");

    // No zoom pill popup and no permanent status bar
    expect(screen.queryByTestId("zoom-pill")).not.toBeInTheDocument();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();

    // Ctrl + Wheel up zooms in smoothly
    await fireEvent.wheel(editorRegion, { ctrlKey: true, deltaY: -200 });
    expect(editorRegion.style.getPropertyValue("--md-zoom")).toBe("1.2");
    expect(screen.queryByTestId("zoom-pill")).not.toBeInTheDocument();

    // Clamps at 250% maximum
    await fireEvent.wheel(editorRegion, { ctrlKey: true, deltaY: -2000 });
    expect(editorRegion.style.getPropertyValue("--md-zoom")).toBe("2.5");

    // Clamps at 50% minimum
    await fireEvent.wheel(editorRegion, { ctrlKey: true, deltaY: 3000 });
    expect(editorRegion.style.getPropertyValue("--md-zoom")).toBe("0.5");

    // Ctrl+0 resets to 100%
    await user.keyboard("{Control>}0{/Control}");
    expect(editorRegion.style.getPropertyValue("--md-zoom")).toBe("1");
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("styles both the inline canvas and Split View cleanly in Light Mode and Dark Mode", async () => {
    const fake = createFakeIpc({
      initialTheme: "light",
      files: { "C:/Docs/theme.md": "# Theme Check" },
      nextOpenPath: "C:/Docs/theme.md",
    });
    render(App, { props: { ipc: fake.ipc } });
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Open Document" }));
    await user.click(screen.getByRole("button", { name: "View" }));
    await user.click(screen.getByRole("menuitemcheckbox", { name: /Split View/i }));

    const rawContainer = await screen.findByTestId("raw-markdown-pane");
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    expect(rawContainer.querySelector(".cm-editor")).not.toBeNull();

    await user.click(screen.getByRole("button", { name: /Switch to Dark Mode/i }));
    await waitFor(() => {
      expect(document.documentElement.classList.contains("dark")).toBe(true);
    });
    expect(rawContainer.querySelector(".cm-editor")).not.toBeNull();
  });

  it("opens an untrusted Markdown Document containing script, img onerror, and javascript links without executing scripts", async () => {
    const xssFlag = "__jazzdocsXssTriggered";
    (window as unknown as Record<string, unknown>)[xssFlag] = false;

    const maliciousMd = [
      "# Untrusted Notes",
      "",
      `<script>window.${xssFlag} = true;</script>`,
      `<img src="x" onerror="window.${xssFlag} = true">`,
      "[Run JS](javascript:alert(1))",
      "[Read File](file:///C:/Windows/win.ini)",
      "[Data Link](data:text/html,<script>alert(1)</script>)",
      "[Safe Docs](https://jazzdocs.dev)",
      "[Contact](mailto:team@jazzdocs.dev)",
    ].join("\n\n");

    const fake = createFakeIpc({
      files: { "C:/Docs/untrusted.md": maliciousMd },
      nextOpenPath: "C:/Docs/untrusted.md",
    });
    render(App, { props: { ipc: fake.ipc } });
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Open Document" }));

    const inlineEditor = await screen.findByRole("textbox", {
      name: /Markdown Document editor/i,
    });
    await waitFor(() => {
      expect(inlineEditor.querySelector("h1")?.textContent).toBe("Untrusted Notes");
    });

    expect((window as unknown as Record<string, unknown>)[xssFlag]).toBe(false);
    expect(inlineEditor.querySelector("script")).toBeNull();
    expect(inlineEditor.querySelector("[onerror]")).toBeNull();

    const hrefs = Array.from(inlineEditor.querySelectorAll("a"))
      .map((a) => a.getAttribute("href"))
      .filter((h): h is string => h !== null);
    expect(hrefs).toEqual(["https://jazzdocs.dev", "mailto:team@jazzdocs.dev"]);

    delete (window as unknown as Record<string, unknown>)[xssFlag];
  });
});

describe("Windows line endings", () => {
  it("adds no blank lines to Split View and keeps them when saving", async () => {
    const fake = createFakeIpc({
      files: { "C:/Docs/crlf.md": "# Title\r\n\r\nOne\r\nTwo\r\n" },
      nextOpenPath: "C:/Docs/crlf.md",
    });
    render(App, { props: { ipc: fake.ipc } });
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Open Document" }));
    await screen.findByRole("textbox", { name: /Markdown Document editor/i });
    await user.click(screen.getByRole("button", { name: "View" }));
    await user.click(screen.getByRole("menuitemcheckbox", { name: /Split View/i }));
    const rawPane = await screen.findByRole("textbox", { name: /Split View/i });

    const view = EditorView.findFromDOM(rawPane)!;
    expect(view.state.doc.toString()).toBe("# Title\n\nOne\nTwo\n");
    expect(screen.queryByLabelText("Unsaved changes")).not.toBeInTheDocument();

    view.dispatch({ changes: { from: view.state.doc.length, insert: "Three\n" } });
    await user.keyboard("{Control>}s{/Control}");
    await waitFor(() => {
      expect(fake.savedFiles["C:/Docs/crlf.md"]).toBe(
        "# Title\r\n\r\nOne\r\nTwo\r\nThree\r\n",
      );
    });
    expect(view.state.doc.toString()).toBe("# Title\n\nOne\nTwo\nThree\n");

    // Cutting everything and pasting it back changes nothing.
    const text = view.state.doc.toString();
    view.dispatch({ changes: { from: 0, to: text.length } });
    await waitFor(() => expect(screen.getByLabelText("Unsaved changes")).toBeInTheDocument());
    view.dispatch({ changes: { from: 0, insert: text } });
    await waitFor(() =>
      expect(screen.queryByLabelText("Unsaved changes")).not.toBeInTheDocument(),
    );
  });
});

describe("Several open Documents", () => {
  const A = "C:/Docs/a.md";
  const B = "C:/Docs/b.md";
  const PDF = "C:/Docs/spec.pdf";

  async function openAll(paths: string[]) {
    const fake = createFakeIpc({
      files: { [A]: "- [ ] Task A", [B]: "- [ ] Task B" },
      pdfs: { [PDF]: { pages: [{ text: "Page 1" }] } },
      initialLaunchPaths: paths,
    });
    render(App, { props: { ipc: fake.ipc } });
    const user = userEvent.setup();
    const tab = (path: string) => screen.findByRole("tab", { name: new RegExp(path.slice(8)) });
    for (const path of paths) await tab(path);
    return { fake, user, show: async (path: string) => user.click(await tab(path)) };
  }

  /** Fails if more than one editor is shown. Hidden ones do not count. */
  const editor = () => screen.getByRole("textbox", { name: /Markdown Document editor/i });
  const task = () => editor().querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  const mountedEditors = () => screen.queryAllByTestId("markdown-editor-viewport");

  it("still undoes an edit after the user has looked at a PDF Document", async () => {
    const { user, show } = await openAll([PDF, A]);
    await show(A);
    await user.click(task());
    expect(task()).toBeChecked();

    await show(PDF);
    await screen.findByTestId("pdf-page");
    expect(screen.queryByRole("textbox", { name: /Markdown Document editor/i })).toBeNull();
    expect(mountedEditors()[0]).not.toBeVisible();
    expect(mountedEditors()[0].parentElement!.inert).toBe(true);

    await show(A);
    expect(screen.queryByTestId("pdf-page")).not.toBeInTheDocument();
    expect(mountedEditors()[0].parentElement!.inert).toBe(false);
    expect(task()).toBeChecked();
    await user.keyboard("{Control>}z{/Control}");
    await waitFor(() => expect(task()).not.toBeChecked());
    await user.keyboard("{Control>}y{/Control}");
    await waitFor(() => expect(task()).toBeChecked());
  });

  it("undoes only in the Document that is shown", async () => {
    const { user, show } = await openAll([A, B]);
    await show(A);
    await user.click(task());
    await show(B);
    await user.click(task());

    await user.keyboard("{Control>}z{/Control}");
    await waitFor(() => expect(task()).not.toBeChecked());
    // B has nothing left to undo, and A must not be touched instead.
    await user.keyboard("{Control>}z{/Control}");
    await show(A);
    expect(task()).toBeChecked();

    await user.click(screen.getByRole("button", { name: "Edit" }));
    await user.click(screen.getByRole("menuitem", { name: /Undo/i }));
    await waitFor(() => expect(task()).not.toBeChecked());
    await show(B);
    expect(task()).not.toBeChecked();
  });

  it("keeps the undo steps of Split View for each Document", async () => {
    const { user, show } = await openAll([A, PDF, B]);
    await show(A);
    await user.click(screen.getByRole("switch", { name: "Split View" }));
    const rawPane = () => screen.getByRole("textbox", { name: /Split View/i });
    replaceRawPaneText(rawPane(), "- [ ] Raw A");
    await show(B);
    replaceRawPaneText(rawPane(), "- [ ] Raw B");
    await show(PDF);
    await show(A);

    rawPane().focus();
    await user.keyboard("{Control>}z{/Control}");
    await waitFor(() => expect(rawPane()).toHaveTextContent("Task A"));
    expect(editor()).toHaveTextContent("Task A");
    await show(B);
    expect(rawPane()).toHaveTextContent("Raw B");
    expect(editor()).toHaveTextContent("Raw B");
  });

  it("takes in a change on disk while another Document is shown", async () => {
    const { fake, user, show } = await openAll([A, B]);
    await show(B);
    fake.triggerExternalChange(A, "- [x] Changed on disk");
    expect(editor()).toHaveTextContent("Task B");

    await show(A);
    expect(editor()).toHaveTextContent("Changed on disk");
    // The version before it is not an edit of the user.
    await user.keyboard("{Control>}z{/Control}");
    expect(editor()).toHaveTextContent("Changed on disk");
  });

  it("removes only the editor of a Document that closes", async () => {
    const { user, show } = await openAll([A, B]);
    await show(A);
    await user.click(task());
    await show(B);
    expect(mountedEditors()).toHaveLength(2);

    await user.click(screen.getByRole("button", { name: "Close b.md" }));
    await waitFor(() => expect(mountedEditors()).toHaveLength(1));
    expect(editor()).toHaveTextContent("Task A");
    // The menus and keys work on the editor that is left.
    await user.keyboard("{Control>}z{/Control}");
    await waitFor(() => expect(task()).not.toBeChecked());

    await user.click(screen.getByRole("button", { name: "Close a.md" }));
    await waitFor(() => expect(mountedEditors()).toHaveLength(0));
    expect(await screen.findByRole("button", { name: "New Markdown" })).toBeInTheDocument();
  });

  it("shows the Find bar only for the Document that is shown", async () => {
    const { user, show } = await openAll([A, B]);
    await show(A);
    await user.keyboard("{Control>}f{/Control}");
    await user.type(await screen.findByRole("textbox", { name: /Find/i }), "task");
    expect(editor().querySelector(".jazz-search-match-active")).not.toBeNull();

    await show(B);
    expect(document.querySelectorAll('input[aria-label*="Find"]')).toHaveLength(1);
    const [hidden] = mountedEditors();
    expect(within(hidden).queryByText("Task A")).not.toBeNull();
    expect(hidden.querySelector(".jazz-search-match-active")).toBeNull();
    await user.keyboard("{Escape}");
    await show(A);
    expect(document.querySelector('input[aria-label*="Find"]')).toBeNull();
  });

  it("shows the zoom of the Document that is shown", async () => {
    const { user, show } = await openAll([A, B]);
    await show(A);
    const slider = () => screen.getByRole("slider");
    await user.keyboard("{Control>}={/Control}");
    await waitFor(() => expect(slider()).toHaveValue("110"));

    await show(B);
    expect(slider()).toHaveValue("100");
    await user.keyboard("{Control>}-{/Control}");
    await waitFor(() => expect(slider()).toHaveValue("90"));
    await show(A);
    expect(slider()).toHaveValue("110");
  });
});
