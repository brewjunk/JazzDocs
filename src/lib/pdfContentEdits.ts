import type {
  PdfFormFieldInfo,
  PdfImagePlacement,
  PdfNormalizedRect,
  PdfTextEdit,
} from "./ipc";
import {
  clampNormalizedRect,
  clampNormalizedResizeRect,
  isSideways,
  nextUniqueId,
  normalizeRotationDegrees,
  rotateNormalizedRect,
} from "./pdfGeometry";

export const DEFAULT_IMAGE_WIDTH_NORM = 0.28;
export const DEFAULT_IMAGE_HEIGHT_NORM = 0.14;
const MIN_IMAGE_WIDTH_NORM = 0.05;
const MIN_IMAGE_HEIGHT_NORM = 0.04;

const RECT_EPSILON = 1e-4;

export function cloneTextEdits(edits: PdfTextEdit[]): PdfTextEdit[] {
  return edits.map((e) => ({ ...e }));
}

export function textEditsEqual(a: PdfTextEdit[], b: PdfTextEdit[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (
      a[i].pageIndex !== b[i].pageIndex ||
      a[i].objectIndex !== b[i].objectIndex ||
      a[i].text !== b[i].text
    ) {
      return false;
    }
  }
  return true;
}

export function upsertTextEdit(
  edits: PdfTextEdit[],
  next: PdfTextEdit,
): PdfTextEdit[] {
  const existingIdx = edits.findIndex(
    (e) =>
      e.pageIndex === next.pageIndex && e.objectIndex === next.objectIndex,
  );
  if (existingIdx >= 0) {
    const copy = cloneTextEdits(edits);
    // The first edit knows the text that is in the PDF Document.
    copy[existingIdx] = { ...next, originalText: edits[existingIdx].originalText };
    return copy;
  }
  return [...cloneTextEdits(edits), { ...next }];
}

export function cloneImagePlacements(
  images: PdfImagePlacement[],
): PdfImagePlacement[] {
  return images.map((img) => ({
    ...img,
    rect: { ...img.rect },
  }));
}

export function imagePlacementsEqual(
  a: PdfImagePlacement[],
  b: PdfImagePlacement[],
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i];
    const y = b[i];
    if (
      x.id !== y.id ||
      x.pageIndex !== y.pageIndex ||
      x.imageDataUrl !== y.imageDataUrl ||
      (x.rotation ?? 0) !== (y.rotation ?? 0) ||
      Math.abs(x.rect.left - y.rect.left) > RECT_EPSILON ||
      Math.abs(x.rect.top - y.rect.top) > RECT_EPSILON ||
      Math.abs(x.rect.width - y.rect.width) > RECT_EPSILON ||
      Math.abs(x.rect.height - y.rect.height) > RECT_EPSILON
    ) {
      return false;
    }
  }
  return true;
}

export function nextUniqueImageId(existing: PdfImagePlacement[]): string {
  return nextUniqueId(
    "img",
    existing.map((i) => i.id),
  );
}

export function clampImageRect(rect: PdfNormalizedRect): PdfNormalizedRect {
  return clampNormalizedRect(rect, MIN_IMAGE_WIDTH_NORM, MIN_IMAGE_HEIGHT_NORM);
}

export function clampImageResizeRect(
  origin: PdfNormalizedRect,
  nextWidth: number,
  nextHeight: number,
): PdfNormalizedRect {
  return clampNormalizedResizeRect(
    origin,
    nextWidth,
    nextHeight,
    MIN_IMAGE_WIDTH_NORM,
    MIN_IMAGE_HEIGHT_NORM,
  );
}

/**
 * Inline style that centers a picture in its box on a page of the given CSS pixel size. `rect` is
 * the box, which can differ from the stored one while the user drags it.
 */
export function imageContentStyle(
  img: PdfImagePlacement,
  rect: PdfNormalizedRect,
  pageWidth: number,
  pageHeight: number,
): string {
  const rotation = normalizeRotationDegrees(img.rotation ?? 0);
  const box = [rect.width * pageWidth, rect.height * pageHeight];
  const [width, height] = isSideways(rotation) ? box.reverse() : box;
  return `width: ${width}px; height: ${height}px; transform: translate(-50%, -50%) rotate(${rotation}deg);`;
}

export function cloneFormFields(
  fields: PdfFormFieldInfo[],
): PdfFormFieldInfo[] {
  return fields.map((f) => ({
    ...f,
    rect: { ...f.rect },
    options: [...f.options],
  }));
}

export function formFieldsEqual(
  a: PdfFormFieldInfo[],
  b: PdfFormFieldInfo[],
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i];
    const y = b[i];
    if (
      x.id !== y.id ||
      x.name !== y.name ||
      x.pageIndex !== y.pageIndex ||
      x.kind !== y.kind ||
      x.value !== y.value ||
      x.checked !== y.checked ||
      x.exportValue !== y.exportValue
    ) {
      return false;
    }
  }
  return true;
}

export function remapTextEditsForPageChange(
  edits: PdfTextEdit[],
  oldToNewIndex: Map<number, number>,
): PdfTextEdit[] {
  const result: PdfTextEdit[] = [];
  for (const edit of edits) {
    const mapped = oldToNewIndex.get(edit.pageIndex);
    if (mapped === undefined) continue;
    result.push({ ...edit, pageIndex: mapped });
  }
  return result;
}

export function remapImagesForPageChange(
  images: PdfImagePlacement[],
  oldToNewIndex: Map<number, number>,
  turns: Map<number, number>,
): PdfImagePlacement[] {
  const result: PdfImagePlacement[] = [];
  for (const img of images) {
    const mapped = oldToNewIndex.get(img.pageIndex);
    if (mapped === undefined) continue;
    const turn = turns.get(img.pageIndex) ?? 0;
    result.push({
      ...img,
      pageIndex: mapped,
      rect: rotateNormalizedRect(img.rect, turn),
      rotation: normalizeRotationDegrees((img.rotation ?? 0) + turn),
    });
  }
  return result;
}

export function remapFormFieldsForPageChange(
  fields: PdfFormFieldInfo[],
  oldToNewIndex: Map<number, number>,
  turns: Map<number, number>,
): PdfFormFieldInfo[] {
  const result: PdfFormFieldInfo[] = [];
  for (const field of fields) {
    const mapped = oldToNewIndex.get(field.pageIndex);
    if (mapped === undefined) continue;
    const updatedId = field.id.replace(/^form-p\d+-/, `form-p${mapped}-`);
    result.push({
      ...field,
      id: updatedId,
      pageIndex: mapped,
      rect: rotateNormalizedRect(field.rect, turns.get(field.pageIndex) ?? 0),
      options: [...field.options],
    });
  }
  return result;
}
