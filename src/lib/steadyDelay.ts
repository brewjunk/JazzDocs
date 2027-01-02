/**
 * How long to wait until the user pauses. The wait starts again with every change, but all of them
 * together never take longer than `maxMs`, so that work also gets done while the user keeps typing.
 */
export class SteadyDelay {
  private readonly pauseMs: number;
  private readonly maxMs: number;
  private firstChangeAt: number | null = null;

  constructor(pauseMs: number, maxMs: number) {
    this.pauseMs = pauseMs;
    this.maxMs = maxMs;
  }

  /** Takes in a change, and returns how many milliseconds to wait from now. */
  next(): number {
    const now = performance.now();
    this.firstChangeAt ??= now;
    return Math.max(0, Math.min(this.pauseMs, this.firstChangeAt + this.maxMs - now));
  }

  /** The work is being done, or there is none left. The next change starts anew. */
  reset(): void {
    this.firstChangeAt = null;
  }
}
