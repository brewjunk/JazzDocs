# JazzDocs Coding Standards

Judgement-call standards and cross-file invariants enforced during `/code-review`. Mechanical checks (types, formatting, lints) belong in tooling, not here.

## Domain & Architecture Alignment

- **Glossary vocabulary**: Use exact `GLOSSARY.md` terms in UI labels, error/toast copy, IPC types, and test names (e.g., **Document** instead of "File", **PDF Overlay** instead of "sidecar").
- **ADR sync**: When an implementation introduces a new library, persistence path, or architectural constraint that alters an existing decision in `docs/adr/`, update the ADR in the same change.
- **Keep pure logic out of shell components**: Place non-trivial state transitions, geometry, and serialization in focused modules (`src/lib/*`, `src-tauri/src/*`) rather than growing `src/App.svelte`, `src/components/PdfViewer.svelte`, or `src-tauri/src/pdf/`. Extract a dedicated submodule when a new feature adds a distinct responsibility.

### Adding to the PDF viewer

`src/components/PdfViewer.svelte` only connects its features: it creates them, resets them for another **PDF Document**, and decides which one gets a click or key. Each feature owns its state, and other code reaches it only through its public members.

- **Existing features** are classes in `src/lib/`: `pdfPageView` (zoom, scrolling, rendering), `pdfAnnotationEditing`, `pdfInkDrawing`, `pdfFormFilling`, `pdfImageEditing`, `pdfTextEditing`, `pdfSearch` and `pdfTools` (the active tool), each in a `.svelte.ts` file.
- **State and actions of a new feature** go into such a class of its own. It gets the `PdfViewerHost` and reads `session` from it each time, because the viewer stays when the user shows another tab. Pass other features in only when it needs them.
- **What it draws on a page** goes into a layer component (`src/components/Pdf…Layer.svelte`) that gets the feature and the page.
- **Pure logic** such as geometry goes into a plain `src/lib/pdf*.ts` module with unit tests.
- **Connect it in the viewer** where the others are: create it below the reset effects, and add it to the reset effect. Add it to `commitPendingEdits` when the user can type in it, and to `onIdsFollowed` when it holds ids.

## Persistence & Concurrency Invariants (Rust)

- **Atomic writes**: Persist JSON state, **Recovery Cache**, **PDF Overlays**, and mutated `.pdf` files through `src-tauri/src/fs_util.rs` (`write_atomic` / `temp_sibling_path`) so crashes or concurrent writers never leave truncated files. Save Markdown **Documents** and exports with `write_document_atomic`, which also flushes to disk first.
- **No blind overwrites**: Save a Markdown **Document** with the disk content its changes are based on, so a newer version from another window or program becomes a conflict instead of being replaced. Only a path the author has just picked (Save As, Save a Copy) is replaced without that check.
- **Source-preserving Markdown**: Turn inline edits into Markdown through `src/lib/markdownSource.ts`, which rewrites only what changed. Never save a freshly serialized **Document**.
- **Path equality**: Compare and key file paths through `fs_util::normalize_path_key` / `fs_util::paths_equal` so Windows `/` vs `\` and case differences never split state or duplicate tabs.
- **Self-write suppression**: Update file-watcher / hash baselines (or hold the poll guard) before writing to disk so JazzDocs never flags its own save as an external modification.
- **Multi-window isolation**: Scope **Recovery Cache** snapshots and clean-shutdown markers per window label so closing a secondary window never clears crash recovery for other open windows.
- **Support files are best effort**: Read preferences, **Session**, the recent list and the **Recovery Cache** with `fs_util::read_json`. A damaged file counts as missing. Preferences, the recent list and drafts in a file that is only locked must not be replaced with defaults or deleted. The recent list never makes opening or saving a **Document** fail.
- **Nothing slow on the UI thread**: Make every Tauri command that reads or writes files `async` and run it through `run_blocking_core`.
- **Writes stay in order**: Background commands can overtake each other. Give each new command that writes a file a queue in `src/lib/orderedWrites.ts`, which also makes the window wait for it before closing.

## PDF Overlay & Share Guards

- **Changed-on-disk guard**: While a **PDF Document** has an unresolved change by another program, with or without a **PDF Overlay**, block `Ctrl+S`, Save to **PDF Overlay**, and Embed until the user resolves the banner (Reload, Keep Overlay, or Clear). Embed to Copy stays available and does not resolve it.
- **Edit only what changed**: Embedding compares the user's edits with what is stored in the **PDF Document** and writes only the differences. Never rebuild **Annotations**, form fields, or **Bookmarks** that the user did not touch.
- **Print from memory**: Give the printer a `PrintJob` (`src-tauri/src/pdf/print.rs`), which holds the edited **Document** in memory and renders each page when it is needed. Never write a copy to disk for printing.
- **One place for page geometry**: Positions in the app are relative to the displayed page, with its rotation and visible part applied. Convert them with `PageBox` in `src-tauri/src/pdf/geometry.rs`, and turn them with the page through `pdfGeometry.ts` or `turned`/`turn`. The destinations of **Bookmarks** are the exception: they are kept in page space, as the PDF stores them.
- **Every edit is an undo step**: Change **Annotations**, **Bookmarks**, images, form fields, text and pages only through `PdfDocumentSession`, which records one undo step per action. Change pages and text through its `inOrder` and `showInDocument`: the backend drops text edits with every new page plan, and an undo step has to be recorded when the change is done, not when it starts. Only recovery does without `showInDocument`, to keep what it can when a part fails.
- **Keep text being typed**: Show another tab only with `activateTab` in `src/App.svelte`, which first hands what the user is typing to the **Document** they leave. Closing a tab is the exception. Get the **PDF Document** for an action from `committedPdfSession`, because the user may show another one while it waits. Give each new input in the PDF viewer a place in `commitPendingEdits`.
- **Follow ids across a save**: Embedding and Keep Overlay can give an id to another entry. Continue with the result only through `continueWithSaved` in `PdfDocumentSession`, which keeps newer edits. State outside the session that holds the id of an **Annotation**, **Bookmark** or form field has to follow it with `onIdsFollowed`.
- **No empty overlays**: Toggling **Overlay Mode** on a clean **PDF Document** with no existing **PDF Overlay** must leave disk untouched so **Share** is not falsely blocked.
- **Share preconditions**: Refuse to **Share** untitled **Documents**, dirty **Documents**, or **PDF Documents** with an un-embedded **PDF Overlay**.

## Windows Native / FFI Safety

- **DLL loading**: Load Windows system DLLs with `LoadLibraryExW` and `LOAD_LIBRARY_SEARCH_SYSTEM32` (with an explicit `// SAFETY:` comment) to prevent DLL search-order hijacking.
- **Transient OS locks**: Retry brief Windows clipboard/file contention rather than failing immediately on a single lock error.
- **COM initialization**: Initialize COM (`CoInitializeEx`) on threads invoking Windows Shell / MAPI APIs.

## IPC & Test Seam Parity

- **Single contract across 4 touchpoints**: Any new or modified Tauri command must stay aligned across `src-tauri/src/lib.rs`, `src/lib/ipc.ts`, `src/lib/tauriIpc.ts`, and `src/test/fakeIpc.ts`.
- **Direct unit tests for pure modules**: Add focused unit tests beside pure TypeScript helpers (`src/lib/*.test.ts`) and Rust seam tests (`src-tauri/tests/*_seam.rs`) rather than relying solely on monolithic UI component tests.
