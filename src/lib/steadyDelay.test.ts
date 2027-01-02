import { afterEach, describe, expect, it, vi } from "vitest";
import { SteadyDelay } from "./steadyDelay";

describe("Waiting for a pause", () => {
  afterEach(() => vi.useRealTimers());

  it("starts again with each change, but ends in time while the changes go on", () => {
    vi.useFakeTimers();
    const delay = new SteadyDelay(450, 1000);
    const waits = [0, 300, 300, 300, 300].map((passed) => {
      vi.advanceTimersByTime(passed);
      return delay.next();
    });
    expect(waits).toEqual([450, 450, 400, 100, 0]);

    delay.reset();
    expect(delay.next()).toBe(450);
  });
});
