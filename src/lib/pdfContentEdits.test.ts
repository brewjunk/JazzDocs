import { describe, expect, it } from "vitest";
import { imageContentStyle, imagePlacementsEqual } from "./pdfContentEdits";

const image = {
  id: "img-1",
  pageIndex: 0,
  rect: { left: 0.1, top: 0.2, width: 0.1, height: 0.25 },
  imageDataUrl: "data:image/png;base64,",
};

describe("pdfContentEdits", () => {
  it("turns a picture inside its box without changing its proportions", () => {
    // On a page of 800 x 1000 the box is 80 x 250, so the picture itself is 250 x 80.
    const style = imageContentStyle({ ...image, rotation: 90 }, image.rect, 800, 1000);
    expect(style).toBe("width: 250px; height: 80px; transform: translate(-50%, -50%) rotate(90deg);");
    expect(imageContentStyle(image, image.rect, 800, 1000)).toBe(
      "width: 80px; height: 250px; transform: translate(-50%, -50%) rotate(0deg);",
    );
  });

  it("notices when only the direction of an image differs", () => {
    expect(imagePlacementsEqual([image], [{ ...image, rotation: 0 }])).toBe(true);
    expect(imagePlacementsEqual([image], [{ ...image, rotation: 180 }])).toBe(false);
  });
});
