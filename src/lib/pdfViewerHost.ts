import type { JazzDocsIpc } from "./ipc";
import type { PdfDocumentSession } from "./pdfSession.svelte";

/**
 * What the PDF viewer gives each of its features. The viewer stays when the user shows another
 * PDF Document, so read `session` again each time instead of keeping it.
 */
export interface PdfViewerHost {
  readonly ipc: JazzDocsIpc;
  readonly session: PdfDocumentSession;
}
