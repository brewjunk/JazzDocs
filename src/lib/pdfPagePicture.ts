import type { PdfAnnotation, PdfFormFieldInfo, PdfImagePlacement } from "./ipc";
import {
  buildSmoothSvgPath,
  DEFAULT_INK_STROKE_WIDTH,
  DEFAULT_TEXT_BOX_FONT_SIZE,
  isHighlightBrushAnnotation,
  textBaselineSide,
} from "./pdfAnnotations";
import type { BookSize, PageBox } from "./pdfBook";
import { isSideways } from "./pdfGeometry";

/** What the layers of the viewer show above the picture of a page. */
export interface PageMarks {
  annotations: PdfAnnotation[];
  images: PdfImagePlacement[];
  fields: { field: PdfFormFieldInfo; text: string }[];
}

export function hasMarks({ annotations, images, fields }: PageMarks): boolean {
  return annotations.length > 0 || images.length > 0 || fields.length > 0;
}

/** Changes whenever the marks look different. */
export function marksKey(marks: PageMarks): string {
  if (!hasMarks(marks)) return "";
  return JSON.stringify([
    marks.annotations,
    marks.images.map((image) => ({ ...image, imageDataUrl: image.imageDataUrl.length })),
    marks.fields,
  ]);
}

export interface PagePicture {
  /** The rendered page, or null while it is not there yet. */
  page: CanvasImageSource | null;
  marks: PageMarks;
  /** The decoded inserted images, by the id of their placement. */
  images: ReadonlyMap<string, CanvasImageSource>;
  /** CSS pixels per point. */
  pointScale: number;
}

/**
 * Paints a page with everything that is shown on it, as one picture for the page turn. It has to
 * look like the layers of the viewer, or the page would change when it comes to rest.
 */
export function paintPage(
  canvas: HTMLCanvasElement,
  picture: PagePicture,
  paper: BookSize,
  box: PageBox,
): void {
  const g = canvas.getContext("2d", { alpha: false });
  if (!g) return;
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.fillStyle = "#fff";
  g.fillRect(0, 0, canvas.width, canvas.height);
  g.setTransform(canvas.width / paper.width, 0, 0, canvas.height / paper.height, 0, 0);
  g.translate(box.left, box.top);
  if (picture.page) g.drawImage(picture.page, 0, 0, box.width, box.height);

  const { annotations, images, fields } = picture.marks;
  const inOrder = [
    ...annotations.filter((annot) => annot.kind === "ink"),
    ...annotations.filter((annot) => annot.kind !== "ink"),
  ];
  for (const annot of inOrder) paintAnnotation(g, annot, box, picture.pointScale);
  for (const { field, text } of fields) paintField(g, field, text, box);
  for (const image of images) paintImage(g, image, picture.images.get(image.id), box);
}

type Painter = CanvasRenderingContext2D;

function paintAnnotation(g: Painter, annot: PdfAnnotation, box: BookSize, pointScale: number) {
  g.save();
  if (annot.kind === "ink") {
    if (isHighlightBrushAnnotation(annot)) g.globalCompositeOperation = "multiply";
    g.globalAlpha = annot.opacity ?? 1;
    g.strokeStyle = annot.color;
    g.lineWidth = (annot.strokeWidth ?? DEFAULT_INK_STROKE_WIDTH) * pointScale;
    g.lineCap = "round";
    g.lineJoin = "round";
    for (const stroke of annot.inkStrokes ?? []) {
      g.stroke(new Path2D(buildSmoothSvgPath(stroke, box.width, box.height)));
    }
  } else if (annot.kind === "note") {
    const pin = annot.rects[0];
    if (pin) paintBadge(g, pin.left * box.width, pin.top * box.height, 12, annot.color, "#18181b");
  } else if (annot.kind === "textBox") {
    paintTextBox(g, annot, box, pointScale);
  } else {
    paintMarkedText(g, annot, box);
  }
  g.restore();
}

function paintMarkedText(g: Painter, annot: PdfAnnotation, box: BookSize) {
  annot.rects.forEach((rect, index) => {
    const left = rect.left * box.width;
    const top = rect.top * box.height;
    const width = rect.width * box.width;
    const height = rect.height * box.height;
    if (annot.kind === "highlight") {
      g.fillStyle = `${annot.color}70`;
      g.beginPath();
      g.roundRect(left, top, width, height, 2);
      g.fill();
      if (index === 0 && annot.note.trim().length > 0) {
        paintBadge(g, left + width - 1, top + 1, 7, "#18181b", "#fff");
      }
      return;
    }
    g.fillStyle = annot.color;
    if (annot.kind === "underline") {
      const side = textBaselineSide(annot);
      if (side === "bottom") g.fillRect(left, top + height - 2, width, 2);
      else if (side === "top") g.fillRect(left, top, width, 2);
      else g.fillRect(side === "left" ? left : left + width - 2, top, 2, height);
    } else if (isSideways(annot.textRotation ?? 0)) {
      g.fillRect(left + width / 2 - 1, top, 2, height);
    } else {
      g.fillRect(left, top + height / 2 - 1, width, 2);
    }
  });
}

function paintBadge(g: Painter, x: number, y: number, radius: number, fill: string, ink: string) {
  g.fillStyle = fill;
  g.beginPath();
  g.arc(x, y, radius, 0, Math.PI * 2);
  g.fill();
  if (radius > 8) {
    g.strokeStyle = "rgba(0, 0, 0, 0.25)";
    g.lineWidth = 1;
    g.stroke();
  }
  g.fillStyle = ink;
  g.font = `${radius > 8 ? "700 11px" : "8px"} ${uiFont()}`;
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.fillText("✎", x, y);
}

function paintTextBox(g: Painter, annot: PdfAnnotation, box: BookSize, pointScale: number) {
  const rect = annot.rects[0];
  if (!rect) return;
  const left = rect.left * box.width;
  const top = rect.top * box.height;
  const width = rect.width * box.width;
  const height = rect.height * box.height;
  g.fillStyle = "rgba(255, 255, 255, 0.9)";
  g.strokeStyle = "rgba(161, 161, 170, 0.7)";
  g.beginPath();
  g.roundRect(left + 0.5, top + 0.5, width - 1, height - 1, 4);
  g.fill();
  g.stroke();
  g.clip();
  const size = Math.max(
    10,
    Math.round((annot.fontSize ?? DEFAULT_TEXT_BOX_FONT_SIZE) * pointScale),
  );
  g.fillStyle = annot.color;
  g.font = `${size}px ${uiFont()}`;
  g.textBaseline = "middle";
  const lineHeight = size * 1.375;
  wrapText(annot.note || "Text Box", width - 14, (text) => g.measureText(text).width).forEach(
    (line, index) => g.fillText(line, left + 7, top + 5 + lineHeight * (index + 0.5)),
  );
}

function paintField(g: Painter, field: PdfFormFieldInfo, text: string, box: BookSize) {
  const left = field.rect.left * box.width;
  const top = field.rect.top * box.height;
  const width = field.rect.width * box.width;
  const height = field.rect.height * box.height;
  g.save();
  g.beginPath();
  if (field.kind === "checkbox" || field.kind === "radio") {
    const size = Math.min(width, height);
    const [x, y] = [left + width / 2, top + height / 2];
    if (field.kind === "radio") g.arc(x, y, size / 2 - 1, 0, Math.PI * 2);
    else g.roundRect(x - size / 2 + 1, y - size / 2 + 1, size - 2, size - 2, 2);
    g.fillStyle = field.checked ? "#2563eb" : "#fff";
    g.strokeStyle = field.checked ? "#2563eb" : "#767676";
    g.fill();
    g.stroke();
    if (field.checked) {
      g.fillStyle = "#fff";
      g.font = `700 ${size * 0.7}px ${uiFont()}`;
      g.textAlign = "center";
      g.textBaseline = "middle";
      g.fillText(field.kind === "radio" ? "●" : "✓", x, y);
    }
  } else {
    g.roundRect(left + 0.5, top + 0.5, width - 1, height - 1, 2);
    g.fillStyle = "rgba(255, 255, 255, 0.95)";
    g.strokeStyle = "rgba(96, 165, 250, 0.7)";
    g.fill();
    g.stroke();
    g.clip();
    g.fillStyle = "#18181b";
    g.font = `12px ${uiFont()}`;
    g.textBaseline = "middle";
    const lines = field.multiline
      ? wrapText(text, width - 10, (part) => g.measureText(part).width)
      : [text];
    lines.forEach((line, index) =>
      g.fillText(line, left + 5, field.multiline ? top + 11 + index * 16 : top + height / 2),
    );
  }
  g.restore();
}

function paintImage(
  g: Painter,
  placement: PdfImagePlacement,
  source: CanvasImageSource | undefined,
  box: BookSize,
) {
  if (!source) return;
  const { rect, rotation = 0 } = placement;
  const width = rect.width * box.width;
  const height = rect.height * box.height;
  const [w, h] = isSideways(rotation) ? [height, width] : [width, height];
  g.save();
  g.translate(rect.left * box.width + width / 2, rect.top * box.height + height / 2);
  g.rotate((rotation * Math.PI) / 180);
  g.drawImage(source, -w / 2, -h / 2, w, h);
  g.restore();
}

/** Breaks text into lines like the text boxes do, also inside words that are too long. */
export function wrapText(
  text: string,
  maxWidth: number,
  measure: (text: string) => number,
): string[] {
  return text.split("\n").flatMap((paragraph) => {
    const lines: string[] = [];
    let line = "";
    for (const part of paragraph.split(/(?<=\s)/)) {
      if (line && measure((line + part).trimEnd()) > maxWidth) {
        lines.push(line);
        line = "";
      }
      for (const character of part) {
        if (line && measure((line + character).trimEnd()) > maxWidth) {
          lines.push(line);
          line = "";
        }
        line += character;
      }
    }
    return [...lines, line];
  });
}

function uiFont(): string {
  return getComputedStyle(document.body).fontFamily || "sans-serif";
}
