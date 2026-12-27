# PDFium as the Permissive Open-Source PDF Engine

JazzDocs uses `PDFium` (Apache-2.0) in the Rust backend (via `pdfium-render`) to render **PDF Documents**, extract text, read **Bookmarks** and standard **Annotations**, show forms and page operations while editing, and support practical in-place **PDF Content Edits**. Because PDFium's C API (`FPDFBookmark_*`) is read-only for PDF outline trees and atomic dictionary updates are cleaner with direct object serialization, JazzDocs pairs it with `lopdf` (MIT) for everything else that is saved into `.pdf` files: `/Outlines` **Bookmarks**, `/Annots` **Annotations**, form field values, and page operations, which PDFium could only save by copying pages into a new document without the form, links and properties (see ADR 0003). The result is loaded with `PDFium` before it replaces the original, while staying strictly within free, permissive open-source dependencies (MIT / Apache-2.0 / BSD). We intentionally scope content editing to in-place text-block edits with clean font fallback (plus inserted text/images and page manipulation) rather than attempting full Adobe Acrobat–style multi-paragraph layout reflow.

## Considered Options

- **Commercial PDF SDKs (Apryse, PSPDFKit, Foxit, Syncfusion)**: Full Acrobat-grade reflow editing, rejected due to the strictly free open-source dependency constraint.
- **MuPDF**: Fast and capable, rejected because its open-source distribution is AGPL-3.0.
- **Pure JavaScript (`PDF.js` + `pdf-lib`)**: Permissive and easy to bundle in WebView2, rejected because `pdf-lib` cannot inspect or modify existing PDF text/image page objects in-place.

## Consequences

- `pdfium.dll` is bundled with the Windows installer (pinned to a maintained non-V8 `bblanchon/pdfium-binaries` build, currently `chromium/8179`, via `pdfium-render` `0.9.8`).
- Because JazzDocs bundles the non-V8 PDFium binary, never initializes `FPDFDOC_InitFormFillEnvironment`, and never auto-executes `/OpenAction`, `/AA`, `/Launch`, or `/URI` actions, embedded PDF JavaScript and auto-triggered external actions cannot run.
- Untrusted PDF guardrails (`src-tauri/src/pdf/guardrails.rs`) enforce file size, page count, and page dimension bounds before rendering, and the PDFium worker isolates request panics so malformed PDFs fail gracefully instead of crashing the worker thread.
- Printing renders the edited **PDF Document** from memory, one page at a time. No copy is written to disk, because it could stay behind after a crash and would be unprotected even if the **PDF Document** has a password. `lopdf` decrypts a protected document in memory to add the user's edits.
- Exported and printed **Markdown Documents** use the standard PDF fonts for Western text, and embed the glyphs they need from the fonts that come with Windows for everything else (`src-tauri/src/markdown_fonts.rs`, with `ttf-parser` and `subsetter`, both MIT / Apache-2.0). No font is bundled: one that covers Chinese would add several megabytes to the installer. Scripts that are written from right to left or need shaping, such as Arabic, Hebrew and Hindi, are not supported. Their characters become question marks, and the user is told.
- Editing text that uses an embedded subsetted font falls back to a matching standard font and does not automatically reflow across multi-line paragraphs or pages.
- Text boxes get a drawing made the same way when they are saved or printed, because viewers that make their own often leave out line breaks and non-Western letters. If a text box has characters that JazzDocs cannot draw, it is saved without a drawing, and printed with question marks and a warning.
