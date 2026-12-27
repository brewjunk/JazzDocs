# Dual PDF Persistence: Standard Embedded Saves and Non-Destructive PDF Overlays

JazzDocs supports saving **Annotations**, **Bookmarks**, and **PDF Content Edits** in two ways: `Ctrl+S` embeds changes directly into the `.pdf` file using standard PDF structures by default, while **File → Save to PDF Overlay** (and **Auto-Save** on **PDF Documents**) stores them in a local **PDF Overlay** linked to the untouched source `.pdf` by path and content hash. This gives users standard cross-viewer portability when saving explicitly without forcing destructive rewrites of large or read-only PDFs during casual reading or **Auto-Save**.

## Considered Options

- **Embedded-only**: Simpler data model, rejected because users sometimes want to annotate a **PDF Document** privately without mutating the source file, and **Auto-Save** repeatedly rewriting large `.pdf` files is slow and risky.
- **PDF Overlay–only**: Non-destructive by default, rejected because standard `Ctrl+S` expectations are that the `.pdf` itself reflects saved changes when opened in other viewers.

## Consequences

- Every open **PDF Document** records the state on disk that it was loaded from, whether or not it has a **PDF Overlay**. When another program changes the document, or an existing **PDF Overlay** was made on a different version, a non-blocking conflict banner appears. Embedding is refused until the user chooses there. The state is also checked right before the document is replaced, so a change that no poll has noticed yet is not overwritten.
- Keeping edits on a changed document merges them. A **PDF Overlay** therefore also stores the **Annotations**, **Bookmarks** and form fields that the document had when the edits were made. What the user did not change is taken from the new version. Overlays saved before this was added do not have that content; for those, everything the new version has and the overlay lacks is kept, and where both have an entry the overlay wins.
- Page operations refer to pages by position, so they are not carried over when the number of pages has changed; the other edits go back to the pages they were made on. A text edit follows its original text and is left out if that is gone. The user is told when something was not kept, and saving a copy is refused in that case.
- The **Recovery Cache** stores the version that unsaved edits were made on, so edits recovered after a crash go through the same conflict banner.
- Embedding writes only what the user changed and leaves every other object in the document as it is, including the author, dates, replies and appearance of **Annotations** from other programs. Page operations rearrange the page tree of the original document instead of copying pages into a new one, because the form, links and properties belong to the document and not to its pages.
- Positions of **Annotations**, images and form fields are relative to the page as the user sees it: its visible part, turned by its rotation. They are converted from and to the page space of the PDF format in one place, for reading and writing alike. When the user turns a page, they are turned along. The destinations of **Bookmarks** stay in page space, so on a rotated page they lead to the page but not to the exact height. **PDF Overlays** from before format version 2 placed what came from the document as if no page were rotated; that is corrected when they are opened.
- A reload replaces the open document only after the new version has loaded, and a **PDF Overlay** is deleted only after that, so a failed reload can be tried again without losing edits.
- **Share** refuses to send a **PDF Document** with unsaved edits or an un-embedded **PDF Overlay** until the user explicitly saves or embeds first.
