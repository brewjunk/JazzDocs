import { describe, expect, it } from "vitest";
import { eraseFromStroke, type EraserSweep, flattenStroke } from "./pdfEraser";

const page = { width: 600, height: 800 };
const at = (x: number, y: number) => ({ x: x / page.width, y: y / page.height });
const sweep = (from: [number, number], to = from, radius = 5): EraserSweep => ({
  from: at(...from),
  to: at(...to),
  radius,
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
    expect(inPoints(eraseFromStroke(line, 10, sweep([200, 100])))).toEqual([
      [[100, 100], [190, 100]],
      [[210, 100], [300, 100]],
    ]);
  });

  it("erases everything between two mouse positions", () => {
    expect(inPoints(eraseFromStroke(line, 10, sweep([150, 100], [250, 100])))).toEqual([
      [[100, 100], [140, 100]],
      [[260, 100], [300, 100]],
    ]);
    // Crossing the stroke in one quick move, with no mouse position on it.
    expect(inPoints(eraseFromStroke(line, 10, sweep([200, 20], [200, 180])))).toEqual([
      [[100, 100], [190, 100]],
      [[210, 100], [300, 100]],
    ]);
  });

  it("keeps the points that it does not touch", () => {
    const bent = [at(100, 100), at(200, 100), at(200, 200), at(300, 200)];
    expect(inPoints(eraseFromStroke(bent, 10, sweep([200, 150])))).toEqual([
      [[100, 100], [200, 100], [200, 140]],
      [[200, 160], [200, 200], [300, 200]],
    ]);
  });

  it("shortens an end, without leaving a dot", () => {
    expect(inPoints(eraseFromStroke(line, 10, sweep([100, 100])))).toEqual([[[110, 100], [300, 100]]]);
    expect(inPoints(eraseFromStroke(line, 10, sweep([110.5, 100])))).toEqual([
      [[121, 100], [300, 100]],
    ]);
  });

  it("removes all of a stroke, and a dot", () => {
    expect(eraseFromStroke(line, 10, sweep([90, 100], [310, 100]))).toEqual([]);
    expect(eraseFromStroke([at(50, 50)], 10, sweep([55, 50]))).toEqual([]);
  });

  it("says when it did not touch the stroke, also right after erasing there", () => {
    expect(eraseFromStroke(line, 10, sweep([200, 120]))).toBeNull();
    expect(eraseFromStroke([at(50, 50)], 10, sweep([80, 50]))).toBeNull();
    const [left, right] = eraseFromStroke(line, 10, sweep([200, 100]))!;
    expect(eraseFromStroke(left!, 10, sweep([200, 100]))).toBeNull();
    expect(eraseFromStroke(right!, 10, sweep([200, 100]))).toBeNull();
  });

  it("never leaves two round ends that overlap", () => {
    // Over the edge of a wide stroke, but too far out for a gap.
    expect(eraseFromStroke(line, 40, sweep([200, 122]))).toBeNull();
    for (let y = 100; y < 126; y += 1) {
      const pieces = inPoints(eraseFromStroke(line, 40, sweep([200, y])));
      if (pieces) expect(pieces[1]![0]![0]! - pieces[0]![1]![0]!).toBeGreaterThanOrEqual(40);
    }
    // The end of a stroke can be shortened from the side.
    expect(inPoints(eraseFromStroke(line, 40, sweep([100, 122])))![0]![0]![0]).toBeGreaterThan(100);
  });

  it("follows the curve that is drawn, and does not bend the rest", () => {
    const corner = flattenStroke([at(100, 100), at(200, 100), at(200, 200)], page);
    // The curve cuts the corner here, 12 points away from the lines between the points.
    const pieces = eraseFromStroke(corner, 6, sweep([175, 112.5], undefined, 4))!;
    expect(pieces).toHaveLength(2);
    expect(corner).toEqual(expect.arrayContaining(pieces[0]!.slice(0, -1)));
    expect(corner).toEqual(expect.arrayContaining(pieces[1]!.slice(1)));
    expect(eraseFromStroke(corner, 6, sweep([198, 102], undefined, 4))).toBeNull();
  });
});
