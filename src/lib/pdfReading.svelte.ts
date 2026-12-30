import { tick, untrack } from "svelte";
import { prefersReducedMotion } from "./motion";
import {
  type BookSize,
  clampPan,
  MAX_BOOK_ZOOM,
  MIN_BOOK_ZOOM,
  type PageBox,
  pageBoxOn,
  paperShape,
  paperSize,
} from "./pdfBook";
import { PdfPageCurl } from "./pdfPageCurl";
import {
  type BookView,
  delay,
  MAX_WAIT_MS,
  PdfPagePictures,
  type ReadingModules,
} from "./pdfPagePictures.svelte";
import {
  advanceTurn,
  clamp,
  CURL_DURATION_MS,
  type DragSample,
  FADE_DURATION_MS,
  foldOf,
  hurryTurn,
  isFallingBack,
  type PageTurn,
  playTurn,
  releaseTurn,
  releaseVelocity,
  smoothstep,
  type TurnDirection,
  turnProgress,
} from "./pdfPageTurn";
import {
  bookShift,
  firstPageOfSpread,
  lastSpread,
  pagesOfSpread,
  spreadOfPage,
} from "./pdfSpreads";
import { PdfTurnResolution } from "./pdfTurnResolution";
import type { PdfViewerHost } from "./pdfViewerHost";

const SETTLE_MS = 140;
/** With more turns waiting than this, one turn takes the others along. */
const TURNED_ONE_BY_ONE = 2;
/** A drag shorter than this is still a click. */
const DRAG_STARTS_AT = 5;
/** The fade shows the other pages from here on. */
const FADE_TURNS_AT = 0.42;

type Drag =
  | {
      kind: "pan";
      x: number;
      y: number;
      from: { x: number; y: number };
      /** Whether it is clear that the user does not want to turn the page. */
      isDecided: boolean;
    }
  | {
      kind: "turn";
      x: number;
      y: number;
      from: number;
      /** How much further the page moves than the pointer. */
      gain: number;
      tilt: number | null;
      samples: DragSample[];
    };

/**
 * The open book of Reading Mode: which pages it shows, and how they turn. `PdfPagePictures`
 * keeps their pictures ready. It only works while something moves or changes. Create it while the component that shows
 * the book initializes, or where effects can run; it ends with them.
 */
export class PdfReading {
  private readonly host: PdfViewerHost;

  canvas = $state<HTMLCanvasElement | null>(null);
  /** Holds the resting pages, to know when their pictures can be seen. */
  book = $state<HTMLElement | null>(null);
  private screen = $state<BookSize>({ width: 0, height: 0 });
  private restingSpread = $state(0);
  private currentZoom = $state(MIN_BOOK_ZOOM);
  /** The zoom that pictures are rendered for. It follows once the user stops zooming. */
  private pictureZoom = $state(MIN_BOOK_ZOOM);
  private currentPan = $state({ x: 0, y: 0 });
  private movement = $state<{ to: number; progress: number; direction: TurnDirection } | null>(
    null,
  );
  /** The canvas shows the pages, not the elements below it. */
  private covered = $state(false);

  readonly pageCount = $derived.by(() => this.host.session.pages.length);
  private readonly shape = $derived.by(() => paperShape(this.host.session.pages));
  readonly paper = $derived.by(() => paperSize(this.shape, this.screen, this.currentZoom));
  readonly pan = $derived.by(() =>
    clampPan(this.currentPan, this.paper, this.screen, this.currentZoom),
  );

  /** Without it, such as when the user has turned animations off, turns fade. */
  private curl = $state.raw<PdfPageCurl | null>(null);
  private turn: PageTurn | null = null;
  private drag: Drag | null = null;
  /** The turns that wait for the page that is turning: forward above 0, back below 0. */
  private queued = 0;
  /** The spread the user wants to go to directly. */
  private goal: number | null = null;
  /** The spread of a turn that waits for its pictures before it starts. */
  private starting: number | null = null;
  private isDisposed = false;
  private frameRequest = 0;
  private lastFrameAt = 0;
  private settleTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly resolution = new PdfTurnResolution();
  private readonly pictures: PdfPagePictures;
  private shownVersion: string;

  constructor(host: PdfViewerHost, modules: ReadingModules, startPage: number) {
    this.host = host;
    this.restingSpread = clamp(
      spreadOfPage(startPage),
      0,
      lastSpread(host.session.pages.length),
    );
    this.pictures = new PdfPagePictures(host, modules, () => this.look(), () => {
      // Nothing else draws a page that is held still.
      if (this.turn?.motion.kind === "held") this.requestFrame();
    });
    this.shownVersion = this.pictures.version;
    $effect(() => {
      const { canvas } = this;
      if (canvas) untrack(() => this.prepareCurl(canvas));
    });
    $effect(() => {
      this.trackWhatPagesShow();
      untrack(() => this.refresh());
    });
    $effect(() => () => this.dispose());
  }

  // What is shown

  /** The spread that the resting pages show. */
  get spread(): number {
    const { movement } = this;
    if (!movement || this.covered) return this.restingSpread;
    return movement.progress < FADE_TURNS_AT ? this.restingSpread : movement.to;
  }

  /** The spread the user is on, or is about to be on. */
  get destination(): number {
    return this.movement?.to ?? this.restingSpread;
  }

  get zoom(): number {
    return this.currentZoom;
  }

  get isZoomed(): boolean {
    return this.currentZoom > MIN_BOOK_ZOOM;
  }

  get isTurning(): boolean {
    return this.movement !== null;
  }

  get isCovered(): boolean {
    return this.covered;
  }

  /** The first page of the spread the user is on, or is about to be on. */
  get firstPage(): number {
    return firstPageOfSpread(this.destination, this.pageCount);
  }

  /** How far the book lies to the side, in CSS pixels. It only slides along with the curl. */
  readonly shift = $derived.by(() => {
    const from = bookShift(this.curl ? this.restingSpread : this.spread, this.pageCount);
    const { movement } = this;
    if (!movement || !this.curl) return from * this.paper.width;
    const to = bookShift(movement.to, this.pageCount);
    return (from + (to - from) * smoothstep(0, 1, movement.progress)) * this.paper.width;
  });

  /** Where the spine meets the top of the book on the screen, on whole pixels to keep text sharp. */
  readonly origin = $derived.by(() => ({
    x: Math.floor(this.screen.width / 2) + this.pan.x + this.shift,
    y: Math.floor(this.screen.height / 2) + this.pan.y - Math.floor(this.paper.height / 2),
  }));

  /** How much of a side of the book there is, from 0 for no page to 1. */
  presence(side: "left" | "right"): number {
    const has = (spread: number) => (pagesOfSpread(spread, this.pageCount)[side] === null ? 0 : 1);
    const from = has(this.curl ? this.restingSpread : this.spread);
    const { movement } = this;
    if (!movement || !this.curl) return from;
    const [start, end] = (side === "right") === (movement.direction > 0) ? [0.05, 0.5] : [0.45, 0.95];
    return from + (has(movement.to) - from) * smoothstep(start, end, movement.progress);
  }

  /**
   * How visible the pages and the whole book are while a turn fades. Nothing moves in a fade: when
   * the book has to lie elsewhere, it goes there while it cannot be seen.
   */
  readonly fade = $derived.by(() => {
    const { movement } = this;
    if (!movement || this.covered) return { pages: 1, book: 1 };
    const { progress, to } = movement;
    const opacity = progress < FADE_TURNS_AT
      ? 1 - smoothstep(0, 0.4, progress)
      : smoothstep(FADE_TURNS_AT, 0.95, progress);
    const staysInPlace =
      bookShift(this.restingSpread, this.pageCount) === bookShift(to, this.pageCount);
    return staysInPlace ? { pages: opacity, book: 1 } : { pages: 1, book: opacity };
  });

  pageBox(pageIndex: number): PageBox {
    return pageBoxOn(this.paper, this.host.session.pages[pageIndex]);
  }

  pictureUrl(pageIndex: number): string | null {
    return this.pictures.url(pageIndex);
  }

  // Turning

  /**
   * Turns one page. Presses while a page moves wait, and turn as many pages. A key that is held
   * down lets only one turn wait, so that the book stops soon after the user lets go.
   */
  step(direction: TurnDirection, isKeyHeld = false): void {
    if (!this.turn && this.starting === null) {
      void this.play(this.restingSpread + direction, 1);
      return;
    }
    if (this.turn?.motion.kind === "held") return;
    if (!isKeyHeld || this.queued === 0) {
      // Never past the first or last page, or it would take as many presses to come back.
      const { landing } = this;
      const last = lastSpread(this.pageCount);
      this.queued = clamp(landing + this.queued + direction, 0, last) - landing;
    }
    if (this.turn) hurryTurn(this.turn);
    void this.pictures.prepare();
  }

  /** The spread that shows before the first waiting turn. */
  private get landing(): number {
    const { goal, turn, starting, restingSpread } = this;
    if (goal !== null) return goal;
    if (turn) return isFallingBack(turn) ? restingSpread : turn.to;
    return starting ?? restingSpread;
  }

  /** The spread that the next waiting turn goes to. */
  private get nextStop(): number {
    const { landing, queued } = this;
    const pages = Math.max(Math.min(1, Math.abs(queued)), Math.abs(queued) - TURNED_ONE_BY_ONE);
    return clamp(landing + Math.sign(queued) * pages, 0, lastSpread(this.pageCount));
  }

  /** Turns once, straight to the spread with this page. */
  goToPage(pageNumber: number): void {
    const pageIndex = clamp(pageNumber, 1, Math.max(1, this.pageCount)) - 1;
    this.queued = 0;
    this.goal = spreadOfPage(pageIndex);
    if (!this.turn && this.starting === null) this.goOn();
  }

  /** Does what the user asked for while the last page was turning. */
  private goOn(): boolean {
    const { goal } = this;
    if (goal !== null) {
      if (goal !== this.restingSpread) {
        void this.play(goal, 1);
        return true;
      }
      this.goal = null;
    }
    const { nextStop, restingSpread } = this;
    if (nextStop === restingSpread) {
      this.queued = 0;
      return false;
    }
    this.queued -= nextStop - restingSpread;
    void this.play(nextStop, 0.5);
    return true;
  }

  private async play(to: number, pace: number): Promise<void> {
    if (to < 0 || to > lastSpread(this.pageCount) || to === this.restingSpread) return;
    this.starting = to;
    void this.pictures.prepare();
    // The next spread is usually ready. One further away is not, and would turn blank.
    const isNext = Math.abs(to - this.restingSpread) === 1 && this.goal === null;
    await this.pictures.whenReady(isNext ? this.neededFor(to) : [this.restingSpread, to]);
    this.starting = null;
    if (this.isDisposed || this.turn) return;
    const turn = this.begin(to, this.paper.height * 0.34, 0.2);
    if (!turn) {
      this.queued = 0;
      return;
    }
    playTurn(turn, (this.curl ? CURL_DURATION_MS : FADE_DURATION_MS) * pace);
    this.requestFrame();
  }

  /** The spreads whose pictures a turn to the next spread waits for. */
  private neededFor(to: number): number[] {
    return this.pictures.isOutdated(to) ? [this.restingSpread, to] : [this.restingSpread];
  }

  private begin(to: number, grip: number, tilt: number): PageTurn | null {
    if (to < 0 || to > lastSpread(this.pageCount) || to === this.restingSpread) return null;
    const direction: TurnDirection = to > this.restingSpread ? 1 : -1;
    this.turn = { direction, to, distance: 0, tilt, grip, motion: { kind: "held" } };
    return this.turn;
  }

  private requestFrame(): void {
    if (this.frameRequest) return;
    this.lastFrameAt = 0;
    this.resolution.pause();
    this.frameRequest = requestAnimationFrame(this.frame);
  }

  private readonly frame = (now: number): void => {
    this.frameRequest = 0;
    const { turn } = this;
    if (!turn || this.isDisposed) return;
    const elapsed = this.lastFrameAt ? now - this.lastFrameAt : 0;
    this.lastFrameAt = now;
    // A held page only moves with the pointer, so its frames say nothing about the PC.
    if (this.curl && turn.motion.kind !== "held") this.resolution.frame(now);
    const end = advanceTurn(turn, elapsed, this.paper.width);
    if (end) {
      this.finish(end === "turned");
      return;
    }
    this.show(turn);
    if (turn.motion.kind !== "held") this.frameRequest = requestAnimationFrame(this.frame);
  };

  private show(turn: PageTurn): void {
    const { to, direction } = turn;
    this.movement = { to, direction, progress: turnProgress(turn, this.paper.width) };
    if (!this.curl) return;
    const from = pagesOfSpread(this.restingSpread, this.pageCount);
    const next = pagesOfSpread(to, this.pageCount);
    const isForward = direction > 0;
    const { paper, screen, origin } = this;
    this.curl.draw({
      screen,
      paper,
      zoom: this.currentZoom,
      direction,
      center: { x: origin.x, y: origin.y + paper.height / 2 },
      fold: foldOf(turn, paper.width, paper.height),
      below: isForward
        ? { left: from.left, right: next.right }
        : { left: next.left, right: from.right },
      front: isForward ? from.right : from.left,
      back: isForward ? next.left : next.right,
    });
    this.covered = true;
  }

  private finish(isTurned: boolean): void {
    if (!this.turn) return;
    if (isTurned) this.restingSpread = this.turn.to;
    if (this.goal === this.restingSpread) this.goal = null;
    this.turn = null;
    this.movement = null;
    this.resolution.endTurn();
    if (this.goOn()) return;
    void this.pictures.prepare();
    if (this.covered) void this.uncover();
  }

  /** Shows the resting pages again, but not before their pictures can be seen. */
  private async uncover(): Promise<void> {
    await tick();
    const images = [...(this.book?.querySelectorAll<HTMLImageElement>("img[data-page]") ?? [])];
    const shown = Promise.allSettled(images.map((image) => image.decode()));
    await Promise.race([shown, delay(MAX_WAIT_MS)]);
    if (!this.turn && !this.isDisposed) this.covered = false;
  }

  /** Ends a turn at once, because the book changes size. */
  private stopTurn(): void {
    if (this.turn) this.finish(this.turn.distance > this.paper.width);
  }

  // Dragging and zooming

  /** The user puts a finger down, or presses the mouse button. */
  startDrag(x: number, y: number): void {
    if (this.isZoomed && !this.turn) {
      this.drag = { kind: "pan", x, y, from: this.pan, isDecided: false };
      return;
    }
    this.drag = { kind: "turn", x, y, from: 0, gain: 1.3, tilt: null, samples: [] };
    if (!this.turn) return;
    // Catches the page in the air.
    this.queued = 0;
    this.goal = null;
    this.turn.motion = { kind: "held" };
    this.drag.from = this.turn.distance;
  }

  moveDrag(x: number, y: number, at: number): void {
    const { drag, paper } = this;
    if (!drag) return;
    const dx = x - drag.x;
    const dy = y - drag.y;
    if (drag.kind === "pan") {
      if (!drag.isDecided) {
        if (Math.hypot(dx, dy) < DRAG_STARTS_AT) return;
        drag.isDecided = true;
        if (this.turnsZoomedPage(dx, dy)) {
          this.drag = { kind: "turn", x: drag.x, y: drag.y, from: 0, gain: 1.3, tilt: null, samples: [] };
          this.moveDrag(x, y, at);
          return;
        }
      }
      this.currentPan = { x: drag.from.x + dx, y: drag.from.y + dy };
      return;
    }
    if (!this.turn && !this.startDraggedTurn(drag, dx)) return;
    const { turn } = this;
    if (!turn) return;
    turn.distance = clamp(
      drag.from - dx * turn.direction * drag.gain,
      0,
      2 * paper.width,
    );
    if (drag.tilt !== null) turn.tilt = clamp(drag.tilt - (dy / paper.height) * 0.7, -0.6, 0.6);
    drag.samples = [...drag.samples.slice(-5), { at, distance: turn.distance }];
    this.requestFrame();
  }

  /**
   * Whether a drag on the zoomed book turns the page. It does when it goes sideways and the outer
   * edge of that page can be seen. Otherwise there is more of the page to move to.
   */
  private turnsZoomedPage(dx: number, dy: number): boolean {
    if (Math.abs(dx) <= Math.abs(dy)) return false;
    const direction: TurnDirection = dx < 0 ? 1 : -1;
    const to = this.restingSpread + direction;
    if (to < 0 || to > lastSpread(this.pageCount)) return false;
    const spine = this.pan.x + this.shift;
    return this.paper.width + spine * direction <= this.screen.width / 2;
  }

  private startDraggedTurn(drag: Extract<Drag, { kind: "turn" }>, dx: number): boolean {
    const { paper, screen, pan } = this;
    if (Math.abs(dx) < DRAG_STARTS_AT || this.starting !== null) return false;
    const direction: TurnDirection = dx < 0 ? 1 : -1;
    if (!this.pictures.isReady(this.neededFor(this.restingSpread + direction))) return false;
    const half = paper.height / 2;
    const grip = clamp(drag.y - screen.height / 2 - pan.y, -half, half);
    const turn = this.begin(this.restingSpread + direction, grip, (grip / half) * 0.34);
    if (!turn) return false;
    // The corner follows the pointer from where the user took the page.
    const fromSpine = (drag.x - screen.width / 2 - pan.x - this.shift) * direction;
    drag.gain = fromSpine > 0 ? clamp((2 * paper.width) / (fromSpine + paper.width), 1, 2) : 1.7;
    drag.tilt = turn.tilt;
    return true;
  }

  endDrag(at: number): void {
    const { drag, turn } = this;
    this.drag = null;
    if (drag?.kind !== "turn" || turn?.motion.kind !== "held") return;
    const velocity = releaseVelocity(drag.samples, at);
    releaseTurn(turn, velocity, this.paper.width, this.screen.width / 2);
    this.requestFrame();
  }

  get isDragging(): boolean {
    return this.drag !== null;
  }

  panBy(dx: number, dy: number): void {
    if (!this.isZoomed) return;
    this.currentPan = { x: this.pan.x + dx, y: this.pan.y + dy };
    // Nothing else draws a page that is held still.
    if (this.turn) this.requestFrame();
  }

  /** Zooms around a point on the screen. */
  zoomTo(zoom: number, x = this.screen.width / 2, y = this.screen.height / 2): void {
    if (this.turn || this.starting !== null) return;
    let next = clamp(zoom, MIN_BOOK_ZOOM, MAX_BOOK_ZOOM);
    if (next - MIN_BOOK_ZOOM < 0.03) next = MIN_BOOK_ZOOM;
    const ratio = next / this.currentZoom;
    const fromMiddle = { x: x - this.screen.width / 2, y: y - this.screen.height / 2 };
    const { pan } = this;
    this.currentPan = {
      x: fromMiddle.x - (fromMiddle.x - pan.x) * ratio,
      y: fromMiddle.y - (fromMiddle.y - pan.y) * ratio,
    };
    this.currentZoom = next;
    this.settleSoon();
  }

  resize(width: number, height: number): void {
    if (width === this.screen.width && height === this.screen.height) return;
    const isFirst = this.screen.width === 0;
    this.stopTurn();
    this.screen = { width, height };
    if (isFirst) this.refresh();
    else this.settleSoon();
  }

  /** Renders for the new size once it stays the same for a moment. */
  private settleSoon(): void {
    if (this.settleTimer) clearTimeout(this.settleTimer);
    this.settleTimer = setTimeout(() => {
      this.settleTimer = null;
      this.pictureZoom = this.currentZoom;
      this.refresh();
    }, SETTLE_MS);
  }

  // Pictures

  /** What the pictures are prepared for. */
  private look(): BookView {
    const { turn, starting, restingSpread } = this;
    return {
      screen: this.screen,
      shape: this.shape,
      paper: this.paper,
      pictureZoom: this.pictureZoom,
      spread: restingSpread,
      destination: this.destination,
      turningTo: turn?.to ?? starting,
      isMoving: turn !== null,
      goal: this.goal,
      waitingFor: this.queued === 0 ? null : this.nextStop,
      turningScale: this.resolution.scale,
    };
  }

  /** Reads everything that changes how a page looks, so that the effect runs again. */
  private trackWhatPagesShow(): void {
    void this.pictures.version;
    void this.pictureZoom;
    this.pictures.trackMarks(this.restingSpread);
  }

  private refresh(): void {
    const { version } = this.pictures;
    if (version !== this.shownVersion) {
      this.shownVersion = version;
      this.stopTurn();
      this.goal = null;
      this.queued = 0;
      this.restingSpread = Math.min(this.restingSpread, lastSpread(this.pageCount));
      this.pictures.reset();
    }
    void this.pictures.prepare();
  }

  private prepareCurl(canvas: HTMLCanvasElement): void {
    if (this.curl || prefersReducedMotion()) return;
    this.curl = PdfPageCurl.create(canvas, () => this.useFade());
    this.pictures.useCurl(this.curl);
    void this.pictures.prepare();
  }

  /** The graphics chip gave up, so go on without it. */
  private useFade(): void {
    this.curl = null;
    this.covered = false;
    this.pictures.useCurl(null);
  }

  private dispose(): void {
    this.isDisposed = true;
    if (this.frameRequest) cancelAnimationFrame(this.frameRequest);
    if (this.settleTimer) clearTimeout(this.settleTimer);
    // They take their pictures from the curl, so they go first.
    this.pictures.dispose();
    this.curl?.dispose();
    this.curl = null;
  }
}
