//! Printing. A print job lives in memory only: a copy on disk could stay behind after a crash,
//! and would be unprotected even if the **PDF Document** has a password.

use super::guardrails::{
    validate_pdf_file_on_disk, validate_pdf_page_count, validate_pdf_page_dimensions,
};
use super::save::{edited_document, EditPurpose};
use super::types::MIN_RENDER_WIDTH_PX;
use super::worker;
use crate::core::CoreError;
use crate::overlay::PdfOverlayData;
use pdfium_render::prelude::*;
use std::path::Path;

/// What is printed, with the user's edits, as it was when printing started. Each page is only
/// rendered when it is asked for, so memory use does not grow with the number of pages.
pub struct PrintJob {
    id: String,
    title: String,
    page_count: usize,
    unsupported_characters: Vec<String>,
}

/// A **Document** that is ready to be printed.
pub(super) struct PreparedPrint<'a> {
    pub(super) doc: PdfDocument<'a>,
    pub(super) unsupported_characters: Vec<String>,
}

pub struct PrintedPdfPage {
    pub width: u32,
    pub height: u32,
    pub bgra_bytes: Vec<u8>,
}

pub(super) enum PrintSource {
    Pdf(Vec<u8>),
    OpenDocument {
        doc_id: String,
        data: PdfOverlayData,
    },
}

impl PrintJob {
    pub fn from_pdf_bytes(title: &str, bytes: Vec<u8>) -> Result<Self, CoreError> {
        Self::start(title, PrintSource::Pdf(bytes))
    }

    pub(super) fn start(title: &str, source: PrintSource) -> Result<Self, CoreError> {
        let id = worker::next_doc_id();
        let (page_count, unsupported_characters) = worker::open_print_job(&id, source)?;
        Ok(Self {
            id,
            title: title.to_string(),
            page_count,
            unsupported_characters,
        })
    }

    pub fn title(&self) -> &str {
        &self.title
    }

    pub fn page_count(&self) -> usize {
        self.page_count
    }

    /// The characters in text boxes that are printed as a question mark.
    pub fn unsupported_characters(&self) -> &[String] {
        &self.unsupported_characters
    }

    /// Renders one page as large as fits into the given size in pixels.
    pub fn render_page(
        &self,
        page_index: usize,
        max_width: u32,
        max_height: u32,
    ) -> Result<PrintedPdfPage, CoreError> {
        worker::render_print_page(&self.id, page_index, max_width, max_height)
    }
}

impl Drop for PrintJob {
    fn drop(&mut self) {
        worker::close_print_job(&self.id);
    }
}

fn open_error(err: impl std::fmt::Display) -> CoreError {
    CoreError::Pdf(format!("Failed to prepare the Document for printing: {err}"))
}

pub(super) fn load_pdf_to_print<'a>(
    pdfium: &'a Pdfium,
    bytes: Vec<u8>,
    password: Option<&str>,
) -> Result<PreparedPrint<'a>, CoreError> {
    let doc = pdfium.load_pdf_from_byte_vec(bytes, password).map_err(open_error)?;
    validate_pdf_page_count(doc.pages().len() as usize)?;
    Ok(PreparedPrint { doc, unsupported_characters: Vec::new() })
}

/// The **PDF Document** at `source_path` with the user's edits. Reads it into memory, so it can be
/// saved while it is being printed.
pub(super) fn load_edited_pdf_to_print<'a>(
    pdfium: &'a Pdfium,
    source_path: &Path,
    password: Option<&str>,
    data: &PdfOverlayData,
) -> Result<PreparedPrint<'a>, CoreError> {
    validate_pdf_file_on_disk(source_path)?;
    match edited_document(source_path, password, pdfium, data, None, EditPurpose::Print)? {
        Some(mut edited) => {
            let mut bytes = Vec::new();
            edited.doc.save_to(&mut bytes)?;
            let prepared = load_pdf_to_print(pdfium, bytes, None)?;
            Ok(PreparedPrint {
                unsupported_characters: edited.unsupported_characters,
                ..prepared
            })
        }
        None => load_pdf_to_print(pdfium, std::fs::read(source_path)?, password),
    }
}

pub(super) fn render_page_to_print(
    doc: &PdfDocument<'_>,
    page_index: usize,
    max_width: u32,
    max_height: u32,
) -> Result<PrintedPdfPage, CoreError> {
    let render_error = |err: PdfiumError| {
        CoreError::Pdf(format!("Failed to render page {} for printing: {err}", page_index + 1))
    };
    let page = doc.pages().get(page_index as PdfPageIndex).map_err(render_error)?;
    let (page_w, page_h) = (page.width().value, page.height().value);
    validate_pdf_page_dimensions(page_index, page_w, page_h)?;
    let scale = (max_width as f32 / page_w).min(max_height as f32 / page_h);
    let target_w = ((page_w * scale).round() as u32)
        .clamp(MIN_RENDER_WIDTH_PX, max_width.max(MIN_RENDER_WIDTH_PX));
    let config = PdfRenderConfig::new()
        .set_target_width(target_w as Pixels)
        .set_maximum_height(max_height.max(MIN_RENDER_WIDTH_PX) as Pixels)
        .set_clear_color(PdfColor::WHITE)
        .clear_before_rendering(true)
        .render_annotations(true)
        .render_form_data(true);
    let rgba = page
        .render_with_config(&config)
        .and_then(|bitmap| bitmap.as_image())
        .map_err(render_error)?
        .into_rgba8();
    let (width, height) = rgba.dimensions();
    let mut bgra_bytes = rgba.into_raw();
    for pixel in bgra_bytes.chunks_exact_mut(4) {
        pixel.swap(0, 2);
    }
    Ok(PrintedPdfPage {
        width,
        height,
        bgra_bytes,
    })
}
