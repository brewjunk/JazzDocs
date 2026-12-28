import type { DecodedPage, DecodeRequest, DecodeResponse } from "./pdfPageDecoder";

function bitmapOf({ blob, resize }: DecodeRequest): Promise<ImageBitmap> {
  return createImageBitmap(blob, {
    colorSpaceConversion: "none",
    premultiplyAlpha: "none",
    ...(resize
      ? { resizeWidth: resize.width, resizeHeight: resize.height, resizeQuality: "high" }
      : {}),
  });
}

async function pixelsOf({ blob, resize }: DecodeRequest): Promise<ImageData> {
  const bitmap = await createImageBitmap(blob);
  const { width, height } = resize ?? bitmap;
  // Reading from it often keeps the canvas out of the graphics memory.
  const g = new OffscreenCanvas(width, height).getContext("2d", {
    alpha: false,
    willReadFrequently: true,
  });
  if (!g) throw new Error("The page could not be drawn");
  g.imageSmoothingQuality = "high";
  g.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();
  return g.getImageData(0, 0, width, height);
}

/** Decodes pages for the page turn. Shrinking a large page takes longer than a few frames. */
self.addEventListener("message", (event: MessageEvent<DecodeRequest>) => {
  const { id, asPixels } = event.data;
  const decoding: Promise<DecodedPage> = asPixels ? pixelsOf(event.data) : bitmapOf(event.data);
  decoding.then(
    (page) => {
      const response: DecodeResponse = { id, page };
      self.postMessage(response, {
        transfer: [page instanceof ImageData ? page.data.buffer : page],
      });
    },
    () => {
      const response: DecodeResponse = { id, page: null };
      self.postMessage(response);
    },
  );
});
