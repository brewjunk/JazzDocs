/** The versions of a Markdown Document that an open tab keeps track of. */
export interface MarkdownTabState {
  /** What the author sees and edits. */
  content: string;
  /** The version on disk that `content` is based on. */
  diskContent: string;
  /** A newer version on disk that the author has to decide about. */
  externalChangeContent: string | null;
  /** Whether `content` holds unsaved changes from before an unclean exit. */
  recovered: boolean;
}

/** Takes in that the Document on disk now holds `content`, without losing the author's changes. */
export function applyDiskChange(tab: MarkdownTabState, content: string): void {
  const isUnmodified = tab.content === tab.diskContent && tab.externalChangeContent === null;
  if (isUnmodified || content === tab.content) {
    acceptDiskVersion(tab, content);
  } else {
    tab.externalChangeContent = content === tab.diskContent ? null : content;
  }
}

/** Shows `content`, a version read from disk, and drops everything else. */
export function acceptDiskVersion(tab: MarkdownTabState, content: string): void {
  tab.content = content;
  tab.diskContent = content;
  tab.externalChangeContent = null;
  tab.recovered = false;
}

/** Keeps the author's version. The next save replaces the one on disk. */
export function keepOwnVersion(tab: MarkdownTabState): void {
  if (tab.externalChangeContent === null) return;
  tab.diskContent = tab.externalChangeContent;
  tab.externalChangeContent = null;
}

/**
 * Takes in that `before.content` was saved. The author may have typed, and the Document may
 * have changed again, while it was being written.
 */
export function applySave(
  tab: MarkdownTabState,
  before: MarkdownTabState,
  isNewPath: boolean,
): void {
  if (isNewPath || tab.diskContent === before.diskContent) {
    tab.diskContent = before.content;
  }
  if (isNewPath || tab.externalChangeContent === before.externalChangeContent) {
    tab.externalChangeContent = null;
  }
  if (tab.content === before.content) tab.recovered = false;
}

/** The state of a tab after an unclean exit. `diskContent` is null if it cannot be read. */
export function restoreMarkdownTab(
  snapshot: { content: string; diskContent: string; hasUnsavedChanges: boolean },
  diskContent: string | null,
): MarkdownTabState {
  const current = diskContent ?? snapshot.diskContent;
  if (!snapshot.hasUnsavedChanges || snapshot.content === current) {
    return { content: current, diskContent: current, externalChangeContent: null, recovered: false };
  }
  return {
    content: snapshot.content,
    diskContent: snapshot.diskContent,
    externalChangeContent: current === snapshot.diskContent ? null : current,
    recovered: true,
  };
}
