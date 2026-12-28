import { render, screen, waitFor } from "@testing-library/svelte";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import App from "./App.svelte";
import { replaceRawPaneText } from "./test/editorHelpers";
import { createFakeIpc } from "./test/fakeIpc";

const PATH = "C:/Docs/note.md";
const damaged = () => Promise.reject(new Error("damaged"));

function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, opened };
}

async function editNote(user: ReturnType<typeof userEvent.setup>, text: string) {
  await user.click(screen.getByRole("button", { name: "View" }));
  await user.click(screen.getByRole("menuitemcheckbox", { name: /Split View/i }));
  replaceRawPaneText(
    await screen.findByRole("textbox", { name: /Raw Markdown split pane/i }),
    text,
  );
}

describe("Damaged support files", () => {
  it.each(["getPreferences", "listRecentDocuments", "beginRecoverySession"] as const)(
    "opens launch Documents and keeps crash protection when %s fails",
    async (command) => {
      const fake = createFakeIpc({
        files: { [PATH]: "# Note" },
        initialLaunchPaths: [PATH],
      });
      fake.ipc[command] = damaged;
      render(App, { props: { ipc: fake.ipc } });

      await screen.findByRole("textbox", { name: /Markdown Document editor/i });
      await waitFor(() => expect(fake.recoverySnapshots.at(-1)?.tabs).toHaveLength(1));
    },
  );

  it("opens launch Documents when the Session cannot be read", async () => {
    const fake = createFakeIpc({
      files: { [PATH]: "# Note" },
      initialLaunchPaths: [PATH],
      initialReopenLastSession: true,
    });
    fake.ipc.getSession = damaged;
    render(App, { props: { ipc: fake.ipc } });

    await screen.findByRole("textbox", { name: /Markdown Document editor/i });
    await waitFor(() => expect(fake.recoverySnapshots.at(-1)?.tabs).toHaveLength(1));
  });

  it("saves without an error when the recent list cannot be read", async () => {
    const fake = createFakeIpc({ files: { [PATH]: "# Note" }, initialLaunchPaths: [PATH] });
    fake.ipc.listRecentDocuments = damaged;
    render(App, { props: { ipc: fake.ipc } });
    const user = userEvent.setup();
    await screen.findByRole("textbox", { name: /Markdown Document editor/i });
    await editNote(user, "# Changed");
    await user.keyboard("{Control>}s{/Control}");

    await waitFor(() => expect(fake.savedFiles[PATH]).toBe("# Changed"));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByText(/damaged/)).not.toBeInTheDocument();
  });
});

describe("Closing on a slow disk", () => {
  it("finishes a save in progress before the window closes, without asking about it", async () => {
    const fake = createFakeIpc({ files: { [PATH]: "# Note" }, initialLaunchPaths: [PATH] });
    const disk = gate();
    const save = fake.ipc.saveMarkdownDocument;
    fake.ipc.saveMarkdownDocument = async (...args) => {
      await disk.opened;
      return save(...args);
    };
    render(App, { props: { ipc: fake.ipc } });
    const user = userEvent.setup();
    await screen.findByRole("textbox", { name: /Markdown Document editor/i });
    await editNote(user, "# Changed");
    await user.keyboard("{Control>}s{/Control}");
    await user.click(screen.getByRole("button", { name: "Close" }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(fake.windowActions).not.toContain("close");

    disk.open();
    await waitFor(() => expect(fake.windowActions).toContain("close"));
    expect(fake.savedFiles[PATH]).toBe("# Changed");
    expect(screen.queryByTestId("unsaved-changes-modal")).not.toBeInTheDocument();
  });

  it("clears the Recovery Cache after the last snapshot, and does not close early", async () => {
    const fake = createFakeIpc({ files: { [PATH]: "# Note" }, initialLaunchPaths: [PATH] });
    const disk = gate();
    const steps: string[] = [];
    const markCleanShutdown = fake.ipc.markCleanShutdown;
    fake.ipc.saveRecoverySnapshot = async () => {
      steps.push("snapshot started");
      await disk.opened;
      steps.push("snapshot saved");
    };
    fake.ipc.markCleanShutdown = async () => {
      steps.push("clean shutdown");
      return markCleanShutdown();
    };
    render(App, { props: { ipc: fake.ipc } });
    const user = userEvent.setup();
    await screen.findByRole("textbox", { name: /Markdown Document editor/i });
    await waitFor(() => expect(steps).toEqual(["snapshot started"]));

    await user.click(screen.getByRole("button", { name: "Close" }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(await fake.triggerWindowCloseRequest()).toBe(false);
    expect(fake.windowActions).not.toContain("close");

    // Anything typed now would be lost, so the window takes no more input and says why.
    expect(screen.getByText("Finishing saves before closing…")).toBeInTheDocument();
    const editor = screen.getByRole("textbox", { name: /Markdown Document editor/i });
    const inertElements = [...document.querySelectorAll<HTMLElement>("*")].filter((el) => el.inert);
    expect(inertElements.some((el) => el.contains(editor))).toBe(true);
    await user.keyboard("{Control>}n{/Control}");
    expect(screen.queryByText("Untitled.md")).not.toBeInTheDocument();

    // Reloading would lose the writes that the window still waits for.
    for (const init of [
      { key: "F5" },
      { key: "r", ctrlKey: true },
      { key: "R", ctrlKey: true, shiftKey: true },
    ]) {
      const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
      document.body.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(true);
    }

    disk.open();
    await waitFor(() => expect(fake.windowActions).toContain("close"));
    expect(steps).toEqual(["snapshot started", "snapshot saved", "clean shutdown"]);
    expect(await fake.triggerWindowCloseRequest()).toBe(true);
  });
});
