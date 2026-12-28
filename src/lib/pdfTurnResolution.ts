/** A frame is late when more time than this has passed since the one before. */
const LATE_AFTER_MS = 25;
/** A turn with fewer frames says too little about the PC. */
const MIN_FRAMES = 8;
/** A turn is slow when this part of its frames is late. */
const SLOW_WITH_LATE = 1 / 4;
/** The resolution of the turning pages, compared with the screen. */
const STEPS = [1, 0.75, 0.5] as const;

/**
 * Lowers the resolution of the turning pages when the PC cannot keep up. It is told the time of
 * each frame, and never measures on its own. These limits are chosen, not measured.
 */
export class PdfTurnResolution {
  private step = 0;
  private frames = 0;
  private lateFrames = 0;
  private lastFrameAt: number | null = null;

  /** It only changes when a turn ends, and never goes up again. */
  get scale(): number {
    return STEPS[this.step] ?? 1;
  }

  /** The page moved on its own in this frame. */
  frame(at: number): void {
    this.frames += 1;
    if (this.lastFrameAt !== null && at - this.lastFrameAt > LATE_AFTER_MS) this.lateFrames += 1;
    this.lastFrameAt = at;
  }

  /** No frame is due until the next one comes, such as while the user holds the page. */
  pause(): void {
    this.lastFrameAt = null;
  }

  endTurn(): void {
    const isSlow = this.frames >= MIN_FRAMES && this.lateFrames >= this.frames * SLOW_WITH_LATE;
    if (isSlow) this.step = Math.min(this.step + 1, STEPS.length - 1);
    this.frames = 0;
    this.lateFrames = 0;
    this.pause();
  }
}
