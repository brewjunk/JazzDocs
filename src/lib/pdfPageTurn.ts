/** The motion of a turning page in Reading Mode. */
export type TurnDirection = 1 | -1;

export interface PageTurn {
  readonly direction: TurnDirection;
  /** The spread that shows when the turn is complete. */
  readonly to: number;
  /** How far the free corner has moved, from 0 to two page widths. */
  distance: number;
  /** How slanted the fold is. */
  tilt: number;
  /** Where the page is held, from its middle. */
  readonly grip: number;
  motion: TurnMotion;
}

type TurnMotion =
  | { kind: "held" }
  | { kind: "eased"; from: number; elapsed: number; duration: number }
  | { kind: "released"; target: number; velocity: number };

export const CURL_DURATION_MS = 760;
export const FADE_DURATION_MS = 300;

const SPRING_STIFFNESS = 130;
const SPRING_DAMPING = 22.8;
const HURRIED = 0.55;
const FLICK_VELOCITY = 350;
const MAX_VELOCITY = 5200;
/** Letting go further than this, in page widths, completes the turn. */
const COMPLETES_AT = 0.72;

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function smoothstep(from: number, to: number, value: number): number {
  const t = clamp((value - from) / (to - from), 0, 1);
  return t * t * (3 - 2 * t);
}

/** Starts slowly and lands softly. */
export function turnEasing(progress: number): number {
  return progress < 0.38
    ? 0.5 * (progress / 0.38) ** 2.1
    : 1 - 0.5 * ((1 - progress) / 0.62) ** 2.75;
}

/** From 0 for the page at rest to 1 for a completed turn. */
export function turnProgress(turn: PageTurn, pageWidth: number): number {
  return pageWidth > 0 ? clamp(turn.distance / (2 * pageWidth), 0, 1) : 0;
}

/** Turns the rest of the page without the user. */
export function playTurn(turn: PageTurn, duration: number): void {
  turn.motion = { kind: "eased", from: turn.distance, elapsed: 0, duration };
}

/** Finishes a turn that is playing sooner, because the user wants to go on. */
export function hurryTurn(turn: PageTurn): void {
  const { motion } = turn;
  if (motion.kind !== "eased" || motion.duration <= 300) return;
  motion.duration *= HURRIED;
  motion.elapsed *= HURRIED;
}

/**
 * The user lets go. The page completes its turn or falls back. `reach` is how much of the page
 * the user can drag across, which is less than its width when it is zoomed.
 */
export function releaseTurn(
  turn: PageTurn,
  velocity: number,
  pageWidth: number,
  reach = pageWidth,
): void {
  const completes =
    velocity > FLICK_VELOCITY ||
    (velocity > -FLICK_VELOCITY && turn.distance > Math.min(pageWidth, reach) * COMPLETES_AT);
  turn.motion = {
    kind: "released",
    target: completes ? 2 * pageWidth : 0,
    velocity: clamp(velocity, -MAX_VELOCITY, MAX_VELOCITY),
  };
}

/** Whether the user let go of the page too early to turn it. */
export function isFallingBack({ motion }: PageTurn): boolean {
  return motion.kind === "released" && motion.target === 0;
}

/** Moves the page on by one frame. Says how the turn ended, once it has. */
export function advanceTurn(
  turn: PageTurn,
  elapsedMs: number,
  pageWidth: number,
): "turned" | "fellBack" | null {
  const { motion } = turn;
  if (motion.kind === "held") return null;
  if (motion.kind === "eased") {
    motion.elapsed += elapsedMs;
    const progress = clamp(motion.elapsed / motion.duration, 0, 1);
    turn.distance = motion.from + (2 * pageWidth - motion.from) * turnEasing(progress);
    return progress >= 1 ? "turned" : null;
  }
  const STEPS = 4;
  const step = Math.min(50, Math.max(0, elapsedMs)) / 1000 / STEPS;
  for (let i = 0; i < STEPS; i += 1) {
    const pull = -SPRING_STIFFNESS * (turn.distance - motion.target);
    motion.velocity += (pull - SPRING_DAMPING * motion.velocity) * step;
    turn.distance += motion.velocity * step;
  }
  const isAtRest = Math.abs(turn.distance - motion.target) < 0.6 && Math.abs(motion.velocity) < 30;
  if (!isAtRest) return null;
  return motion.target > 0 ? "turned" : "fellBack";
}

export interface DragSample {
  at: number;
  distance: number;
}

/** How fast the page moved when the user let go, in pixels per second. */
export function releaseVelocity(samples: DragSample[], now: number): number {
  const first = samples[0];
  const last = samples.at(-1);
  if (!first || !last || first === last || now - last.at >= 80) return 0;
  return ((last.distance - first.distance) / Math.max(1, last.at - first.at)) * 1000;
}

export interface PageFold {
  /** Where the fold crosses the middle of the page. */
  position: number;
  /** The direction across the fold. */
  normal: { x: number; y: number };
  radius: number;
  /** How strong the shadows are. */
  lift: number;
}

/** The shape of the curled page: it bends around a cylinder that lies on the fold. */
export function foldOf(turn: PageTurn, pageWidth: number, pageHeight: number): PageFold {
  const distance = clamp(turn.distance, 0, 2 * pageWidth);
  const remaining = 2 * pageWidth - distance;
  const fullRadius = pageWidth * 0.15;
  const radius = Math.max(0.05, Math.min(fullRadius, (0.9 * remaining) / Math.PI));
  const middle =
    pageWidth -
    distance / 2 -
    ((Math.PI * radius) / 2) * smoothstep(0, Math.PI * fullRadius * 1.15, distance);
  // The fold never slants so far that it would tear the page off the spine.
  const steepest = Math.max(0, middle / pageHeight);
  const slant =
    Math.sin(Math.PI * (turnProgress(turn, pageWidth) * 0.85 + 0.15)) *
    smoothstep(0, pageWidth * 0.2, distance);
  const tangent = clamp(turn.tilt * slant, -steepest, steepest);
  const length = Math.hypot(1, tangent);
  return {
    position: middle + turn.grip * tangent,
    normal: { x: 1 / length, y: tangent / length },
    radius,
    lift:
      smoothstep(0, pageWidth * 0.5, distance) * smoothstep(0, pageWidth * 0.45, remaining),
  };
}
