import { describe, expect, it } from "vitest";
import { PdfTurnResolution } from "./pdfTurnResolution";

/** Turns a page with this much time between its frames. */
function turn(resolution: PdfTurnResolution, gaps: number[], startsAt = 1000) {
  let now = startsAt;
  resolution.frame(now);
  for (const gap of gaps) resolution.frame((now += gap));
  resolution.endTurn();
  return now;
}

const gaps = (count: number, ms: number) => Array<number>(count).fill(ms);

describe("The resolution of a turning page", () => {
  it.each([
    ["60 Hz", 1000 / 60],
    ["50 Hz", 1000 / 50],
  ])("stays full at a steady %s", (_, gap) => {
    const resolution = new PdfTurnResolution();
    for (let i = 0; i < 5; i += 1) turn(resolution, gaps(45, gap));
    expect(resolution.scale).toBe(1);
  });

  it("goes down one step after a turn with a quarter of its frames late", () => {
    const resolution = new PdfTurnResolution();
    turn(resolution, [...gaps(6, 16), ...gaps(1, 40)]);
    expect(resolution.scale).toBe(1);
    turn(resolution, [...gaps(5, 16), ...gaps(2, 40)]);
    expect(resolution.scale).toBe(0.75);
  });

  it("stops at half, and does not go up again", () => {
    const resolution = new PdfTurnResolution();
    const scales = Array.from({ length: 4 }, () => {
      turn(resolution, gaps(20, 40));
      return resolution.scale;
    });
    expect(scales).toEqual([0.75, 0.5, 0.5, 0.5]);
    turn(resolution, gaps(45, 16));
    expect(resolution.scale).toBe(0.5);
  });

  it("does not change after one long pause", () => {
    const resolution = new PdfTurnResolution();
    turn(resolution, [...gaps(20, 16), 900, ...gaps(20, 16)]);
    expect(resolution.scale).toBe(1);
  });

  it("does not change after a turn with fewer than 8 frames", () => {
    const resolution = new PdfTurnResolution();
    turn(resolution, gaps(6, 100));
    expect(resolution.scale).toBe(1);
    turn(resolution, gaps(7, 100));
    expect(resolution.scale).toBe(0.75);
  });

  it("does not count the time between turns, or while a page is held", () => {
    const resolution = new PdfTurnResolution();
    let now = 0;
    for (let i = 0; i < 20; i += 1) now = turn(resolution, gaps(7, 16), now + 5000);
    for (let i = 0; i < 20; i += 1) {
      resolution.frame((now += 700));
      resolution.pause();
    }
    resolution.endTurn();
    expect(resolution.scale).toBe(1);
  });

  it("does not change before the turn ends", () => {
    const resolution = new PdfTurnResolution();
    for (let at = 0; at < 2000; at += 50) resolution.frame(at);
    expect(resolution.scale).toBe(1);
    resolution.endTurn();
    expect(resolution.scale).toBe(0.75);
  });
});
