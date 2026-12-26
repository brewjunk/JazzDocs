mod annotations;
mod bookmarks;
mod content;
mod guardrails;
mod pages;
mod types;
mod worker;

use crate::core::CoreError;
use crate::overlay::{self, ExternalPdfChange, PdfOverlayData, PdfOverlaySnapshot};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::SystemTime;

pub use types::*;
pub use worker::PrintedPdfPage;

pub fn inspect_pdf_file_page_count(path: &Path) -> Result<usize, CoreError> {
    guardrails::validate_pdf_file_on_disk(path)?;
    worker::inspect_pdf_pages(path).map(|pages| pages.len())
}

pub fn render_pdf_file_for_print(
    path: &Path,
    from_page: usize,
    to_page: usize,
    max_width: u32,
    max_height: u32,
) -> Result<Vec<PrintedPdfPage>, CoreError> {
    guardrails::validate_pdf_file_on_disk(path)?;
    worker::render_pdf_file_for_print(path, from_page, to_page, max_width, max_height)
}

const LARGE_PDF_MTIME_FASTPATH_BYTES: u64 = 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct FileStamp {
    modified: Option<SystemTime>,
    len: u64,
}

fn read_file_stamp(path: &Path) -> Option<FileStamp> {
    let meta = fs::metadata(path).ok()?;
    Some(FileStamp {
        modified: meta.modified().ok(),
        len: meta.len(),
    })
}

#[derive(Debug, Clone)]
struct OpenPdfTrack {
    path: PathBuf,
    last_known_sha256: Option<String>,
    last_known_stamp: Option<FileStamp>,
    suppress_poll: bool,
}

struct PdfPollGuard<'a> {
    store: &'a PdfStore,
    doc_id: String,
}

impl<'a> PdfPollGuard<'a> {
    fn new(store: &'a PdfStore, doc_id: &str) -> Self {
        if let Ok(mut open_pdfs) = store.open_pdfs.lock() {
            if let Some(track) = open_pdfs.get_mut(doc_id) {
                track.suppress_poll = true;
            }
        }
        Self {
            store,
            doc_id: doc_id.to_string(),
        }
    }
}

impl Drop for PdfPollGuard<'_> {
    fn drop(&mut self) {
        self.store.refresh_open_pdf_sha256(&self.doc_id);
        if let Ok(mut open_pdfs) = self.store.open_pdfs.lock() {
            if let Some(track) = open_pdfs.get_mut(&self.doc_id) {
                track.suppress_poll = false;
            }
        }
    }
}

/// Owned registry and persistence seam for open **PDF Documents** and **PDF Overlays**.
pub struct PdfStore {
    app_data_dir: PathBuf,
    open_pdfs: Mutex<HashMap<String, OpenPdfTrack>>,
}

impl Drop for PdfStore {
    fn drop(&mut self) {
        if let Ok(mut docs) = self.open_pdfs.lock() {
            for doc_id in docs.keys() {
                worker::close_pdf(doc_id);
            }
            docs.clear();
        }
    }
}

impl PdfStore {
    pub fn new(app_data_dir: PathBuf) -> Self {
        Self {
            app_data_dir,
            open_pdfs: Mutex::new(HashMap::new()),
        }
    }

    pub fn open_pdf_document(
        &self,
        path: &Path,
        password: Option<&str>,
    ) -> Result<OpenPdfResponse, CoreError> {
        let path = crate::ipc_validation::validate_existing_file_path(
            path,
            crate::ipc_validation::PDF_EXTENSIONS,
        )?;
        guardrails::validate_pdf_file_on_disk(&path)?;
        let doc_id = worker::next_doc_id();
        let title = document_title(&path);
        let overlay_record = overlay::read_overlay(&self.app_data_dir, &path)?;
        let current_sha256 = if overlay_record.is_some() {
            Some(overlay::sha256_file(&path)?)
        } else {
            None
        };
        let mut response = worker::open_pdf(doc_id.clone(), &path, title, password)?;
        if let OpenPdfResponse::Opened { ref mut document } = response {
            let stamp = read_file_stamp(&path);
            if let Ok(mut open_pdfs) = self.open_pdfs.lock() {
                open_pdfs.insert(
                    doc_id.clone(),
                    OpenPdfTrack {
                        path: path.clone(),
                        last_known_sha256: current_sha256.clone(),
                        last_known_stamp: stamp,
                        suppress_poll: false,
                    },
                );
            }
            if let (Some(record), Some(sha)) = (overlay_record, current_sha256.as_deref()) {
                let mut snapshot = PdfOverlaySnapshot::from_record(&record, sha);
                apply_overlay_to_opened_pdf(&doc_id, document, &mut snapshot.data);
                document.overlay = Some(snapshot);
            }
        }
        Ok(response)
    }

    pub fn open_pdf_path(&self, doc_id: &str) -> Result<PathBuf, CoreError> {
        self.open_pdfs
            .lock()
            .map_err(|_| CoreError::Pdf("Open PDF map lock poisoned".to_string()))?
            .get(doc_id)
            .map(|track| track.path.clone())
            .ok_or_else(|| CoreError::Pdf(format!("PDF Document '{doc_id}' is not open")))
    }

    pub fn has_overlay(&self, path: &Path) -> Result<bool, CoreError> {
        Ok(overlay::read_overlay(&self.app_data_dir, path)?.is_some())
    }

    fn refresh_open_pdf_sha256(&self, doc_id: &str) {
        let path = match self.open_pdf_path(doc_id) {
            Ok(p) => p,
            Err(_) => return,
        };
        let stamp = read_file_stamp(&path);
        let next_sha = if overlay::has_overlay_file(&self.app_data_dir, &path) {
            overlay::sha256_file(&path).ok()
        } else {
            None
        };
        if let Ok(mut open_pdfs) = self.open_pdfs.lock() {
            if let Some(track) = open_pdfs.get_mut(doc_id) {
                track.last_known_sha256 = next_sha;
                track.last_known_stamp = stamp;
            }
        }
    }

    pub fn save_pdf_overlay(
        &self,
        doc_id: &str,
        mut data: PdfOverlayData,
    ) -> Result<PdfOverlaySnapshot, CoreError> {
        let path = self.open_pdf_path(doc_id)?;
        validate_overlay_data(&mut data)?;
        let current_sha256 = overlay::sha256_file(&path)?;
        let stamp = read_file_stamp(&path);
        let record = overlay::write_overlay(&self.app_data_dir, &path, &current_sha256, data)?;
        if let Ok(mut open_pdfs) = self.open_pdfs.lock() {
            if let Some(track) = open_pdfs.get_mut(doc_id) {
                track.last_known_sha256 = Some(current_sha256.clone());
                track.last_known_stamp = stamp;
            }
        }
        Ok(PdfOverlaySnapshot::from_record(&record, &current_sha256))
    }

    /// Atomically embeds all **PDF Document** edits (pages, text edits, images,
    /// form fields, **Bookmarks**, and **Annotations**) into the source `.pdf`
    /// in one write/reload cycle and removes any existing **PDF Overlay**.
    pub fn embed_pdf_document(
        &self,
        doc_id: &str,
        mut data: PdfOverlayData,
    ) -> Result<PdfDocumentInfo, CoreError> {
        let path = self.open_pdf_path(doc_id)?;
        validate_overlay_data(&mut data)?;
        let _guard = PdfPollGuard::new(self, doc_id);
        let embedded = worker::embed_pdf_document(doc_id, &data)?;
        let _ = overlay::delete_overlay(&self.app_data_dir, &path)?;
        Ok(embedded)
    }

    pub fn keep_pdf_overlay(
        &self,
        doc_id: &str,
        mut data: PdfOverlayData,
    ) -> Result<PdfDocumentInfo, CoreError> {
        let path = self.open_pdf_path(doc_id)?;
        validate_overlay_data(&mut data)?;
        let _guard = PdfPollGuard::new(self, doc_id);
        let mut reloaded = worker::reload_pdf_from_disk(doc_id)?;
        apply_overlay_to_opened_pdf(doc_id, &mut reloaded, &mut data);
        let current_sha256 = overlay::sha256_file(&path)?;
        let record = overlay::write_overlay(&self.app_data_dir, &path, &current_sha256, data)?;
        reloaded.overlay = Some(PdfOverlaySnapshot::from_record(&record, &current_sha256));
        Ok(reloaded)
    }

    pub fn save_pdf_copy(
        &self,
        doc_id: &str,
        output_path: &Path,
        mut data: PdfOverlayData,
    ) -> Result<(), CoreError> {
        let source_path = self.open_pdf_path(doc_id)?;
        validate_overlay_data(&mut data)?;
        let output_path = crate::ipc_validation::validate_writable_file_path(
            output_path,
            crate::ipc_validation::PDF_EXTENSIONS,
        )?;
        if overlay::canonical_pdf_path(&source_path) == overlay::canonical_pdf_path(&output_path) {
            return Err(CoreError::Pdf(
                "Choose a different path for Save a Copy, or use Embed into PDF to update the original PDF Document."
                    .to_string(),
            ));
        }
        if let Some(parent) = output_path.parent() {
            if !parent.as_os_str().is_empty() {
                fs::create_dir_all(parent)?;
            }
        }
        worker::save_pdf_copy(doc_id, &output_path, &data)
    }

    pub fn clear_pdf_overlay(&self, doc_id: &str) -> Result<PdfDocumentInfo, CoreError> {
        let path = self.open_pdf_path(doc_id)?;
        let _guard = PdfPollGuard::new(self, doc_id);
        let _ = overlay::delete_overlay(&self.app_data_dir, &path)?;
        worker::reload_pdf_from_disk(doc_id)
    }

    pub fn poll_external_pdf_changes(&self) -> Vec<ExternalPdfChange> {
        let snapshot: Vec<(String, PathBuf, Option<String>, Option<FileStamp>)> =
            match self.open_pdfs.lock() {
                Ok(open_pdfs) => open_pdfs
                    .iter()
                    .filter(|(_, track)| !track.suppress_poll)
                    .map(|(id, track)| {
                        (
                            id.clone(),
                            track.path.clone(),
                            track.last_known_sha256.clone(),
                            track.last_known_stamp,
                        )
                    })
                    .collect(),
                Err(_) => return Vec::new(),
            };

        let mut changes = Vec::new();
        for (doc_id, path, prev_sha256, prev_stamp) in snapshot {
            // Skip disk reads completely when the PDF has no active PDF Overlay on disk.
            if !overlay::has_overlay_file(&self.app_data_dir, &path) {
                continue;
            }
            let current_stamp = read_file_stamp(&path);
            if let (Some(prev), Some(curr)) = (prev_stamp, current_stamp) {
                if curr.len >= LARGE_PDF_MTIME_FASTPATH_BYTES
                    && prev == curr
                    && prev_sha256.is_some()
                {
                    continue;
                }
            }
            let Ok(current_sha256) = overlay::sha256_file(&path) else {
                continue;
            };
            if prev_sha256.as_deref() == Some(current_sha256.as_str()) {
                if prev_stamp != current_stamp {
                    if let Ok(mut open_pdfs) = self.open_pdfs.lock() {
                        if let Some(track) = open_pdfs.get_mut(&doc_id) {
                            track.last_known_stamp = current_stamp;
                        }
                    }
                }
                continue;
            }
            let overlay_record = overlay::read_overlay(&self.app_data_dir, &path).unwrap_or_default();
            if let Ok(mut open_pdfs) = self.open_pdfs.lock() {
                if let Some(track) = open_pdfs.get_mut(&doc_id) {
                    if !track.suppress_poll
                        && track.last_known_sha256 == prev_sha256
                        && track.last_known_sha256.as_deref() != Some(current_sha256.as_str())
                    {
                        track.last_known_sha256 = Some(current_sha256.clone());
                        track.last_known_stamp = current_stamp;
                        if let Some(record) = overlay_record {
                            if record.source_sha256 != current_sha256 {
                                changes.push(ExternalPdfChange {
                                    path: path.to_string_lossy().to_string(),
                                    source_sha256: current_sha256,
                                    saved_sha256: record.source_sha256,
                                });
                            }
                        }
                    }
                }
            }
        }
        changes
    }

    pub fn render_pdf_page(
        &self,
        doc_id: &str,
        page_index: usize,
        pixel_width: u32,
    ) -> Result<RenderedPdfPage, CoreError> {
        self.open_pdf_path(doc_id)?;
        worker::render_pdf_page(doc_id, page_index, pixel_width)
    }

    pub fn search_pdf_document(
        &self,
        doc_id: &str,
        query: &str,
        case_sensitive: bool,
    ) -> Result<Vec<PdfSearchMatch>, CoreError> {
        self.open_pdf_path(doc_id)?;
        worker::search_pdf(doc_id, query, case_sensitive)
    }

    pub fn get_pdf_page_text(
        &self,
        doc_id: &str,
        page_index: usize,
    ) -> Result<Vec<PdfTextSpan>, CoreError> {
        self.open_pdf_path(doc_id)?;
        worker::get_pdf_page_text(doc_id, page_index)
    }

    pub fn inspect_pdf_pages(&self, path: &Path) -> Result<Vec<PdfPageDimension>, CoreError> {
        let path = crate::ipc_validation::validate_existing_file_path(
            path,
            crate::ipc_validation::PDF_EXTENSIONS,
        )?;
        guardrails::validate_pdf_file_on_disk(&path)?;
        worker::inspect_pdf_pages(&path)
    }

    pub fn apply_pdf_page_plan(
        &self,
        doc_id: &str,
        specs: &[PdfPageSpec],
    ) -> Result<Vec<PdfPageDimension>, CoreError> {
        self.open_pdf_path(doc_id)?;
        let validated_specs = validate_page_specs(specs)?;
        worker::apply_pdf_page_plan(doc_id, &validated_specs)
    }

    pub fn extract_pdf_pages(
        &self,
        doc_id: &str,
        page_indices: &[usize],
        output_path: &Path,
    ) -> Result<(), CoreError> {
        self.open_pdf_path(doc_id)?;
        let output_path = crate::ipc_validation::validate_writable_file_path(
            output_path,
            crate::ipc_validation::PDF_EXTENSIONS,
        )?;
        worker::extract_pdf_pages(doc_id, page_indices, &output_path)
    }

    pub fn get_pdf_page_text_blocks(
        &self,
        doc_id: &str,
        page_index: usize,
    ) -> Result<Vec<PdfTextBlock>, CoreError> {
        self.open_pdf_path(doc_id)?;
        worker::get_pdf_page_text_blocks(doc_id, page_index)
    }

    pub fn apply_pdf_text_edits(
        &self,
        doc_id: &str,
        text_edits: &[PdfTextEdit],
    ) -> Result<(), CoreError> {
        self.open_pdf_path(doc_id)?;
        worker::apply_pdf_text_edits(doc_id, text_edits)
    }

    pub fn read_image_as_data_url(&self, path: &Path) -> Result<String, CoreError> {
        let canonical = crate::ipc_validation::validate_existing_file_path(
            path,
            crate::ipc_validation::IMAGE_EXTENSIONS,
        )?;
        content::read_image_as_data_url(&canonical)
    }

    pub fn close_pdf_document(&self, doc_id: &str) {
        let removed = self
            .open_pdfs
            .lock()
            .map(|mut docs| docs.remove(doc_id).is_some())
            .unwrap_or(false);
        if removed {
            worker::close_pdf(doc_id);
        }
    }
}

fn validate_page_specs(specs: &[PdfPageSpec]) -> Result<Vec<PdfPageSpec>, CoreError> {
    let mut validated_specs = Vec::with_capacity(specs.len());
    for spec in specs {
        let mut next = spec.clone();
        if let PdfPageSource::External { path, .. } = &mut next.source {
            let canonical = crate::ipc_validation::validate_existing_file_path(
                Path::new(path),
                crate::ipc_validation::PDF_EXTENSIONS,
            )?;
            *path = canonical.to_string_lossy().to_string();
        }
        validated_specs.push(next);
    }
    Ok(validated_specs)
}

fn validate_overlay_data(data: &mut PdfOverlayData) -> Result<(), CoreError> {
    if let Some(specs) = data.page_specs.as_deref() {
        data.page_specs = Some(validate_page_specs(specs)?);
    }
    Ok(())
}

fn apply_overlay_to_opened_pdf(
    doc_id: &str,
    document: &mut PdfDocumentInfo,
    data: &mut PdfOverlayData,
) {
    if let Some(specs) = data.page_specs.as_deref() {
        match validate_page_specs(specs)
            .and_then(|validated| worker::apply_pdf_page_plan(doc_id, &validated))
        {
            Ok(updated_pages) => {
                document.page_count = updated_pages.len();
                document.pages = updated_pages;
            }
            Err(_) => {
                // External modification or invalid external path invalidated saved page specs;
                // drop stale page_specs while preserving annotations, bookmarks, and other overlay data.
                data.page_specs = None;
            }
        }
    }
    if !data.text_edits.is_empty() {
        let _ = worker::apply_pdf_text_edits(doc_id, &data.text_edits);
    }
    document.bookmarks = data.bookmarks.clone();
    document.annotations = data.annotations.clone();
    if !data.form_fields.is_empty() {
        document.form_fields = data.form_fields.clone();
    }
}

fn document_title(path: &Path) -> String {
    path.file_name()
        .and_then(|n| n.to_str())
        .map(|s| s.to_string())
        .unwrap_or_else(|| "Document.pdf".to_string())
}
