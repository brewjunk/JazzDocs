/** Makes paths comparable. Windows ignores case and accepts both separators. */
export function normalizePathKey(path: string): string {
  return path.replaceAll("\\", "/").toLowerCase();
}

export function pathsEqual(a: string, b: string): boolean {
  return normalizePathKey(a) === normalizePathKey(b);
}
