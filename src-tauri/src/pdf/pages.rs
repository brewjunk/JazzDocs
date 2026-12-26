use super::guardrails::{
    validate_pdf_file_on_disk, validate_pdf_page_count, validate_pdf_page_dimensions,
};
use super::types::*;
use super::worker::{temp_atomic_pdf_path, OpenPdfEntry};
use crate::core::CoreError;
use pdfium_render::prelude::*;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
fn rotation_to_degrees(rotation: PdfPageRenderRotation) -> u16 {
    match rotation {
        PdfPageRenderRotation::None => 0,
        PdfPageRenderRotation::Degrees90 => 90,
        PdfPageRenderRotation::Degrees180 => 180,
        PdfPageRenderRotation::Degrees270 => 270,
    }
}

fn degrees_to_rotation(degrees: i32) -> PdfPageRenderRotation {
    match degrees.rem_euclid(360) {
        90 => PdfPageRenderRotation::Degrees90,
        180 => PdfPageRenderRotation::Degrees180,
        270 => PdfPageRenderRotation::Degrees270,
        _ => PdfPageRenderRotation::None,
    }
}


pub(super) fn read_page_dimensions(doc: &PdfDocument<'_>) -> Result<Vec<PdfPageDimension>, CoreError> {
    let page_count = doc.pages().len() as usize;
    validate_pdf_page_count(page_count)?;
    let mut pages = Vec::with_capacity(page_count);
    for idx in 0..page_count {
        let page = doc
            .pages()
            .get(idx as PdfPageIndex)
            .map_err(|e| CoreError::Pdf(format!("Failed to load page {idx}: {e}")))?;
        let width_pt = page.width().value;
        let height_pt = page.height().value;
        validate_pdf_page_dimensions(idx, width_pt, height_pt)?;
        let rotation_degrees =
            rotation_to_degrees(page.rotation().unwrap_or(PdfPageRenderRotation::None));
        pages.push(PdfPageDimension {
            page_index: idx,
            width_pt,
            height_pt,
            rotation_degrees,
        });
    }
    Ok(pages)
}

pub(super) fn apply_page_plan_to_entry<'a>(
    entry: &mut OpenPdfEntry<'a>,
    pdfium: &'a Pdfium,
    specs: &[PdfPageSpec],
) -> Result<Vec<PdfPageDimension>, CoreError> {
    if specs.is_empty() {
        return Err(CoreError::Pdf(
            "A PDF Document must contain at least one page.".to_string(),
        ));
    }
    validate_pdf_page_count(specs.len())?;

    if entry.base_doc.is_none() {
        let base = pdfium
            .load_pdf_from_file(&entry.path, entry.password.as_deref())
            .map_err(|e| {
                CoreError::Pdf(format!(
                    "Failed to load base PDF Document '{}': {e}",
                    entry.path.display()
                ))
            })?;
        entry.base_doc = Some(base);
    }

    // Pre-load any referenced external PDF Documents into entry.external_docs
    let mut referenced_external: HashSet<PathBuf> = HashSet::new();
    for spec in specs {
        if let PdfPageSource::External { path, .. } = &spec.source {
            let ext_path = PathBuf::from(path);
            referenced_external.insert(ext_path.clone());
            if !entry.external_docs.contains_key(&ext_path) {
                validate_pdf_file_on_disk(&ext_path)?;
                let ext_doc = pdfium.load_pdf_from_file(&ext_path, None).map_err(|e| {
                    CoreError::Pdf(format!(
                        "Failed to open PDF Document '{}' for merge: {e}",
                        ext_path.display()
                    ))
                })?;
                entry.external_docs.insert(ext_path, ext_doc);
            }
        }
    }
    // Release handles to external PDF Documents no longer referenced (e.g. after Undo)
    entry
        .external_docs
        .retain(|path, _| referenced_external.contains(path));

    let base_doc = entry
        .base_doc
        .as_ref()
        .ok_or_else(|| CoreError::Pdf("Base PDF Document unavailable".to_string()))?;

    let new_doc = assemble_pdf_from_page_specs(pdfium, base_doc, &entry.external_docs, specs)?;

    let dimensions = read_page_dimensions(&new_doc)?;
    entry.doc = new_doc;
    entry.page_plan_base_doc = None;
    entry.page_specs = Some(specs.to_vec());
    entry.text_edits.clear();
    Ok(dimensions)
}


pub(super) fn extract_pages_to_file<'a>(
    doc: &PdfDocument<'a>,
    pdfium: &'a Pdfium,
    page_indices: &[usize],
    output_path: &Path,
) -> Result<(), CoreError> {
    if page_indices.is_empty() {
        return Err(CoreError::Pdf(
            "Select at least one page to extract.".to_string(),
        ));
    }
    let total_pages = doc.pages().len() as usize;
    for &idx in page_indices {
        if idx >= total_pages {
            return Err(CoreError::Pdf(format!(
                "Extract page index {idx} out of bounds (document has {total_pages} pages)"
            )));
        }
    }

    if let Some(parent) = output_path.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent)?;
        }
    }

    let mut extracted = pdfium
        .create_new_pdf()
        .map_err(|e| CoreError::Pdf(format!("Failed to create PDFium extract document: {e}")))?;

    for (dest_idx, &src_idx) in page_indices.iter().enumerate() {
        extracted
            .pages_mut()
            .copy_page_from_document(doc, src_idx as PdfPageIndex, dest_idx as PdfPageIndex)
            .map_err(|e| {
                CoreError::Pdf(format!("Failed to extract page {src_idx}: {e}"))
            })?;
    }

    let tmp_path = temp_atomic_pdf_path(output_path);
    if let Err(err) = extracted.save_to_file(&tmp_path) {
        let _ = std::fs::remove_file(&tmp_path);
        return Err(CoreError::Pdf(format!(
            "Failed to save extracted PDF Document '{}': {err}",
            output_path.display()
        )));
    }
    drop(extracted);

    if let Err(err) = std::fs::rename(&tmp_path, output_path) {
        let _ = std::fs::remove_file(&tmp_path);
        return Err(CoreError::Io(err));
    }
    Ok(())
}


pub(super) fn is_identity_page_specs(specs: &[PdfPageSpec], page_count: usize) -> bool {
    if specs.len() != page_count {
        return false;
    }
    specs.iter().enumerate().all(|(idx, spec)| {
        matches!(spec.source, PdfPageSource::Original { page_index } if page_index == idx)
            && spec.rotation_delta.rem_euclid(360) == 0
    })
}

pub(super) fn assemble_pdf_from_page_specs<'a>(
    pdfium: &'a Pdfium,
    base_doc: &PdfDocument<'a>,
    external_docs: &HashMap<PathBuf, PdfDocument<'a>>,
    specs: &[PdfPageSpec],
) -> Result<PdfDocument<'a>, CoreError> {
    let mut new_doc = pdfium
        .create_new_pdf()
        .map_err(|e| CoreError::Pdf(format!("Failed to create PDFium working document: {e}")))?;

    for (dest_idx, spec) in specs.iter().enumerate() {
        let dest_page_index = dest_idx as PdfPageIndex;
        match &spec.source {
            PdfPageSource::Original { page_index } => {
                let src_len = base_doc.pages().len() as usize;
                if *page_index >= src_len {
                    return Err(CoreError::Pdf(format!(
                        "Source page index {page_index} out of bounds (base document has {src_len} pages)"
                    )));
                }
                new_doc
                    .pages_mut()
                    .copy_page_from_document(base_doc, *page_index as PdfPageIndex, dest_page_index)
                    .map_err(|e| {
                        CoreError::Pdf(format!("Failed to copy page {page_index}: {e}"))
                    })?;
            }
            PdfPageSource::External { path, page_index } => {
                let ext_path = PathBuf::from(path);
                let ext_doc = external_docs.get(&ext_path).ok_or_else(|| {
                    CoreError::Pdf(format!("Merged PDF Document '{path}' is not loaded"))
                })?;
                let src_len = ext_doc.pages().len() as usize;
                if *page_index >= src_len {
                    return Err(CoreError::Pdf(format!(
                        "Merged page index {page_index} out of bounds in '{path}' ({src_len} pages)"
                    )));
                }
                new_doc
                    .pages_mut()
                    .copy_page_from_document(ext_doc, *page_index as PdfPageIndex, dest_page_index)
                    .map_err(|e| {
                        CoreError::Pdf(format!(
                            "Failed to copy page {page_index} from '{path}': {e}"
                        ))
                    })?;
            }
            PdfPageSource::Blank {
                width_pt,
                height_pt,
            } => {
                let w = if width_pt.is_finite() && *width_pt > 0.0 {
                    *width_pt
                } else {
                    612.0
                };
                let h = if height_pt.is_finite() && *height_pt > 0.0 {
                    *height_pt
                } else {
                    792.0
                };
                new_doc
                    .pages_mut()
                    .create_page_at_index(
                        PdfPagePaperSize::Custom(PdfPoints::new(w), PdfPoints::new(h)),
                        dest_page_index,
                    )
                    .map_err(|e| {
                        CoreError::Pdf(format!(
                            "Failed to insert blank page at index {dest_idx}: {e}"
                        ))
                    })?;
            }
        }

        let delta = spec.rotation_delta.rem_euclid(360);
        if delta != 0 {
            let mut page = new_doc.pages_mut().get(dest_page_index).map_err(|e| {
                CoreError::Pdf(format!("Failed to load page {dest_idx} for rotation: {e}"))
            })?;
            let current =
                rotation_to_degrees(page.rotation().unwrap_or(PdfPageRenderRotation::None)) as i32;
            page.set_rotation(degrees_to_rotation(current + delta));
        }
    }

    Ok(new_doc)
}

pub(super) fn build_pdf_from_page_specs<'a>(
    pdfium: &'a Pdfium,
    base_doc: &PdfDocument<'a>,
    specs: &[PdfPageSpec],
) -> Result<PdfDocument<'a>, CoreError> {
    if specs.is_empty() {
        return Err(CoreError::Pdf(
            "A PDF Document must contain at least one page.".to_string(),
        ));
    }
    validate_pdf_page_count(specs.len())?;

    let mut external_docs: HashMap<PathBuf, PdfDocument<'a>> = HashMap::new();
    for spec in specs {
        if let PdfPageSource::External { path, .. } = &spec.source {
            let ext_path = PathBuf::from(path);
            if !external_docs.contains_key(&ext_path) {
                validate_pdf_file_on_disk(&ext_path)?;
                let ext_doc = pdfium.load_pdf_from_file(&ext_path, None).map_err(|e| {
                    CoreError::Pdf(format!(
                        "Failed to open PDF Document '{}' for merge: {e}",
                        ext_path.display()
                    ))
                })?;
                external_docs.insert(ext_path, ext_doc);
            }
        }
    }

    assemble_pdf_from_page_specs(pdfium, base_doc, &external_docs, specs)
}


