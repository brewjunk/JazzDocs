import { describe, expect, it } from "vitest";
import { unsupportedCharactersMessage } from "./markdownPdfReport";

describe("unsupportedCharactersMessage", () => {
  it("says nothing when every character is supported", () => {
    expect(unsupportedCharactersMessage({ unsupportedCharacters: [] }, "printed")).toBeNull();
  });

  it("names the characters", () => {
    expect(
      unsupportedCharactersMessage({ unsupportedCharacters: ["ש", "ل"] }, "shown in the PDF"),
    ).toBe('Some characters can\'t be shown in the PDF and appear as "?": ש ل');
  });

  it("lists ten characters at most", () => {
    const unsupportedCharacters = [..."אבגדהוזחטיכל"];
    expect(unsupportedCharactersMessage({ unsupportedCharacters }, "printed")).toBe(
      'Some characters can\'t be printed and appear as "?": א ב ג ד ה ו ז ח ט י and 2 more',
    );
  });
});
