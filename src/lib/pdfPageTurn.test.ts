import { describe, expect, it } from "vitest";
import {
  advanceTurn,
  foldOf,
  hurryTurn,
  type PageTurn,
  playTurn,
  releaseTurn,
  releaseVelocity,
  turnProgress,
} from "./pdfPageTurn";

const WIDTH = 600;
const HEIGHT = 850;

function heldAt(distance: number, tilt = 0.2): PageTurn {
  return { direction: 1, to: 1, distance, tilt, grip: 200, motion: { kind: "held" } };
}

function play(turn: PageTurn): { end: string; at: number } {
  for (let at = 0; at < 5000; at += 16) {
    const end = advanceTurn(turn, 16, WIDTH);
    if (end) return { end, at };
  }
  throw new Error("The page never came to rest");
}

describe("A turning page", () => {
  it("turns by itself in the given time, and always forwards", () => {
    const turn = heldAt(0);
    playTurn(turn, 760);
    let previous = 0;
    for (let at = 10; at < 760; at += 10) {
      expect(advanceTurn(turn, 10, WIDTH)).toBeNull();
      expect(turn.distance).toBeGreaterThanOrEqual(previous);
      previous = turn.distance;
    }
    expect(advanceTurn(turn, 10, WIDTH)).toBe("turned");
    expect(turnProgress(turn, WIDTH)).toBe(1);
  });

  it("does not jump when the user hurries it", () => {
    const turn = heldAt(0);
    playTurn(turn, 760);
    advanceTurn(turn, 300, WIDTH);
    const before = turn.distance;
    hurryTurn(turn);
    advanceTurn(turn, 0, WIDTH);
    expect(turn.distance).toBeCloseTo(before);
    expect(play(turn).at).toBeLessThan(300);
  });

  it.each([
    ["let go early", 200, 0, "fellBack"],
    ["let go late", 700, 0, "turned"],
    ["flicked on from near the start", 60, 1200, "turned"],
    ["flicked back from near the end", 1000, -1200, "fellBack"],
  ])("when %s, ends the way the user expects", (_, distance, velocity, expected) => {
    const turn = heldAt(distance);
    releaseTurn(turn, velocity, WIDTH);
    const { end, at } = play(turn);
    expect(end).toBe(expected);
    expect(at).toBeLessThan(1500);
  });

  it("stays where it is while the user holds it", () => {
    const turn = heldAt(320);
    expect(advanceTurn(turn, 5000, WIDTH)).toBeNull();
    expect(turn.distance).toBe(320);
  });

  it("measures a flick, but not a drag that stopped before the user let go", () => {
    const samples = [
      { at: 0, distance: 0 },
      { at: 50, distance: 100 },
    ];
    expect(releaseVelocity(samples, 60)).toBe(2000);
    expect(releaseVelocity(samples, 400)).toBe(0);
    expect(releaseVelocity([], 0)).toBe(0);
  });

  it("never folds past the spine, however slanted it is", () => {
    for (const tilt of [-0.6, 0, 0.6]) {
      for (let distance = 0; distance <= 2 * WIDTH; distance += 40) {
        const fold = foldOf(heldAt(distance, tilt), WIDTH, HEIGHT);
        const slant = fold.normal.y / fold.normal.x;
        for (const corner of [-HEIGHT / 2, HEIGHT / 2]) {
          expect(fold.position - corner * slant).toBeGreaterThan(-WIDTH * 0.25);
        }
        expect(Math.hypot(fold.normal.x, fold.normal.y)).toBeCloseTo(1);
      }
    }
  });

  it("lies flat without shadows at the start and at the end", () => {
    expect(foldOf(heldAt(0), WIDTH, HEIGHT)).toMatchObject({ position: WIDTH, lift: 0 });
    expect(foldOf(heldAt(2 * WIDTH), WIDTH, HEIGHT).lift).toBe(0);
  });
});
