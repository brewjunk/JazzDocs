import { afterEach, describe, expect, it, vi } from "vitest";
import { pathsEqual } from "./paths";

describe("Path equality", () => {
  afterEach(() => vi.restoreAllMocks());

  it("ignores case and the kind of separator on Windows", () => {
    expect(pathsEqual("C:/Docs/Notes.md", "c:\\docs\\notes.md")).toBe(true);
    expect(pathsEqual("C:/Docs/Notes.md", "C:/Docs/Other.md")).toBe(false);
  });

  it("only matches the exact path on Linux", () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (X11; Linux x86_64)");
    expect(pathsEqual("/docs/Notes.md", "/docs/Notes.md")).toBe(true);
    expect(pathsEqual("/docs/Notes.md", "/docs/notes.md")).toBe(false);
    expect(pathsEqual("/docs/a\\b.md", "/docs/a/b.md")).toBe(false);
  });
});
