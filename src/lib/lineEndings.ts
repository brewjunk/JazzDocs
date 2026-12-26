import { diffSequences } from "./textMerge";

const LINE_ENDING_RE = /\r\n|\r|\n/g;

/** Both editors work with `\n` only. */
export function toEditorLineEndings(text: string): string {
  return text.replace(LINE_ENDING_RE, "\n");
}

/**
 * Gives `edited`, which uses `\n` only, the line endings of the `original` it came from.
 * If `original` mixes line endings, unchanged lines keep their own.
 */
export function restoreLineEndings(edited: string, original: string): string {
  const endings = original.match(LINE_ENDING_RE) ?? [];
  if (endings.every((ending) => ending === "\n")) return edited;

  const usual = (["\r\n", "\n", "\r"] as const).reduce((best, candidate) =>
    endings.filter((e) => e === candidate).length > endings.filter((e) => e === best).length
      ? candidate
      : best,
  );
  const editedLines = edited.split("\n");
  const editedEndings = editedLines.slice(1).map(() => usual as string);

  if (endings.some((ending) => ending !== usual)) {
    const originalLines = toEditorLineEndings(original).split("\n");
    let originalIndex = 0;
    let editedIndex = 0;
    const keepUntil = (end: number) => {
      for (; originalIndex < end; originalIndex += 1, editedIndex += 1) {
        if (editedIndex < editedEndings.length && originalIndex < endings.length) {
          editedEndings[editedIndex] = endings[originalIndex];
        }
      }
    };
    for (const change of diffSequences(originalLines, editedLines)) {
      keepUntil(change.aFrom);
      // A line that was only reworded keeps its ending too.
      keepUntil(Math.min(change.aTo, change.aFrom + (change.bTo - change.bFrom)));
      originalIndex = change.aTo;
      editedIndex = change.bTo;
    }
    keepUntil(originalLines.length);
  }

  return editedLines
    .map((line, i) => line + (i < editedEndings.length ? editedEndings[i] : ""))
    .join("");
}
