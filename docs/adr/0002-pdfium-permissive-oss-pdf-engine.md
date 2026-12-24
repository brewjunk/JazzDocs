# PDFium as the Permissive Open-Source PDF Engine

JazzDocs uses `PDFium` (Apache-2.0) in the Rust backend (via `pdfium-render`) to render **PDF Documents**, read **Bookmarks**, embed standard **Annotations**, fill forms, perform page operations, and support practical in-place **PDF Content Edits**. Because PDFium's C API (`FPDFBookmark_*`) is read-only for PDF outline trees, JazzDocs pairs it with `lopdf` (MIT) to embed updated standard PDF `/Outlines` **Bookmarks** into `.pdf` files while staying strictly within free, permissive open-source dependencies (MIT / Apache-2.0 / BSD). We intentionally scope content editing to in-place text-block edits with clean font fallback (plus inserted text/images and page manipulation) rather than attempting full Adobe Acrobat–style multi-paragraph layout reflow.

## Considered Options

- **Commercial PDF SDKs (Apryse, PSPDFKit, Foxit, Syncfusion)**: Full Acrobat-grade reflow editing, rejected due to the strictly free open-source dependency constraint.
- **MuPDF**: Fast and capable, rejected because its open-source distribution is AGPL-3.0.
- **Pure JavaScript (`PDF.js` + `pdf-lib`)**: Permissive and easy to bundle in WebView2, rejected because `pdf-lib` cannot inspect or modify existing PDF text/image page objects in-place.

## Consequences

- `pdfium.dll` is bundled with the Windows installer.
- Editing text that uses an embedded subsetted font falls back to a matching standard font and does not automatically reflow across multi-line paragraphs or pages.
