import { isLinux } from "./platform";

/** Makes paths comparable. Windows ignores case and accepts both separators. Linux does neither. */
export function normalizePathKey(path: string): string {
  return isLinux() ? path : path.replaceAll("\\", "/").toLowerCase();
}

export function pathsEqual(a: string, b: string): boolean {
  return normalizePathKey(a) === normalizePathKey(b);
}
