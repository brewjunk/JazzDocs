import { fireEvent, render, screen, waitFor, within } from "@testing-library/svelte";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import App from "./App.svelte";
import { FLUORESCENT_BRUSH_OPACITY, FLUORESCENT_PALETTE } from "./lib/pdfAnnotations";
import { createFakeIpc, type FakeIpcController, type FakeIpcOptions } from "./test/fakeIpc";

const BOOK = "C:/Docs/textbook.pdf";
const SECOND = "C:/Docs/second.pdf";

function pages(count: number) {
  return Array.from({ length: count }, (_, i) => ({
    widthPt: 595,
    heightPt: 842,
    text: `Page ${i + 1} content`,
  }));
}

async function openBook(count = 600, options: Partial<FakeIpcOptions> = {}) {
  const fake = createFakeIpc({
    pdfs: { [BOOK]: { pages: pages(count) }, [SECOND]: { pages: pages(3) } },
    nextOpenPath: BOOK,
    ...options,
  });
  render(App, { props: { ipc: fake.ipc } });
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Open Document" }));
  await screen.findByTestId("pdf-scroll-container");
  return { fake, user };
}

async function read(user: ReturnType<typeof userEvent.setup>) {
  await user.keyboard("{Control>}{Shift>}r{/Shift}{/Control}");
  return screen.findByTestId("reading-mode");
}

function shownPages(): number[] {
  return within(screen.getByTestId("reading-mode"))
    .getAllByTestId("pdf-page")
    .map((page) => Number(page.dataset.pageIndex) + 1);
}

async function expectPages(expected: number[]) {
  await waitFor(() => {
    expect(shownPages()).toEqual(expected);
    expect(screen.getByTestId("reading-mode").dataset.turning).toBe("false");
  });
}

function swipe(from: number, to: number) {
  const book = screen.getByTestId("reading-mode");
  const at = (type: string, x: number) =>
    fireEvent(
      book,
      Object.assign(new MouseEvent(type, { bubbles: true, clientX: x, clientY: 400, button: 0 }), {
        pointerId: 1,
      }),
    );
  return (async () => {
    await at("pointerdown", from);
    await at("pointermove", from + (to - from) / 2);
    await at("pointermove", to);
    return () => at("pointerup", to);
  })();
}

function mockPageSize(): HTMLElement {
  const page = within(screen.getByTestId("reading-mode")).getAllByTestId("pdf-page")[0]!;
  page.getBoundingClientRect = () => new DOMRect(0, 0, 600, 850);
  return page;
}

async function paint(page: HTMLElement, y: number) {
  await fireEvent.mouseDown(page, { button: 0, clientX: 60, clientY: y });
  await fireEvent.mouseMove(window, { clientX: 300, clientY: y });
  await fireEvent.mouseUp(window, { clientX: 300, clientY: y });
}

beforeEach(() => {
  window.localStorage.clear();
  window.localStorage.setItem("jazzdocs.seenPdfAnnotateTip", "1");
  window.localStorage.setItem("jazzdocs.hideEditModeGuide", "1");
  window.localStorage.setItem("jazzdocs.seenReadingModeTip", "1");
});

describe("Reading Mode — the question when a PDF Document opens", () => {
  it("opens in the normal view and asks, one question at a time", async () => {
    const { user } = await openBook();
    const banner = await screen.findByTestId("reading-mode-banner");
    expect(screen.queryByTestId("reading-mode")).not.toBeInTheDocument();
    expect(screen.queryByTestId("default-app-banner")).not.toBeInTheDocument();

    await user.click(within(banner).getByRole("button", { name: "Normal View" }));
    expect(screen.queryByTestId("reading-mode-banner")).not.toBeInTheDocument();
    expect(screen.queryByTestId("reading-mode")).not.toBeInTheDocument();
    expect(screen.getByTestId("default-app-banner")).toBeInTheDocument();
  });

  it("starts Reading Mode from the question, in full screen", async () => {
    const { fake, user } = await openBook();
    const banner = await screen.findByTestId("reading-mode-banner");
    await user.click(within(banner).getByRole("button", { name: "Reading Mode" }));
    await expectPages([1]);
    expect(fake.fullscreenStates).toEqual([true]);
    expect(screen.queryByRole("navigation", { name: "Application menu" })).not.toBeInTheDocument();
  });

  it("can be turned off, and on again in the View menu", async () => {
    const { fake, user } = await openBook();
    await user.click(await screen.findByRole("button", { name: "Don't ask again" }));
    fake.setNextOpenPath(SECOND);
    await user.keyboard("{Control>}o{/Control}");
    await screen.findByRole("button", { name: "Close second.pdf" });
    expect(screen.queryByTestId("reading-mode-banner")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "View" }));
    const offer = screen.getByRole("menuitemcheckbox", { name: "Offer Reading Mode" });
    expect(offer).toHaveAttribute("aria-checked", "false");
    await user.click(offer);
    expect(window.localStorage.getItem("jazzdocs.hideReadingModePrompt")).toBeNull();
  });

  it("does not ask about a PDF Document that comes back with the last Session", async () => {
    const fake = createFakeIpc({
      pdfs: { [BOOK]: { pages: pages(4) } },
      initialReopenLastSession: true,
      initialSession: { openPaths: [BOOK], activePath: BOOK },
    });
    render(App, { props: { ipc: fake.ipc } });
    await screen.findByTestId("pdf-scroll-container");
    expect(screen.queryByTestId("reading-mode-banner")).not.toBeInTheDocument();
  });

  it("asks about a locked PDF Document once it is unlocked", async () => {
    const fake = createFakeIpc({
      pdfs: { [BOOK]: { pages: pages(4), password: "secret" } },
      nextOpenPath: BOOK,
    });
    render(App, { props: { ipc: fake.ipc } });
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Open Document" }));
    const password = await screen.findByLabelText("PDF password");
    expect(await screen.findByTestId("default-app-banner")).toBeInTheDocument();
    expect(screen.queryByTestId("reading-mode-banner")).not.toBeInTheDocument();

    await user.type(password, "wrong{Enter}");
    await screen.findByText(/Incorrect password/);
    expect(screen.queryByTestId("reading-mode-banner")).not.toBeInTheDocument();

    await user.clear(password);
    await user.type(password, "secret{Enter}");
    const banner = await screen.findByTestId("reading-mode-banner");
    expect(screen.queryByTestId("default-app-banner")).not.toBeInTheDocument();

    await user.click(within(banner).getByRole("button", { name: "Normal View" }));
    expect(screen.queryByTestId("reading-mode-banner")).not.toBeInTheDocument();
    expect(screen.getByTestId("default-app-banner")).toBeInTheDocument();
  });

  it("does not ask after unlocking a PDF Document that comes back with the last Session", async () => {
    const fake = createFakeIpc({
      pdfs: { [BOOK]: { pages: pages(4), password: "secret" } },
      initialReopenLastSession: true,
      initialSession: { openPaths: [BOOK], activePath: BOOK },
    });
    render(App, { props: { ipc: fake.ipc } });
    await userEvent.setup().type(await screen.findByLabelText("PDF password"), "secret{Enter}");
    await screen.findByTestId("pdf-scroll-container");
    expect(screen.queryByTestId("reading-mode-banner")).not.toBeInTheDocument();
  });
});

describe("Reading Mode — turning pages", () => {
  it("shows the cover alone, then two pages at a time, with the arrow keys", async () => {
    const { user } = await openBook(5);
    await read(user);
    await expectPages([1]);
    await user.keyboard("{ArrowRight}");
    await expectPages([2, 3]);
    await user.keyboard("{ArrowRight}");
    await expectPages([4, 5]);
    await user.keyboard("{ArrowRight}");
    await user.keyboard("{ArrowLeft}");
    await expectPages([2, 3]);
  });

  it("fades without moving the pages, also to and from the cover", async () => {
    const { user } = await openBook();
    await read(user);
    await expectPages([1]);
    const root = screen.getByTestId("reading-mode");
    const seen: Array<{ pages: string; position: string; opacity: number }> = [];
    const look = () => {
      const book = screen.getByTestId("reading-book");
      const elements = within(book).getAllByTestId("pdf-page");
      const position = [book, ...elements]
        .map(({ style }) => `${style.transform} ${style.left} ${style.top}`)
        .join();
      const opacity = Number(book.style.opacity) * Number(elements[0]!.style.opacity);
      seen.push({ pages: shownPages().join(), position, opacity });
    };
    const observer = new MutationObserver(look);
    observer.observe(root, { attributes: true, childList: true, subtree: true });
    for (const [key, expected] of [
      ["{ArrowRight}", [2, 3]],
      ["{ArrowRight}", [4, 5]],
      ["{ArrowLeft}", [2, 3]],
      ["{ArrowLeft}", [1]],
    ] as const) {
      await user.keyboard(key);
      await expectPages([...expected]);
    }
    observer.disconnect();
    expect(seen.some(({ opacity }) => opacity > 0 && opacity < 1)).toBe(true);
    // Each spread was only ever seen in one place.
    const places = new Set(seen.map(({ pages, position }) => `${pages}: ${position}`));
    expect(places.size).toBe(3);
  });

  it("does not lose quick key presses", async () => {
    const { user } = await openBook();
    await read(user);
    await expectPages([1]);
    await user.keyboard("{ArrowRight}".repeat(6));
    await expectPages([12, 13]);
  });

  it("turns when dragged across, and falls back when let go early", async () => {
    const { user } = await openBook();
    await read(user);
    await expectPages([1]);
    await user.keyboard("{ArrowRight}");
    await expectPages([2, 3]);

    const letGoLate = await swipe(900, 200);
    await letGoLate();
    await expectPages([4, 5]);

    const letGoEarly = await swipe(900, 850);
    await new Promise((resolve) => setTimeout(resolve, 120));
    await letGoEarly();
    await expectPages([4, 5]);
  });

  it("only loads the pages nearby", async () => {
    const { fake, user } = await openBook();
    await waitFor(() => expect(fake.renderedPdfPages.length).toBeGreaterThan(0));
    const before = fake.renderedPdfPages.length;
    await read(user);
    await waitFor(() => {
      const loaded = fake.renderedPdfPages.slice(before).map((r) => r.pageIndex);
      expect(loaded).toEqual([0, 1, 2]);
    });
  });
});

describe("Reading Mode — going to a page", () => {
  it.each([
    ["350", [350, 351], "350–351 of 600"],
    ["9999", [600], "600 of 600"],
  ])("goes straight to page %s", async (typed, expected, label) => {
    const { fake, user } = await openBook();
    await read(user);
    await expectPages([1]);
    await user.click(screen.getByTestId("reading-page-label"));
    const input = screen.getByLabelText("Go to page");
    await user.clear(input);
    await user.type(input, `${typed}{Enter}`);
    await expectPages(expected);
    expect(screen.getByTestId("reading-page-label")).toHaveTextContent(label);
    const between = fake.renderedPdfPages.filter((r) => r.pageIndex > 10 && r.pageIndex < 340);
    expect(between).toEqual([]);
  });
});

describe("Reading Mode — while JazzDocs asks something", () => {
  it("does not cover the Close JazzDocs question, by key, menu or banner", async () => {
    const { fake, user } = await openBook(5);
    const banner = await screen.findByTestId("reading-mode-banner");
    await user.click(screen.getByRole("button", { name: "File" }));
    await user.click(screen.getByRole("menuitem", { name: "Close JazzDocs" }));
    const question = await screen.findByTestId("close-app-modal");

    await user.keyboard("{Control>}{Shift>}r{/Shift}{/Control}");
    await user.click(within(banner).getByRole("button", { name: "Reading Mode" }));
    await user.click(screen.getByRole("button", { name: "View" }));
    await user.click(screen.getByRole("menuitem", { name: /^Reading Mode/ }));
    expect(question).toBeInTheDocument();
    expect(screen.queryByTestId("reading-mode")).not.toBeInTheDocument();
    expect(fake.fullscreenStates).toEqual([]);

    await user.click(within(question).getByRole("button", { name: "No" }));
    await read(user);
    await expectPages([1]);
  });

  it("says why it does not start after a change on disk, and starts once that is resolved", async () => {
    const { fake, user } = await openBook(5);
    const banner = await screen.findByTestId("reading-mode-banner");
    fake.triggerExternalPdfChange(BOOK);
    await screen.findByText(/was modified outside JazzDocs/);
    await user.click(within(banner).getByRole("button", { name: "Reading Mode" }));
    expect(screen.getByText(/Choose what to do in the banner first/)).toBeInTheDocument();
    expect(screen.queryByTestId("reading-mode")).not.toBeInTheDocument();
    expect(fake.fullscreenStates).toEqual([]);

    await user.click(screen.getByRole("button", { name: "Reload PDF" }));
    await waitFor(() =>
      expect(screen.queryByText(/was modified outside JazzDocs/)).not.toBeInTheDocument(),
    );
    expect(screen.queryByText(/Choose what to do in the banner first/)).not.toBeInTheDocument();
    await user.click(
      within(screen.getByTestId("reading-mode-banner")).getByRole("button", { name: "Reading Mode" }),
    );
    await expectPages([1]);
    expect(fake.fullscreenStates).toEqual([true]);
  });

  it.each(["the key", "the question", "the View menu"])(
    "keeps text being typed when it is started with %s",
    async (way) => {
      const { user } = await openBook(5);
      const banner = await screen.findByTestId("reading-mode-banner");
      await user.keyboard("{Control>}b{/Control}");
      await user.click(screen.getAllByRole("button", { name: "Add Bookmark" })[0]!);
      await user.dblClick(await screen.findByText("Page 1"));
      const input = screen.getByRole("textbox", { name: /bookmark/i });
      await user.clear(input);
      await user.type(input, "Chapter One");
      if (way === "the key") {
        await user.keyboard("{Control>}{Shift>}r{/Shift}{/Control}");
      } else if (way === "the question") {
        // Without the focus change that a real click brings, which keeps the text by itself.
        await fireEvent.click(within(banner).getByRole("button", { name: "Reading Mode" }));
      } else {
        await fireEvent.click(screen.getByRole("button", { name: "View" }));
        await fireEvent.click(screen.getByRole("menuitem", { name: /^Reading Mode/ }));
      }
      await screen.findByTestId("reading-mode");
      await user.keyboard("{Escape}");
      expect(await screen.findByText("Chapter One")).toBeInTheDocument();
    },
  );
});

describe("Reading Mode — leaving", () => {
  it("returns to the normal view on the same page with Esc", async () => {
    const { fake, user } = await openBook();
    await read(user);
    await expectPages([1]);
    await user.keyboard("{ArrowRight}{ArrowRight}");
    await expectPages([4, 5]);
    await user.keyboard("{Escape}");
    expect(screen.queryByTestId("reading-mode")).not.toBeInTheDocument();
    expect(fake.fullscreenStates).toEqual([true, false]);
    await waitFor(() => expect(screen.getByLabelText("Current page")).toHaveValue("4"));
  });

  it("starts with the switch in the titlebar, and exits with the book icon", async () => {
    const { fake, user } = await openBook(5);
    await user.click(screen.getByRole("switch", { name: "Reading Mode" }));
    await expectPages([1]);
    await user.keyboard("{ArrowRight}");
    await expectPages([2, 3]);
    await user.click(screen.getByRole("button", { name: "Exit Reading Mode" }));
    expect(screen.queryByTestId("reading-mode")).not.toBeInTheDocument();
    expect(fake.fullscreenStates).toEqual([true, false]);
    await waitFor(() => expect(screen.getByLabelText("Current page")).toHaveValue("2"));
    expect(screen.getByRole("switch", { name: "Reading Mode" })).not.toBeChecked();

    await user.keyboard("{Control>}{Shift>}m{/Shift}{/Control}");
    expect(screen.getByRole("switch", { name: "Reading Mode" })).toBeDisabled();
    await user.keyboard("{Control>}n{/Control}");
    await waitFor(() =>
      expect(screen.queryByRole("switch", { name: "Reading Mode" })).not.toBeInTheDocument(),
    );
  });

  it("can fill the window instead of the screen, and remembers it", async () => {
    const { fake, user } = await openBook();
    await read(user);
    await expectPages([1]);
    expect(screen.queryByTestId("reading-drag-strip")).not.toBeInTheDocument();
    await user.keyboard("{F11}");
    expect(fake.fullscreenStates).toEqual([true, false]);
    expect(screen.getByTestId("reading-mode")).toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Application menu" })).not.toBeInTheDocument();
    // Without the titlebar, the user still has to be able to move and minimize the window.
    expect(screen.getByTestId("reading-drag-strip")).toHaveAttribute("data-tauri-drag-region");
    expect(screen.getByRole("button", { name: "Minimize" })).toBeInTheDocument();

    await user.keyboard("{Escape}");
    await read(user);
    await expectPages([1]);
    expect(fake.fullscreenStates).toEqual([true, false]);
    await user.click(screen.getByRole("button", { name: "Read in full screen (F11)" }));
    expect(fake.fullscreenStates).toEqual([true, false, true]);
  });

  it("says in words how to go on in a window", async () => {
    const { fake, user } = await openBook();
    await read(user);
    await expectPages([1]);
    const button = screen.getByRole("button", { name: "Windowed Reading Mode" });
    expect(button).toHaveTextContent("Windowed Reading Mode");
    await user.click(button);
    expect(fake.fullscreenStates).toEqual([true, false]);
    expect(screen.getByTestId("reading-mode")).toBeInTheDocument();
    expect(button).not.toBeInTheDocument();
  });

  it("fits the pages again when the window changes size", async () => {
    const { user } = await openBook();
    await read(user);
    await expectPages([1]);
    await user.keyboard("{ArrowRight}");
    await expectPages([2, 3]);
    const size = () => {
      const [page] = within(screen.getByTestId("reading-mode")).getAllByTestId("pdf-page");
      return { width: parseFloat(page!.style.width), height: parseFloat(page!.style.height) };
    };
    const before = size();
    const [width, height] = [window.innerWidth, window.innerHeight];
    try {
      Object.assign(window, { innerWidth: 700, innerHeight: 500 });
      await fireEvent(window, new Event("resize"));
      const after = size();
      expect(after.width * 2).toBeLessThanOrEqual(700);
      expect(after.height).toBeLessThan(before.height);
      expect(after.width / after.height).toBeCloseTo(before.width / before.height, 1);
      expect(shownPages()).toEqual([2, 3]);
    } finally {
      Object.assign(window, { innerWidth: width, innerHeight: height });
    }
  });

  it("explains itself once, and Esc closes the card first", async () => {
    window.localStorage.removeItem("jazzdocs.seenReadingModeTip");
    const { user } = await openBook();
    await read(user);
    expect(screen.getByTestId("reading-mode-tip")).toHaveTextContent("Ctrl+Shift+A");
    await user.keyboard("{Escape}");
    expect(screen.queryByTestId("reading-mode-tip")).not.toBeInTheDocument();
    expect(screen.getByTestId("reading-mode")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await read(user);
    expect(screen.queryByTestId("reading-mode-tip")).not.toBeInTheDocument();
    expect(screen.getByText(/to exit full screen/)).toBeInTheDocument();
  });

  it("ends when the PDF Document has changed on disk", async () => {
    const { fake, user } = await openBook();
    await user.keyboard("{Control>}{Shift>}a{/Shift}{/Control}");
    await read(user);
    await expectPages([1]);
    fake.triggerExternalPdfChange(BOOK);
    await waitFor(() => expect(screen.queryByTestId("reading-mode")).not.toBeInTheDocument());
  });

  it("ends when the user closes the PDF Document", async () => {
    const { fake, user } = await openBook();
    await read(user);
    await expectPages([1]);
    await user.keyboard("{Control>}w{/Control}");
    await waitFor(() => expect(screen.queryByTestId("reading-mode")).not.toBeInTheDocument());
    expect(fake.fullscreenStates.at(-1)).toBe(false);
  });

  it("shows the other PDF Document when the user closes the one they read", async () => {
    const { fake, user } = await openBook();
    fake.setNextOpenPath(SECOND);
    await user.keyboard("{Control>}o{/Control}");
    await screen.findByRole("button", { name: "Close second.pdf" });
    await user.click(screen.getByText("textbook.pdf"));
    await read(user);
    await expectPages([1]);
    await user.keyboard("{Control>}w{/Control}");
    await waitFor(() => expect(screen.queryByTestId("reading-mode")).not.toBeInTheDocument());
    expect(await screen.findByRole("img", { name: "Page 1 of 3" })).toBeInTheDocument();
  });

  it("never lets a key reload the app, in any view", async () => {
    const { user } = await openBook();
    const isStopped = (init: KeyboardEventInit) => {
      const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
      document.body.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(isStopped({ key: "r", ctrlKey: true })).toBe(true);
    expect(isStopped({ key: "F5" })).toBe(true);
    await read(user);
    expect(isStopped({ key: "r", ctrlKey: true })).toBe(true);
    expect(isStopped({ key: "F5" })).toBe(true);
    expect(screen.getByTestId("reading-mode")).toBeInTheDocument();
  });

  it("takes no keys while the window finishes its saves before closing", async () => {
    const { fake, user } = await openBook();
    let finishWrites!: () => void;
    const writes = new Promise<void>((resolve) => {
      finishWrites = resolve;
    });
    fake.ipc.markCleanShutdown = () => writes;
    await read(user);
    await expectPages([1]);
    expect(await fake.triggerWindowCloseRequest()).toBe(false);
    await screen.findByText("Finishing saves before closing…");

    const isStopped = (init: KeyboardEventInit) =>
      !document.body.dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }),
      );
    expect(isStopped({ key: "F5" })).toBe(true);
    expect(isStopped({ key: "F5", ctrlKey: true })).toBe(true);
    expect(isStopped({ key: "r", ctrlKey: true })).toBe(true);
    expect(isStopped({ key: "R", ctrlKey: true, shiftKey: true })).toBe(true);

    await user.keyboard("{ArrowRight}{Escape}{F1}");
    await new Promise((resolve) => setTimeout(resolve, 50));
    await expectPages([1]);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(fake.windowActions).not.toContain("close");

    finishWrites();
    await waitFor(() => expect(fake.windowActions).toContain("close"));
  });
});

describe("Reading Mode — highlighting", () => {
  it("paints in fluorescent colors, and saves the strokes to the PDF Document", async () => {
    const { fake, user } = await openBook(5);
    await read(user);
    await expectPages([1]);
    expect(screen.queryByTestId("reading-tools")).not.toBeInTheDocument();
    await user.keyboard("{Control>}{Shift>}a{/Shift}{/Control}");
    const tools = within(screen.getByTestId("reading-tools"));
    expect(tools.getAllByRole("button").map((button) => button.title)).toEqual([
      ...FLUORESCENT_PALETTE.map((color) => color.name),
      "Eraser",
      "",
    ]);

    await paint(mockPageSize(), 100);
    await user.keyboard("{Control>}s{/Control}");
    await user.click(await screen.findByRole("button", { name: "Edit Original" }));
    await read(user);
    await expectPages([1]);
    await user.keyboard("{Control>}{Shift>}a{/Shift}{/Control}");

    const page = mockPageSize();
    await user.click(screen.getByRole("button", { name: "Brush color Fluorescent Pink" }));
    await paint(page, 200);
    await paint(page, 300);
    await user.keyboard("{Control>}z{/Control}");
    await user.keyboard("{Control>}s{/Control}");
    await waitFor(() => expect(fake.embeddedPdfDocuments).toHaveLength(1));
    const painted = fake.embeddedPdfDocuments[0]!.data.annotations;
    expect(painted.map(({ kind, color, opacity }) => ({ kind, color, opacity }))).toEqual([
      { kind: "ink", color: "#F5FF00", opacity: FLUORESCENT_BRUSH_OPACITY },
      { kind: "ink", color: "#FF3EB5", opacity: FLUORESCENT_BRUSH_OPACITY },
    ]);

    // Saving does not take the brush away.
    await paint(mockPageSize(), 400);
    expect(document.querySelectorAll('[data-annotation-kind="ink"]')).toHaveLength(3);
  });

  it("has no text to select, and leaves Edit Mode with Reading Mode", async () => {
    const { user } = await openBook(5);
    expect(await screen.findByText("Page 1 content")).toBeInTheDocument();
    await read(user);
    await expectPages([1]);
    await user.keyboard("{Control>}{Shift>}a{/Shift}{/Control}");
    await paint(mockPageSize(), 100);
    expect(screen.queryByTestId("pdf-text-layer")).not.toBeInTheDocument();
    await user.keyboard("{ArrowRight}");
    await expectPages([2, 3]);
    await user.keyboard("{ArrowLeft}");
    await expectPages([1]);

    await user.keyboard("{Escape}");
    expect(
      await screen.findByRole("button", { name: "Highlight Brush on page 1" }),
    ).toBeInTheDocument();
    expect(await screen.findByText("Page 1 content")).toBeInTheDocument();
    expect(screen.queryByTestId("pdf-annotation-strip")).not.toBeInTheDocument();
  });
});

describe("Reading Mode — the size and opacity of the brush", () => {
  it("change the next stroke only, and undo still works after a slider was used", async () => {
    const { user } = await openBook(5);
    await read(user);
    await expectPages([1]);
    await user.keyboard("{Control>}{Shift>}a{/Shift}{/Control}");
    await paint(mockPageSize(), 100);
    const size = screen.getByRole("slider", { name: "Brush size" });
    const opacity = screen.getByRole("slider", { name: "Brush opacity" });
    await fireEvent.input(size, { target: { value: "30" } });
    await fireEvent.input(opacity, { target: { value: "40" } });
    await user.click(screen.getByRole("button", { name: "Brush color Fluorescent Pink" }));
    await paint(mockPageSize(), 200);

    const strokes = () => [...document.querySelectorAll<SVGElement>('[data-annotation-kind="ink"]')];
    expect(strokes().map((stroke) => stroke.dataset.strokeWidth)).toEqual(["16", "30"]);
    expect(strokes()[1]!.querySelector("path[stroke-opacity]")).toHaveAttribute(
      "stroke-opacity",
      "0.4",
    );

    size.focus();
    await user.keyboard("{ArrowRight}");
    await expectPages([1]);
    await user.keyboard("{Control>}z{/Control}");
    expect(strokes()).toHaveLength(1);
    await fireEvent.pointerUp(size);
    await user.keyboard("{ArrowRight}");
    await expectPages([2, 3]);
  });
});

describe("Reading Mode — the eraser", () => {
  const visible = () => document.querySelectorAll('[data-annotation-kind="ink"] path[stroke-opacity]');

  async function rub(page: HTMLElement, from: [number, number], to: [number, number]) {
    await fireEvent.mouseDown(page, { button: 0, clientX: from[0], clientY: from[1] });
    await fireEvent.mouseMove(window, { clientX: to[0], clientY: to[1] });
  }

  it("rubs out a part of a stroke in one undo step, and all of it when asked to", async () => {
    const { user } = await openBook(5);
    await read(user);
    await expectPages([1]);
    await user.keyboard("{Control>}{Shift>}a{/Shift}{/Control}");
    const page = mockPageSize();
    await paint(page, 100);
    await user.click(screen.getByRole("button", { name: "Eraser" }));
    expect(page).toHaveClass("cursor-eraser");

    await rub(page, [180, 60], [180, 140]);
    // Shown while the user still rubs.
    expect(visible()).toHaveLength(2);
    await fireEvent.mouseUp(window);
    expect(visible()).toHaveLength(2);
    await user.keyboard("{Control>}z{/Control}");
    expect(visible()).toHaveLength(1);

    await rub(page, [50, 100], [310, 100]);
    await fireEvent.mouseUp(window);
    expect(visible()).toHaveLength(0);
    await user.keyboard("{Control>}z{/Control}");
    expect(visible()).toHaveLength(1);

    // Touching nothing is no undo step, so this undo takes back the stroke.
    await rub(page, [60, 500], [300, 500]);
    await fireEvent.mouseUp(window);
    await user.keyboard("{Control>}z{/Control}");
    expect(visible()).toHaveLength(0);

    await user.click(screen.getByRole("button", { name: "Brush color Fluorescent Pink" }));
    expect(page).toHaveClass("cursor-highlighter");
  });

  it("does not rub along the edge while the cursor is beside the page", async () => {
    const { user } = await openBook(5);
    await read(user);
    await expectPages([1]);
    await user.keyboard("{Control>}{Shift>}a{/Shift}{/Control}");
    const page = mockPageSize();
    await fireEvent.mouseDown(page, { button: 0, clientX: 595, clientY: 100 });
    await fireEvent.mouseMove(window, { clientX: 595, clientY: 400 });
    await fireEvent.mouseUp(window);
    await user.click(screen.getByRole("button", { name: "Eraser" }));
    await rub(page, [500, 50], [700, 50]);
    await fireEvent.mouseMove(window, { clientX: 700, clientY: 450 });
    await fireEvent.mouseUp(window);
    expect(visible()).toHaveLength(1);
    // Still the straight line that was painted.
    expect(visible()[0]!.getAttribute("d")).toMatch(/^M \S+ \S+ L \S+ \S+$/);
  });

  it("leaves pen strokes and Highlights alone", async () => {
    const rect = { left: 0.1, top: 0.1, width: 0.4, height: 0.04 };
    const mark = { pageIndex: 0, rects: [rect], color: "#18181B", quotedText: "", note: "" };
    const inkStrokes = [[{ x: 0.1, y: 0.12 }, { x: 0.5, y: 0.12 }]];
    const { user } = await openBook(5, {
      pdfs: {
        [BOOK]: {
          pages: pages(5),
          annotations: [
            { ...mark, id: "annot-p0-0", kind: "highlight" },
            { ...mark, id: "annot-p0-1", kind: "ink", inkStrokes, strokeWidth: 2 },
            { ...mark, id: "annot-p0-2", kind: "ink", inkStrokes, strokeWidth: 16, opacity: 0.4 },
          ],
        },
      },
    });
    await read(user);
    await expectPages([1]);
    await user.keyboard("{Control>}{Shift>}a{/Shift}{/Control}");
    await user.click(screen.getByRole("button", { name: "Eraser" }));
    await rub(mockPageSize(), [40, 102], [320, 102]);
    await fireEvent.mouseUp(window);
    expect(
      screen.getAllByTestId("pdf-annotation").map((el) => el.dataset.annotationId).sort(),
    ).toEqual(["annot-p0-0", "annot-p0-1"]);
  });
});

describe("Reading Mode — what the pages show", () => {
  it("leaves out the search matches, and has them again in the normal view", async () => {
    const image = "C:/Images/signature.png";
    const rect = { left: 0.1, top: 0.1, width: 0.3, height: 0.04 };
    const mark = { pageIndex: 0, rects: [rect], color: "#F4D06F", quotedText: "", note: "" };
    const { user } = await openBook(5, {
      pdfs: {
        [BOOK]: {
          pages: pages(5),
          annotations: [
            { ...mark, id: "annot-p0-0", kind: "highlight" },
            { ...mark, id: "annot-p0-1", kind: "note", note: "Remember" },
          ],
          formFields: [
            {
              id: "form-p0-2",
              name: "city",
              pageIndex: 0,
              kind: "text",
              rect,
              value: "",
              checked: false,
              options: [],
              exportValue: "",
              multiline: false,
              readOnly: false,
            },
          ],
        },
      },
      images: { [image]: "data:image/png;base64,iVBORw0KGgo=" },
      nextOpenImagePath: image,
    });
    await user.keyboard("{Control>}{Shift>}a{/Shift}{/Control}");
    await user.click(screen.getByRole("button", { name: "Insert Image" }));
    await screen.findByTestId("pdf-image-placement");
    await user.keyboard("{Control>}{Shift>}a{/Shift}{/Control}");

    await user.keyboard("{Control>}f{/Control}");
    await user.type(await screen.findByRole("textbox", { name: "Find" }), "content");
    await screen.findByText("1 of 5");
    await user.click(screen.getByRole("button", { name: "Next match" }));
    expect(screen.getByText("2 of 5")).toBeInTheDocument();
    expect(screen.getAllByTestId("pdf-search-match").length).toBeGreaterThan(0);

    await read(user);
    await expectPages([2, 3]);
    expect(screen.queryByTestId("pdf-search-match")).not.toBeInTheDocument();
    await user.keyboard("{ArrowLeft}");
    await expectPages([1]);
    const book = within(screen.getByTestId("reading-mode"));
    expect(screen.queryByTestId("pdf-search-match")).not.toBeInTheDocument();
    expect(book.getAllByTestId("pdf-annotation").map((el) => el.dataset.annotationKind)).toEqual(
      expect.arrayContaining(["highlight", "note"]),
    );
    expect(book.getByTestId("pdf-image-placement")).toBeInTheDocument();
    expect(book.getByTestId("pdf-form-field")).toBeInTheDocument();

    await user.keyboard("{ArrowRight}");
    await expectPages([2, 3]);
    await user.keyboard("{Escape}");
    expect(await screen.findByRole("textbox", { name: "Find" })).toHaveValue("content");
    expect(screen.getByText("2 of 5")).toBeInTheDocument();
    await waitFor(() => {
      const active = document.querySelector('[data-testid="pdf-search-match"][data-active="true"]');
      expect(active?.closest<HTMLElement>('[data-testid="pdf-page"]')?.dataset.pageIndex).toBe("1");
    });
  });
});

describe("Reading Mode — the question about editing a copy", () => {
  const COPY = "C:/Docs/textbook-copy.pdf";

  /** Paints one stroke on page 2. */
  async function paintInBook(options: Partial<FakeIpcOptions> = {}) {
    const { fake, user } = await openBook(5, { nextSavePdfPath: COPY, ...options });
    await read(user);
    await expectPages([1]);
    await user.keyboard("{ArrowRight}");
    await expectPages([2, 3]);
    await user.keyboard("{Control>}{Shift>}a{/Shift}{/Control}");
    await paint(mockPageSize(), 100);
    return { fake, user };
  }

  /** Longer than Auto-Save waits after the last edit. */
  const autoSaveTime = () => new Promise((resolve) => setTimeout(resolve, 600));

  const save = (user: ReturnType<typeof userEvent.setup>) =>
    user.keyboard("{Control>}s{/Control}");

  it("comes with the first Ctrl+S, on the same page, before anything is saved", async () => {
    const { fake, user } = await paintInBook();
    expect(screen.getByTestId("reading-mode")).toBeInTheDocument();
    await save(user);
    expect(await screen.findByTestId("pdf-edit-copy-banner")).toBeInTheDocument();
    expect(screen.queryByTestId("reading-mode")).not.toBeInTheDocument();
    expect(fake.fullscreenStates).toEqual([true, false]);
    await waitFor(() => expect(screen.getByLabelText("Current page")).toHaveValue("2"));

    await save(user);
    expect(fake.embeddedPdfDocuments).toEqual([]);
    expect(fake.savedPdfOverlays).toEqual([]);
  });

  it("goes on with a copy that has the stroke, and leaves the original alone", async () => {
    const { fake, user } = await paintInBook();
    await save(user);
    await user.click(await screen.findByRole("button", { name: "Save & Edit Copy" }));
    await screen.findByRole("button", { name: "Close textbook-copy.pdf" });
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Close textbook.pdf" })).not.toBeInTheDocument(),
    );
    expect(fake.savedPdfCopies).toHaveLength(1);
    expect(fake.savedPdfCopies[0]!.data.annotations).toHaveLength(1);
    expect(fake.embeddedPdfDocuments).toEqual([]);

    // Saving the copy again needs no answer.
    await read(user);
    await expectPages([1]);
    await user.keyboard("{Control>}{Shift>}a{/Shift}{/Control}");
    await paint(mockPageSize(), 100);
    await save(user);
    await waitFor(() => expect(fake.embeddedPdfDocuments).toHaveLength(1));
    expect(fake.embeddedPdfDocuments[0]!.path).toBe(COPY);
    expect(screen.getByTestId("reading-mode")).toBeInTheDocument();
  });

  it("goes on with the original, which then saves without asking or leaving", async () => {
    const { fake, user } = await paintInBook();
    await save(user);
    await user.click(await screen.findByRole("button", { name: "Edit Original" }));
    expect(screen.queryByTestId("pdf-edit-copy-banner")).not.toBeInTheDocument();
    await read(user);
    await expectPages([2, 3]);
    await save(user);
    await waitFor(() => expect(fake.embeddedPdfDocuments).toHaveLength(1));
    expect(fake.embeddedPdfDocuments[0]!.data.annotations).toHaveLength(1);
    expect(screen.getByTestId("reading-mode")).toBeInTheDocument();
  });

  it("goes on with a PDF Overlay, which then saves without asking or leaving", async () => {
    const { fake, user } = await paintInBook();
    await save(user);
    await user.click(await screen.findByRole("button", { name: "Use Overlay" }));
    await waitFor(() => expect(fake.savedPdfOverlays).toHaveLength(1));
    expect(fake.savedPdfOverlays[0]!.data.annotations).toHaveLength(1);

    await read(user);
    await expectPages([2, 3]);
    await user.keyboard("{Control>}{Shift>}a{/Shift}{/Control}");
    await paint(mockPageSize(), 300);
    await save(user);
    await waitFor(() => expect(fake.savedPdfOverlays).toHaveLength(2));
    expect(fake.savedPdfOverlays[1]!.data.annotations).toHaveLength(2);
    expect(fake.embeddedPdfDocuments).toEqual([]);
    expect(screen.getByTestId("reading-mode")).toBeInTheDocument();
  });

  it("holds Auto-Save back, also after the user has left Reading Mode", async () => {
    const { fake, user } = await paintInBook({ initialAutoSave: true });
    await autoSaveTime();
    expect(screen.getByTestId("reading-mode")).toBeInTheDocument();
    expect(fake.savedPdfOverlays).toEqual([]);

    await user.keyboard("{Escape}");
    expect(screen.getByTestId("pdf-edit-copy-banner")).toBeInTheDocument();
    await autoSaveTime();
    expect(fake.savedPdfOverlays).toEqual([]);
    expect(fake.embeddedPdfDocuments).toEqual([]);

    await user.click(screen.getByRole("button", { name: "Edit Original" }));
    await waitFor(() => expect(fake.savedPdfOverlays).toHaveLength(1));
    expect(fake.savedPdfOverlays[0]!.data.annotations).toHaveLength(1);
  });

  it.each([
    ["tab", (_: FakeIpcController, user: ReturnType<typeof userEvent.setup>) =>
      user.keyboard("{Control>}w{/Control}")],
    ["window", (fake: FakeIpcController) => fake.triggerWindowCloseRequest()],
  ])("comes before the %s closes while Auto-Save waits", async (_, close) => {
    const { fake, user } = await paintInBook({ initialAutoSave: true });
    await close(fake, user);
    await waitFor(() => expect(screen.queryByTestId("reading-mode")).not.toBeInTheDocument());
    expect(screen.getByTestId("pdf-edit-copy-banner")).toBeInTheDocument();
    expect(screen.queryByTestId("unsaved-changes-modal")).not.toBeInTheDocument();

    await close(fake, user);
    await autoSaveTime();
    expect(screen.getByRole("button", { name: "Close textbook.pdf" })).toBeInTheDocument();
    expect(fake.windowActions).toEqual([]);
    expect(fake.savedPdfOverlays).toEqual([]);
    expect(fake.embeddedPdfDocuments).toEqual([]);
  });

  it("keeps the stroke that the user is still painting", async () => {
    const { fake, user } = await paintInBook();
    const page = mockPageSize();
    await fireEvent.mouseDown(page, { button: 0, clientX: 60, clientY: 300 });
    await fireEvent.mouseMove(window, { clientX: 300, clientY: 300 });
    await save(user);
    await user.click(await screen.findByRole("button", { name: "Use Overlay" }));
    await waitFor(() => expect(fake.savedPdfOverlays).toHaveLength(1));
    expect(fake.savedPdfOverlays[0]!.data.annotations).toHaveLength(2);
  });

  it("comes before Save Now in the question about unsaved changes overwrites the original", async () => {
    const { fake, user } = await paintInBook();
    await user.keyboard("{Control>}w{/Control}");
    await user.click(await screen.findByRole("button", { name: "Save Now" }));
    expect(await screen.findByTestId("pdf-edit-copy-banner")).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.queryByTestId("unsaved-changes-modal")).not.toBeInTheDocument(),
    );
    expect(screen.getByRole("button", { name: "Close textbook.pdf" })).toBeInTheDocument();
    expect(fake.embeddedPdfDocuments).toEqual([]);
  });
});
