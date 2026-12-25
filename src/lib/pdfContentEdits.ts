import type {
  PdfFormFieldInfo,
  PdfImagePlacement,
  PdfNormalizedRect,
  PdfTextEdit,
} from "./ipc";

export const DEFAULT_IMAGE_WIDTH_NORM = 0.28;
export const DEFAULT_IMAGE_HEIGHT_NORM = 0.14;
export const MIN_IMAGE_WIDTH_NORM = 0.05;
export const MIN_IMAGE_HEIGHT_NORM = 0.04;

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
    copy[existingIdx] = { ...next };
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
  const used = new Set(existing.map((i) => i.id));
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    let candidate = `img-${crypto.randomUUID()}`;
    while (used.has(candidate)) {
      candidate = `img-${crypto.randomUUID()}`;
    }
    return candidate;
  }
  let seq = existing.length + 1;
  while (used.has(`img-${seq}`)) {
    seq += 1;
  }
  return `img-${seq}`;
}

export function clampImageRect(rect: PdfNormalizedRect): PdfNormalizedRect {
  const width = Math.max(MIN_IMAGE_WIDTH_NORM, Math.min(0.96, rect.width));
  const height = Math.max(MIN_IMAGE_HEIGHT_NORM, Math.min(0.96, rect.height));
  const left = Math.max(0.01, Math.min(0.99 - width, rect.left));
  const top = Math.max(0.01, Math.min(0.99 - height, rect.top));
  return { left, top, width, height };
}

export function clampImageResizeRect(
  origin: PdfNormalizedRect,
  nextWidth: number,
  nextHeight: number,
): PdfNormalizedRect {
  const maxWidth = Math.max(MIN_IMAGE_WIDTH_NORM, 0.99 - origin.left);
  const maxHeight = Math.max(MIN_IMAGE_HEIGHT_NORM, 0.99 - origin.top);
  return {
    left: origin.left,
    top: origin.top,
    width: Math.max(MIN_IMAGE_WIDTH_NORM, Math.min(maxWidth, nextWidth)),
    height: Math.max(MIN_IMAGE_HEIGHT_NORM, Math.min(maxHeight, nextHeight)),
  };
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
): PdfImagePlacement[] {
  const result: PdfImagePlacement[] = [];
  for (const img of images) {
    const mapped = oldToNewIndex.get(img.pageIndex);
    if (mapped === undefined) continue;
    result.push({
      ...img,
      pageIndex: mapped,
      rect: { ...img.rect },
    });
  }
  return result;
}

export function remapFormFieldsForPageChange(
  fields: PdfFormFieldInfo[],
  oldToNewIndex: Map<number, number>,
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
      rect: { ...field.rect },
      options: [...field.options],
    });
  }
  return result;
}
