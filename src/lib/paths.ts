import { isLinux } from "./platform";

/** Makes paths comparable. Windows ignores case and accepts both separators. Linux does neither. */
export function normalizePathKey(path: string): string {
  return isLinux() ? path : path.replaceAll("\\", "/").toLowerCase();
}

export function pathsEqual(a: string, b: string): boolean {
  return normalizePathKey(a) === normalizePathKey(b);
}

/** The folder that a file is in, without the folders above it, and with the separator after it. */
export function parentFolder(path: string): string {
  const pattern = isLinux() ? /[^/]*\/(?=[^/]*$)/ : /[^\\/]*[\\/](?=[^\\/]*$)/;
  return path.match(pattern)?.[0] ?? "";
}
