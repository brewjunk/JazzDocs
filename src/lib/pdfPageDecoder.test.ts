import { afterEach, describe, expect, it, vi } from "vitest";
import type { RenderedPdfPage } from "./ipc";
import { PdfPageDecoder, type DecodeRequest, type DecodeResponse } from "./pdfPageDecoder";

class FakeWorker {
  readonly posted: DecodeRequest[] = [];
  terminated = false;
  private readonly listeners = new Map<string, Array<(event: unknown) => void>>();

  addEventListener(type: string, handler: (event: unknown) => void) {
    const list = this.listeners.get(type) ?? [];
    list.push(handler);
    this.listeners.set(type, list);
  }

  postMessage(request: DecodeRequest) {
    this.posted.push(request);
  }

  emitMessage(data: DecodeResponse) {
    for (const handler of this.listeners.get("message") ?? []) {
      handler({ data });
    }
  }

  emitError() {
    for (const handler of this.listeners.get("error") ?? []) {
      handler({});
    }
  }

  terminate() {
    this.terminated = true;
  }
}

function renderedPage(width: number, blob: Blob | null = new Blob([new Uint8Array([1, 2, 3])])): RenderedPdfPage {
  return {
    pageIndex: 0,
    width,
    height: Math.round(width * 1.25),
    dataUrl: "",
    blob: blob as Blob,
  };
}

describe("PdfPageDecoder", () => {
  const originalWorker = globalThis.Worker;

  afterEach(() => {
    globalThis.Worker = originalWorker;
  });

  function createDecoder() {
    let instance!: FakeWorker;
    globalThis.Worker = vi.fn(function () {
      instance = new FakeWorker();
      return instance;
    }) as unknown as typeof Worker;
    const decoder = new PdfPageDecoder();
    return { decoder, worker: instance };
  }

  it("returns null immediately when the rendered page has no blob", async () => {
    const { decoder, worker } = createDecoder();
    const result = await decoder.decode(renderedPage(800, null), { width: 400, height: 500 }, 1000);
    expect(result).toBeNull();
    expect(worker.posted).toHaveLength(0);
  });

  it("only requests resizing when the picture exceeds the allowed width threshold", async () => {
    const { decoder, worker } = createDecoder();
    const decoded = {} as ImageBitmap;

    // 410 <= min(400 * 1.05 = 420, max(400, 1000) = 1000) -> no resize
    const p1 = decoder.decode(renderedPage(410), { width: 400, height: 500 }, 1000);
    expect(worker.posted[0].resize).toBeNull();
    worker.emitMessage({ id: worker.posted[0].id, page: decoded });
    expect(await p1).toBe(decoded);

    // 800 > min(400 * 1.05 = 420, max(400, 1000) = 1000) -> resize to target size
    const p2 = decoder.decode(renderedPage(800), { width: 400, height: 500 }, 1000);
    expect(worker.posted[1].resize).toEqual({ width: 400, height: 500 });
    worker.emitMessage({ id: worker.posted[1].id, page: decoded });
    expect(await p2).toBe(decoded);
  });

  it("resolves pending requests to null on worker error and terminates on dispose", async () => {
    const { decoder, worker } = createDecoder();
    const pendingOnError = decoder.decode(renderedPage(600), { width: 400, height: 500 }, 1000);
    worker.emitError();
    expect(await pendingOnError).toBeNull();

    const pendingOnDispose = decoder.decode(renderedPage(600), { width: 400, height: 500 }, 1000);
    decoder.dispose();
    expect(worker.terminated).toBe(true);
    expect(await pendingOnDispose).toBeNull();
  });
});
