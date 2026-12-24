export interface SearchMatch {
  from: number;
  to: number;
}

export function findMatches(
  text: string,
  query: string,
  caseSensitive: boolean,
): SearchMatch[] {
  if (!query) return [];
  const haystack = caseSensitive ? text : text.toLowerCase();
  const needle = caseSensitive ? query : query.toLowerCase();
  const matches: SearchMatch[] = [];

  let offset = 0;
  while (offset <= haystack.length - needle.length) {
    const idx = haystack.indexOf(needle, offset);
    if (idx === -1) break;
    matches.push({ from: idx, to: idx + needle.length });
    offset = idx + Math.max(1, needle.length);
  }
  return matches;
}

export function replaceMatch(
  text: string,
  match: SearchMatch,
  replacement: string,
): string {
  return `${text.slice(0, match.from)}${replacement}${text.slice(match.to)}`;
}

export function replaceAllMatches(
  text: string,
  query: string,
  replacement: string,
  caseSensitive: boolean,
): { text: string; count: number } {
  const matches = findMatches(text, query, caseSensitive);
  if (matches.length === 0) {
    return { text, count: 0 };
  }

  let out = "";
  let cursor = 0;
  for (const m of matches) {
    out += text.slice(cursor, m.from) + replacement;
    cursor = m.to;
  }
  out += text.slice(cursor);
  return { text: out, count: matches.length };
}
