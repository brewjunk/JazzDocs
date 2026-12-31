import { describe, expect, it, vi } from "vitest";
import type { PdfAnnotation, PdfFormFieldInfo, PdfImagePlacement } from "./ipc";
import { hasMarks, marksKey, paintPage, type PageMarks } from "./pdfPagePicture";

const emptyMarks: PageMarks = { annotations: [], images: [], fields: [] };

const sampleHighlight: PdfAnnotation = {
  id: "a1",
  kind: "highlight",
  pageIndex: 0,
  color: "#FEF08A",
  rects: [{ left: 0.1, top: 0.2, width: 0.3, height: 0.05 }],
  quotedText: "hello",
  note: "",
};

const sampleImage: PdfImagePlacement = {
  id: "img1",
  pageIndex: 0,
  rect: { left: 0.1, top: 0.1, width: 0.2, height: 0.2 },
  imageDataUrl: "data:image/png;base64,AAAA",
};

const sampleField: PdfFormFieldInfo = {
  id: "f1",
  name: "agree",
  kind: "checkbox",
  pageIndex: 0,
  rect: { left: 0.2, top: 0.3, width: 0.04, height: 0.04 },
  value: "",
  checked: true,
  exportValue: "Yes",
  options: [],
  readOnly: false,
  multiline: false,
};

describe("pdfPagePicture", () => {
  it("detects whether a page has any marks", () => {
    expect(hasMarks(emptyMarks)).toBe(false);
    expect(hasMarks({ ...emptyMarks, annotations: [sampleHighlight] })).toBe(true);
    expect(hasMarks({ ...emptyMarks, images: [sampleImage] })).toBe(true);
    expect(hasMarks({ ...emptyMarks, fields: [{ field: sampleField, text: "" }] })).toBe(true);
  });

  it("produces an empty key when unmarked and changes key when marks change", () => {
    expect(marksKey(emptyMarks)).toBe("");
    const keyA = marksKey({ ...emptyMarks, annotations: [sampleHighlight] });
    const keyB = marksKey({
      ...emptyMarks,
      annotations: [{ ...sampleHighlight, color: "#BBF7D0" }],
    });
    expect(keyA).not.toBe("");
    expect(keyA).not.toBe(keyB);

    const imgKeyA = marksKey({ ...emptyMarks, images: [sampleImage] });
    const imgKeyB = marksKey({
      ...emptyMarks,
      images: [{ ...sampleImage, imageDataUrl: "data:image/png;base64,AAAAAAAA" }],
    });
    expect(imgKeyA).not.toBe(imgKeyB);
  });

  it("paints background, page bitmap, marks, and images onto a 2D canvas", () => {
    const calls: string[] = [];
    const ctx = {
      setTransform: vi.fn(),
      fillRect: vi.fn(() => calls.push("fillRect")),
      translate: vi.fn(),
      rotate: vi.fn(),
      drawImage: vi.fn(() => calls.push("drawImage")),
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      roundRect: vi.fn(),
      arc: vi.fn(),
      fill: vi.fn(() => calls.push("fill")),
      stroke: vi.fn(),
      clip: vi.fn(),
      fillText: vi.fn(),
      measureText: vi.fn((text: string) => ({ width: text.length * 6 })),
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 1,
      lineCap: "butt",
      lineJoin: "miter",
      globalAlpha: 1,
      globalCompositeOperation: "source-over",
      font: "",
      textAlign: "start",
      textBaseline: "alphabetic",
    };

    const canvas = {
      width: 600,
      height: 800,
      getContext: vi.fn(() => ctx),
    } as unknown as HTMLCanvasElement;

    const fakePage = {} as CanvasImageSource;
    const fakeImg = {} as CanvasImageSource;

    paintPage(
      canvas,
      {
        page: fakePage,
        marks: {
          annotations: [sampleHighlight],
          images: [sampleImage],
          fields: [{ field: sampleField, text: "" }],
        },
        images: new Map([["img1", fakeImg]]),
        pointScale: 1,
      },
      { width: 600, height: 800 },
      { left: 0, top: 0, width: 600, height: 800 },
    );

    expect(ctx.fillRect).toHaveBeenCalledWith(0, 0, 600, 800);
    // Page image + inserted image
    expect(ctx.drawImage).toHaveBeenCalledTimes(2);
    expect(calls[0]).toBe("fillRect");
    expect(calls[1]).toBe("drawImage");
  });
});
