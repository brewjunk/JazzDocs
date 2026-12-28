import type { OrderedIpc } from "./orderedWrites";

/** What the app shell gives each of its modules. */
export interface AppHost {
  readonly ipc: OrderedIpc;
  /** Shows a message to the user, or takes away the one that is shown. */
  showError(message: string | null): void;
  closeMenu(): void;
  /** Hands what the user is typing to the PDF Document that is shown. */
  commitPendingEdits(): Promise<void>;
  /** Leaves Edit Mode of the PDF Document that is shown, and puts down its tool. */
  leaveEditMode(): void;
}

export function formatError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
