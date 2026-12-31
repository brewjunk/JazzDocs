import { describe, expect, it } from "vitest";
import { eraseFromStroke, type EraserSweep } from "./pdfEraser";

const page = { width: 600, height: 800 };
const at = (x: number, y: number) => ({ x: x / page.width, y: y / page.height });
const sweep = (from: [number, number], to = from, reach = 10): EraserSweep => ({
  from: at(...from),
  to: at(...to),
  reach,
  page,
});
/** The pieces in points of the page. */
const inPoints = (pieces: { x: number; y: number }[][] | null) =>
  pieces?.map((piece) =>
    piece.map(({ x, y }) => [Math.round(x * page.width), Math.round(y * page.height)]),
  );

describe("Erasing a part of a Highlight Brush stroke", () => {
  const line = [at(100, 100), at(300, 100)];

  it("cuts a straight stroke of two points in two", () => {
    expect(inPoints(eraseFromStroke(line, sweep([200, 100])))).toEqual([
      [[100, 100], [190, 100]],
      [[210, 100], [300, 100]],
    ]);
  });

  it("erases everything between two mouse positions", () => {
    expect(inPoints(eraseFromStroke(line, sweep([150, 100], [250, 100])))).toEqual([
      [[100, 100], [140, 100]],
      [[260, 100], [300, 100]],
    ]);
    // Crossing the stroke in one quick move, with no mouse position on it.
    expect(inPoints(eraseFromStroke(line, sweep([200, 20], [200, 180])))).toEqual([
      [[100, 100], [190, 100]],
      [[210, 100], [300, 100]],
    ]);
  });

  it("keeps the points that it does not touch", () => {
    const bent = [at(100, 100), at(200, 100), at(200, 200), at(300, 200)];
    expect(inPoints(eraseFromStroke(bent, sweep([200, 150])))).toEqual([
      [[100, 100], [200, 100], [200, 140]],
      [[200, 160], [200, 200], [300, 200]],
    ]);
  });

  it("shortens an end, without leaving a dot", () => {
    expect(inPoints(eraseFromStroke(line, sweep([100, 100])))).toEqual([[[110, 100], [300, 100]]]);
    expect(inPoints(eraseFromStroke(line, sweep([110.5, 100])))).toEqual([
      [[121, 100], [300, 100]],
    ]);
  });

  it("removes all of a stroke, and a dot", () => {
    expect(eraseFromStroke(line, sweep([90, 100], [310, 100]))).toEqual([]);
    expect(eraseFromStroke([at(50, 50)], sweep([55, 50]))).toEqual([]);
  });

  it("says when it did not touch the stroke, also right after erasing there", () => {
    expect(eraseFromStroke(line, sweep([200, 120]))).toBeNull();
    expect(eraseFromStroke([at(50, 50)], sweep([80, 50]))).toBeNull();
    const [left, right] = eraseFromStroke(line, sweep([200, 100]))!;
    expect(eraseFromStroke(left!, sweep([200, 100]))).toBeNull();
    expect(eraseFromStroke(right!, sweep([200, 100]))).toBeNull();
  });
});
