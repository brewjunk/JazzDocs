import { fireEvent, render, screen, waitFor, within } from "@testing-library/svelte";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import App from "./App.svelte";
import { createFakeIpc } from "./test/fakeIpc";

function makePages(count: number, textPrefix = "Page") {
  return Array.from({ length: count }, (_, i) => ({
    widthPt: 612,
    heightPt: 792,
    text: `${textPrefix} ${i + 1} content`,
  }));
}

describe("PDF Document Viewer — Lazy HiDPI Rendering & Dark Mode", () => {
  it("opens a 520-page PDF Document, renders only visible pages lazily at HiDPI resolution, and preserves page colors in Dark Mode", async () => {
    const originalDpr = window.devicePixelRatio;
    Object.defineProperty(window, "devicePixelRatio", {
      configurable: true,
      value: 2,
    });

    try {
      const fake = createFakeIpc({
        pdfs: {
          "C:/Docs/manual.pdf": { pages: makePages(520) },
        },
        nextOpenPath: "C:/Docs/manual.pdf",
      });

      render(App, { props: { ipc: fake.ipc } });
      const user = userEvent.setup();

      await user.click(screen.getByRole("button", { name: "Open Document" }));

      const viewport = await screen.findByTestId("pdf-viewer-viewport");
      expect(screen.getByText("manual.pdf")).toBeInTheDocument();

      // Wait for initial visible pages to render lazily (far fewer than 520!)
      await waitFor(() => {
        expect(fake.renderedPdfPages.length).toBeGreaterThan(0);
      });
      expect(fake.renderedPdfPages.length).toBeLessThan(15);
      expect(fake.renderedPdfPages[0].pageIndex).toBe(0);
      // At 100% zoom, 612pt * (96/72) = 816 CSS px; at 2x DPR, requests ~1632px HiDPI bitmap
      expect(fake.renderedPdfPages[0].pixelWidth).toBeGreaterThanOrEqual(1500);

      // Rendered page image is displayed inside a crisp white paper surface
      const pageImg = await screen.findByRole("img", { name: /Page 1 of 520/i });
      expect(pageImg).toBeInTheDocument();

      // Scrolling far down lazily renders pages around that scroll position without mounting all 520
      const scrollContainer = screen.getByTestId("pdf-scroll-container");
      Object.defineProperty(scrollContainer, "clientHeight", {
        configurable: true,
        value: 800,
      });
      // Jump down ~250 pages (~250 * 1080px = 270,000px)
      scrollContainer.scrollTop = 270_000;
      await fireEvent.scroll(scrollContainer);

      await waitFor(() => {
        expect(fake.renderedPdfPages.some((r) => r.pageIndex >= 200)).toBe(true);
      });
      const mountedPages = viewport.querySelectorAll('[data-testid="pdf-page"]');
      expect(mountedPages.length).toBeLessThan(20);

      // Toggle Dark Mode: chrome and backdrop switch to Dark Mode, PDF page surface stays unaltered
      await user.click(screen.getByRole("button", { name: /Switch to Dark Mode/i }));
      await waitFor(() => {
        expect(document.documentElement.classList.contains("dark")).toBe(true);
      });
      const renderedPageEl = viewport.querySelector('[data-testid="pdf-page"]') as HTMLElement;
      expect(renderedPageEl).not.toBeNull();
      expect(renderedPageEl.className).toContain("bg-white");
      expect(renderedPageEl.style.filter).toBe("");
      const anyPageImg = renderedPageEl.querySelector("img") as HTMLImageElement | null;
      if (anyPageImg) {
        expect(anyPageImg.style.filter).toBe("");
      }

      // Closing the PDF Document frees the backend PDFium handle
      await user.click(screen.getByRole("button", { name: "File" }));
      await user.click(screen.getByRole("menuitem", { name: /Close Document/i }));
      await waitFor(() => {
        expect(fake.closedPdfDocIds).toHaveLength(1);
      });
    } finally {
      Object.defineProperty(window, "devicePixelRatio", {
        configurable: true,
        value: originalDpr,
      });
    }
  });
});

describe("PDF Document Viewer — Password Unlock", () => {
  it("prompts for password on encrypted PDF, shows retry feedback on wrong password, and unlocks on valid entry", async () => {
    const fake = createFakeIpc({
      pdfs: {
        "C:/Docs/secret.pdf": {
          password: "swing-2026",
          pages: makePages(3, "Secret page"),
        },
      },
      nextOpenPath: "C:/Docs/secret.pdf",
    });

    render(App, { props: { ipc: fake.ipc } });
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Open Document" }));

    const prompt = await screen.findByTestId("pdf-password-prompt");
    expect(prompt).toBeInTheDocument();
    expect(fake.renderedPdfPages).toHaveLength(0);

    // Wrong password displays clear retry feedback
    const passwordInput = screen.getByLabelText("PDF password");
    await user.type(passwordInput, "wrong-pass");
    await user.click(screen.getByRole("button", { name: "Unlock" }));

    expect(
      await screen.findByText(/Incorrect password\. Please try again\./i),
    ).toBeInTheDocument();
    expect(fake.renderedPdfPages).toHaveLength(0);

    // Valid password unlocks and renders page 1
    await user.clear(passwordInput);
    await user.type(passwordInput, "swing-2026");
    await user.click(screen.getByRole("button", { name: "Unlock" }));

    await waitFor(() => {
      expect(screen.queryByTestId("pdf-password-prompt")).not.toBeInTheDocument();
    });
    expect(await screen.findByRole("img", { name: /Page 1 of 3/i })).toBeInTheDocument();
  });
});

describe("PDF Document Viewer — Smooth Cursor-Centered Zoom", () => {
  it("zooms smoothly around cursor from 25% to 400%, resets with Ctrl+0, and auto-fades the zoom pill", async () => {
    const fake = createFakeIpc({
      pdfs: {
        "C:/Docs/slides.pdf": { pages: makePages(4) },
      },
      nextOpenPath: "C:/Docs/slides.pdf",
    });

    render(App, { props: { ipc: fake.ipc } });
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Open Document" }));
    const viewport = await screen.findByTestId("pdf-viewer-viewport");
    const scrollContainer = await screen.findByTestId("pdf-scroll-container");

    // No zoom pill or permanent status bar initially
    expect(screen.queryByTestId("zoom-pill")).not.toBeInTheDocument();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();

    // Give scroll container concrete geometry and starting scroll offset to verify exact
    // page-anchored cursor-centered zoom (centered 816px page in 1000px viewport => pageLeft = 92px)
    Object.defineProperty(scrollContainer, "clientWidth", {
      configurable: true,
      value: 1000,
    });
    scrollContainer.getBoundingClientRect = () =>
      new DOMRect(100, 50, 1000, 600);
    scrollContainer.scrollLeft = 0;
    scrollContainer.scrollTop = 200;

    // Ctrl + Wheel up at cursor over page center (clientX=600 => cursorX=500, clientY=250 => cursorY=200)
    // At 100%: pageLeft=(1000-816)/2=92, relX=(500-92)/816=0.5, pageTop=24, pageH=1056, relY=(400-24)/1056
    // At 130%: pageW=1061, stageW=1109, pageLeft=24 => newDocX=24+0.5*1061=554.5 => scrollLeft=55
    await fireEvent.wheel(viewport, {
      ctrlKey: true,
      deltaY: -250, // +30% => 130%
      clientX: 600,
      clientY: 250,
    });
    expect(viewport.dataset.zoom).toBe("130");
    expect(screen.queryByTestId("zoom-pill")).not.toBeInTheDocument();
    expect(scrollContainer.scrollLeft).toBe(55);
    expect(scrollContainer.scrollTop).toBe(313);

    // Clamps at 400% maximum
    await fireEvent.wheel(viewport, { ctrlKey: true, deltaY: -4000 });
    expect(viewport.dataset.zoom).toBe("400");

    // Clamps at 25% minimum
    await fireEvent.wheel(viewport, { ctrlKey: true, deltaY: 5000 });
    expect(viewport.dataset.zoom).toBe("25");

    // Ctrl + 0 goes back to the opening zoom, which stops at 100% although the page could be wider
    await user.keyboard("{Control>}0{/Control}");
    expect(viewport.dataset.zoom).toBe("100");

    // In a window that is narrower than the page, it fits the width ((456 - 48) / 816 = 50%)
    Object.defineProperty(scrollContainer, "clientWidth", { configurable: true, value: 456 });
    await user.keyboard("{Control>}0{/Control}");
    expect(viewport.dataset.zoom).toBe("50");
    expect(screen.queryByTestId("zoom-pill")).not.toBeInTheDocument();
  });
});

describe("PDF Document Viewer — Cross-Page Ctrl+F Search & Ctrl+P Print", () => {
  it("finds and highlights text matches across PDF pages with next/previous navigation and supports Ctrl+P printing", async () => {
    const fake = createFakeIpc({
      pdfs: {
        "C:/Docs/handbook.pdf": {
          pages: [
            { text: "JazzDocs introduction and jazz fundamentals." },
            { text: "Unrelated middle chapter." },
            { text: "Final JAZZ appendix on page three." },
          ],
        },
      },
      nextOpenPath: "C:/Docs/handbook.pdf",
    });

    render(App, { props: { ipc: fake.ipc } });
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Open Document" }));
    await screen.findByRole("img", { name: /Page 1 of 3/i });

    // Ctrl+F opens floating Find bar without Replace controls on PDFs
    await user.keyboard("{Control>}f{/Control}");
    const findInput = await screen.findByRole("textbox", { name: /Find/i });
    expect(screen.queryByRole("textbox", { name: /Replace/i })).not.toBeInTheDocument();

    await user.type(findInput, "jazz");
    await waitFor(() => {
      expect(screen.getByText("1 of 3")).toBeInTheDocument();
    });

    const highlights = screen.getAllByTestId("pdf-search-match");
    expect(highlights.length).toBeGreaterThanOrEqual(2);
    expect(highlights[0]).toHaveAttribute("data-active", "true");

    // Navigate to match 2 and match 3 (on page 3)
    await user.click(screen.getByRole("button", { name: /Next match/i }));
    expect(screen.getByText("2 of 3")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Next match/i }));
    expect(screen.getByText("3 of 3")).toBeInTheDocument();

    // Match 3 is on page 3 (index 2), so page 3 scrolls into view and highlights actively
    await waitFor(() => {
      const page3 = document.querySelector('[data-testid="pdf-page"][data-page-index="2"]');
      expect(page3).not.toBeNull();
      expect(
        page3?.querySelector('[data-testid="pdf-search-match"][data-active="true"]'),
      ).not.toBeNull();
    });

    // Previous match navigates back to 2 of 3
    await user.click(screen.getByRole("button", { name: /Previous match/i }));
    expect(screen.getByText("2 of 3")).toBeInTheDocument();

    // Case-sensitive toggle narrows to only lowercase "jazz" (1 match)
    await user.click(screen.getByRole("button", { name: /Match case/i }));
    await waitFor(() => {
      expect(screen.getByText("1 of 1")).toBeInTheDocument();
    });

    // Escape closes the floating Find bar and clears highlights
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("textbox", { name: /Find/i })).not.toBeInTheDocument();
    expect(screen.queryByTestId("pdf-search-match")).not.toBeInTheDocument();

    // Ctrl+P prints the active PDF Document via IPC
    await user.keyboard("{Control>}p{/Control}");
    await waitFor(() => {
      expect(fake.printedPdfDocuments).toHaveLength(1);
    });

    // File -> Print… also dispatches print
    await user.click(screen.getByRole("button", { name: "File" }));
    await user.click(screen.getByRole("menuitem", { name: /Print/i }));
    await waitFor(() => {
      expect(fake.printedPdfDocuments).toHaveLength(2);
    });
  });

  it("opens PDF and Markdown Documents side-by-side in inline tabs and switches cleanly", async () => {
    const fake = createFakeIpc({
      files: { "C:/Docs/notes.md": "# Notes" },
      pdfs: { "C:/Docs/spec.pdf": { pages: makePages(2) } },
    });

    render(App, { props: { ipc: fake.ipc } });
    const user = userEvent.setup();

    // Drop both a PDF and a Markdown Document
    await waitFor(() => {
      fake.triggerFileDrop(["C:/Docs/spec.pdf", "C:/Docs/notes.md"]);
    });

    await waitFor(() => {
      expect(screen.getAllByRole("tab")).toHaveLength(2);
    });
    const tabs = screen.getAllByRole("tab");
    expect(tabs[0]).toHaveTextContent("spec.pdf");
    expect(tabs[1]).toHaveTextContent("notes.md");

    // Switch to PDF tab
    await user.click(tabs[0]);
    expect(await screen.findByRole("img", { name: /Page 1 of 2/i })).toBeInTheDocument();
  });
});

describe("PDF Document Viewer — Bookmarks & Notes Drawer and Editable Outline", () => {
  it("keeps the Bookmarks & Notes drawer closed by default, toggles via View menu and Ctrl+B, and navigates on click", async () => {
    const fake = createFakeIpc({
      pdfs: {
        "C:/Docs/guide.pdf": {
          pages: makePages(5),
          bookmarks: [
            {
              id: "bm-1",
              title: "Chapter 1",
              pageIndex: 0,
              yPt: 720,
              children: [
                {
                  id: "bm-2",
                  title: "Section 1.1",
                  pageIndex: 1,
                  yPt: 400,
                  children: [],
                },
              ],
            },
            {
              id: "bm-3",
              title: "Chapter 2",
              pageIndex: 3,
              yPt: 720,
              children: [],
            },
          ],
        },
      },
      nextOpenPath: "C:/Docs/guide.pdf",
    });

    render(App, { props: { ipc: fake.ipc } });
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Open Document" }));
    await screen.findByRole("img", { name: /Page 1 of 5/i });

    // Closed by default for clean reading mode
    expect(screen.queryByTestId("pdf-bookmarks-drawer")).not.toBeInTheDocument();

    // Toggle open via View -> Bookmarks & Notes
    await user.click(screen.getByRole("button", { name: "View" }));
    await user.click(
      screen.getByRole("menuitemcheckbox", { name: /Bookmarks & Notes/i }),
    );
    const drawer = await screen.findByTestId("pdf-bookmarks-drawer");
    expect(drawer).toBeInTheDocument();

    // Renders full outline hierarchy
    expect(screen.getByRole("button", { name: /^Chapter 1\b/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Section 1\.1\b/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Chapter 2\b/i })).toBeInTheDocument();

    // Clicking Chapter 2 navigates to page 4 (index 3)
    const scrollContainer = screen.getByTestId("pdf-scroll-container");
    await user.click(screen.getByRole("button", { name: /^Chapter 2\b/i }));
    await waitFor(() => {
      expect(scrollContainer.scrollTop).toBeGreaterThan(2500);
      expect(fake.renderedPdfPages.some((r) => r.pageIndex === 3)).toBe(true);
    });

    // Clicking Section 1.1 navigates to page 2 (index 1) around y=400pt (mid-page)
    await user.click(screen.getByRole("button", { name: /^Section 1\.1\b/i }));
    await waitFor(() => {
      expect(scrollContainer.scrollTop).toBeGreaterThan(1300);
      expect(scrollContainer.scrollTop).toBeLessThan(2000);
    });

    // Collapsing Chapter 1 hides its child Section 1.1; expanding restores it
    await user.click(screen.getByRole("button", { name: /Collapse Chapter 1/i }));
    expect(screen.queryByRole("button", { name: /^Section 1\.1\b/i })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Expand Chapter 1/i }));
    expect(screen.getByRole("button", { name: /^Section 1\.1\b/i })).toBeInTheDocument();

    // Ctrl+B toggles drawer closed and back open
    await user.keyboard("{Control>}b{/Control}");
    expect(screen.queryByTestId("pdf-bookmarks-drawer")).not.toBeInTheDocument();
    await user.keyboard("{Control>}b{/Control}");
    expect(await screen.findByTestId("pdf-bookmarks-drawer")).toBeInTheDocument();
  });

  it("supports adding, renaming, reordering, and deleting Bookmarks and embeds them on Ctrl+S", async () => {
    const fake = createFakeIpc({
      pdfs: {
        "C:/Docs/book.pdf": {
          pages: makePages(4),
          bookmarks: [
            {
              id: "bm-1",
              title: "Introduction",
              pageIndex: 0,
              yPt: 720,
              children: [],
            },
            {
              id: "bm-2",
              title: "Conclusion",
              pageIndex: 3,
              yPt: 700,
              children: [],
            },
          ],
        },
      },
      nextOpenPath: "C:/Docs/book.pdf",
    });

    render(App, { props: { ipc: fake.ipc } });
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Open Document" }));
    await screen.findByRole("img", { name: /Page 1 of 4/i });

    // Open drawer with Ctrl+B
    await user.keyboard("{Control>}b{/Control}");
    await screen.findByTestId("pdf-bookmarks-drawer");

    // Scroll to page 3 (index 2: top = 24 + 2 * (1056 + 16) = 2168)
    const scrollContainer = screen.getByTestId("pdf-scroll-container");
    scrollContainer.scrollTop = 2200;
    await fireEvent.scroll(scrollContainer);

    // Add Bookmark for current page/position
    await user.click(screen.getByRole("button", { name: /Add Bookmark/i }));
    expect(await screen.findByRole("button", { name: /^Page 3\b/i })).toBeInTheDocument();

    // Dirty indicator appears on the PDF Document title
    expect(screen.getByLabelText("Unsaved changes")).toBeInTheDocument();

    // Rename the newly added Bookmark to "Key Diagram"
    await user.click(screen.getByRole("button", { name: "Rename Page 3" }));
    const renameInput = await screen.findByRole("textbox", { name: "Rename bookmark" });
    await user.clear(renameInput);
    await user.type(renameInput, "Key Diagram{Enter}");
    expect(await screen.findByRole("button", { name: /^Key Diagram\b/i })).toBeInTheDocument();

    // Reorder: move "Key Diagram" up above "Conclusion"
    await user.click(screen.getByRole("button", { name: "Move Key Diagram up" }));

    // Delete "Conclusion"
    await user.click(screen.getByRole("button", { name: "Delete Conclusion" }));
    expect(screen.queryByRole("button", { name: /^Conclusion\b/i })).not.toBeInTheDocument();

    // Save with Ctrl+S embeds updated Bookmarks and clears dirty indicator
    await user.keyboard("{Control>}s{/Control}");
    await waitFor(() => {
      expect(fake.embeddedPdfDocuments).toHaveLength(1);
    });
    expect(screen.queryByLabelText("Unsaved changes")).not.toBeInTheDocument();

    const saved = fake.embeddedPdfDocuments[0].data.bookmarks;
    expect(saved.map((b) => b.title)).toEqual(["Introduction", "Key Diagram"]);
    expect(saved[1].pageIndex).toBe(2);
    expect(saved[1].yPt).not.toBeNull();

    // No-op rename (blur without changing title) does not mark the document dirty
    await user.click(screen.getByRole("button", { name: "Rename Introduction" }));
    const noopInput = await screen.findByRole("textbox", { name: "Rename bookmark" });
    await user.keyboard("{Enter}");
    expect(noopInput).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Unsaved changes")).not.toBeInTheDocument();

    // Pressing Ctrl+S while an inline rename is active commits the rename and saves it
    await user.click(screen.getByRole("button", { name: "Rename Introduction" }));
    const activeRename = await screen.findByRole("textbox", { name: "Rename bookmark" });
    await user.clear(activeRename);
    await user.type(activeRename, "Overview");
    await user.keyboard("{Control>}s{/Control}");
    await waitFor(() => {
      expect(fake.embeddedPdfDocuments).toHaveLength(2);
    });
    expect(fake.embeddedPdfDocuments[1].data.bookmarks[0].title).toBe("Overview");
    expect(screen.queryByLabelText("Unsaved changes")).not.toBeInTheDocument();
  });
});

function selectTextSpan(spanEl: HTMLElement) {
  const range = document.createRange();
  range.selectNodeContents(spanEl);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

describe("PDF Document Viewer — Contextual Annotation Strip, Text Annotations & Dual-Mode Notes", () => {
  it("hides the contextual PDF annotation strip during pure reading and Markdown editing, and shows it only when annotating a PDF", async () => {
    const fake = createFakeIpc({
      files: { "C:/Docs/notes.md": "# Notes\nBody text" },
      pdfs: {
        "C:/Docs/article.pdf": {
          pages: [{ text: "Selectable paragraph for reading." }],
        },
      },
    });

    render(App, { props: { ipc: fake.ipc } });
    const user = userEvent.setup();

    await waitFor(() => {
      fake.triggerFileDrop(["C:/Docs/article.pdf", "C:/Docs/notes.md"]);
    });

    await waitFor(() => {
      expect(screen.getByRole("tablist")).toBeInTheDocument();
    });

    // Switch to PDF Document — pure reading mode keeps contextual annotation strip hidden
    await user.click(screen.getByRole("tab", { name: /article\.pdf/i }));
    await screen.findByRole("img", { name: /Page 1 of 1/i });
    expect(screen.queryByTestId("pdf-annotation-strip")).not.toBeInTheDocument();

    // Open contextual annotation strip via View -> Edit Mode
    await user.click(screen.getByRole("button", { name: "View" }));
    await user.click(
      screen.getByRole("menuitemcheckbox", { name: /Edit Mode/i }),
    );
    expect(await screen.findByTestId("pdf-annotation-strip")).toBeInTheDocument();

    // Switching to a Markdown Document hides the PDF annotation strip and disables Edit Mode
    await user.click(screen.getByRole("tab", { name: /notes\.md/i }));
    expect(screen.queryByTestId("pdf-annotation-strip")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "View" }));
    expect(
      screen.getByRole("menuitemcheckbox", { name: /Edit Mode/i }),
    ).toBeDisabled();
    await user.keyboard("{Escape}");

    // Returning to the PDF tab restores the strip, and turning Edit Mode off returns to pure reading
    await user.click(screen.getByRole("tab", { name: /article\.pdf/i }));
    expect(await screen.findByTestId("pdf-annotation-strip")).toBeInTheDocument();
    await user.click(screen.getByRole("switch", { name: "Edit Mode" }));
    expect(screen.queryByTestId("pdf-annotation-strip")).not.toBeInTheDocument();

    // The Edit Mode switch does the same, and is only there for a PDF Document
    const editMode = screen.getByRole("switch", { name: "Edit Mode" });
    expect(editMode).not.toBeChecked();
    await user.click(editMode);
    expect(await screen.findByTestId("pdf-annotation-strip")).toBeInTheDocument();
    expect(editMode).toBeChecked();
    await user.click(screen.getByRole("button", { name: "Highlight Brush" }));
    await user.click(editMode);
    expect(screen.queryByTestId("pdf-annotation-strip")).not.toBeInTheDocument();
    // The brush was put down, too
    await user.click(editMode);
    expect(screen.getByRole("button", { name: "Select" })).toHaveAttribute("aria-pressed", "true");

    // The right-click menu offers it as Edit Mode
    expect(fake.contextMenuItem).toEqual({ label: "Edit Mode", checked: true });
    fake.pickContextMenuItem();
    await waitFor(() => expect(editMode).not.toBeChecked());
    expect(fake.contextMenuItem).toEqual({ label: "Edit Mode", checked: false });

    await user.click(screen.getByRole("tab", { name: /notes\.md/i }));
    expect(screen.queryByRole("switch", { name: "Edit Mode" })).not.toBeInTheDocument();
  });

  it("shows the Edit Mode Guide with Edit Mode until the user turns it off", async () => {
    window.localStorage.removeItem("jazzdocs.hideEditModeGuide");
    const fake = createFakeIpc({
      pdfs: { "C:/Docs/article.pdf": { pages: [{ text: "Page 1" }] } },
      initialLaunchPaths: ["C:/Docs/article.pdf"],
    });
    render(App, { props: { ipc: fake.ipc } });
    const user = userEvent.setup();
    const guide = () => screen.queryByRole("dialog", { name: "Edit Mode Guide" });
    await screen.findByRole("img", { name: /Page 1 of 1/i });
    expect(guide()).not.toBeInTheDocument();

    // The guide is walked through to its end
    const editMode = screen.getByRole("switch", { name: "Edit Mode" });
    await user.click(editMode);
    for (const title of ["Mark up text", "Draw anywhere", "Add something new", "Change the words"]) {
      expect(within(guide()!).getByRole("heading", { name: title })).toBeInTheDocument();
      await user.click(within(guide()!).getByRole("button", { name: "Next" }));
    }
    expect(within(guide()!).getByRole("heading", { name: "Undo and save" })).toBeInTheDocument();
    await user.click(within(guide()!).getByRole("button", { name: "Done" }));
    expect(guide()).not.toBeInTheDocument();
    expect(editMode).toBeChecked();

    // It comes back with Edit Mode, and closing it leaves Edit Mode on
    await user.click(editMode);
    await user.click(editMode);
    await user.keyboard("{Escape}");
    expect(guide()).not.toBeInTheDocument();
    expect(editMode).toBeChecked();

    await user.click(editMode);
    await user.click(editMode);
    await user.click(within(guide()!).getByRole("checkbox", { name: "Don't show this again" }));
    await user.click(within(guide()!).getByRole("button", { name: "Close Edit Mode Guide" }));
    await user.click(editMode);
    await user.click(editMode);
    expect(editMode).toBeChecked();
    expect(guide()).not.toBeInTheDocument();

    // The Help menu still has it, and the choice can be taken back there
    await user.click(screen.getByRole("button", { name: "Help" }));
    await user.click(screen.getByRole("menuitem", { name: "Edit Mode Guide" }));
    const choice = within(guide()!).getByRole("checkbox", { name: "Don't show this again" });
    expect(choice).toBeChecked();
    await user.click(choice);
    expect(window.localStorage.getItem("jazzdocs.hideEditModeGuide")).toBeNull();
  });

  it("creates, recolors, and deletes Highlights, Underlines, Strikethroughs, attached Notes, and standalone Notes with Drawer navigation, Undo/Redo, and Ctrl+S save", { timeout: 15_000 }, async () => {
    const fake = createFakeIpc({
      pdfs: {
        "C:/Docs/paper.pdf": {
          pages: [
            {
              text: "First key claim.\nSecond supporting line.\nThird deprecated clause.",
            },
            {
              text: "Figure 2 architecture diagram.",
            },
          ],
        },
      },
      nextOpenPath: "C:/Docs/paper.pdf",
    });

    render(App, { props: { ipc: fake.ipc } });
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Open Document" }));
    await screen.findByRole("img", { name: /Page 1 of 2/i });

    // Wait for selectable text spans on page 1
    const spans = await screen.findAllByTestId("pdf-text-span");
    expect(spans.length).toBeGreaterThanOrEqual(3);

    // 1. Selecting text while reading does not bring up the tools; Edit Mode offers them for it
    selectTextSpan(spans[0]);
    await fireEvent.mouseUp(spans[0]);
    expect(screen.queryByTestId("pdf-annotation-strip")).not.toBeInTheDocument();
    await user.click(screen.getByRole("switch", { name: "Edit Mode" }));
    expect(await screen.findByTestId("pdf-annotation-strip")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Highlight" }));
    const highlightEl = await screen.findByRole("button", {
      name: /Highlight: First key claim\./i,
    });
    expect(highlightEl).toHaveAttribute("data-annotation-color", "#F4D06F");

    // 2. Recolor Highlight to muted Sage (#A8D5BA) and attach a Note
    await user.click(screen.getByRole("button", { name: "Recolor Sage" }));
    expect(highlightEl).toHaveAttribute("data-annotation-color", "#A8D5BA");

    const noteTextarea = screen.getByRole("textbox", { name: "Annotation note" });
    await user.type(noteTextarea, "Verify methodology citation");
    await user.click(screen.getByRole("button", { name: "Save Note" }));
    expect(screen.getByTestId("highlight-note-badge")).toBeInTheDocument();

    // 3. Create Underline on line 2 (and recolor it to Sky #A9C9E8) and Strikethrough on line 3
    selectTextSpan(spans[1]);
    await fireEvent.mouseUp(spans[1]);
    await user.click(screen.getByRole("button", { name: "Underline" }));
    const underlineEl = await screen.findByRole("button", {
      name: /Underline: Second supporting line\./i,
    });
    expect(underlineEl).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Recolor Sky" }));
    expect(underlineEl).toHaveAttribute("data-annotation-color", "#A9C9E8");

    selectTextSpan(spans[2]);
    await fireEvent.mouseUp(spans[2]);
    await user.click(screen.getByRole("button", { name: "Strikethrough" }));
    expect(
      await screen.findByRole("button", {
        name: /Strikethrough: Third deprecated clause\./i,
      }),
    ).toBeInTheDocument();

    // Close popover before pinning standalone Note
    await user.click(screen.getByRole("button", { name: "Close annotation popover" }));

    // 4. Pin a standalone Note onto page 2
    await user.click(screen.getByRole("button", { name: "Pin Note" }));
    const page2 = document.querySelector(
      '[data-testid="pdf-page"][data-page-index="1"]',
    ) as HTMLElement;
    expect(page2).not.toBeNull();
    page2.getBoundingClientRect = () => new DOMRect(0, 0, 800, 1000);
    await fireEvent.click(page2, { clientX: 320, clientY: 400 });

    const pinnedTextarea = await screen.findByRole("textbox", {
      name: "Annotation note",
    });
    await user.type(pinnedTextarea, "Clarify figure arrows");
    await user.click(screen.getByRole("button", { name: "Save Note" }));

    // 5. Open Bookmarks & Notes drawer: lists all 4 annotations/notes with click-to-jump, edit, and delete
    await user.keyboard("{Control>}b{/Control}");
    await screen.findByTestId("pdf-bookmarks-drawer");

    const drawerItems = screen.getAllByTestId("drawer-annotation-item");
    expect(drawerItems).toHaveLength(4);
    expect(screen.getByText("Verify methodology citation")).toBeInTheDocument();
    expect(screen.getByText("Clarify figure arrows")).toBeInTheDocument();

    // Edit standalone Note inline from the drawer
    await user.click(
      screen.getByRole("button", { name: /Edit Note for Clarify figure arrows/i }),
    );
    const drawerNoteInput = await screen.findByRole("textbox", {
      name: "Edit annotation note",
    });
    await user.clear(drawerNoteInput);
    await user.type(drawerNoteInput, "Updated figure note{Enter}");
    expect(await screen.findByText("Updated figure note")).toBeInTheDocument();

    // Click-to-jump from drawer to the standalone Note on page 2
    const scrollContainer = screen.getByTestId("pdf-scroll-container");
    scrollContainer.scrollTop = 0;
    await user.click(
      screen.getByRole("button", { name: /^Note p\. 2 Updated figure note$/i }),
    );
    await waitFor(() => {
      expect(scrollContainer.scrollTop).toBeGreaterThan(500);
    });
    expect(screen.getByTestId("pdf-annotation-popover")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Close annotation popover" }));

    // Delete Strikethrough from the drawer
    await user.click(
      screen.getByRole("button", {
        name: /Delete Strikethrough Third deprecated clause\./i,
      }),
    );
    expect(screen.getAllByTestId("drawer-annotation-item")).toHaveLength(3);

    // 6. Multi-step Ctrl+Z / Ctrl+Y Undo and Redo
    // Undo #1 restores deleted Strikethrough (back to 4 items)
    await user.keyboard("{Control>}z{/Control}");
    expect(screen.getAllByTestId("drawer-annotation-item")).toHaveLength(4);

    // Undo #2 reverts drawer inline note edit ("Updated figure note" -> "Clarify figure arrows")
    await user.keyboard("{Control>}z{/Control}");
    expect(screen.getByText("Clarify figure arrows")).toBeInTheDocument();
    expect(screen.queryByText("Updated figure note")).not.toBeInTheDocument();

    // Redo #1 reapplies drawer inline note edit
    await user.keyboard("{Control>}y{/Control}");
    expect(screen.getByText("Updated figure note")).toBeInTheDocument();

    // Redo #2 reapplies Strikethrough deletion (back to 3 items)
    await user.keyboard("{Control>}y{/Control}");
    expect(screen.getAllByTestId("drawer-annotation-item")).toHaveLength(3);

    // 7. Save with Ctrl+S embeds annotations via IPC and clears dirty indicator
    expect(screen.getByLabelText("Unsaved changes")).toBeInTheDocument();
    await user.keyboard("{Control>}s{/Control}");
    await waitFor(() => {
      expect(fake.embeddedPdfDocuments).toHaveLength(1);
    });
    expect(screen.queryByLabelText("Unsaved changes")).not.toBeInTheDocument();

    const persisted = fake.embeddedPdfDocuments[0].data.annotations;
    expect(persisted).toHaveLength(3);
    expect(persisted.find((a) => a.kind === "highlight")).toMatchObject({
      color: "#A8D5BA",
      quotedText: "First key claim.",
      note: "Verify methodology citation",
    });
    expect(persisted.find((a) => a.kind === "underline")).toMatchObject({
      quotedText: "Second supporting line.",
    });
    expect(persisted.find((a) => a.kind === "note")).toMatchObject({
      pageIndex: 1,
      note: "Updated figure note",
    });
  });

  it("creates, edits, moves, resizes, and deletes Text Box annotations and draws, selects, and deletes Freehand Ink strokes with Undo/Redo and Ctrl+S save", async () => {
    const fake = createFakeIpc({
      pdfs: {
        "C:/Docs/sketch.pdf": {
          pages: [
            { text: "Architecture overview on page 1." },
            { text: "Diagram canvas on page 2." },
          ],
        },
      },
      nextOpenPath: "C:/Docs/sketch.pdf",
    });

    render(App, { props: { ipc: fake.ipc } });
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Open Document" }));
    await screen.findByRole("img", { name: /Page 1 of 2/i });

    // Open contextual PDF annotation strip
    await user.click(screen.getByRole("button", { name: "View" }));
    await user.click(
      screen.getByRole("menuitemcheckbox", { name: /Edit Mode/i }),
    );
    expect(await screen.findByTestId("pdf-annotation-strip")).toBeInTheDocument();

    // 1. Place a Text Box on page 1 and type text into it
    await user.click(screen.getByRole("button", { name: "Text Box" }));
    const page1 = document.querySelector(
      '[data-testid="pdf-page"][data-page-index="0"]',
    ) as HTMLElement;
    expect(page1).not.toBeNull();
    page1.getBoundingClientRect = () => new DOMRect(0, 0, 800, 1000);
    await fireEvent.click(page1, { clientX: 160, clientY: 200 });

    const textBoxInput = await screen.findByRole("textbox", {
      name: "Text Box content",
    });
    await user.type(textBoxInput, "Latency budget: 16ms");
    await fireEvent.blur(textBoxInput);

    // 2. Move the Text Box via its move handle (+160px right, +100px down => +0.20, +0.10)
    const moveHandle = await screen.findByRole("button", {
      name: "Move Text Box",
    });
    await fireEvent.mouseDown(moveHandle, { clientX: 200, clientY: 205 });
    await fireEvent.mouseMove(window, { clientX: 360, clientY: 305 });
    await fireEvent.mouseUp(window, { clientX: 360, clientY: 305 });

    // 3. Resize the Text Box via its resize handle (+80px wider, +60px taller => +0.10, +0.06)
    const resizeHandle = await screen.findByRole("button", {
      name: "Resize Text Box",
    });
    await fireEvent.mouseDown(resizeHandle, { clientX: 400, clientY: 380 });
    await fireEvent.mouseMove(window, { clientX: 480, clientY: 440 });
    await fireEvent.mouseUp(window, { clientX: 480, clientY: 440 });

    // Delete Text Box and immediately undo deletion to verify delete + Undo/Redo on Text Box
    await user.click(screen.getByRole("button", { name: "Delete Text Box" }));
    expect(
      document.querySelector('[data-annotation-kind="textBox"]'),
    ).toBeNull();
    await user.keyboard("{Control>}z{/Control}");
    expect(
      document.querySelector('[data-annotation-kind="textBox"]'),
    ).not.toBeNull();

    // 4. Switch to Freehand Ink, pick Crimson color & Thick stroke, and draw two strokes on page 2
    await user.click(screen.getByRole("button", { name: "Freehand Ink" }));
    await user.click(screen.getByRole("button", { name: "Ink color Crimson" }));
    await user.click(screen.getByRole("button", { name: "Ink thickness Thick" }));

    const page2 = document.querySelector(
      '[data-testid="pdf-page"][data-page-index="1"]',
    ) as HTMLElement;
    expect(page2).not.toBeNull();
    page2.getBoundingClientRect = () => new DOMRect(0, 0, 800, 1000);

    // Draw stroke 1
    await fireEvent.mouseDown(page2, { clientX: 160, clientY: 300 });
    await fireEvent.mouseMove(window, { clientX: 280, clientY: 420 });
    await fireEvent.mouseMove(window, { clientX: 480, clientY: 550 });
    await fireEvent.mouseUp(window, { clientX: 480, clientY: 550 });

    // Draw stroke 2
    await fireEvent.mouseDown(page2, { clientX: 200, clientY: 600 });
    await fireEvent.mouseMove(window, { clientX: 360, clientY: 650 });
    await fireEvent.mouseUp(window, { clientX: 360, clientY: 650 });

    // Exit ink drawing mode to select and delete stroke 2
    await user.click(screen.getByRole("button", { name: "Freehand Ink" }));
    const inkAnnotations = await screen.findAllByRole("button", {
      name: /Freehand Ink on page 2/i,
    });
    expect(inkAnnotations).toHaveLength(2);
    expect(inkAnnotations[0]).toHaveAttribute("data-annotation-color", "#DC2626");
    expect(inkAnnotations[0]).toHaveAttribute("data-stroke-width", "5");

    await user.click(inkAnnotations[1]);
    await user.click(
      await screen.findByRole("button", { name: "Delete annotation" }),
    );
    expect(
      screen.getAllByRole("button", { name: /Freehand Ink on page 2/i }),
    ).toHaveLength(1);

    // 5. Multi-step Ctrl+Z / Ctrl+Y Undo and Redo
    // Undo #1 restores deleted ink stroke 2
    await user.keyboard("{Control>}z{/Control}");
    expect(
      screen.getAllByRole("button", { name: /Freehand Ink on page 2/i }),
    ).toHaveLength(2);

    // Undo #2 removes ink stroke 2 creation
    await user.keyboard("{Control>}z{/Control}");
    expect(
      screen.getAllByRole("button", { name: /Freehand Ink on page 2/i }),
    ).toHaveLength(1);

    // Redo #1 brings stroke 2 back, Redo #2 reapplies deletion of stroke 2
    await user.keyboard("{Control>}y{/Control}");
    expect(
      screen.getAllByRole("button", { name: /Freehand Ink on page 2/i }),
    ).toHaveLength(2);
    await user.keyboard("{Control>}y{/Control}");
    expect(
      screen.getAllByRole("button", { name: /Freehand Ink on page 2/i }),
    ).toHaveLength(1);

    // 6. Save with Ctrl+S and verify persisted Text Box + Freehand Ink payload
    expect(screen.getByLabelText("Unsaved changes")).toBeInTheDocument();
    await user.keyboard("{Control>}s{/Control}");
    await waitFor(() => {
      expect(fake.embeddedPdfDocuments).toHaveLength(1);
    });
    expect(screen.queryByLabelText("Unsaved changes")).not.toBeInTheDocument();

    const persisted = fake.embeddedPdfDocuments[0].data.annotations;
    expect(persisted).toHaveLength(2);

    const savedTextBox = persisted.find((a) => a.kind === "textBox");
    expect(savedTextBox).toBeDefined();
    expect(savedTextBox!.pageIndex).toBe(0);
    expect(savedTextBox!.note).toBe("Latency budget: 16ms");
    expect(savedTextBox!.rects[0].left).toBeCloseTo(0.4, 2);
    expect(savedTextBox!.rects[0].top).toBeCloseTo(0.3, 2);
    expect(savedTextBox!.rects[0].width).toBeCloseTo(0.38, 2);
    expect(savedTextBox!.rects[0].height).toBeCloseTo(0.14, 2);

    const savedInk = persisted.find((a) => a.kind === "ink");
    expect(savedInk).toBeDefined();
    expect(savedInk!.pageIndex).toBe(1);
    expect(savedInk!.color).toBe("#DC2626");
    expect(savedInk!.strokeWidth).toBe(5);
    expect(savedInk!.inkStrokes).toHaveLength(1);
    expect(savedInk!.inkStrokes![0].length).toBeGreaterThanOrEqual(3);
  });
});

describe("PDF Document Viewer — Page Operations (Rotate, Reorder, Delete, Insert, Merge, Extract)", () => {
  it("supports rotating single and multiple pages (90° CW/CCW/180°), reordering, inserting blank pages, deleting, multi-step Undo/Redo, and Ctrl+S save", async () => {
    const fake = createFakeIpc({
      pdfs: {
        "C:/Docs/deck.pdf": {
          pages: [
            { widthPt: 612, heightPt: 792, text: "Alpha Slide" },
            { widthPt: 612, heightPt: 792, text: "Beta Slide" },
            { widthPt: 612, heightPt: 792, text: "Gamma Slide" },
          ],
        },
      },
      nextOpenPath: "C:/Docs/deck.pdf",
    });

    render(App, { props: { ipc: fake.ipc } });
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Open Document" }));
    await screen.findByRole("img", { name: /Page 1 of 3/i });

    // Open minimal Page Management view via View -> Manage Pages
    await user.click(screen.getByRole("button", { name: "View" }));
    await user.click(
      screen.getByRole("menuitemcheckbox", { name: /Manage Pages/i }),
    );
    expect(await screen.findByTestId("pdf-page-manager")).toBeInTheDocument();
    expect(screen.getAllByTestId("page-manager-card")).toHaveLength(3);

    // 1. Multi-select pages 1 and 2 via checkboxes and rotate 90° CW
    await user.click(screen.getByRole("checkbox", { name: "Select page 1" }));
    await user.click(screen.getByRole("checkbox", { name: "Select page 2" }));
    await user.click(screen.getByRole("button", { name: "Rotate 90° CW" }));

    await waitFor(() => {
      const cards = screen.getAllByTestId("page-manager-card");
      expect(cards[0]).toHaveAttribute("data-rotation", "90");
      expect(cards[1]).toHaveAttribute("data-rotation", "90");
      expect(cards[2]).toHaveAttribute("data-rotation", "0");
    });

    // 2. Select page 3 alone and rotate 180°, then rotate 90° CCW (270° net? 180 + 270 = 90)
    await user.click(screen.getByRole("button", { name: /Page 3/i }));
    await user.click(screen.getByRole("button", { name: "Rotate 180°" }));
    await waitFor(() => {
      expect(screen.getAllByTestId("page-manager-card")[2]).toHaveAttribute(
        "data-rotation",
        "180",
      );
    });
    await user.click(screen.getByRole("button", { name: "Rotate 90° CCW" }));
    await waitFor(() => {
      expect(screen.getAllByTestId("page-manager-card")[2]).toHaveAttribute(
        "data-rotation",
        "90",
      );
    });

    // 3. Reorder page 3 (Gamma) up to index 1
    await user.click(screen.getByRole("button", { name: "Move Up" }));
    await waitFor(() => {
      expect(screen.getAllByTestId("page-manager-card")[1]).toHaveAttribute(
        "data-selected",
        "true",
      );
    });

    // 4. Insert a blank page after the selected page (becomes 4 pages)
    await user.click(screen.getByRole("button", { name: "Insert Blank" }));
    await waitFor(() => {
      expect(screen.getAllByTestId("page-manager-card")).toHaveLength(4);
    });

    // 5. Delete the newly inserted blank page (back to 3 pages)
    await user.click(screen.getByRole("button", { name: "Delete" }));
    await waitFor(() => {
      expect(screen.getAllByTestId("page-manager-card")).toHaveLength(3);
    });

    // 6. Multi-step Ctrl+Z Undo and Ctrl+Y Redo
    // Undo #1 restores the deleted blank page (4 pages)
    await user.keyboard("{Control>}z{/Control}");
    await waitFor(() => {
      expect(screen.getAllByTestId("page-manager-card")).toHaveLength(4);
    });

    // Undo #2 removes the inserted blank page (3 pages)
    await user.keyboard("{Control>}z{/Control}");
    await waitFor(() => {
      expect(screen.getAllByTestId("page-manager-card")).toHaveLength(3);
    });

    // Redo #1 re-inserts the blank page (4 pages)
    await user.keyboard("{Control>}y{/Control}");
    await waitFor(() => {
      expect(screen.getAllByTestId("page-manager-card")).toHaveLength(4);
    });

    // 7. Save with Ctrl+S persists updated page structure and clears dirty indicator
    expect(screen.getByLabelText("Unsaved changes")).toBeInTheDocument();
    await user.keyboard("{Control>}s{/Control}");
    await waitFor(() => {
      expect(fake.embeddedPdfDocuments).toHaveLength(1);
    });
    expect(screen.queryByLabelText("Unsaved changes")).not.toBeInTheDocument();

    const persistedPages = fake.embeddedPdfDocuments[0].pages;
    expect(persistedPages).toHaveLength(4);
    expect(persistedPages[0]).toMatchObject({
      text: "Alpha Slide",
      rotationDegrees: 90,
    });
    expect(persistedPages[1]).toMatchObject({
      text: "Gamma Slide",
      rotationDegrees: 90,
    });
    expect(persistedPages[2]).toMatchObject({
      text: "",
      rotationDegrees: 0,
    });
    expect(persistedPages[3]).toMatchObject({
      text: "Beta Slide",
      rotationDegrees: 90,
    });

    // Close Page Manager and return to reading view showing all 4 pages
    await user.click(screen.getByRole("button", { name: "Close page manager" }));
    expect(screen.queryByTestId("pdf-page-manager")).not.toBeInTheDocument();
    expect(
      await screen.findByRole("img", { name: /Page 1 of 4/i }),
    ).toBeInTheDocument();
  });

  it("merges another PDF Document into the active document and extracts selected pages into a new PDF Document", async () => {
    const fake = createFakeIpc({
      pdfs: {
        "C:/Docs/report.pdf": {
          pages: [
            { widthPt: 612, heightPt: 792, text: "Report Cover" },
            { widthPt: 612, heightPt: 792, text: "Report Summary" },
          ],
        },
        "C:/Docs/appendix.pdf": {
          pages: [
            { widthPt: 612, heightPt: 792, text: "Appendix Table" },
            { widthPt: 612, heightPt: 792, text: "Appendix Notes" },
          ],
        },
      },
      nextOpenPath: "C:/Docs/report.pdf",
      nextOpenPdfPath: "C:/Docs/appendix.pdf",
      nextSavePdfPath: "C:/Docs/report-excerpt.pdf",
    });

    render(App, { props: { ipc: fake.ipc } });
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Open Document" }));
    await screen.findByRole("img", { name: /Page 1 of 2/i });

    // Open Page Manager with Ctrl+Shift+M
    await user.keyboard("{Control>}{Shift>}m{/Shift}{/Control}");
    expect(await screen.findByTestId("pdf-page-manager")).toBeInTheDocument();

    // Select page 1 so merged pages insert right after page 1
    await user.click(screen.getByRole("checkbox", { name: "Select page 1" }));
    await user.click(screen.getByRole("button", { name: "Merge PDF…" }));

    await waitFor(() => {
      expect(screen.getAllByTestId("page-manager-card")).toHaveLength(4);
    });

    // Undo merge reverts to 2 pages (even if a page checkbox has focus); Redo brings all 4 pages back
    const page1Checkbox = screen.getByRole("checkbox", { name: "Select page 1" });
    page1Checkbox.focus();
    await user.keyboard("{Control>}z{/Control}");
    await waitFor(() => {
      expect(screen.getAllByTestId("page-manager-card")).toHaveLength(2);
    });
    await user.keyboard("{Control>}y{/Control}");
    await waitFor(() => {
      expect(screen.getAllByTestId("page-manager-card")).toHaveLength(4);
    });

    // Select page 1 (Report Cover) and page 2 (Appendix Table) and extract into a new PDF
    await user.click(screen.getByRole("button", { name: /^Page 1$/i }));
    await user.click(screen.getByRole("checkbox", { name: "Select page 2" }));
    await user.click(screen.getByRole("button", { name: "Extract Selected…" }));

    await waitFor(() => {
      expect(fake.extractedPdfs).toHaveLength(1);
    });
    expect(fake.extractedPdfs[0].outputPath).toBe("C:/Docs/report-excerpt.pdf");
    expect(fake.extractedPdfs[0].pageIndices).toEqual([0, 1]);
    expect(fake.extractedPdfs[0].pages.map((p) => p.text)).toEqual([
      "Report Cover",
      "Appendix Table",
    ]);

    // Ctrl+S saves the merged 4-page active document
    await user.keyboard("{Control>}s{/Control}");
    await waitFor(() => {
      expect(fake.embeddedPdfDocuments).toHaveLength(1);
    });
    expect(fake.embeddedPdfDocuments[0].pages.map((p) => p.text)).toEqual([
      "Report Cover",
      "Appendix Table",
      "Appendix Notes",
      "Report Summary",
    ]);
  });
});

describe("PDF Document Viewer — In-Place Content Editing, Images & AcroForm Filling", () => {
  it("selects and edits existing text blocks in-place with subset font fallback indicator, Undo/Redo, and Ctrl+S save", async () => {
    const user = userEvent.setup();
    const fake = createFakeIpc({
      pdfs: {
        "C:/Docs/contract.pdf": {
          pages: [
            {
              text: "Agreement Title\nSubsetted Clause",
              textBlocks: [
                {
                  objectIndex: 0,
                  pageIndex: 0,
                  text: "Agreement Title",
                  rect: { left: 0.12, top: 0.12, width: 0.4, height: 0.04 },
                  fontName: "Helvetica",
                  fontSizePt: 16,
                  isSubsetFont: false,
                  fallbackFont: "Helvetica",
                  color: "#000000",
                },
                {
                  objectIndex: 1,
                  pageIndex: 0,
                  text: "Subsetted Clause",
                  rect: { left: 0.12, top: 0.24, width: 0.45, height: 0.04 },
                  fontName: "ABCDEF+TimesNewRomanPS-BoldMT",
                  fontSizePt: 12,
                  isSubsetFont: true,
                  fallbackFont: "Times-Bold",
                  color: "#112233",
                },
              ],
            },
          ],
        },
      },
      nextOpenPath: "C:/Docs/contract.pdf",
    });

    render(App, { props: { ipc: fake.ipc } });
    await user.click(screen.getByRole("button", { name: "Open Document" }));
    await waitFor(() => {
      expect(screen.getAllByTestId("pdf-page")).toHaveLength(1);
    });

    // Open contextual PDF editing strip and activate Edit Text mode
    await user.keyboard("{Control>}{Shift>}a{/Shift}{/Control}");
    await user.click(screen.getByRole("button", { name: "Edit Text" }));

    const blocks = await screen.findAllByTestId("pdf-text-block");
    expect(blocks).toHaveLength(2);

    // Click the subsetted font block — should show fallback font badge
    await user.click(blocks[1]);
    expect(screen.getByTestId("subset-font-fallback-badge")).toHaveTextContent(
      /Times-Bold/,
    );

    const editor = screen.getByTestId("pdf-text-block-editor");
    await user.clear(editor);
    await user.type(editor, "Revised Clause Text");
    await user.click(screen.getByRole("button", { name: "Apply" }));

    await waitFor(() => {
      expect(fake.appliedPdfTextEdits).toHaveLength(1);
    });
    expect(fake.appliedPdfTextEdits[0].textEdits).toEqual([
      { pageIndex: 0, objectIndex: 1, text: "Revised Clause Text", originalText: "Subsetted Clause" },
    ]);

    // Undo restores empty text edits; Redo reapplies the edit
    await user.keyboard("{Control>}z{/Control}");
    await waitFor(() => {
      expect(fake.appliedPdfTextEdits).toHaveLength(2);
    });
    expect(fake.appliedPdfTextEdits[1].textEdits).toEqual([]);

    await user.keyboard("{Control>}y{/Control}");
    await waitFor(() => {
      expect(fake.appliedPdfTextEdits).toHaveLength(3);
    });
    expect(fake.appliedPdfTextEdits[2].textEdits).toEqual([
      { pageIndex: 0, objectIndex: 1, text: "Revised Clause Text", originalText: "Subsetted Clause" },
    ]);

    // Ctrl+S persists the modified text object
    await user.keyboard("{Control>}s{/Control}");
    await waitFor(() => {
      expect(fake.embeddedPdfDocuments).toHaveLength(1);
    });
    expect(fake.embeddedPdfDocuments[0].data.textEdits).toEqual([
      { pageIndex: 0, objectIndex: 1, text: "Revised Clause Text", originalText: "Subsetted Clause" },
    ]);
  });

  it("inserts an image/signature onto a PDF page, repositions, resizes, deletes, Undoes/Redoes, and persists via Ctrl+S", async () => {
    const user = userEvent.setup();
    const fake = createFakeIpc({
      pdfs: {
        "C:/Docs/sign.pdf": {
          pages: [{ text: "Sign below" }],
        },
      },
      images: {
        "C:/Images/signature.png":
          "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
      },
      nextOpenPath: "C:/Docs/sign.pdf",
      nextOpenImagePath: "C:/Images/signature.png",
    });

    render(App, { props: { ipc: fake.ipc } });
    await user.click(screen.getByRole("button", { name: "Open Document" }));
    await waitFor(() => {
      expect(screen.getAllByTestId("pdf-page")).toHaveLength(1);
    });

    // Mock page bounding rect for deterministic drag coordinates
    const pageEl = screen.getByTestId("pdf-page");
    vi.spyOn(pageEl, "getBoundingClientRect").mockReturnValue({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 500,
      bottom: 700,
      width: 500,
      height: 700,
      toJSON: () => ({}),
    });

    // Open contextual PDF editing strip and insert image
    await user.keyboard("{Control>}{Shift>}a{/Shift}{/Control}");
    await user.click(screen.getByRole("button", { name: "Insert Image" }));

    const imageEl = await screen.findByTestId("pdf-image-placement");
    const initialLeft = imageEl.style.left;
    const initialWidth = imageEl.style.width;

    // Move image by dragging move handle
    const moveHandle = screen.getByTestId("image-move-handle");
    fireEvent.mouseDown(moveHandle, { button: 0, clientX: 100, clientY: 100 });
    fireEvent.mouseMove(window, { clientX: 150, clientY: 170 });
    fireEvent.mouseUp(window);

    await waitFor(() => {
      expect(screen.getByTestId("pdf-image-placement").style.left).not.toBe(
        initialLeft,
      );
    });

    // Resize image by dragging resize handle
    const resizeHandle = screen.getByTestId("image-resize-handle");
    fireEvent.mouseDown(resizeHandle, { button: 0, clientX: 200, clientY: 200 });
    fireEvent.mouseMove(window, { clientX: 260, clientY: 250 });
    fireEvent.mouseUp(window);

    await waitFor(() => {
      expect(screen.getByTestId("pdf-image-placement").style.width).not.toBe(
        initialWidth,
      );
    });
    const resizedWidth = screen.getByTestId("pdf-image-placement").style.width;

    // Delete image, then Undo deletion so it returns with its resized dimensions
    await user.click(screen.getByRole("button", { name: "Delete Image" }));
    expect(screen.queryByTestId("pdf-image-placement")).not.toBeInTheDocument();

    await user.keyboard("{Control>}z{/Control}");
    await waitFor(() => {
      expect(screen.getByTestId("pdf-image-placement")).toBeInTheDocument();
    });
    expect(screen.getByTestId("pdf-image-placement").style.width).toBe(
      resizedWidth,
    );

    // Ctrl+S persists the placed image
    await user.keyboard("{Control>}s{/Control}");
    await waitFor(() => {
      expect(fake.embeddedPdfDocuments).toHaveLength(1);
    });
    expect(fake.embeddedPdfDocuments[0].data.images).toHaveLength(1);
    expect(fake.embeddedPdfDocuments[0].data.images[0].rect.width).toBeGreaterThan(
      0.35,
    );
  });

  it("fills interactive AcroForm fields (text, checkbox, radio, select) directly on the page with Undo/Redo and Ctrl+S save", async () => {
    const user = userEvent.setup();
    const fake = createFakeIpc({
      pdfs: {
        "C:/Docs/form.pdf": {
          pages: [{ text: "Registration Form" }],
          formFields: [
            {
              id: "form-p0-0",
              name: "full_name",
              pageIndex: 0,
              kind: "text",
              rect: { left: 0.12, top: 0.15, width: 0.35, height: 0.04 },
              value: "Initial Name",
              checked: false,
              options: [],
              exportValue: "",
              multiline: false,
              readOnly: false,
            },
            {
              id: "form-p0-1",
              name: "agree_terms",
              pageIndex: 0,
              kind: "checkbox",
              rect: { left: 0.12, top: 0.25, width: 0.03, height: 0.03 },
              value: "",
              checked: false,
              options: [],
              exportValue: "Yes",
              multiline: false,
              readOnly: false,
            },
            {
              id: "form-p0-2",
              name: "plan_tier",
              pageIndex: 0,
              kind: "radio",
              rect: { left: 0.12, top: 0.35, width: 0.03, height: 0.03 },
              value: "",
              checked: true,
              options: [],
              exportValue: "Basic",
              multiline: false,
              readOnly: false,
            },
            {
              id: "form-p0-3",
              name: "plan_tier",
              pageIndex: 0,
              kind: "radio",
              rect: { left: 0.25, top: 0.35, width: 0.03, height: 0.03 },
              value: "",
              checked: false,
              options: [],
              exportValue: "Pro",
              multiline: false,
              readOnly: false,
            },
            {
              id: "form-p0-4",
              name: "country",
              pageIndex: 0,
              kind: "select",
              rect: { left: 0.12, top: 0.45, width: 0.3, height: 0.04 },
              value: "USA",
              checked: false,
              options: ["USA", "Canada", "Japan"],
              exportValue: "",
              multiline: false,
              readOnly: false,
            },
          ],
        },
      },
      nextOpenPath: "C:/Docs/form.pdf",
    });

    render(App, { props: { ipc: fake.ipc } });
    await user.click(screen.getByRole("button", { name: "Open Document" }));
    await waitFor(() => {
      expect(screen.getAllByTestId("pdf-form-field")).toHaveLength(5);
    });

    // 1. Edit text field
    const nameInput = screen.getByRole("textbox", { name: "full_name" });
    await user.clear(nameInput);
    await user.type(nameInput, "Miles Davis{Enter}");

    // 2. Toggle checkbox
    const agreeCheckbox = screen.getByRole("checkbox", { name: "agree_terms" });
    await user.click(agreeCheckbox);
    expect(agreeCheckbox).toBeChecked();

    // 3. Switch radio button group to Pro
    const basicRadio = screen.getByRole("radio", { name: "plan_tier Basic" });
    const proRadio = screen.getByRole("radio", { name: "plan_tier Pro" });
    await user.click(proRadio);
    expect(proRadio).toBeChecked();
    expect(basicRadio).not.toBeChecked();

    // 4. Select dropdown option
    const countrySelect = screen.getByRole("combobox", { name: "country" });
    await user.selectOptions(countrySelect, "Japan");
    expect(countrySelect).toHaveValue("Japan");

    // Multi-step Undo/Redo across form edits
    (document.activeElement as HTMLElement | null)?.blur();
    await user.keyboard("{Control>}z{/Control}");
    expect(countrySelect).toHaveValue("USA");
    await user.keyboard("{Control>}z{/Control}");
    expect(basicRadio).toBeChecked();
    expect(proRadio).not.toBeChecked();

    await user.keyboard("{Control>}y{/Control}");
    await user.keyboard("{Control>}y{/Control}");
    expect(proRadio).toBeChecked();
    expect(countrySelect).toHaveValue("Japan");

    // Ctrl+S persists all filled AcroForm values
    await user.keyboard("{Control>}s{/Control}");
    await waitFor(() => {
      expect(fake.embeddedPdfDocuments).toHaveLength(1);
    });
    const persisted = fake.embeddedPdfDocuments[0].data.formFields;
    expect(persisted.find((f) => f.name === "full_name")?.value).toBe(
      "Miles Davis",
    );
    expect(persisted.find((f) => f.name === "agree_terms")?.checked).toBe(true);
    expect(
      persisted.find((f) => f.name === "plan_tier" && f.exportValue === "Pro")
        ?.checked,
    ).toBe(true);
    expect(persisted.find((f) => f.name === "country")?.value).toBe("Japan");
  });
});

describe("PDF Overlay — Non-Destructive Persistence, Embed, Copy & Hash-Conflict Detection", () => {
  it("saves Annotations and Bookmarks via File -> Save to PDF Overlay and per-document Overlay Mode without mutating source, and auto-reloads on reopen", async () => {
    const fake = createFakeIpc({
      pdfs: {
        "C:/Docs/contract.pdf": {
          pages: [
            {
              widthPt: 612,
              heightPt: 792,
              text: "Clause One\nClause Two",
            },
          ],
          bookmarks: [],
          annotations: [],
        },
      },
      nextOpenPath: "C:/Docs/contract.pdf",
    });

    render(App, { props: { ipc: fake.ipc } });
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Open Document" }));
    await screen.findByTestId("pdf-viewer-viewport");

    // Add a Bookmark in the Bookmarks & Notes drawer and rename it
    await user.keyboard("{Control>}b{/Control}");
    await user.click(screen.getAllByRole("button", { name: "Add Bookmark" })[0]);
    await user.click(screen.getByRole("button", { name: "Rename Page 1" }));
    const titleInput = await screen.findByRole("textbox", { name: "Rename bookmark" });
    await user.clear(titleInput);
    await user.type(titleInput, "Overlay Bookmark{Enter}");
    expect(screen.getByText("Overlay Bookmark")).toBeInTheDocument();

    // Save via File -> Save to PDF Overlay (must NOT mutate source via embedPdfDocument)
    await user.click(screen.getByRole("button", { name: "File" }));
    await user.click(screen.getByRole("menuitem", { name: "Save to PDF Overlay" }));

    await waitFor(() => {
      expect(fake.savedPdfOverlays).toHaveLength(1);
    });
    expect(fake.embeddedPdfDocuments).toHaveLength(0);
    expect(fake.savedPdfOverlays[0].data.bookmarks).toHaveLength(1);
    expect(fake.savedPdfOverlays[0].data.bookmarks[0].title).toBe("Overlay Bookmark");
    expect(screen.getByText(/PDF Overlay active/i)).toBeInTheDocument();

    // Enable per-document Overlay Mode via File -> Overlay Mode
    await user.click(screen.getByRole("button", { name: "File" }));
    const overlayModeItem = screen.getByRole("menuitemcheckbox", {
      name: /Overlay Mode/i,
    });
    expect(overlayModeItem).toHaveAttribute("aria-checked", "false");
    await user.click(overlayModeItem);

    await waitFor(() => {
      expect(fake.savedPdfOverlays).toHaveLength(2);
      expect(fake.savedPdfOverlays[1].data.overlayMode).toBe(true);
    });

    // Add a second bookmark and press Ctrl+S -> routes to PDF Overlay instead of mutating source
    await user.click(screen.getAllByRole("button", { name: "Add Bookmark" })[0]);
    await user.click(screen.getByRole("button", { name: "Rename Page 1" }));
    const secondInput = await screen.findByRole("textbox", { name: "Rename bookmark" });
    await user.clear(secondInput);
    await user.type(secondInput, "Second Overlay Bookmark{Enter}");

    await user.keyboard("{Control>}s{/Control}");
    await waitFor(() => {
      expect(fake.savedPdfOverlays).toHaveLength(3);
    });
    expect(fake.embeddedPdfDocuments).toHaveLength(0);
    expect(fake.savedPdfOverlays[2].data.bookmarks).toHaveLength(2);

    // Close and reopen the PDF -> automatically restores overlaid bookmarks and Overlay Mode
    await user.keyboard("{Control>}w{/Control}");
    await screen.findByRole("button", { name: "Open Document" });

    await user.click(screen.getByRole("button", { name: "Open Document" }));
    await screen.findByTestId("pdf-viewer-viewport");
    expect(screen.getByText("Overlay Bookmark")).toBeInTheDocument();
    expect(screen.getByText("Second Overlay Bookmark")).toBeInTheDocument();
    expect(screen.getByText(/PDF Overlay mode active/i)).toBeInTheDocument();
  });

  it("supports one-click Embed into PDF and Save a Copy actions", async () => {
    const fake = createFakeIpc({
      pdfs: {
        "C:/Docs/proposal.pdf": {
          pages: [{ widthPt: 612, heightPt: 792, text: "Proposal Body" }],
          bookmarks: [],
          annotations: [],
        },
      },
      nextOpenPath: "C:/Docs/proposal.pdf",
      nextSavePdfPath: "C:/Docs/proposal-copy.pdf",
    });

    render(App, { props: { ipc: fake.ipc } });
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Open Document" }));
    await screen.findByTestId("pdf-viewer-viewport");

    // Add a bookmark and save to PDF Overlay
    await user.keyboard("{Control>}b{/Control}");
    await user.click(screen.getAllByRole("button", { name: "Add Bookmark" })[0]);
    await user.click(screen.getByRole("button", { name: "Rename Page 1" }));
    const titleInput = await screen.findByRole("textbox", { name: "Rename bookmark" });
    await user.clear(titleInput);
    await user.type(titleInput, "Baked Bookmark{Enter}");

    await user.click(screen.getByRole("button", { name: "File" }));
    await user.click(screen.getByRole("menuitem", { name: "Save to PDF Overlay" }));
    await screen.findByRole("button", { name: "Save a Copy" });

    // 1. One-click Save a Copy writes an embedded copy without clearing the overlay
    await user.click(screen.getByRole("button", { name: "Save a Copy" }));
    await waitFor(() => {
      expect(fake.savedPdfCopies).toHaveLength(1);
    });
    expect(fake.savedPdfCopies[0].outputPath).toBe("C:/Docs/proposal-copy.pdf");
    expect(fake.savedPdfCopies[0].data.bookmarks[0].title).toBe("Baked Bookmark");
    expect(fake.embeddedPdfDocuments).toHaveLength(0);

    // 2. One-click Embed into PDF bakes the overlay into the source PDF and clears the overlay banner
    await user.click(screen.getByRole("button", { name: "Embed into PDF" }));
    await waitFor(() => {
      expect(fake.embeddedPdfDocuments).toHaveLength(1);
    });
    expect(fake.embeddedPdfDocuments[0].path).toBe("C:/Docs/proposal.pdf");
    expect(screen.queryByText(/PDF Overlay active/i)).not.toBeInTheDocument();
    expect(screen.getByText("Baked Bookmark")).toBeInTheDocument();
  });

  it("shows non-blocking hash-mismatch conflict banner on external PDF modification and handles Keep Overlay, Embed to Copy, and Clear Overlay", async () => {
    const fake = createFakeIpc({
      pdfs: {
        "C:/Docs/report.pdf": {
          pages: [{ widthPt: 612, heightPt: 792, text: "Report Body" }],
          bookmarks: [],
          annotations: [],
        },
      },
      nextOpenPath: "C:/Docs/report.pdf",
      nextSavePdfPath: "C:/Docs/report-conflict-copy.pdf",
    });

    render(App, { props: { ipc: fake.ipc } });
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Open Document" }));
    await screen.findByTestId("pdf-viewer-viewport");

    // Add a bookmark and save to PDF Overlay
    await user.keyboard("{Control>}b{/Control}");
    await user.click(screen.getAllByRole("button", { name: "Add Bookmark" })[0]);
    await user.click(screen.getByRole("button", { name: "Rename Page 1" }));
    const titleInput = await screen.findByRole("textbox", { name: "Rename bookmark" });
    await user.clear(titleInput);
    await user.type(titleInput, "Preserved Note Marker{Enter}");

    await user.click(screen.getByRole("button", { name: "File" }));
    await user.click(screen.getByRole("menuitem", { name: "Save to PDF Overlay" }));
    await waitFor(() => {
      expect(fake.savedPdfOverlays).toHaveLength(1);
    });

    // External modification while open triggers the non-blocking conflict banner
    fake.triggerExternalPdfChange("C:/Docs/report.pdf");
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/report\.pdf was modified outside JazzDocs/i);
    expect(screen.getByText("Preserved Note Marker")).toBeInTheDocument();

    // Action 1: Embed to Copy saves an embedded copy
    await user.click(screen.getByRole("button", { name: "Embed to Copy" }));
    await waitFor(() => {
      expect(fake.savedPdfCopies).toHaveLength(1);
    });
    expect(fake.savedPdfCopies[0].outputPath).toBe("C:/Docs/report-conflict-copy.pdf");

    // Action 2: Keep Overlay reloads the modified PDF, rebinds the overlay hash, and dismisses the conflict banner
    await user.click(screen.getByRole("button", { name: "Keep Overlay" }));
    await waitFor(() => {
      expect(fake.keptPdfOverlays).toHaveLength(1);
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    });

    // Close PDF, modify externally while closed, and reopen -> conflict banner appears on open
    await user.keyboard("{Control>}w{/Control}");
    await screen.findByRole("button", { name: "Open Document" });
    fake.triggerExternalPdfChange("C:/Docs/report.pdf");

    await user.click(screen.getByRole("button", { name: "Open Document" }));
    const reopenAlert = await screen.findByRole("alert");
    expect(reopenAlert).toHaveTextContent(/report\.pdf was modified outside JazzDocs/i);
    expect(screen.getByText("Preserved Note Marker")).toBeInTheDocument();

    // Action 3: Clear Overlay deletes the overlay, reloads clean PDF, and dismisses the banner
    await user.click(screen.getByRole("button", { name: "Clear Overlay" }));
    await waitFor(() => {
      expect(fake.clearedPdfOverlays).toContain("C:/Docs/report.pdf");
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    });
    expect(screen.queryByText("Preserved Note Marker")).not.toBeInTheDocument();
  });

  it("does not persist an empty overlay when toggling Overlay Mode on a clean PDF and guards Ctrl+S during hash mismatch", async () => {
    const user = userEvent.setup();
    const fake = createFakeIpc({
      pdfs: {
        "C:/Docs/clean.pdf": {
          pages: [{ widthPt: 612, heightPt: 792, text: "Clean PDF Page 1" }],
          bookmarks: [],
          annotations: [],
        },
      },
      nextOpenPath: "C:/Docs/clean.pdf",
    });

    render(App, { props: { ipc: fake.ipc } });
    await screen.findByRole("button", { name: "Open Document" });
    await user.click(screen.getByRole("button", { name: "Open Document" }));
    await screen.findByTestId("pdf-viewer-viewport");

    // Toggling Overlay Mode ON on a clean PDF should not write an empty overlay file
    await user.click(screen.getByRole("button", { name: "File" }));
    await user.click(screen.getByRole("menuitemcheckbox", { name: /Overlay Mode/i }));
    expect(fake.savedPdfOverlays).toHaveLength(0);

    // Save an actual bookmark to create an overlay, then trigger an external hash mismatch
    await user.keyboard("{Control>}b{/Control}");
    await user.click(screen.getAllByRole("button", { name: "Add Bookmark" })[0]);
    await user.keyboard("{Control>}s{/Control}");
    await waitFor(() => {
      expect(fake.savedPdfOverlays).toHaveLength(1);
    });

    fake.triggerExternalPdfChange("C:/Docs/clean.pdf");
    await screen.findByText(/clean\.pdf was modified outside JazzDocs/i);

    // Ctrl+S and Save to PDF Overlay must not bypass the conflict banner
    await user.keyboard("{Control>}s{/Control}");
    expect(fake.savedPdfOverlays).toHaveLength(1);
    expect(fake.embeddedPdfDocuments).toHaveLength(0);
    expect(
      screen.getByText(/Choose what to do in the banner first/i),
    ).toBeInTheDocument();
  });
});

describe("PDF Document Viewer — external changes without a PDF Overlay", () => {
  async function openReport() {
    const user = userEvent.setup();
    const fake = createFakeIpc({
      pdfs: {
        "C:/Docs/report.pdf": {
          pages: [{ widthPt: 612, heightPt: 792, text: "Report Body" }],
          bookmarks: [],
          annotations: [],
        },
      },
      nextOpenPath: "C:/Docs/report.pdf",
    });
    const view = render(App, { props: { ipc: fake.ipc } });
    await user.click(screen.getByRole("button", { name: "Open Document" }));
    await screen.findByTestId("pdf-viewer-viewport");
    return { user, fake, view };
  }

  async function addBookmark(user: ReturnType<typeof userEvent.setup>) {
    await user.keyboard("{Control>}b{/Control}");
    await user.click(screen.getAllByRole("button", { name: "Add Bookmark" })[0]);
    await screen.findByRole("button", { name: "Rename Page 1" });
  }

  it("offers only Reload PDF when there is nothing to lose", async () => {
    const { user, fake } = await openReport();
    fake.triggerExternalPdfChange("C:/Docs/report.pdf");

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/report\.pdf was modified outside JazzDocs/i);
    expect(screen.queryByText(/PDF Overlay/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Embed to Copy" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Reload PDF" }));
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
  });

  it("asks before edits recovered after an unclean exit are saved into a newer PDF Document", async () => {
    const { user, fake, view } = await openReport();
    await addBookmark(user);
    await waitFor(() => {
      const tab = fake.recoverySnapshots.at(-1)?.tabs[0];
      expect(tab?.kind === "pdf" && tab.hasUnsavedChanges).toBe(true);
    });
    view.unmount();
    fake.triggerExternalPdfChange("C:/Docs/report.pdf");

    render(App, { props: { ipc: fake.ipc } });
    await screen.findByText(/report\.pdf was modified outside JazzDocs/i);
    await user.keyboard("{Control>}s{/Control}");
    expect(fake.embeddedPdfDocuments).toHaveLength(0);

    await user.click(screen.getByRole("button", { name: "Keep as Overlay" }));
    await waitFor(() => expect(fake.keptPdfOverlays).toHaveLength(1));
    expect(fake.keptPdfOverlays[0].data.bookmarks).toHaveLength(1);
  });

  it("refuses to embed until the user chooses, and can retry a failed reload with the edits kept", async () => {
    const { user, fake } = await openReport();
    await addBookmark(user);
    fake.triggerExternalPdfChange("C:/Docs/report.pdf");
    await screen.findByText(/was modified outside JazzDocs/i);

    await user.keyboard("{Control>}s{/Control}");
    expect(fake.embeddedPdfDocuments).toHaveLength(0);
    expect(screen.getByText(/Choose what to do in the banner/i)).toBeInTheDocument();

    fake.failNextPdfReload("The document is in use");
    await user.click(screen.getByRole("button", { name: "Reload PDF" }));
    await screen.findByText(/The document is in use/);
    expect(screen.getByRole("button", { name: "Rename Page 1" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Keep as Overlay" }));
    await waitFor(() => expect(fake.keptPdfOverlays).toHaveLength(1));
    expect(fake.keptPdfOverlays[0].data.bookmarks).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Rename Page 1" })).toBeInTheDocument();
    expect(screen.queryByText(/was modified outside JazzDocs/i)).not.toBeInTheDocument();
  });
});

describe("PDF Document Viewer — Editing Robustness Regressions", () => {
  it("switches between text blocks in Edit Text without wiping the new editor and shows hint when page has no text blocks", async () => {
    const user = userEvent.setup();
    const fake = createFakeIpc({
      pdfs: {
        "C:/Docs/multi.pdf": {
          pages: [
            {
              text: "Block Alpha\nBlock Beta",
              textBlocks: [
                {
                  objectIndex: 0,
                  pageIndex: 0,
                  text: "Block Alpha",
                  rect: { left: 0.1, top: 0.1, width: 0.4, height: 0.04 },
                  fontName: "Helvetica",
                  fontSizePt: 14,
                  isSubsetFont: false,
                  fallbackFont: "Helvetica",
                  color: "#000000",
                },
                {
                  objectIndex: 1,
                  pageIndex: 0,
                  text: "Block Beta",
                  rect: { left: 0.1, top: 0.2, width: 0.4, height: 0.04 },
                  fontName: "Helvetica",
                  fontSizePt: 14,
                  isSubsetFont: false,
                  fallbackFont: "Helvetica",
                  color: "#000000",
                },
              ],
            },
          ],
        },
        "C:/Docs/scanned.pdf": {
          pages: [{ text: "", textBlocks: [] }],
        },
      },
      nextOpenPath: "C:/Docs/multi.pdf",
    });

    render(App, { props: { ipc: fake.ipc } });
    await user.click(screen.getByRole("button", { name: "Open Document" }));
    await screen.findByTestId("pdf-viewer-viewport");

    await user.keyboard("{Control>}{Shift>}a{/Shift}{/Control}");
    await user.click(screen.getByRole("button", { name: "Edit Text" }));

    const blocks = await screen.findAllByTestId("pdf-text-block");
    await user.click(blocks[0]);
    const firstEditor = await screen.findByTestId("pdf-text-block-editor");
    await user.clear(firstEditor);
    await user.type(firstEditor, "Alpha Updated");

    // Click block 1 directly without clicking Apply first: must commit block 0 AND keep block 1 editor open
    const block1Btn = screen.getByRole("button", { name: /Edit text block: Block Beta/i });
    await user.click(block1Btn);

    await waitFor(() => {
      expect(fake.appliedPdfTextEdits).toHaveLength(1);
      expect(fake.appliedPdfTextEdits[0].textEdits).toEqual([
        { pageIndex: 0, objectIndex: 0, text: "Alpha Updated", originalText: "Block Alpha" },
      ]);
      expect(screen.getByTestId("pdf-text-block-editor")).toHaveValue("Block Beta");
    });

    // Opening a scanned PDF with 0 text blocks shows a clear guidance hint in Edit Text mode
    fake.triggerFileDrop(["C:/Docs/scanned.pdf"]);
    await waitFor(() => {
      expect(screen.getAllByRole("tab")).toHaveLength(2);
    });
    await user.click(screen.getByRole("tab", { name: /scanned\.pdf/i }));
    await user.keyboard("{Control>}{Shift>}a{/Shift}{/Control}");
    await user.click(screen.getByRole("button", { name: "Edit Text" }));
    expect(await screen.findByTestId("edit-text-empty-hint")).toBeInTheDocument();
  });

  it("preserves unsaved note draft when recoloring, keeps Brush clicks from opening underlying highlights, and styles/deletes Text Boxes", async () => {
    const user = userEvent.setup();
    const fake = createFakeIpc({
      pdfs: {
        "C:/Docs/review.pdf": {
          pages: [{ text: "Highlightable target sentence." }],
        },
      },
      nextOpenPath: "C:/Docs/review.pdf",
    });

    render(App, { props: { ipc: fake.ipc } });
    await user.click(screen.getByRole("button", { name: "Open Document" }));
    const spans = await screen.findAllByTestId("pdf-text-span");

    // Select text and highlight
    await user.click(screen.getByRole("switch", { name: "Edit Mode" }));
    selectTextSpan(spans[0]);
    await fireEvent.mouseUp(spans[0]);
    await user.click(screen.getByRole("button", { name: "Highlight" }));

    // Type note WITHOUT blurring, then click Recolor Sage — note draft must survive!
    const noteBox = await screen.findByRole("textbox", { name: "Annotation note" });
    await user.type(noteBox, "Keep this draft");
    await user.click(screen.getByRole("button", { name: "Recolor Sage" }));
    expect(screen.getByRole("textbox", { name: "Annotation note" })).toHaveValue(
      "Keep this draft",
    );

    // Switch to Highlight Brush and click on the existing highlight — popover must NOT open
    await user.click(screen.getByRole("button", { name: "Highlight Brush" }));
    expect(screen.queryByTestId("pdf-annotation-popover")).not.toBeInTheDocument();
    const existingHl = document.querySelector(
      '[data-annotation-kind="highlight"]',
    ) as HTMLElement;
    await fireEvent.click(existingHl);
    expect(screen.queryByTestId("pdf-annotation-popover")).not.toBeInTheDocument();

    // Place a Text Box, change its color & font size from the contextual bar, then delete via Delete key
    await user.click(screen.getByRole("button", { name: "Text Box" }));
    const page1 = document.querySelector('[data-testid="pdf-page"]') as HTMLElement;
    page1.getBoundingClientRect = () => new DOMRect(0, 0, 800, 1000);
    await fireEvent.click(page1, { clientX: 200, clientY: 300 });

    await user.click(screen.getByRole("button", { name: "Text Box color Crimson" }));
    await user.click(screen.getByRole("button", { name: "Text Box size 18pt" }));
    const tb = document.querySelector('[data-annotation-kind="textBox"]') as HTMLElement;
    expect(tb).toHaveAttribute("data-annotation-color", "#DC2626");

    // Blur textarea and press Delete key to delete selected Text Box
    (document.activeElement as HTMLElement | null)?.blur();
    await user.keyboard("{Delete}");
    expect(document.querySelector('[data-annotation-kind="textBox"]')).toBeNull();
  });

  it("supports Extra Thin Highlight Brush, Shift+drag straight lines, and attached section ribbon tabs", async () => {
    const user = userEvent.setup();
    const fake = createFakeIpc({
      pdfs: {
        "C:/Docs/ribbon.pdf": {
          pages: [{ text: "Straight highlight line test." }],
        },
      },
      nextOpenPath: "C:/Docs/ribbon.pdf",
    });

    render(App, { props: { ipc: fake.ipc } });
    await user.click(screen.getByRole("button", { name: "Open Document" }));
    await screen.findByTestId("pdf-viewer-viewport");

    await user.keyboard("{Control>}{Shift>}a{/Shift}{/Control}");
    await screen.findByTestId("pdf-annotation-strip");

    // Shallow ribbon has rounded group containers and hides contextual tab in idle Select mode
    expect(screen.getByTestId("ribbon-group-text")).toBeInTheDocument();
    expect(screen.getByTestId("ribbon-group-draw")).toBeInTheDocument();
    expect(screen.getByTestId("ribbon-group-insert")).toBeInTheDocument();
    expect(screen.getByTestId("ribbon-group-edit")).toBeInTheDocument();
    expect(screen.queryByTestId("pdf-tool-options-bar")).not.toBeInTheDocument();

    // Activating Highlight Brush attaches the options tab directly under DRAW with Extra Thin option
    await user.click(screen.getByRole("button", { name: "Highlight Brush" }));
    const drawTab = await screen.findByTestId("pdf-tool-options-bar");
    expect(drawTab).toHaveAttribute("data-attached-group", "draw");
    expect(screen.getByRole("button", { name: "Brush color Sage" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Brush color Fluorescent Pink" }));
    await user.click(screen.getByRole("button", { name: "Brush thickness Extra Thin" }));

    const page1 = document.querySelector('[data-testid="pdf-page"]') as HTMLElement;
    page1.getBoundingClientRect = () => new DOMRect(0, 0, 800, 1000);

    // Shift + drag across a line with small vertical wobble produces a perfectly flat 2-point straight stroke
    await fireEvent.mouseDown(page1, { button: 0, clientX: 80, clientY: 300, shiftKey: true });
    await fireEvent.mouseMove(window, { clientX: 300, clientY: 312, shiftKey: true });
    await fireEvent.mouseMove(window, { clientX: 560, clientY: 320, shiftKey: true });
    await fireEvent.mouseUp(window, { clientX: 560, clientY: 320, shiftKey: true });

    await user.keyboard("{Control>}s{/Control}");
    await waitFor(() => {
      expect(fake.embeddedPdfDocuments).toHaveLength(1);
    });
    const strokeAnnot = fake.embeddedPdfDocuments[0].data.annotations[0];
    expect(strokeAnnot.strokeWidth).toBe(6);
    expect(strokeAnnot.color).toBe("#FF3EB5");
    expect(strokeAnnot.opacity).toBe(0.75);
    expect(strokeAnnot.inkStrokes).toHaveLength(1);
    expect(strokeAnnot.inkStrokes![0]).toHaveLength(2);
    expect(strokeAnnot.inkStrokes![0][0].y).toBeCloseTo(0.3, 4);
    expect(strokeAnnot.inkStrokes![0][1].y).toBeCloseTo(0.3, 4);
    expect(strokeAnnot.inkStrokes![0][1].x).toBeCloseTo(0.7, 4);
  });
});

describe("PDF Document Viewer — Every Page Appears", () => {
  async function openPages(pages: Array<{ widthPt: number; heightPt: number; text: string }>) {
    const fake = createFakeIpc({
      pdfs: { "C:/Docs/mixed.pdf": { pages } },
      nextOpenPath: "C:/Docs/mixed.pdf",
    });
    return fake;
  }

  async function openDocument(fake: ReturnType<typeof createFakeIpc>) {
    render(App, { props: { ipc: fake.ipc } });
    await userEvent.setup().click(screen.getByRole("button", { name: "Open Document" }));
    await screen.findByTestId("pdf-viewer-viewport");
  }

  it("shows all visible pages when many small ones fit on the screen", async () => {
    // Pages of 60pt are 80px high, so about 12 of them are visible or close to it.
    const fake = await openPages(
      Array.from({ length: 12 }, (_, i) => ({ widthPt: 200 + i * 20, heightPt: 60, text: "" })),
    );
    await openDocument(fake);

    await waitFor(() => {
      const mounted = screen.getAllByTestId("pdf-page").length;
      expect(mounted).toBeGreaterThan(8);
      expect(screen.getAllByRole("img", { name: /^Page \d+ of 12/ })).toHaveLength(mounted);
    });
  });

  it("asks again for a page whose render was skipped while it is still visible", async () => {
    const fake = await openPages([
      { widthPt: 612, heightPt: 300, text: "One" },
      { widthPt: 400, heightPt: 300, text: "Two" },
    ]);
    const renderPage = fake.ipc.renderPdfPage.bind(fake.ipc);
    const pageText = fake.ipc.getPdfPageText.bind(fake.ipc);
    let skipped = false;
    let textSkipped = false;
    fake.ipc.renderPdfPage = async (docId, pageIndex, pixelWidth) => {
      if (pageIndex === 0 && !skipped) {
        skipped = true;
        throw new Error("PDF page render superseded");
      }
      return renderPage(docId, pageIndex, pixelWidth);
    };
    fake.ipc.getPdfPageText = async (docId, pageIndex) => {
      if (pageIndex === 0 && !textSkipped) {
        textSkipped = true;
        throw new Error("PDF page text extraction superseded");
      }
      return pageText(docId, pageIndex);
    };
    await openDocument(fake);

    expect(await screen.findByRole("img", { name: /Page 1 of 2/ })).toBeInTheDocument();
    expect(await screen.findByText("One")).toBeInTheDocument();
  });

  it("does not keep asking for a page that cannot be rendered", async () => {
    const fake = await openPages([{ widthPt: 612, heightPt: 300, text: "One" }]);
    let attempts = 0;
    fake.ipc.renderPdfPage = async () => {
      attempts += 1;
      throw new Error("Failed to render page 0");
    };
    await openDocument(fake);
    await waitFor(() => expect(attempts).toBeGreaterThan(0));
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(attempts).toBe(1);
  });
});

describe("PDF Document Viewer — Marked Text on Rotated Pages", () => {
  it("draws underlines and strikethroughs along the text", async () => {
    const mark = (id: string, kind: "underline" | "strikethrough", textRotation?: number) => ({
      id, kind, pageIndex: 0, color: "#3B82F6", quotedText: id, note: "", textRotation,
      rects: [{ left: 0.5, top: 0.1, width: 0.03, height: 0.4 }],
    });
    const fake = createFakeIpc({
      pdfs: {
        "C:/Docs/rotated.pdf": {
          pages: [{ widthPt: 792, heightPt: 612, rotationDegrees: 90, text: "" }],
          annotations: [
            mark("upright", "underline"),
            mark("down", "underline", 90),
            mark("over", "underline", 180),
            mark("up", "underline", 270),
            mark("struck", "strikethrough", 90),
          ],
        },
      },
      nextOpenPath: "C:/Docs/rotated.pdf",
    });
    render(App, { props: { ipc: fake.ipc } });
    await userEvent.setup().click(screen.getByRole("button", { name: "Open Document" }));

    // The line goes where the foot of the letters is.
    const line = async (id: string) => (await screen.findByRole("button", { name: `Underline: ${id}` })).style;
    expect((await line("upright")).borderBottomWidth).toBe("2px");
    expect((await line("down")).borderLeftWidth).toBe("2px");
    expect((await line("over")).borderTopWidth).toBe("2px");
    expect((await line("up")).borderRightWidth).toBe("2px");
    const struck = screen.getByRole("button", { name: "Strikethrough: struck" });
    expect(struck.querySelector("span")!.className).toContain("w-[2px]");
  });
});

describe("PDF Document Viewer — Highlight Brush Opacity Drag Undo", () => {
  it("previews opacity live while dragging and commits a single undo step on release", async () => {
    const fake = createFakeIpc({
      pdfs: {
        "C:/Docs/brush.pdf": {
          pages: [{ widthPt: 612, heightPt: 792, text: "Brush sample" }],
          annotations: [
            {
              id: "brush-1",
              kind: "ink",
              pageIndex: 0,
              color: "#FFF000",
              opacity: 0.45,
              strokeWidth: 16,
              rects: [{ left: 0.2, top: 0.2, width: 0.4, height: 0.05 }],
              inkStrokes: [
                [
                  { x: 0.2, y: 0.22 },
                  { x: 0.6, y: 0.22 },
                ],
              ],
              quotedText: "",
              note: "",
            },
          ],
        },
      },
      nextOpenPath: "C:/Docs/brush.pdf",
    });

    const user = userEvent.setup();
    render(App, { props: { ipc: fake.ipc } });
    await user.click(screen.getByRole("button", { name: "Open Document" }));
    await screen.findByTestId("pdf-viewer-viewport");

    const strokeGroup = await screen.findByRole("button", { name: /Highlight Brush/i });
    await user.click(strokeGroup);

    const slider = await screen.findByRole("slider", { name: "Selected brush opacity" });
    const visiblePath = () => strokeGroup.querySelector('path[pointer-events="none"]');

    expect(visiblePath()?.getAttribute("stroke-opacity")).toBe("0.45");

    // Drag across multiple ticks: live preview updates without pushing undo steps.
    for (const next of ["50", "60", "70", "80"]) {
      await fireEvent.input(slider, { target: { value: next } });
    }
    expect(visiblePath()?.getAttribute("stroke-opacity")).toBe("0.8");
    expect(screen.getByText("80%")).toBeInTheDocument();

    // Release slider: commits exactly one undo step.
    await fireEvent.change(slider, { target: { value: "80" } });
    expect(visiblePath()?.getAttribute("stroke-opacity")).toBe("0.8");

    // One Ctrl+Z restores the original opacity (0.45) rather than stepping through 70/60/50.
    await user.keyboard("{Control>}z{/Control}");
    await waitFor(() => {
      expect(visiblePath()?.getAttribute("stroke-opacity")).toBe("0.45");
      expect(screen.getByText("45%")).toBeInTheDocument();
    });
  });
});
