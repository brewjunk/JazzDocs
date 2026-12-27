import { describe, expect, it } from "vitest";
import { textSpanStyle } from "./pdfTextLayer";

const span = {
  text: "passage",
  rect: { left: 0.1, top: 0.25, width: 0.5, height: 0.02 },
};

describe("textSpanStyle", () => {
  it("places the span and stretches its text to the width it has on the page", () => {
    // 0.02 of 1000px is 20px high, so 17px text; 4em is 68px, stretched to 400px / 2.
    const style = textSpanStyle(span, 400, 1000, () => 4);

    expect(style).toBe(
      "left: 10%; top: 25%; height: 2%; font-size: 17px; transform: scaleX(2.9412);",
    );
  });

  it("keeps the text width in proportion to the page when zooming", () => {
    // Twice the page size: 34px text, 136px natural width, 400px target.
    expect(textSpanStyle(span, 800, 2000, () => 4)).toContain("scaleX(2.9412)");
  });

  it("compensates for the minimum font size on a small page", () => {
    // 0.02 of 100px rounds down to 2px text; 6px is used, so 24px is squeezed to 20px.
    const style = textSpanStyle(span, 40, 100, () => 4);

    expect(style).toContain("font-size: 6px");
    expect(style).toContain("scaleX(0.8333)");
  });

  it("turns the text with a rotated page, so that it still covers the words", () => {
    // On a 1000px by 400px page, the box is 20px wide and 200px high: 17px text, 200px long.
    const box = { left: 0.25, top: 0.1, width: 0.02, height: 0.5 };

    // Reading downwards starts at the upper right corner of the box, upwards at the lower left.
    expect(textSpanStyle({ text: "passage", rect: box, rotation: 90 }, 1000, 400, () => 4)).toBe(
      "left: 27%; top: 10%; height: 5%; font-size: 17px; transform: rotate(90deg) scaleX(2.9412);",
    );
    expect(textSpanStyle({ text: "passage", rect: box, rotation: 270 }, 1000, 400, () => 4)).toBe(
      "left: 25%; top: 60%; height: 5%; font-size: 17px; transform: rotate(270deg) scaleX(2.9412);",
    );
  });

  it("turns upside-down text around the lower right corner", () => {
    expect(textSpanStyle({ ...span, rotation: 180 }, 400, 1000, () => 4)).toBe(
      "left: 60%; top: 27%; height: 2%; font-size: 17px; transform: rotate(180deg) scaleX(2.9412);",
    );
  });

  it("leaves text unscaled when it cannot be measured or would be distorted", () => {
    expect(textSpanStyle(span, 400, 1000, () => null)).not.toContain("transform");
    expect(textSpanStyle(span, 400, 1000, () => 0)).not.toContain("transform");
    expect(textSpanStyle(span, 400, 1000, () => 0.1)).not.toContain("transform");
    expect(textSpanStyle(span, 400, 1000, () => 100)).not.toContain("transform");
  });
});
