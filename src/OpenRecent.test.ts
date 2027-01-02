import { render, screen, waitFor, within } from "@testing-library/svelte";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import App from "./App.svelte";
import { createFakeIpc } from "./test/fakeIpc";

const A = "C:/Docs/a.md";
const B = "C:/Docs/b.md";

function setUp(recent = [A, B]) {
  const fake = createFakeIpc({
    initialRecent: recent.map((path) => ({
      path,
      title: path.slice("C:/Docs/".length),
      kind: "markdown" as const,
    })),
    files: { [A]: "Text A", [B]: "Text B" },
  });
  render(App, { props: { ipc: fake.ipc } });
  return userEvent.setup();
}

const trigger = () => screen.getByRole("menuitem", { name: "Open Recent" });
const submenu = () => screen.getByRole("menu", { name: "Open Recent" });
const paths = () =>
  within(submenu())
    .getAllByRole("menuitem")
    .map((item) => item.title)
    .filter((path) => path !== "");
const CLEAR = "Clear Recent Documents";

describe("Documents with the same file name", () => {
  it("are told apart by their folder in the recent lists and the tabs", async () => {
    const skills = ["tdd", "review"].map((folder) => `C:/skills/${folder}/SKILL.md`);
    const fake = createFakeIpc({
      initialRecent: skills.map((path) => ({ path, title: "SKILL.md", kind: "markdown" as const })),
      files: Object.fromEntries(skills.map((path) => [path, "Text"])),
    });
    render(App, { props: { ipc: fake.ipc } });
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: /tdd\/\s*SKILL\.md/ }));
    const tab = await screen.findByRole("tab", { name: /tdd\/\s*SKILL\.md/ });
    expect(tab).toHaveAttribute("title", skills[0]);

    await user.click(screen.getByRole("button", { name: "File" }));
    await user.click(trigger());
    await user.click(within(submenu()).getByRole("menuitem", { name: /review\/\s*SKILL\.md/ }));
    expect(await screen.findByRole("tab", { name: /review\/\s*SKILL\.md/ })).toBeInTheDocument();
  });
});

describe("Open Recent", () => {
  it("opens a Document, and lists it again only once its tab is closed", async () => {
    const user = setUp();
    await screen.findByRole("button", { name: /a\.md/ });

    await user.click(screen.getByRole("button", { name: "File" }));
    await user.click(trigger());
    expect(trigger()).toHaveAttribute("aria-expanded", "true");
    expect(paths()).toEqual([A, B]);

    await user.click(within(submenu()).getByRole("menuitem", { name: /b\.md/ }));
    expect(await screen.findByRole("tab", { name: /b\.md/ })).toBeInTheDocument();
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "File" }));
    await user.click(trigger());
    expect(paths()).toEqual([A]);

    await user.click(screen.getByRole("button", { name: "Close b.md" }));
    await waitFor(() => expect(screen.queryByRole("tab")).not.toBeInTheDocument());
    if (!screen.queryByRole("menuitem", { name: "Open Recent" })) {
      await user.click(screen.getByRole("button", { name: "File" }));
    }
    await user.click(trigger());
    expect(paths()).toEqual([B, A]);
  });

  it("works with the keyboard", async () => {
    const user = setUp();
    await screen.findByRole("button", { name: /a\.md/ });
    await user.click(screen.getByRole("button", { name: "File" }));

    trigger().focus();
    await user.keyboard("{ArrowRight}");
    await waitFor(() =>
      expect(within(submenu()).getByRole("menuitem", { name: /a\.md/ })).toHaveFocus(),
    );
    await user.keyboard("{ArrowLeft}");
    expect(trigger()).toHaveFocus();
    expect(trigger()).toHaveAttribute("aria-expanded", "false");

    await user.keyboard("{Enter}");
    await waitFor(() =>
      expect(within(submenu()).getByRole("menuitem", { name: /a\.md/ })).toHaveFocus(),
    );
    await user.keyboard("{ArrowDown}{Enter}");
    expect(await screen.findByRole("tab", { name: /b\.md/ })).toBeInTheDocument();
  });

  it("is disabled when there is nothing to show", async () => {
    const user = setUp([]);
    await user.click(screen.getByRole("button", { name: "File" }));
    expect(trigger()).toBeDisabled();
  });
});

describe("Clear Recent Documents", () => {
  it("empties the list on the Start view", async () => {
    const user = setUp();
    await user.click(await screen.findByRole("button", { name: CLEAR }));
    expect(await screen.findByText("No recent documents yet.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: CLEAR })).not.toBeInTheDocument();
  });

  it("is the last entry of Open Recent, and closes the menu", async () => {
    const user = setUp();
    await screen.findByRole("button", { name: /a\.md/ });
    await user.click(screen.getByRole("button", { name: "File" }));
    await user.click(trigger());
    const last = within(submenu()).getAllByRole("menuitem").at(-1)!;
    expect(last).toHaveTextContent(CLEAR);

    await user.click(last);
    expect(await screen.findByText("No recent documents yet.")).toBeInTheDocument();
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "File" }));
    expect(trigger()).toBeDisabled();
  });

  it("can be reached when all Recent Documents are open, and leaves them open", async () => {
    const user = setUp([A]);
    await user.click(await screen.findByRole("button", { name: /a\.md/ }));
    await screen.findByRole("tab", { name: /a\.md/ });
    await user.click(screen.getByRole("button", { name: "File" }));
    await user.click(trigger());
    expect(paths()).toEqual([]);

    await user.click(within(submenu()).getByRole("menuitem", { name: CLEAR }));
    expect(screen.getByRole("tab", { name: /a\.md/ })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "File" }));
    await waitFor(() => expect(trigger()).toBeDisabled());
  });
});
