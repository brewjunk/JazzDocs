function escapePdfText(text: string): string {
  return text.replaceAll("\\", "\\\\").replaceAll("(", "\\(").replaceAll(")", "\\)");
}

/**
 * Generates a real, standards-compliant multi-page PDF 1.4 document with
 * selectable Helvetica text so real PDFium renders pages and extracts text spans.
 */
export function buildSamplePdfBytes(pages: string[][]): Buffer {
  return assemblePdf(
    "Helvetica",
    pages.map((lines) => [
      "/F1 18 Tf",
      ...lines.map((line, i) => `1 0 0 1 72 ${720 - i * 32} Tm (${escapePdfText(line)}) Tj`),
    ]),
  );
}

export const PAGE_WIDTH_PT = 612;
const PAGE_HEIGHT_PT = 792;

export const DENSE_PDF = {
  columns: 10,
  rows: 100,
  marginPt: 36,
  columnStepPt: 54,
  rowStepPt: 7.2,
  fontSizePt: 5,
  /** Every Courier glyph advances exactly 0.6em. */
  charWidthPt: 3,
} as const;

/** The text at one grid position: unique, and mixing narrow and wide letters. */
export function densePdfWord(page: number, row: number, column: number): string {
  const stem = ["illicit", "MAMMOTH", "passage", "Wavelet"][(row + column) % 4];
  return `${stem}${page}${String(row).padStart(2, "0")}${column}`;
}

/**
 * Generates a text-heavy PDF with 1,000 separately positioned Courier words per page.
 * Courier's fixed advance gives tests a span width that is known without measuring.
 */
export function buildDensePdfBytes(pageCount: number): Buffer {
  const { columns, rows, marginPt, columnStepPt, rowStepPt, fontSizePt } = DENSE_PDF;
  return assemblePdf(
    "Courier",
    Array.from({ length: pageCount }, (_, page) => {
      const operators = [`/F1 ${fontSizePt} Tf`];
      for (let row = 0; row < rows; row++) {
        for (let column = 0; column < columns; column++) {
          const x = marginPt + column * columnStepPt;
          const y = (PAGE_HEIGHT_PT - marginPt - row * rowStepPt).toFixed(1);
          operators.push(`1 0 0 1 ${x} ${y} Tm (${densePdfWord(page, row, column)}) Tj`);
        }
      }
      return operators;
    }),
  );
}

/** Assembles one page per list of text operators, with `baseFont` available as /F1. */
function assemblePdf(baseFont: string, pages: string[][]): Buffer {
  const objects: string[] = [];

  // Object 1: Catalog
  objects.push("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");

  // Object 2: Pages (placeholder, filled once page object IDs are known)
  objects.push("");

  // Object 3: Font
  objects.push(
    `3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /${baseFont} >>\nendobj\n`,
  );

  const pageObjectIds: number[] = [];
  let nextObjId = 4;

  for (const operators of pages) {
    const pageObjId = nextObjId++;
    const contentObjId = nextObjId++;
    pageObjectIds.push(pageObjId);

    const streamLines = ["BT", ...operators, "ET"];
    const stream = `${streamLines.join("\n")}\n`;
    const streamByteLen = Buffer.byteLength(stream, "utf8");

    objects.push(
      `${pageObjId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_WIDTH_PT} ${PAGE_HEIGHT_PT}] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentObjId} 0 R >>\nendobj\n`,
    );
    objects.push(
      `${contentObjId} 0 obj\n<< /Length ${streamByteLen} >>\nstream\n${stream}endstream\nendobj\n`,
    );
  }

  const kids = pageObjectIds.map((id) => `${id} 0 R`).join(" ");
  objects[1] = `2 0 obj\n<< /Type /Pages /Kids [${kids}] /Count ${pageObjectIds.length} >>\nendobj\n`;

  const chunks: Buffer[] = [Buffer.from("%PDF-1.4\n", "ascii")];
  const offsets: number[] = [0];
  let currentOffset = chunks[0].length;

  for (const obj of objects) {
    offsets.push(currentOffset);
    const buf = Buffer.from(obj, "utf8");
    chunks.push(buf);
    currentOffset += buf.length;
  }

  const xrefOffset = currentOffset;
  const xrefLines: string[] = [
    "xref",
    `0 ${objects.length + 1}`,
    "0000000000 65535 f ",
  ];
  for (let i = 1; i < offsets.length; i++) {
    xrefLines.push(`${String(offsets[i]).padStart(10, "0")} 00000 n `);
  }
  xrefLines.push(
    "trailer",
    `<< /Size ${objects.length + 1} /Root 1 0 R >>`,
    "startxref",
    String(xrefOffset),
    "%%EOF\n",
  );
  chunks.push(Buffer.from(xrefLines.join("\n"), "ascii"));

  return Buffer.concat(chunks);
}
