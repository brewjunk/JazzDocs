import { tick, untrack } from "svelte";
import type { RenderedPdfPage } from "./ipc";
import { prefersReducedMotion } from "./motion";
import type { PdfAnnotationEditing } from "./pdfAnnotationEditing.svelte";
import {
  type BookSize,
  clampPan,
  MAX_BOOK_ZOOM,
  MIN_BOOK_ZOOM,
  type PageBox,
  pageBoxOn,
  paperShape,
  paperSize,
  turningPictureScale,
} from "./pdfBook";
import type { PdfFormFilling } from "./pdfFormFilling.svelte";
import type { PdfImageEditing } from "./pdfImageEditing.svelte";
import { PdfPageCurl } from "./pdfPageCurl";
import { PdfPageDecoder } from "./pdfPageDecoder";
import { hasMarks, marksKey, type PageMarks, paintPage } from "./pdfPagePicture";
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
  pagesToPrepare,
  spreadOfPage,
} from "./pdfSpreads";
import type { PdfViewerHost } from "./pdfViewerHost";
import {
  computeHiDpiPixelWidth,
  isSupersededError,
  MAX_RENDERED_PAGE_DECODED_BYTES,
  releaseRenderedPage,
} from "./pdfViewport";

const SETTLE_MS = 140;
const MAX_WAIT_MS = 500;
/** With more turns waiting than this, one turn takes the others along. */
const TURNED_ONE_BY_ONE = 2;
const MAX_ATTEMPTS = 3;
/** A drag shorter than this is still a click. */
const DRAG_STARTS_AT = 5;
/** The fade shows the other pages from here on. */
const FADE_TURNS_AT = 0.42;

interface ReadingModules {
  annotations: PdfAnnotationEditing;
  images: PdfImageEditing;
  forms: PdfFormFilling;
}

interface PagePictureEntry {
  pixelWidth: number;
  rendered: RenderedPdfPage;
}

type Drag =
  | { kind: "pan"; x: number; y: number; from: { x: number; y: number } }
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

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function whenIdle(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestIdleCallback === "function") {
      requestIdleCallback(() => resolve(), { timeout: 120 });
    } else {
      setTimeout(resolve, 0);
    }
  });
}

async function decoded(url: string): Promise<HTMLImageElement> {
  const image = new Image();
  image.src = url;
  await image.decode();
  return image;
}

/**
 * The open book of Reading Mode: which pages it shows, how they turn, and which pictures it keeps
 * ready. It only works while something moves or changes. Create it while the component that shows
 * the book initializes, or where effects can run; it ends with them.
 */
export class PdfReading {
  private readonly host: PdfViewerHost;
  private readonly modules: ReadingModules;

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
  private pictureRevision = $state(0);

  readonly pageCount = $derived.by(() => this.host.session.pages.length);
  private readonly shape = $derived.by(() => paperShape(this.host.session.pages));
  readonly paper = $derived.by(() => paperSize(this.shape, this.screen, this.currentZoom));
  readonly pan = $derived.by(() =>
    clampPan(this.currentPan, this.paper, this.screen, this.currentZoom),
  );

  /** Without it, such as when the user has turned animations off, turns fade. */
  private curl = $state.raw<PdfPageCurl | null>(null);
  private pageDecoder: PdfPageDecoder | null = null;
  private turn: PageTurn | null = null;
  private drag: Drag | null = null;
  /** The turns that wait for the page that is turning: forward above 0, back below 0. */
  private queued = 0;
  /** The spread the user wants to go to directly. */
  private goal: number | null = null;
  /** The spread of a turn that waits for its pictures before it starts. */
  private starting: number | null = null;
  private isWorking = false;
  private isDisposed = false;
  private frameRequest = 0;
  private lastFrameAt = 0;
  private settleTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly pictures = new Map<number, PagePictureEntry>();
  /** What the canvas has of each page, to notice when it is out of date. */
  private readonly uploaded = new Map<number, string>();
  private readonly attempts = new Map<string, number>();
  private waiting: Array<() => void> = [];
  private scratch: HTMLCanvasElement | null = null;
  private shownVersion: string;

  constructor(host: PdfViewerHost, modules: ReadingModules, startPage: number) {
    this.host = host;
    this.modules = modules;
    this.restingSpread = clamp(
      spreadOfPage(startPage),
      0,
      lastSpread(host.session.pages.length),
    );
    this.shownVersion = this.version();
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
    void this.pictureRevision;
    return this.pictures.get(pageIndex)?.rendered.dataUrl ?? null;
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
    void this.work();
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
    void this.work();
    // The next spread is usually ready. One further away is not, and would turn blank.
    const isNext = Math.abs(to - this.restingSpread) === 1 && this.goal === null;
    await this.whenReady(isNext ? [this.restingSpread] : [this.restingSpread, to]);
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

  private begin(to: number, grip: number, tilt: number): PageTurn | null {
    if (to < 0 || to > lastSpread(this.pageCount) || to === this.restingSpread) return null;
    const direction: TurnDirection = to > this.restingSpread ? 1 : -1;
    this.turn = { direction, to, distance: 0, tilt, grip, motion: { kind: "held" } };
    return this.turn;
  }

  private requestFrame(): void {
    if (this.frameRequest) return;
    this.lastFrameAt = 0;
    this.frameRequest = requestAnimationFrame(this.frame);
  }

  private readonly frame = (now: number): void => {
    this.frameRequest = 0;
    const { turn } = this;
    if (!turn || this.isDisposed) return;
    const elapsed = this.lastFrameAt ? now - this.lastFrameAt : 0;
    this.lastFrameAt = now;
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
    const { paper, screen, pan } = this;
    this.curl.draw({
      screen,
      paper,
      direction,
      center: {
        x: Math.floor(screen.width / 2) + pan.x + this.shift,
        y: Math.floor(screen.height / 2) + pan.y,
      },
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
    if (this.goOn()) return;
    void this.work();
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
    if (this.isZoomed) {
      this.drag = { kind: "pan", x, y, from: this.pan };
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

  private startDraggedTurn(drag: Extract<Drag, { kind: "turn" }>, dx: number): boolean {
    const { paper, screen } = this;
    if (Math.abs(dx) < DRAG_STARTS_AT || this.starting !== null) return false;
    if (!this.isReady([this.restingSpread])) return false;
    const direction: TurnDirection = dx < 0 ? 1 : -1;
    const half = paper.height / 2;
    const grip = clamp(drag.y - screen.height / 2, -half, half);
    const turn = this.begin(this.restingSpread + direction, grip, (grip / half) * 0.34);
    if (!turn) return false;
    // The corner follows the pointer from where the user took the page.
    const fromSpine = (drag.x - screen.width / 2 - this.shift) * direction;
    drag.gain = fromSpine > 0 ? clamp((2 * paper.width) / (fromSpine + paper.width), 1, 2) : 1.7;
    drag.tilt = turn.tilt;
    return true;
  }

  endDrag(at: number): void {
    const { drag, turn } = this;
    this.drag = null;
    if (drag?.kind !== "turn" || turn?.motion.kind !== "held") return;
    releaseTurn(turn, releaseVelocity(drag.samples, at), this.paper.width);
    this.requestFrame();
  }

  get isDragging(): boolean {
    return this.drag !== null;
  }

  panBy(dx: number, dy: number): void {
    if (this.isZoomed) this.currentPan = { x: this.pan.x + dx, y: this.pan.y + dy };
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

  // Preparing pages

  private version(): string {
    const { docId, pagesVersion } = this.host.session;
    return `${docId}:${pagesVersion}`;
  }

  /** Reads everything that changes how a page looks, so that the effect runs again. */
  private trackWhatPagesShow(): void {
    this.version();
    void this.pictureZoom;
    for (const pageIndex of pagesToPrepare(this.restingSpread, this.pageCount)) {
      this.marksOf(pageIndex);
    }
  }

  private refresh(): void {
    const version = this.version();
    if (version !== this.shownVersion) {
      this.shownVersion = version;
      this.stopTurn();
      this.goal = null;
      this.queued = 0;
      this.restingSpread = Math.min(this.restingSpread, lastSpread(this.pageCount));
      this.attempts.clear();
      this.keepOnly([]);
    }
    void this.work();
  }

  private prepareCurl(canvas: HTMLCanvasElement): void {
    if (this.curl || prefersReducedMotion()) return;
    this.curl = PdfPageCurl.create(canvas, () => this.useFade());
    void this.work();
  }

  /** The graphics chip gave up, so go on without it. */
  private useFade(): void {
    this.curl = null;
    this.uploaded.clear();
    this.covered = false;
    this.wake();
  }

  /** Only the curl needs it. */
  private get decoder(): PdfPageDecoder {
    return (this.pageDecoder ??= new PdfPageDecoder());
  }

  private marksOf(pageIndex: number): PageMarks {
    const { annotations, images, forms } = this.modules;
    return {
      annotations: annotations.onPage(pageIndex),
      images: images.onPage(pageIndex),
      fields: forms
        .onPage(pageIndex)
        .map((field) => ({ field, text: forms.shownText(field) })),
    };
  }

  /** Most urgent first. */
  private wantedPages(): number[] {
    const spreads = [this.restingSpread, this.turn?.to ?? this.starting, this.goal].filter(
      (spread) => spread !== undefined && spread !== null,
    );
    const now = spreads.flatMap((spread) => this.pagesOn(spread));
    return [...new Set([...now, ...this.pagesForLater()])];
  }

  /** While turns wait, only the pages of the next one: those in between are never seen. */
  private pagesForLater(): number[] {
    if (this.goal !== null) return [];
    if (this.queued !== 0) return this.pagesOn(this.nextStop);
    const to = this.turn?.to ?? this.starting ?? this.restingSpread;
    // The pages around a spread further away would come on top of those around this one.
    if (Math.abs(to - this.restingSpread) > 1) return [];
    return pagesToPrepare(this.destination, this.pageCount);
  }

  private pagesOn(spread: number): number[] {
    const { left, right } = pagesOfSpread(spread, this.pageCount);
    return [left, right].filter((page) => page !== null);
  }

  private isShown(pageIndex: number): boolean {
    return spreadOfPage(pageIndex) === this.restingSpread;
  }

  /** Only the shown pages are rendered for the zoom. The others get sharper once they are shown. */
  private pixelWidthOf(pageIndex: number): number {
    const zoom = this.isShown(pageIndex) ? this.pictureZoom : MIN_BOOK_ZOOM;
    const paper = paperSize(this.shape, this.screen, zoom);
    const box = pageBoxOn(paper, this.host.session.pages[pageIndex]);
    return computeHiDpiPixelWidth(box.width, window.devicePixelRatio);
  }

  private hasPicture(pageIndex: number): boolean {
    const have = this.pictures.get(pageIndex)?.pixelWidth ?? 0;
    const want = this.pixelWidthOf(pageIndex);
    return this.isShown(pageIndex) ? have === want : have >= want;
  }

  /** The size of the picture that turns, and what is on it. */
  private turningPicture(pageIndex: number): { width: number; height: number; key: string } {
    const { paper } = this;
    const ratio = window.devicePixelRatio || 1;
    const area = (size: BookSize) => size.width * size.height * ratio * ratio * 4;
    const scale =
      ratio * turningPictureScale(area(paper), 2, 6, MAX_RENDERED_PAGE_DECODED_BYTES);
    // No picture turns with more detail than was rendered.
    const box = this.pageBox(pageIndex);
    const rendered = this.pictures.get(pageIndex)?.pixelWidth ?? 0;
    const fitting = Math.min(scale, rendered / Math.max(1, box.width));
    const width = Math.max(2, Math.round(paper.width * fitting));
    const height = Math.max(2, Math.round(paper.height * fitting));
    return { width, height, key: `${width}x${height}:${marksKey(this.marksOf(pageIndex))}` };
  }

  private isUploaded(pageIndex: number): boolean {
    if (!this.curl || !this.pictures.has(pageIndex)) return true;
    return this.uploaded.get(pageIndex) === this.turningPicture(pageIndex).key;
  }

  /** Whether these spreads can turn without showing something out of date. */
  private isReady(spreads: number[]): boolean {
    return spreads.every((spread) => {
      const { left, right } = pagesOfSpread(spread, this.pageCount);
      return [left, right].every(
        (page) =>
          page === null ||
          this.hasGivenUp(page) ||
          (this.pictures.has(page) && this.isUploaded(page)),
      );
    });
  }

  /** Waits for these spreads, but never for long. */
  private async whenReady(spreads: number[]): Promise<void> {
    const deadline = performance.now() + MAX_WAIT_MS;
    while (!this.isDisposed && !this.isReady(spreads)) {
      const left = deadline - performance.now();
      if (left <= 0) return;
      await Promise.race([new Promise<void>((resolve) => this.waiting.push(resolve)), delay(left)]);
    }
  }

  private wake(): void {
    for (const resolve of this.waiting.splice(0)) resolve();
  }

  /** Prepares one page after another, until there is nothing left to do. */
  private async work(): Promise<void> {
    if (this.isWorking || this.isDisposed || this.screen.width === 0) return;
    this.isWorking = true;
    try {
      this.keepOnly(this.wantedPages());
      for (let job = this.nextJob(); job; job = this.nextJob()) {
        await job();
        this.wake();
        if (this.isDisposed) return;
        // Each step, or pages would pile up while the user turns one after another.
        this.keepOnly(this.wantedPages());
      }
      if (this.scratch) this.scratch.width = this.scratch.height = 1;
    } finally {
      this.isWorking = false;
    }
  }

  private nextJob(): (() => Promise<void>) | null {
    const isMoving = this.turn !== null;
    for (const pageIndex of this.wantedPages()) {
      if (!this.hasPicture(pageIndex) && !this.hasGivenUp(pageIndex)) {
        return () => this.render(pageIndex);
      }
      const isInTurn = this.isShown(pageIndex) || spreadOfPage(pageIndex) === this.turn?.to;
      // While a page moves, only what it shows is worth interrupting it for.
      if (!this.isUploaded(pageIndex) && (!isMoving || isInTurn)) {
        return () => this.upload(pageIndex);
      }
    }
    return null;
  }

  private attemptKey(pageIndex: number): string {
    return `${pageIndex}@${this.pixelWidthOf(pageIndex)}`;
  }

  private hasGivenUp(pageIndex: number): boolean {
    return (this.attempts.get(this.attemptKey(pageIndex)) ?? 0) >= MAX_ATTEMPTS;
  }

  private async render(pageIndex: number): Promise<void> {
    const version = this.version();
    const { docId } = this.host.session;
    const pixelWidth = this.pixelWidthOf(pageIndex);
    const attemptKey = this.attemptKey(pageIndex);
    try {
      if (!docId) throw new Error("No PDF Document is open");
      const rendered = await this.host.ipc.renderPdfPage(docId, pageIndex, pixelWidth);
      if (this.isDisposed || version !== this.version()) {
        releaseRenderedPage(rendered);
        return;
      }
      const previous = this.pictures.get(pageIndex);
      this.pictures.set(pageIndex, { pixelWidth, rendered });
      this.uploaded.delete(pageIndex);
      this.attempts.delete(attemptKey);
      this.pictureRevision += 1;
      // The page still shows the previous picture until the new one is in place.
      if (previous) setTimeout(() => releaseRenderedPage(previous.rendered), 60);
    } catch (err) {
      const failures = this.attempts.get(attemptKey) ?? 0;
      // A skipped page can be asked for again. Anything else fails again.
      this.attempts.set(attemptKey, isSupersededError(err) ? failures + 1 : MAX_ATTEMPTS);
    }
  }

  /** Gives the canvas the picture of a page, with everything that is shown on it. */
  private async upload(pageIndex: number): Promise<void> {
    const picture = this.pictures.get(pageIndex);
    if (!picture) return;
    const marks = this.marksOf(pageIndex);
    const { width, height, key } = this.turningPicture(pageIndex);
    const { paper } = this;
    const box = this.pageBox(pageIndex);
    const scale = width / paper.width;
    let page: ImageBitmap | null = null;
    try {
      page = await this.decoder.decode(picture.rendered, {
        width: Math.max(1, Math.round(box.width * scale)),
        height: Math.max(1, Math.round(box.height * scale)),
      });
      if (!page) throw new Error("The page could not be decoded");
      const images = new Map<string, HTMLImageElement>();
      for (const image of marks.images) images.set(image.id, await decoded(image.imageDataUrl));
      if (!this.turn && this.starting === null) await whenIdle();
      if (this.isDisposed || !this.curl || this.pictures.get(pageIndex) !== picture) return;

      const isWholePaper = box.width === paper.width && box.height === paper.height;
      if (isWholePaper && !hasMarks(marks)) {
        this.curl.setPicture(pageIndex, page);
      } else {
        const scratch = (this.scratch ??= document.createElement("canvas"));
        scratch.width = width;
        scratch.height = height;
        const widthPt = this.host.session.pages[pageIndex]?.widthPt || 612;
        paintPage(scratch, { page, marks, images, pointScale: box.width / widthPt }, paper, box);
        this.curl.setPicture(pageIndex, scratch);
      }
      this.uploaded.set(pageIndex, key);
      if (this.turn?.motion.kind === "held") this.requestFrame();
    } catch {
      // Without a picture, the page turns blank.
      this.uploaded.set(pageIndex, key);
    } finally {
      page?.close();
    }
  }

  private keepOnly(pageIndices: number[]): void {
    for (const [pageIndex, { rendered }] of [...this.pictures]) {
      if (pageIndices.includes(pageIndex)) continue;
      this.pictures.delete(pageIndex);
      this.uploaded.delete(pageIndex);
      this.curl?.forget(pageIndex);
      releaseRenderedPage(rendered);
    }
  }

  private dispose(): void {
    this.isDisposed = true;
    if (this.frameRequest) cancelAnimationFrame(this.frameRequest);
    if (this.settleTimer) clearTimeout(this.settleTimer);
    this.wake();
    this.keepOnly([]);
    this.curl?.dispose();
    this.curl = null;
    this.pageDecoder?.dispose();
    this.scratch = null;
  }
}
