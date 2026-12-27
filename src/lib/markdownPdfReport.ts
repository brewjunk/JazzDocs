import type { MarkdownPdfReport } from "./ipc";

const MAX_LISTED_CHARACTERS = 10;

/** The warning about characters that were replaced, or `null` if there are none. */
export function unsupportedCharactersMessage(
  report: Pick<MarkdownPdfReport, "unsupportedCharacters">,
  action: "printed" | "shown in the PDF",
): string | null {
  const characters = report.unsupportedCharacters;
  if (characters.length === 0) return null;
  const listed = characters.slice(0, MAX_LISTED_CHARACTERS).join(" ");
  const others = characters.length - MAX_LISTED_CHARACTERS;
  return `Some characters can't be ${action} and appear as "?": ${listed}${
    others > 0 ? ` and ${others} more` : ""
  }`;
}
