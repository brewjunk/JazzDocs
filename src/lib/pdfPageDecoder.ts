import type { RenderedPdfPage } from "./ipc";

export interface DecodeRequest {
  id: number;
  blob: Blob;
  resize: { width: number; height: number } | null;
}

export interface DecodeResponse {
  id: number;
  /** Null when the picture could not be decoded. */
  bitmap: ImageBitmap | null;
}

/** Decodes pages in the background, so that a turning page never has to wait for it. */
export class PdfPageDecoder {
  private readonly worker = new Worker(new URL("./pdfPageDecoder.worker.ts", import.meta.url), {
    type: "module",
  });
  private readonly waiting = new Map<number, (bitmap: ImageBitmap | null) => void>();
  private lastId = 0;

  constructor() {
    this.worker.addEventListener("message", (event: MessageEvent<DecodeResponse>) => {
      const { id, bitmap } = event.data;
      this.waiting.get(id)?.(bitmap);
      this.waiting.delete(id);
    });
    this.worker.addEventListener("error", () => this.giveUp());
  }

  /**
   * The page in the given size. A picture that is only a little wider keeps its own size, unless
   * it is wider than `maxWidth`. Null if there is no picture of the page.
   */
  decode(
    { blob, width }: RenderedPdfPage,
    size: { width: number; height: number },
    maxWidth: number,
  ): Promise<ImageBitmap | null> {
    if (!blob) return Promise.resolve(null);
    const id = ++this.lastId;
    return new Promise((resolve) => {
      this.waiting.set(id, resolve);
      const isTooWide = width > Math.min(size.width * 1.05, Math.max(size.width, maxWidth));
      const request: DecodeRequest = { id, blob, resize: isTooWide ? size : null };
      this.worker.postMessage(request);
    });
  }

  dispose(): void {
    this.worker.terminate();
    this.giveUp();
  }

  private giveUp(): void {
    for (const resolve of this.waiting.values()) resolve(null);
    this.waiting.clear();
  }
}
