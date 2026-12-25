# JazzDocs

A minimalist Windows desktop application for viewing, editing, and annotating PDF files and authoring Markdown documents.

## Language

### Documents

**Document**:
A file opened or created in JazzDocs, which is either a **PDF Document** or a **Markdown Document**.
_Avoid_: File, item

**PDF Document**:
An existing `.pdf` file opened in JazzDocs for viewing, **PDF Content Edits**, **Annotations**, and **Bookmarks**, stored either embedded in the `.pdf` or as a **PDF Overlay**.
_Avoid_: PDF file

**Markdown Document**:
A `.md` file opened or created from scratch in JazzDocs, editable via live inline rendering or a side-by-side raw Markdown split pane, and exportable as a print-ready light-paper **PDF Document**.
_Avoid_: Note, text file, MD file

### PDF Editing & Markup

**PDF Overlay**:
A local, non-destructive layer storing **Annotations**, **Bookmarks**, and **PDF Content Edits** linked to an unmodified source **PDF Document**, which can later be embedded into the `.pdf` or saved as a copy.
_Avoid_: Instance, sidecar, shadow copy

**Annotation**:
Non-destructive user markup on a **PDF Document**, comprising **Highlights**, underlines, strikethroughs, **Notes**, text boxes, and freehand ink strokes.
_Avoid_: Comment, markup

**Highlight**:
A colored emphasis over a text range in a **PDF Document**, optionally carrying an attached **Note**.
_Avoid_: Marker, tint

**Note**:
A user-authored text comment on a **PDF Document**, either attached to a **Highlight** or pinned standalone to a page location.
_Avoid_: Sticky note, comment, memo

**Bookmark**:
A named navigation entry in a **PDF Document**'s standard PDF outline tree pointing to a page or location.
_Avoid_: TOC entry, outline item, favorite

**PDF Content Edit**:
A modification to a **PDF Document**'s page content or structure — including in-place text-block edits, inserted text or images, filled form fields, and page operations (rotate, reorder, delete, insert, merge, extract).
_Avoid_: Reflow, annotation

### Persistence, Sharing & Appearance

**Start View**:
The empty-state landing screen shown when no **Document** is open in a window, offering New Markdown, Open Document, and Recent Documents.
_Avoid_: Home screen, welcome page, empty tab

**Session**:
The list of open **Document** paths and active tab persisted for the optional **Reopen Last Session** startup preference, distinct from **Recovery Cache**.
_Avoid_: Workspace, crash state

**Recovery Cache**:
Local crash-protection storage that preserves unsaved **Document** changes and untitled drafts across unexpected exits, independent of **Auto-Save** and **Session**.
_Avoid_: Backup, temp file, auto-save

**Auto-Save**:
An optional, toggleable mode (off by default) that persists **Markdown Document** edits directly to disk and **PDF Document** edits to a **PDF Overlay** without requiring an explicit save command.
_Avoid_: Crash recovery, caching

**Overlay Mode**:
A per-**PDF Document** toggle that routes `Ctrl+S` saves to the **PDF Overlay** instead of embedding changes into the source `.pdf` file.
_Avoid_: Shadow mode, non-destructive mode

**Share**:
Zero-auth local-first email sharing for a saved (and, for **PDF Documents**, embedded) **Document** via Outlook/default Windows mail or Gmail compose + clipboard paste.
_Avoid_: Send, export to email

**Theme**:
The application's independent visual appearance (Light Mode or Dark Mode), decoupled from Windows OS settings; it styles the app interface and **Markdown Document** canvas without altering **PDF Document** page colors.
_Avoid_: Color scheme, skin, system theme
