import { fromPartial } from "@total-typescript/shoehorn";
import { vi } from "vitest";
import type { JazzDocsIpc } from "../lib/ipc";
import { PdfPageCurl } from "../lib/pdfPageCurl";
import type { DecodeRequest, DecodeResponse } from "../lib/pdfPageDecoder";

interface PictureSize {
  width: number;
  height: number;
}

/**
 * jsdom can neither decode a picture nor draw with WebGL. This decodes only the size of each page,
 * and keeps the sizes that the page curl has. End it with `vi.unstubAllGlobals()`.
 */
export function fakePageDecoding() {
  vi.stubGlobal(
    "Worker",
    class extends EventTarget {
      postMessage({ id, blob, resize }: DecodeRequest) {
        const size = resize ?? (blob as unknown as PictureSize);
        const bitmap = fromPartial<ImageBitmap>({
          width: size.width,
          height: size.height,
          close() {},
        });
        const data: DecodeResponse = { id, page: bitmap };
        queueMicrotask(() => this.dispatchEvent(new MessageEvent("message", { data })));
      }
      terminate() {}
    },
  );
  vi.stubGlobal("requestIdleCallback", (run: () => void) => queueMicrotask(run));
  /** What the curl has of each page. */
  const turning = new Map<number, PictureSize>();
  const draw = vi.fn<PdfPageCurl["draw"]>();
  const setPicture = vi.fn<PdfPageCurl["setPicture"]>((page, { width, height }) => {
    turning.set(page, { width, height });
  });
  const forget = vi.fn((page: number) => void turning.delete(page));
  const curl = fromPartial<PdfPageCurl>({ draw, setPicture, forget, dispose: vi.fn() });

  /** Makes the rendered pages ones that can be decoded. */
  function decodable(render: JazzDocsIpc["renderPdfPage"]): JazzDocsIpc["renderPdfPage"] {
    return async (...request) => {
      const page = await render(...request);
      const blob = fromPartial<Blob & PictureSize>({ width: page.width, height: page.height });
      return { ...page, blob };
    };
  }
  return { curl, draw, turning, decodable };
}
