//! Writes the user's edits into a **PDF Document** and keeps everything else that is in it.

use super::annotations::{read_annotations, write_annotations, StoredAnnotation};
use super::bookmarks::{read_bookmarks, write_bookmarks};
use super::content::{
    apply_image_placements_to_doc, apply_text_edits_to_doc, read_page_text_blocks,
};
use super::form_fields::{read_form_fields, write_form_fields};
use super::merge::{locate_text_edits, merge_edits, MergeBase, PlannedPages};
use super::objects::SourceObjects;
use super::page_tree::apply_page_plan;
use super::pages::{build_pdf_from_page_specs, is_identity_page_specs, read_page_dimensions};
use super::types::*;
use super::worker::temp_atomic_pdf_path;
use crate::core::CoreError;
use crate::overlay::{PdfOverlayData, PdfSourceContent};
use pdfium_render::prelude::*;
use std::path::Path;

const ENCRYPTED_MESSAGE: &str = "Saving edits into encrypted PDF Documents is not supported yet.";

const NOT_MERGEABLE_MESSAGE: &str = "The PDF Document changed outside JazzDocs, and some of your page or text changes no longer fit it. Keep your edits in a PDF Overlay first, then try again.";

const UNREADABLE_FORM_MESSAGE: &str = "JazzDocs can't print your form changes, because it can't read how this PDF Document is protected. Undo them to print the rest.";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum EditPurpose {
    /// The result is a file for this and other programs.
    Save,
    /// The result stays in memory and only has to look right.
    Print,
}

/// What JazzDocs can edit in a **PDF Document**, as it is on disk.
struct StoredContent {
    annotations: Vec<StoredAnnotation>,
    bookmarks: Vec<PdfBookmarkItem>,
    form_fields: Vec<PdfFormFieldInfo>,
}

impl StoredContent {
    fn to_source_content(&self, page_count: usize) -> PdfSourceContent {
        PdfSourceContent {
            page_count,
            annotations: self.annotations.iter().map(|s| s.annotation.clone()).collect(),
            bookmarks: self.bookmarks.clone(),
            form_fields: self.form_fields.clone(),
        }
    }

    /// Follows the pages to where `specs` puts them, and forgets what was on deleted pages.
    fn move_to_planned_pages(&mut self, specs: &[PdfPageSpec]) {
        let planned = PlannedPages::new(specs);
        self.annotations
            .retain_mut(|stored| planned.move_annotation(&mut stored.annotation));
        planned.move_form_fields(&mut self.form_fields);
        planned.move_bookmarks(&mut self.bookmarks);
    }
}

fn read_stored_content(doc: &PdfDocument<'_>, path: &Path, password: Option<&str>) -> StoredContent {
    let objects = SourceObjects::new(path, password);
    StoredContent {
        annotations: read_annotations(doc, &objects),
        bookmarks: read_bookmarks(doc),
        form_fields: read_form_fields(doc, &objects),
    }
}

pub(super) fn read_document_info(
    doc_id: String,
    path: &Path,
    password: Option<&str>,
    doc: &PdfDocument<'_>,
) -> Result<PdfDocumentInfo, CoreError> {
    let pages = read_page_dimensions(doc)?;
    let content = read_stored_content(doc, path, password);
    Ok(PdfDocumentInfo {
        doc_id,
        path: path.to_string_lossy().to_string(),
        title: super::document_title(path),
        page_count: pages.len(),
        pages,
        bookmarks: content.bookmarks,
        annotations: content
            .annotations
            .into_iter()
            .map(|stored| stored.annotation)
            .collect(),
        form_fields: content.form_fields,
        overlay: None,
    })
}

pub(super) fn write_embedded_document_to_temp_file(
    source_path: &Path,
    password: Option<&str>,
    pdfium: &Pdfium,
    data: &PdfOverlayData,
    merge: Option<&MergeBase>,
    tmp_path: &Path,
) -> Result<(), CoreError> {
    if password.is_some() {
        return Err(CoreError::Pdf(ENCRYPTED_MESSAGE.to_string()));
    }
    match edited_document(source_path, None, pdfium, data, merge, EditPurpose::Save)? {
        Some(mut edited) => {
            edited.doc.save(tmp_path)?;
        }
        None => {
            std::fs::copy(source_path, tmp_path)?;
        }
    }
    Ok(())
}

pub(super) struct EditedDocument {
    pub(super) doc: lopdf::Document,
    /// The characters in text boxes that were replaced with a question mark.
    pub(super) unsupported_characters: Vec<String>,
}

/// The **PDF Document** at `source_path` with the user's edits, or `None` if they change nothing.
/// The result has no password, even if the document on disk has one.
pub(super) fn edited_document(
    source_path: &Path,
    password: Option<&str>,
    pdfium: &Pdfium,
    data: &PdfOverlayData,
    merge: Option<&MergeBase>,
    purpose: EditPurpose,
) -> Result<Option<EditedDocument>, CoreError> {
    let base_doc = pdfium.load_pdf_from_file(source_path, password).map_err(|e| {
        CoreError::Pdf(format!(
            "Failed to load PDF Document '{}' with your edits: {e}",
            source_path.display()
        ))
    })?;
    let mut stored = read_stored_content(&base_doc, source_path, password);
    let merged = match merge {
        Some(merge) => {
            let theirs = stored.to_source_content(base_doc.pages().len() as usize);
            let merged = merge_edits(data.clone(), merge, &theirs);
            if data.page_specs.is_some() && merged.page_specs.is_none() {
                return Err(CoreError::Pdf(NOT_MERGEABLE_MESSAGE.to_string()));
            }
            Some(merged)
        }
        None => None,
    };
    let data = merged.as_ref().unwrap_or(data);
    let mut has_form = true;
    let mut doc = match load_objects(source_path, password, &base_doc)? {
        Some(doc) => doc,
        None if purpose == EditPurpose::Print => {
            // PDFium can read the document. Copies of its pages have no protection, and no form.
            has_form = false;
            reload_objects(&copy_all_pages(pdfium, &base_doc)?)?
        }
        None => return Err(CoreError::Pdf(ENCRYPTED_MESSAGE.to_string())),
    };
    let mut has_changes = false;

    let page_plan = data
        .page_specs
        .as_deref()
        .filter(|specs| !is_identity_page_specs(specs, base_doc.pages().len() as usize));
    if let Some(specs) = page_plan {
        apply_page_plan(&mut doc, specs, copy_merged_pages(pdfium, &base_doc, specs)?)?;
        stored.move_to_planned_pages(specs);
        has_changes = true;
    }

    if !data.text_edits.is_empty() || !data.images.is_empty() {
        // What PDFium saves of a protected document is protected again, so that has to start from
        // the decrypted objects.
        let mut working = if page_plan.is_some() || password.is_some() || !has_form {
            let mut bytes = Vec::new();
            doc.save_to(&mut bytes)?;
            pdfium.load_pdf_from_byte_vec(bytes, None).map_err(save_error)?
        } else {
            base_doc
        };
        if merge.is_some() {
            let located = locate_text_edits(&data.text_edits, |page_index| {
                read_page_text_blocks(&working, page_index, &[]).unwrap_or_default()
            });
            if located.len() != data.text_edits.len() {
                return Err(CoreError::Pdf(NOT_MERGEABLE_MESSAGE.to_string()));
            }
            apply_text_edits_to_doc(&mut working, &located)?;
        } else {
            apply_text_edits_to_doc(&mut working, &data.text_edits)?;
        }
        apply_image_placements_to_doc(&mut working, &data.images)?;
        doc = reload_objects(&working)?;
        has_changes = true;
    }

    // Annotations go last: adding and deleting them moves the form fields in a page's list.
    let has_form_edits = write_form_fields(&mut doc, &stored.form_fields, &data.form_fields);
    if has_form_edits && !has_form {
        return Err(CoreError::Pdf(UNREADABLE_FORM_MESSAGE.to_string()));
    }
    has_changes |= has_form_edits;
    has_changes |= write_bookmarks(&mut doc, &stored.bookmarks, &data.bookmarks)?;
    let written = write_annotations(&mut doc, &stored.annotations, &data.annotations, purpose)?;
    has_changes |= written.has_changes;

    Ok(has_changes.then_some(EditedDocument {
        doc,
        unsupported_characters: written.unsupported_characters,
    }))
}

fn save_error(err: impl std::fmt::Display) -> CoreError {
    CoreError::Pdf(format!("Failed to save the PDF Document: {err}"))
}

/// Loads the objects behind `base_doc` for editing. PDFium repairs damage that lopdf does not,
/// so what PDFium writes is the fallback. Returns `None` if the protection cannot be removed.
fn load_objects(
    path: &Path,
    password: Option<&str>,
    base_doc: &PdfDocument<'_>,
) -> Result<Option<lopdf::Document>, CoreError> {
    let page_count = base_doc.pages().len() as usize;
    let options = lopdf::LoadOptions {
        password: password.map(str::to_string),
        ..Default::default()
    };
    let doc = match lopdf::Document::load_with_options(path, options) {
        Ok(doc) if doc.is_encrypted() || doc.page_iter().count() == page_count => doc,
        _ if is_protected(base_doc) => return Ok(None),
        _ => reload_objects(base_doc)?,
    };
    Ok((!doc.is_encrypted()).then_some(doc))
}

fn is_protected(doc: &PdfDocument<'_>) -> bool {
    !matches!(
        doc.permissions().security_handler_revision(),
        Ok(PdfSecurityHandlerRevision::Unprotected)
    )
}

fn copy_all_pages<'a>(
    pdfium: &'a Pdfium,
    doc: &PdfDocument<'a>,
) -> Result<PdfDocument<'a>, CoreError> {
    let specs: Vec<PdfPageSpec> = (0..doc.pages().len() as usize)
        .map(|page_index| PdfPageSpec {
            source: PdfPageSource::Original { page_index },
            rotation_delta: 0,
        })
        .collect();
    build_pdf_from_page_specs(pdfium, doc, &specs)
}

fn reload_objects(doc: &PdfDocument<'_>) -> Result<lopdf::Document, CoreError> {
    let bytes = doc.save_to_bytes().map_err(save_error)?;
    lopdf::Document::load_mem(&bytes).map_err(save_error)
}

/// Copies the pages that `specs` takes from other **PDF Documents** into a document of their own.
fn copy_merged_pages<'a>(
    pdfium: &'a Pdfium,
    base_doc: &PdfDocument<'a>,
    specs: &[PdfPageSpec],
) -> Result<Option<lopdf::Document>, CoreError> {
    let merged: Vec<PdfPageSpec> = specs
        .iter()
        .filter(|spec| matches!(spec.source, PdfPageSource::External { .. }))
        .map(|spec| PdfPageSpec {
            source: spec.source.clone(),
            rotation_delta: 0,
        })
        .collect();
    if merged.is_empty() {
        return Ok(None);
    }
    reload_objects(&build_pdf_from_page_specs(pdfium, base_doc, &merged)?).map(Some)
}

pub(super) fn save_embedded_copy(
    source_path: &Path,
    password: Option<&str>,
    pdfium: &Pdfium,
    output_path: &Path,
    data: &PdfOverlayData,
    merge: Option<&MergeBase>,
) -> Result<(), CoreError> {
    let tmp_path = temp_atomic_pdf_path(output_path);
    if let Err(err) =
        write_embedded_document_to_temp_file(source_path, password, pdfium, data, merge, &tmp_path)
    {
        let _ = std::fs::remove_file(&tmp_path);
        return Err(err);
    }
    if let Err(err) = crate::fs_util::rename_over(&tmp_path, output_path) {
        let _ = std::fs::remove_file(&tmp_path);
        return Err(CoreError::Io(err));
    }
    Ok(())
}
