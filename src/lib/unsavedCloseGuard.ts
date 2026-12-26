import type { DocumentKind } from "./ipc";

export type CloseTarget =
  | { kind: "tab"; tabId: string }
  | { kind: "window" };

export interface CloseCandidateTab {
  id: string;
  kind: DocumentKind;
  title: string;
  path: string | null;
  isDirty: boolean;
  canAutoSave: boolean;
}

export interface CloseRequestEvaluation {
  tabsToAutoSave: string[];
  tabsRequiringPrompt: CloseCandidateTab[];
}

export function selectTargetTabs(
  candidates: readonly CloseCandidateTab[],
  target: CloseTarget,
): CloseCandidateTab[] {
  if (target.kind === "tab") {
    const match = candidates.find((tab) => tab.id === target.tabId);
    return match ? [match] : [];
  }
  return [...candidates];
}

/**
 * Determines which closing Documents can flush immediately via Auto-Save
 * and which require prompting the user before closing.
 */
export function evaluateCloseRequest(
  candidates: readonly CloseCandidateTab[],
  target: CloseTarget,
  autoSaveEnabled: boolean,
): CloseRequestEvaluation {
  const targetTabs = selectTargetTabs(candidates, target);
  const tabsToAutoSave: string[] = [];
  const tabsRequiringPrompt: CloseCandidateTab[] = [];

  for (const tab of targetTabs) {
    if (!tab.isDirty) continue;
    if (autoSaveEnabled && tab.canAutoSave) {
      tabsToAutoSave.push(tab.id);
    } else {
      tabsRequiringPrompt.push(tab);
    }
  }

  return {
    tabsToAutoSave,
    tabsRequiringPrompt,
  };
}

export function defaultCopyMarkdownFileName(
  title: string,
  hasExistingPath: boolean,
): string {
  const trimmed = title.trim();
  if (!hasExistingPath) {
    if (/\.(md|markdown)$/i.test(trimmed)) {
      return trimmed;
    }
    return `${trimmed || "Untitled"}.md`;
  }

  const extMatch = trimmed.match(/\.(md|markdown)$/i);
  if (extMatch) {
    const ext = extMatch[0];
    const stem = trimmed.slice(0, trimmed.length - ext.length) || "Document";
    return `${stem}-copy${ext}`;
  }
  return `${trimmed || "Document"}-copy.md`;
}
