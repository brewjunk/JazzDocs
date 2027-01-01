import { afterEach, describe, expect, it, vi } from "vitest";
import { parentFolder, pathsEqual } from "./paths";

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

describe("Parent folder", () => {
  afterEach(() => vi.restoreAllMocks());

  it("is only the folder that the file is in", () => {
    expect(parentFolder("C:\\skills\\tdd\\SKILL.md")).toBe("tdd\\");
    expect(parentFolder("C:/skills/tdd/SKILL.md")).toBe("tdd/");
    expect(parentFolder("C:\\SKILL.md")).toBe("C:\\");
    expect(parentFolder("SKILL.md")).toBe("");
  });

  it("allows a backslash in a name on Linux", () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (X11; Linux x86_64)");
    expect(parentFolder("/docs/a\\b.md")).toBe("docs/");
    expect(parentFolder("/b.md")).toBe("/");
  });
});
