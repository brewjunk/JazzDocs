import type { AppHost } from "../lib/appHost";
import { withOrderedWrites } from "../lib/orderedWrites";
import { createFakeIpc, type FakeIpcOptions } from "./fakeIpc";

/** Stands in for the app shell, so that its modules can be tested without rendering it. */
export function createFakeAppHost(options: FakeIpcOptions = {}) {
  const fake = createFakeIpc(options);
  const shell = {
    error: null as string | null,
    /** How often the shell was asked for what the user is typing. */
    commits: 0,
    /** What handing over the typed text does to the PDF Document. */
    onCommit: async (): Promise<void> => {},
  };
  const host: AppHost = {
    ipc: withOrderedWrites(fake.ipc),
    showError: (message) => {
      shell.error = message;
    },
    closeMenu: () => {},
    commitPendingEdits: () => {
      shell.commits += 1;
      return shell.onCommit();
    },
  };
  return { fake, host, shell };
}
