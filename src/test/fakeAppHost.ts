import type { AppHost } from "../lib/appHost";
import type { JazzDocsIpc } from "../lib/ipc";
import { withOrderedWrites } from "../lib/orderedWrites";
import { createFakeIpc, type FakeIpcOptions } from "./fakeIpc";

/**
 * Stands in for the app shell, so that its modules can be tested without rendering it.
 * `commands` replace those of the fake. Later changes to it only reach commands that write files.
 */
export function createFakeAppHost(
  options: FakeIpcOptions = {},
  commands: Partial<JazzDocsIpc> = {},
) {
  const fake = createFakeIpc(options);
  Object.assign(fake.ipc, commands);
  const shell = {
    error: null as string | null,
    /** How often the shell was asked for what the user is typing. */
    commits: 0,
    /** What handing over the typed text does to the PDF Document. */
    onCommit: async (): Promise<void> => {},
    /** What leaving Edit Mode does to the PDF Document. */
    onLeaveEditMode: (): void => {},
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
    leaveEditMode: () => shell.onLeaveEditMode(),
  };
  return { fake, host, shell };
}
