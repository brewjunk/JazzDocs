/** `a[aFrom, aTo)` was replaced by `b[bFrom, bTo)`. */
export interface SequenceChange {
  aFrom: number;
  aTo: number;
  bFrom: number;
  bTo: number;
}

interface TextChange {
  from: number;
  to: number;
  insert: string;
}

/** Beyond this many differences a minimal diff costs more than it is worth. */
const MAX_DIFFERENCES = 1500;

/** How many pieces of formatting near an edit are given up one by one before giving up more. */
const MAX_SINGLE_DROPS = 8;

/**
 * Smallest set of changes that turns `a` into `b` (Myers' algorithm). Sequences that
 * differ too much are reported as one change covering everything between their common ends.
 */
export function diffSequences<T>(
  a: readonly T[],
  b: readonly T[],
  equal: (x: T, y: T) => boolean = Object.is,
): SequenceChange[] {
  let start = 0;
  while (start < a.length && start < b.length && equal(a[start], b[start])) start += 1;
  let aEnd = a.length;
  let bEnd = b.length;
  while (aEnd > start && bEnd > start && equal(a[aEnd - 1], b[bEnd - 1])) {
    aEnd -= 1;
    bEnd -= 1;
  }

  const n = aEnd - start;
  const m = bEnd - start;
  if (n === 0 && m === 0) return [];
  const everything = [{ aFrom: start, aTo: aEnd, bFrom: start, bTo: bEnd }];
  if (n === 0 || m === 0) return everything;

  const limit = Math.min(n + m, MAX_DIFFERENCES);
  const origin = limit + 1;
  const furthest = new Int32Array(2 * limit + 3);
  const history: Int32Array[] = [];
  const cameFromInsertion = (row: Int32Array, zero: number, k: number, d: number) =>
    k === -d || (k !== d && row[zero + k - 1] < row[zero + k + 1]);

  for (let d = 0; d <= limit; d += 1) {
    for (let k = -d; k <= d; k += 2) {
      let x = cameFromInsertion(furthest, origin, k, d)
        ? furthest[origin + k + 1]
        : furthest[origin + k - 1] + 1;
      while (x < n && x - k < m && equal(a[start + x], b[start + x - k])) x += 1;
      furthest[origin + k] = x;
      if (x >= n && x - k >= m) {
        return backtrack(d);
      }
    }
    history.push(furthest.slice(origin - d - 1, origin + d + 2));
  }
  return everything;

  function backtrack(lastD: number): SequenceChange[] {
    const changes: SequenceChange[] = [];
    let x = n;
    let y = m;
    for (let d = lastD; d > 0; d -= 1) {
      const row = history[d - 1];
      const k = x - y;
      const inserted = cameFromInsertion(row, d, k, d);
      const prevK = inserted ? k + 1 : k - 1;
      const prevX = row[d + prevK];
      const prevY = prevX - prevK;
      const aTo = start + (inserted ? prevX : prevX + 1);
      const bTo = start + (inserted ? prevY + 1 : prevY);
      const next = changes[changes.length - 1];
      if (next && next.aFrom === aTo && next.bFrom === bTo) {
        next.aFrom = start + prevX;
        next.bFrom = start + prevY;
      } else {
        changes.push({ aFrom: start + prevX, aTo, bFrom: start + prevY, bTo });
      }
      x = prevX;
      y = prevY;
    }
    return changes.reverse();
  }
}

const WORD_RE = /[\p{L}\p{N}]+/gu;

function offsetsOf(parts: readonly string[]): number[] {
  const offsets = [0];
  for (const part of parts) offsets.push(offsets[offsets.length - 1] + part.length);
  return offsets;
}

/** Compares words, line breaks, runs of spaces and single other characters. */
function diffTokens(a: string, b: string, offset: number): TextChange[] {
  const split = (text: string) => text.match(/\n|[^\S\n]+|[\p{L}\p{N}]+|[^]/gu) ?? [];
  const aTokens = split(a);
  const bTokens = split(b);
  const aOffsets = offsetsOf(aTokens);
  return diffSequences(aTokens, bTokens).map((change) => ({
    from: offset + aOffsets[change.aFrom],
    to: offset + aOffsets[change.aTo],
    insert: bTokens.slice(change.bFrom, change.bTo).join(""),
  }));
}

/**
 * Lines up the words first and then compares what is between them. Formatting rarely
 * changes words, while its own characters repeat so much that they could match anywhere.
 */
function diffText(a: string, b: string): TextChange[] {
  const aWords = [...a.matchAll(WORD_RE)];
  const bWords = [...b.matchAll(WORD_RE)];
  const changes: TextChange[] = [];
  let aCursor = 0;
  let bCursor = 0;
  const compareUntil = (aEnd: number, bEnd: number) => {
    const aPart = a.slice(aCursor, aEnd);
    const bPart = b.slice(bCursor, bEnd);
    if (aPart !== bPart) changes.push(...diffTokens(aPart, bPart, aCursor));
  };

  let aIndex = 0;
  let bIndex = 0;
  const skipMatching = (aEnd: number) => {
    for (; aIndex < aEnd; aIndex += 1, bIndex += 1) {
      const aWord = aWords[aIndex];
      const bWord = bWords[bIndex];
      compareUntil(aWord.index, bWord.index);
      aCursor = aWord.index + aWord[0].length;
      bCursor = bWord.index + bWord[0].length;
    }
  };
  for (const change of diffSequences(aWords, bWords, (x, y) => x[0] === y[0])) {
    skipMatching(change.aFrom);
    aIndex = change.aTo;
    bIndex = change.bTo;
  }
  skipMatching(aWords.length);
  compareUntil(a.length, b.length);
  return changes;
}

function applyChanges(text: string, changes: TextChange[]): string {
  let result = "";
  let cursor = 0;
  // Sorting is stable, so of two insertions at one position the first given comes first.
  for (const change of changes.sort((x, y) => x.from - y.from || x.to - y.to)) {
    result += text.slice(cursor, change.from) + change.insert;
    cursor = change.to;
  }
  return result + text.slice(cursor);
}

/**
 * Applies the changes between `base` and `edited` to `source`, a differently formatted
 * version of `base`. Where both changed the same characters, `edited` wins.
 *
 * Formatting next to an edit does not always work any more, so further results follow
 * that give up more and more of it, starting with what is closest to an edit.
 */
export function* mergeText(base: string, source: string, edited: string): Generator<string> {
  const edits = diffText(base, edited);
  const distance = (f: TextChange) =>
    Math.min(...edits.map((e) => Math.max(f.from - e.to, e.from - f.to)));
  const formatting = diffText(base, source)
    .filter((f) => !edits.some((e) => e.from < f.to && f.from < e.to))
    .map((change) => ({ change, distance: distance(change) }))
    .sort((x, y) => x.distance - y.distance)
    .map(({ change }) => change);

  // Edits first: at the end of a line, new text belongs before a changed line ending.
  const applyWith = (kept: TextChange[]) => applyChanges(base, [...edits, ...kept]);
  yield applyWith(formatting);
  for (let i = 0; i < Math.min(formatting.length, MAX_SINGLE_DROPS); i += 1) {
    yield applyWith(formatting.filter((_, index) => index !== i));
  }
  for (let dropped = 2; dropped < formatting.length; dropped *= 2) {
    yield applyWith(formatting.slice(dropped));
  }
  yield edited;
}
