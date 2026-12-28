import type { DecodeRequest, DecodeResponse } from "./pdfPageDecoder";

/** Decodes pages for the page turn. Shrinking a large page takes longer than a few frames. */
self.addEventListener("message", (event: MessageEvent<DecodeRequest>) => {
  const { id, blob, resize } = event.data;
  createImageBitmap(blob, {
    colorSpaceConversion: "none",
    premultiplyAlpha: "none",
    ...(resize
      ? { resizeWidth: resize.width, resizeHeight: resize.height, resizeQuality: "high" }
      : {}),
  }).then(
    (bitmap) => {
      const response: DecodeResponse = { id, bitmap };
      self.postMessage(response, { transfer: [bitmap] });
    },
    () => {
      const response: DecodeResponse = { id, bitmap: null };
      self.postMessage(response);
    },
  );
});
