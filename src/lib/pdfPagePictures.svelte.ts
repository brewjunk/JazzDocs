import type { RenderedPdfPage } from "./ipc";
import type { PdfAnnotationEditing } from "./pdfAnnotationEditing.svelte";
import {
  type BookSize,
  maxShownPageBytes,
  MIN_BOOK_ZOOM,
  pageBoxOn,
  paperSize,
  turningPictureScale,
} from "./pdfBook";
import type { PdfFormFilling } from "./pdfFormFilling.svelte";
import type { PdfImageEditing } from "./pdfImageEditing.svelte";
import type { PdfPageCurl } from "./pdfPageCurl";
import { type DecodedPage, PdfPageDecoder } from "./pdfPageDecoder";
import { hasMarks, marksKey, type PageMarks, paintPage } from "./pdfPagePicture";
import { pagesOfSpread, pagesToPrepare, spreadOfPage } from "./pdfSpreads";
import type { PdfViewerHost } from "./pdfViewerHost";
import {
  exactPixelWidth,
  isSupersededError,
  MAX_RENDERED_PAGE_DECODED_BYTES,
  releaseRenderedPage,
} from "./pdfViewport";

/** The longest that anything waits for pictures. */
export const MAX_WAIT_MS = 500;
const MAX_ATTEMPTS = 3;
const BYTES_PER_PIXEL = 4;

/** The features that draw something on a page. */
export interface ReadingModules {
  annotations: PdfAnnotationEditing;
  images: PdfImageEditing;
  forms: PdfFormFilling;
}

interface PagePictureEntry {
  pixelWidth: number;
  rendered: RenderedPdfPage;
}

/** The open book at one moment, as far as its pictures depend on it. */
export interface BookView {
  screen: BookSize;
  shape: number;
  /** The paper as it is on the screen now. */
  paper: BookSize;
  /** The zoom to render the shown pages for. */
  pictureZoom: number;
  /** The spread that rests below a turning page. */
  spread: number;
  /** The spread the user is on, or is about to be on. */
  destination: number;
  /** The spread of the turn that moves, or that waits for its pictures. */
  turningTo: number | null;
  /** Whether a page is in the air. */
  isMoving: boolean;
  /** The spread the user wants to go to directly. */
  goal: number | null;
  /** The spread that the next waiting turn goes to. */
  waitingFor: number | null;
  /** The most resolution for the turning pages, compared with the screen. */
  turningScale: number;
}

export function delay(ms: number): Promise<void> {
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

/** Pixels can only be drawn on another picture from a canvas. */
function drawable(page: DecodedPage): CanvasImageSource {
  if (!("data" in page)) return page;
  const canvas = document.createElement("canvas");
  canvas.width = page.width;
  canvas.height = page.height;
  canvas.getContext("2d", { alpha: false, willReadFrequently: true })?.putImageData(page, 0, 0);
  return canvas;
}

/**
 * The page pictures of Reading Mode: which ones the open book needs and in what order, and
 * rendering them, handing them to the page curl, and giving them up. It asks for the book each
 * time, and works only after `prepare` is called.
 */
export class PdfPagePictures {
  private readonly host: PdfViewerHost;
  private readonly modules: ReadingModules;
  private readonly look: () => BookView;
  private readonly onUploaded: () => void;

  private revision = $state(0);
  private readonly pictures = new Map<number, PagePictureEntry>();
  /** What the curl has of each page, to notice when it is out of date. */
  private readonly uploaded = new Map<number, { size: string; marks: string }>();
  private readonly attempts = new Map<string, number>();
  private waiting: Array<() => void> = [];
  private curl: PdfPageCurl | null = null;
  private pageDecoder: PdfPageDecoder | null = null;
  private scratch: HTMLCanvasElement | null = null;
  private isWorking = false;
  private isDisposed = false;

  /** `onUploaded` is called when the curl has a new picture to draw. */
  constructor(
    host: PdfViewerHost,
    modules: ReadingModules,
    look: () => BookView,
    onUploaded: () => void,
  ) {
    this.host = host;
    this.modules = modules;
    this.look = look;
    this.onUploaded = onUploaded;
  }

  /** Changes when the pictures are of other pages than before. */
  get version(): string {
    const { docId, pagesVersion } = this.host.session;
    return `${docId}:${pagesVersion}`;
  }

  /** The picture of a page to show, if there is one. */
  url(pageIndex: number): string | null {
    void this.revision;
    return this.pictures.get(pageIndex)?.rendered.dataUrl ?? null;
  }

  /** Reads what is shown on the pages around a spread, so that an effect runs when it changes. */
  trackMarks(spread: number): void {
    for (const pageIndex of pagesToPrepare(spread, this.pageCount)) this.marksOf(pageIndex);
  }

  /** The curl to hand pictures to. Without one, they are only rendered. */
  useCurl(curl: PdfPageCurl | null): void {
    this.curl = curl;
    this.uploaded.clear();
    this.wake();
  }

  /** Gives up every picture, because the pages are others now. */
  reset(): void {
    this.attempts.clear();
    this.keepOnly([]);
  }

  /** Gives up everything for good. The curl still has to be there. */
  dispose(): void {
    this.isDisposed = true;
    this.wake();
    this.keepOnly([]);
    this.curl = null;
    this.pageDecoder?.dispose();
    this.scratch = null;
  }

  private get pageCount(): number {
    return this.host.session.pages.length;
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
    const { spread: shown, turningTo, goal } = this.look();
    const spreads = [shown, turningTo, goal].filter((spread) => spread !== null);
    const now = spreads.flatMap((spread) => this.pagesOn(spread));
    return [...new Set([...now, ...this.pagesForLater()])];
  }

  /** While turns wait, only the pages of the next one: those in between are never seen. */
  private pagesForLater(): number[] {
    const { spread, destination, turningTo, goal, waitingFor } = this.look();
    if (goal !== null) return [];
    if (waitingFor !== null) return this.pagesOn(waitingFor);
    // The pages around a spread further away would come on top of those around this one.
    if (Math.abs((turningTo ?? spread) - spread) > 1) return [];
    return pagesToPrepare(destination, this.pageCount);
  }

  private pagesOn(spread: number): number[] {
    const { left, right } = pagesOfSpread(spread, this.pageCount);
    return [left, right].filter((page) => page !== null);
  }

  private isShown(pageIndex: number): boolean {
    return spreadOfPage(pageIndex) === this.look().spread;
  }

  /**
   * The shown pages are rendered for the zoom. So are the others, as far as there is room to turn
   * them, or their text would only get sharp once they rest.
   */
  private pixelWidthOf(pageIndex: number): number {
    const { shape, screen, pictureZoom } = this.look();
    const ratio = window.devicePixelRatio || 1;
    const widthAt = (zoom: number, scale = 1) => {
      const box = pageBoxOn(paperSize(shape, screen, zoom), this.host.session.pages[pageIndex]);
      // Only a very tall page is ever too large.
      const mostPixels = maxShownPageBytes(MAX_RENDERED_PAGE_DECODED_BYTES) / BYTES_PER_PIXEL;
      const most = Math.floor(Math.sqrt((mostPixels * box.width) / box.height));
      return Math.min(exactPixelWidth(box.width * scale, ratio), most);
    };
    if (this.isShown(pageIndex)) return widthAt(pictureZoom);
    const { scale } = this.roomForTurning(paperSize(shape, screen, pictureZoom));
    return Math.max(widthAt(MIN_BOOK_ZOOM), widthAt(pictureZoom, scale));
  }

  /** How large the pictures for turning can be beside the shown pages. */
  private roomForTurning(paper: BookSize): ReturnType<typeof turningPictureScale> {
    const ratio = window.devicePixelRatio || 1;
    return turningPictureScale(
      paper.width * paper.height * ratio * ratio * BYTES_PER_PIXEL,
      Math.max(0, ...this.pagesOn(this.look().spread).map((page) => this.shownBytesOf(page))),
      MAX_RENDERED_PAGE_DECODED_BYTES,
    );
  }

  /** The bytes that the picture of a page takes while it is shown. */
  private shownBytesOf(pageIndex: number): number {
    const { paper } = this.look();
    const box = pageBoxOn(paper, this.host.session.pages[pageIndex]);
    return (this.pixelWidthOf(pageIndex) ** 2 * box.height * BYTES_PER_PIXEL) / box.width;
  }

  private hasPicture(pageIndex: number): boolean {
    const have = this.pictures.get(pageIndex)?.pixelWidth ?? 0;
    const want = this.pixelWidthOf(pageIndex);
    return this.isShown(pageIndex) ? have === want : have >= want;
  }

  /**
   * The size of the picture that turns, and what is on it. `maxScale` is the largest scale of the
   * paper that there is room for.
   */
  private turningPicture(pageIndex: number) {
    const { paper, turningScale } = this.look();
    const ratio = window.devicePixelRatio || 1;
    const room = this.roomForTurning(paper);
    const scale = ratio * Math.min(turningScale, room.scale);
    // No picture turns with more detail than was rendered.
    const box = pageBoxOn(paper, this.host.session.pages[pageIndex]);
    const rendered = this.pictures.get(pageIndex)?.pixelWidth ?? 0;
    const fitting = Math.min(scale, rendered / Math.max(1, box.width));
    const width = Math.max(2, Math.round(paper.width * fitting));
    const height = Math.max(2, Math.round(paper.height * fitting));
    const key = { size: `${width}x${height}`, marks: marksKey(this.marksOf(pageIndex)) };
    return { width, height, maxScale: ratio * room.most, key };
  }

  private isUploaded(pageIndex: number): boolean {
    if (!this.curl || !this.pictures.has(pageIndex)) return true;
    const has = this.uploaded.get(pageIndex);
    const { size, marks } = this.turningPicture(pageIndex).key;
    // Another size can wait until the page rests, or it would change while the user looks.
    return has?.marks === marks && (has.size === size || this.look().isMoving);
  }

  /** Whether the curl has pictures of this spread, but no longer the right ones. */
  isOutdated(spread: number): boolean {
    return this.pagesOn(spread).some((page) => this.uploaded.has(page) && !this.isUploaded(page));
  }

  /** Whether these spreads can turn without showing something out of date. */
  isReady(spreads: number[]): boolean {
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
  async whenReady(spreads: number[]): Promise<void> {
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
  async prepare(): Promise<void> {
    if (this.isWorking || this.isDisposed || this.look().screen.width === 0) return;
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
    const { isMoving, turningTo } = this.look();
    for (const pageIndex of this.wantedPages()) {
      if (!this.hasPicture(pageIndex) && !this.hasGivenUp(pageIndex)) {
        return () => this.render(pageIndex);
      }
      const isInTurn = this.isShown(pageIndex) || spreadOfPage(pageIndex) === turningTo;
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
    const version = this.version;
    const { docId } = this.host.session;
    const pixelWidth = this.pixelWidthOf(pageIndex);
    const attemptKey = this.attemptKey(pageIndex);
    try {
      if (!docId) throw new Error("No PDF Document is open");
      const rendered = await this.host.ipc.renderPdfPage(docId, pageIndex, pixelWidth);
      if (this.isDisposed || version !== this.version) {
        releaseRenderedPage(rendered);
        return;
      }
      const previous = this.pictures.get(pageIndex);
      this.pictures.set(pageIndex, { pixelWidth, rendered });
      this.attempts.delete(attemptKey);
      this.revision += 1;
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
    const { width, height, maxScale, key } = this.turningPicture(pageIndex);
    const { paper } = this.look();
    const box = pageBoxOn(paper, this.host.session.pages[pageIndex]);
    const scale = width / paper.width;
    let page: DecodedPage | null = null;
    try {
      const size = {
        width: Math.max(1, Math.round(box.width * scale)),
        height: Math.max(1, Math.round(box.height * scale)),
      };
      page = await this.decoder.decode(picture.rendered, size, box.width * maxScale);
      if (!page) throw new Error("The page could not be decoded");
      const images = new Map<string, HTMLImageElement>();
      for (const image of marks.images) images.set(image.id, await decoded(image.imageDataUrl));
      if (this.look().turningTo === null) await whenIdle();
      if (this.isDisposed || !this.curl || this.pictures.get(pageIndex) !== picture) return;
      // A turn has started meanwhile, and shows the page in another size.
      if (this.isUploaded(pageIndex)) return;

      const isWholePaper = box.width === paper.width && box.height === paper.height;
      if (isWholePaper && !hasMarks(marks)) {
        this.curl.setPicture(pageIndex, page);
      } else {
        const scratch = (this.scratch ??= document.createElement("canvas"));
        scratch.width = width;
        scratch.height = height;
        const widthPt = this.host.session.pages[pageIndex]?.widthPt || 612;
        const source = drawable(page);
        paintPage(
          scratch,
          { page: source, marks, images, pointScale: box.width / widthPt },
          paper,
          box,
        );
        this.curl.setPicture(pageIndex, scratch);
      }
      this.uploaded.set(pageIndex, key);
      this.onUploaded();
    } catch {
      // Without a picture, the page turns blank.
      this.uploaded.set(pageIndex, key);
    } finally {
      if (page && "close" in page) page.close();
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
}
