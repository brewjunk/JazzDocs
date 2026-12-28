import { fireEvent, render, screen, waitFor, within } from "@testing-library/svelte";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import App from "./App.svelte";
import { createFakeIpc, type FakeIpcOptions } from "./test/fakeIpc";
import { limitScrolling } from "./test/scrolling";

const BOOK = "C:/Docs/textbook.pdf";
const PAPER = "C:/Docs/paper.pdf";
const NOTES = "C:/Docs/notes.md";

function pages(count: number) {
  return Array.from({ length: count }, (_, i) => ({
    widthPt: 595,
    heightPt: 842,
    text: `Page ${i + 1} content`,
  }));
}

function start(options: Partial<FakeIpcOptions> = {}) {
  const fake = createFakeIpc({
    pdfs: { [BOOK]: { pages: pages(300) }, [PAPER]: { pages: pages(20) } },
    files: { [NOTES]: "# Notes" },
    ...options,
  });
  render(App, { props: { ipc: fake.ipc } });
  return { fake, user: userEvent.setup() };
}

/** The page that the normal view shows, and that its scroll position is really at. */
async function expectPage(page: number) {
  await waitFor(() => {
    expect(screen.getByRole("textbox", { name: "Current page" })).toHaveValue(String(page));
    const { scrollTop } = screen.getByTestId("pdf-scroll-container");
    if (page === 1) expect(scrollTop).toBe(0);
    else expect(scrollTop).toBeGreaterThan((page - 1) * 842);
  });
}

async function scrollTo(page: number) {
  const container = await screen.findByTestId("pdf-scroll-container");
  const height = Number.parseFloat((container.firstElementChild as HTMLElement).style.height);
  container.scrollTop = ((page - 0.5) * height) / 300;
  await fireEvent.scroll(container);
  await expectPageNumber(page);
}

async function expectPageNumber(page: number) {
  await waitFor(() =>
    expect(screen.getByRole("textbox", { name: "Current page" })).toHaveValue(String(page)),
  );
}

async function open(fake: ReturnType<typeof createFakeIpc>, path: string) {
  fake.triggerOpenDocuments([path]);
  const name = path.split("/").at(-1);
  await screen.findByRole("button", { name: `Close ${name}` });
}

beforeEach(() => {
  window.localStorage.clear();
  window.localStorage.setItem("jazzdocs.seenPdfAnnotateTip", "1");
  window.localStorage.setItem("jazzdocs.seenReadingModeTip", "1");
  window.localStorage.setItem("jazzdocs.hideReadingModePrompt", "1");
});

describe("Returning to the last page", () => {
  it("opens a PDF Document at its last page, or at page 1 without one", async () => {
    const { fake } = start({ initialLastPages: { [BOOK]: 240 } });
    await open(fake, BOOK);
    await expectPage(240);
    await open(fake, PAPER);
    await expectPage(1);
  });

  it("comes back with Reopen Last Session", async () => {
    start({
      initialReopenLastSession: true,
      initialSession: { openPaths: [BOOK], activePath: BOOK },
      initialLastPages: { [BOOK]: 240 },
    });
    await screen.findByTestId("pdf-scroll-container");
    await expectPage(240);
  });

  it("opens at the last page of a PDF Document that has fewer pages than before", async () => {
    const { fake } = start({ initialLastPages: { [PAPER]: 240 } });
    await open(fake, PAPER);
    await expectPage(20);
  });

  it("opens at page 1 when the stored pages cannot be read", async () => {
    const { fake } = start({ initialLastPages: { [BOOK]: 240 } });
    fake.ipc.getLastPage = () => Promise.reject(new Error("locked"));
    await open(fake, BOOK);
    await expectPage(1);
  });

  it("keeps the page of each tab while the user shows another one", async () => {
    const { fake, user } = start();
    await open(fake, BOOK);
    await scrollTo(240);
    await open(fake, PAPER);
    await expectPage(1);
    await user.click(screen.getByRole("tab", { name: /textbook\.pdf/ }));
    await expectPage(240);
    await open(fake, NOTES);
    await user.click(screen.getByRole("tab", { name: /textbook\.pdf/ }));
    await expectPage(240);
  });

  it("opens at the last page once a PDF Document is unlocked", async () => {
    const { fake, user } = start({
      pdfs: { [BOOK]: { pages: pages(300), password: "secret" } },
      initialLastPages: { [BOOK]: 240 },
    });
    await open(fake, BOOK);
    await user.type(await screen.findByLabelText("PDF password"), "secret{Enter}");
    await screen.findByTestId("pdf-scroll-container");
    await expectPage(240);
  });

  it("stores the page when the window closes", async () => {
    const { fake } = start();
    await open(fake, BOOK);
    await scrollTo(240);
    await fake.triggerWindowCloseRequest();
    await waitFor(() => expect(fake.windowActions).toContain("close"));
    expect(fake.lastPageSaves.at(-1)).toEqual({ path: BOOK, page: 240 });
  });

  it("stays on the page after Manage Pages was open", async () => {
    const { fake, user } = start({ initialLastPages: { [PAPER]: 12 } });
    await open(fake, PAPER);
    await expectPage(12);
    await user.click(screen.getByRole("button", { name: "View" }));
    await user.click(screen.getByRole("menuitemcheckbox", { name: /Manage Pages/ }));
    await waitFor(() =>
      expect(screen.queryByTestId("pdf-scroll-container")).not.toBeInTheDocument(),
    );
    await user.click(screen.getByRole("button", { name: "Close page manager" }));
    await expectPage(12);
  });
});

describe("The last page while Manage Pages is open", () => {
  async function managePages(options: Partial<FakeIpcOptions> = {}) {
    const app = start({
      pdfs: { [BOOK]: { pages: pages(20) }, [PAPER]: { pages: pages(3) } },
      initialLastPages: { [BOOK]: 12 },
      ...options,
    });
    await open(app.fake, BOOK);
    await expectPage(12);
    await app.user.keyboard("{Control>}{Shift>}m{/Shift}{/Control}");
    await screen.findByRole("button", { name: "Close page manager" });
    return app;
  }

  async function closeBook({ fake, user }: ReturnType<typeof start>) {
    await user.click(screen.getByRole("button", { name: "Close textbook.pdf" }));
    await waitFor(() =>
      expect(fake.lastPageSaves.filter((save) => save.path === BOOK).at(-1)?.page).toBe(12),
    );
  }

  it("stays the same when the user shows another tab and comes back", async () => {
    const app = await managePages();
    await open(app.fake, PAPER);
    await app.user.click(screen.getByRole("tab", { name: /textbook\.pdf/ }));
    await app.user.click(await screen.findByRole("button", { name: "Close page manager" }));
    await expectPage(12);
    await closeBook(app);
  });

  it("stays the same when the user zooms", async () => {
    const app = await managePages();
    await app.user.keyboard("{Control>}--{/Control}");
    await app.user.click(screen.getByRole("button", { name: "Close page manager" }));
    await expectPageNumber(12);
    await closeBook(app);
  });
});

describe("The last page and Reading Mode", () => {
  const toggle = "{Control>}{Shift>}r{/Shift}{/Control}";

  function shownPages(): number[] {
    return within(screen.getByTestId("reading-mode"))
      .getAllByTestId("pdf-page")
      .map((page) => Number(page.dataset.pageIndex) + 1);
  }

  it("starts at the last page, and pages turned there count", async () => {
    const { fake, user } = start({ initialLastPages: { [BOOK]: 240 } });
    await open(fake, BOOK);
    await expectPage(240);
    await user.keyboard(toggle);
    await waitFor(() => expect(shownPages()).toEqual([240, 241]));
    await user.keyboard("{ArrowRight}");
    await waitFor(() => expect(shownPages()).toEqual([242, 243]));
    await waitFor(() => expect(fake.lastPageSaves.at(-1)).toEqual({ path: BOOK, page: 242 }), {
      timeout: 3000,
    });
  });

  it("counts a page that is still turning when the window closes", async () => {
    const { fake, user } = start({ initialLastPages: { [BOOK]: 240 } });
    await open(fake, BOOK);
    await expectPage(240);
    await user.keyboard(toggle);
    await waitFor(() => expect(shownPages()).toEqual([240, 241]));
    await user.keyboard("{ArrowRight}");
    await waitFor(() =>
      expect(within(screen.getByTestId("reading-mode")).getByText(/242/)).toBeInTheDocument(),
    );
    await fake.triggerWindowCloseRequest();
    await waitFor(() => expect(fake.windowActions).toContain("close"));
    expect(fake.lastPageSaves.at(-1)).toEqual({ path: BOOK, page: 242 });
  });

  it("keeps the page of the normal view until the user turns a page", async () => {
    const { fake, user } = start({ initialLastPages: { [BOOK]: 241 } });
    await open(fake, BOOK);
    await expectPage(241);
    await user.keyboard(toggle);
    await waitFor(() => expect(shownPages()).toEqual([240, 241]));
    await fake.triggerWindowCloseRequest();
    await waitFor(() => expect(fake.windowActions).toContain("close"));
    expect(fake.lastPageSaves.at(-1)).toEqual({ path: BOOK, page: 241 });
  });

  it("keeps the last page when the normal view cannot scroll that far", async () => {
    limitScrolling(950);
    const slides = Array.from({ length: 40 }, () => ({ widthPt: 720, heightPt: 540, text: "" }));
    const { fake, user } = start({
      pdfs: { [BOOK]: { pages: slides } },
      initialLastPages: { [BOOK]: 36 },
    });
    await open(fake, BOOK);
    await expectPageNumber(36);
    await user.keyboard(toggle);
    await waitFor(() => expect(shownPages()).toEqual([36, 37]));
    for (const pages of [[38, 39], [40]]) {
      await user.keyboard("{ArrowRight}");
      await waitFor(() => expect(shownPages()).toEqual(pages));
    }
    await user.keyboard("{Escape}");
    await screen.findByTestId("pdf-scroll-container");
    await new Promise((resolve) => setTimeout(resolve, 100));
    await expectPageNumber(40);

    await user.click(screen.getByRole("button", { name: "Close textbook.pdf" }));
    await waitFor(() => expect(fake.lastPageSaves.at(-1)).toEqual({ path: BOOK, page: 40 }));
    await open(fake, BOOK);
    await screen.findByTestId("pdf-scroll-container");
    await new Promise((resolve) => setTimeout(resolve, 100));
    await expectPageNumber(40);
    await user.keyboard(toggle);
    await waitFor(() => expect(shownPages()).toEqual([40]));
    await user.keyboard("{Escape}");

    const container = await screen.findByTestId("pdf-scroll-container");
    await expectPageNumber(40);
    container.scrollTop -= 60;
    await expectPageNumber(39);
  });

  it("shows the next PDF Document at its own page when the one being read closes", async () => {
    const { fake, user } = start({ initialLastPages: { [BOOK]: 240, [PAPER]: 7 } });
    await open(fake, PAPER);
    await open(fake, BOOK);
    await expectPage(240);
    await user.keyboard(toggle);
    await waitFor(() => expect(shownPages()).toEqual([240, 241]));
    await user.keyboard("{Control>}w{/Control}");
    await screen.findByTestId("pdf-scroll-container");
    await expectPage(7);
  });
});
