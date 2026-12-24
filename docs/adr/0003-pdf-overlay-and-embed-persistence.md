# Dual PDF Persistence: Standard Embedded Saves and Non-Destructive PDF Overlays

JazzDocs supports saving **Annotations**, **Bookmarks**, and **PDF Content Edits** in two ways: `Ctrl+S` embeds changes directly into the `.pdf` file using standard PDF structures by default, while **File → Save to PDF Overlay** (and **Auto-Save** on **PDF Documents**) stores them in a local **PDF Overlay** linked to the untouched source `.pdf` by path and content hash. This gives users standard cross-viewer portability when saving explicitly without forcing destructive rewrites of large or read-only PDFs during casual reading or **Auto-Save**.

## Considered Options

- **Embedded-only**: Simpler data model, rejected because users sometimes want to annotate a **PDF Document** privately without mutating the source file, and **Auto-Save** repeatedly rewriting large `.pdf` files is slow and risky.
- **PDF Overlay–only**: Non-destructive by default, rejected because standard `Ctrl+S` expectations are that the `.pdf` itself reflects saved changes when opened in other viewers.

## Consequences

- Opening a **PDF Document** whose source file changed externally (content-hash mismatch against an existing **PDF Overlay**) surfaces a non-blocking conflict banner rather than silently discarding or misaligning annotations.
- **Share** refuses to send a **PDF Document** with unsaved edits or an un-embedded **PDF Overlay** until the user explicitly saves or embeds first.
