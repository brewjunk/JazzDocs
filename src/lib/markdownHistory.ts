export type EditSource = "inline" | "raw" | "replace";

interface HistoryEntry {
  content: string;
  source: EditSource | "init";
  timestamp: number;
}

const COALESCE_WINDOW_MS = 500;
const MAX_HISTORY_ENTRIES = 200;

export class MarkdownHistory {
  private entries: HistoryEntry[];
  private index: number;

  constructor(initialContent: string) {
    this.entries = [
      { content: initialContent, source: "init", timestamp: 0 },
    ];
    this.index = 0;
  }

  get current(): string {
    return this.entries[this.index].content;
  }

  get canUndo(): boolean {
    return this.index > 0;
  }

  get canRedo(): boolean {
    return this.index < this.entries.length - 1;
  }

  reset(content: string): void {
    this.entries = [{ content, source: "init", timestamp: 0 }];
    this.index = 0;
  }

  push(content: string, source: EditSource, now = Date.now()): void {
    const currentEntry = this.entries[this.index];
    if (currentEntry.content === content) return;

    // Discard any redo tail on new edit
    if (this.index < this.entries.length - 1) {
      this.entries.splice(this.index + 1);
    }

    const canCoalesce =
      this.index > 0 &&
      source !== "replace" &&
      currentEntry.source === source &&
      now - currentEntry.timestamp <= COALESCE_WINDOW_MS;

    if (canCoalesce) {
      this.entries[this.index] = { content, source, timestamp: now };
      return;
    }

    this.entries.push({ content, source, timestamp: now });
    if (this.entries.length > MAX_HISTORY_ENTRIES) {
      this.entries.shift();
    }
    this.index = this.entries.length - 1;
  }

  undo(): string | null {
    if (!this.canUndo) return null;
    this.index -= 1;
    return this.entries[this.index].content;
  }

  redo(): string | null {
    if (!this.canRedo) return null;
    this.index += 1;
    return this.entries[this.index].content;
  }
}
