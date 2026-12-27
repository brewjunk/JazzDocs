mod annotations;
mod bookmarks;
mod brush;
mod content;
mod disk_state;
mod form_fields;
mod geometry;
mod guardrails;
mod merge;
mod objects;
mod page_tree;
mod pages;
mod print;
mod save;
mod text_box;
mod types;
mod worker;

use crate::core::CoreError;
use crate::overlay::{
    self, ExternalPdfChange, PdfEditedVersion, PdfOverlayData, PdfOverlaySnapshot, PdfSourceContent,
    StoredOverlay,
};
use disk_state::{read_file_stamp, DiskState};
use merge::{
    locate_text_edits, merge_edits, undo_page_plan, upgrade_unrotated_overlay, MergeBase,
};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use print::PrintSource;
use worker::EmbedOutcome;

pub use types::*;
pub use print::{PrintJob, PrintedPdfPage};

struct OpenPdfTrack {
    path: PathBuf,
    /// The **PDF Document** on disk that the open one was loaded from.
    disk: DiskState,
    /// Another program has changed the document on disk since, and the user has not chosen yet
    /// what to do about it. Until then nothing may be embedded into it.
    changed_on_disk: bool,
    /// Whether the app has been told about the change.
    change_reported: bool,
    /// The content of the document in that state, or `None` if an old overlay does not tell.
    base: Option<PdfSourceContent>,
    suppress_poll: bool,
}

struct PdfPollGuard<'a> {
    store: &'a PdfStore,
    doc_id: String,
}

impl<'a> PdfPollGuard<'a> {
    fn new(store: &'a PdfStore, doc_id: &str) -> Self {
        store.update_track(doc_id, |track| track.suppress_poll = true);
        Self {
            store,
            doc_id: doc_id.to_string(),
        }
    }
}

impl Drop for PdfPollGuard<'_> {
    fn drop(&mut self) {
        self.store
            .update_track(&self.doc_id, |track| track.suppress_poll = false);
    }
}

type OpenPdfs<'a> = MutexGuard<'a, HashMap<String, OpenPdfTrack>>;

fn find_track<'a>(
    open_pdfs: &'a HashMap<String, OpenPdfTrack>,
    doc_id: &str,
) -> Result<&'a OpenPdfTrack, CoreError> {
    open_pdfs
        .get(doc_id)
        .ok_or_else(|| CoreError::Pdf(format!("PDF Document '{doc_id}' is not open")))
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
        let (overlay_record, overlay_damaged) =
            match overlay::read_overlay(&self.app_data_dir, &path)? {
                StoredOverlay::Readable(record) => (Some(*record), false),
                StoredOverlay::Damaged => (None, true),
                StoredOverlay::Missing => (None, false),
            };
        let disk = if overlay_record.is_some() {
            DiskState::read(&path)?
        } else {
            DiskState::of_stamp(read_file_stamp(&path))
        };
        let mut response = worker::open_pdf(doc_id.clone(), &path, title, password)?;
        if let OpenPdfResponse::Opened { ref mut document } = response {
            if overlay_damaged {
                document.overlay_damaged = true;
                // If this fails, the user is told again the next time.
                let _ = overlay::set_aside_damaged_overlay(&self.app_data_dir, &path);
            }
            let mut track = OpenPdfTrack {
                path,
                changed_on_disk: false,
                change_reported: false,
                base: Some(PdfSourceContent::of_document(document)),
                disk,
                suppress_poll: false,
            };
            if let (Some(mut record), Some(sha)) = (overlay_record, track.disk.sha256.clone()) {
                if record.ignores_page_rotation() {
                    upgrade_unrotated_overlay(&mut record, document);
                }
                let mut snapshot = PdfOverlaySnapshot::from_record(&record, &sha);
                apply_page_plan_of_overlay(&doc_id, document, &mut snapshot.data);
                apply_edits_of_overlay(&doc_id, document, &snapshot.data);
                if snapshot.hash_mismatch {
                    track.changed_on_disk = true;
                    track.change_reported = true;
                    track.disk.sha256 = Some(record.source_sha256);
                    track.base = record.base;
                }
                document.overlay = Some(snapshot);
            }
            if let Ok(mut open_pdfs) = self.open_pdfs.lock() {
                open_pdfs.insert(doc_id, track);
            }
        }
        Ok(response)
    }

    pub fn open_pdf_path(&self, doc_id: &str) -> Result<PathBuf, CoreError> {
        Ok(find_track(&*self.lock_open_pdfs()?, doc_id)?.path.clone())
    }

    fn lock_open_pdfs(&self) -> Result<OpenPdfs<'_>, CoreError> {
        self.open_pdfs
            .lock()
            .map_err(|_| CoreError::Pdf("Open PDF map lock poisoned".to_string()))
    }

    pub fn has_overlay(&self, path: &Path) -> Result<bool, CoreError> {
        let stored = overlay::read_overlay(&self.app_data_dir, path)?;
        Ok(!matches!(stored, StoredOverlay::Missing))
    }

    fn update_track(&self, doc_id: &str, update: impl FnOnce(&mut OpenPdfTrack)) {
        if let Ok(mut open_pdfs) = self.open_pdfs.lock() {
            if let Some(track) = open_pdfs.get_mut(doc_id) {
                update(track);
            }
        }
    }

    /// Records that the open **PDF Document** is the one on disk again.
    fn set_in_sync(&self, doc_id: &str, disk: DiskState, base: PdfSourceContent) {
        self.update_track(doc_id, |track| {
            track.disk = disk;
            track.changed_on_disk = false;
            track.change_reported = false;
            track.base = Some(base);
        });
    }

    /// Whether another program has changed the **PDF Document** since it was opened. Reads the
    /// disk, because the change may be too recent for the last poll.
    fn is_changed_on_disk(&self, doc_id: &str) -> Result<bool, CoreError> {
        let (path, disk, changed_on_disk) = {
            let open_pdfs = self.lock_open_pdfs()?;
            let track = find_track(&open_pdfs, doc_id)?;
            (track.path.clone(), track.disk.clone(), track.changed_on_disk)
        };
        if changed_on_disk {
            return Ok(true);
        }
        let current = disk.check(&path)?;
        let is_changed = current.is_none();
        self.update_track(doc_id, |track| match current {
            Some(current) => track.disk = current,
            None => track.changed_on_disk = true,
        });
        Ok(is_changed)
    }

    /// Saves the edits without touching the **PDF Document**. If that has just changed on disk,
    /// they are saved all the same and the result reports the mismatch, so that nothing is lost.
    /// The app does not call this while the conflict banner is open.
    pub fn save_pdf_overlay(
        &self,
        doc_id: &str,
        mut data: PdfOverlayData,
    ) -> Result<PdfOverlaySnapshot, CoreError> {
        validate_overlay_data(&mut data)?;
        let is_changed = self.is_changed_on_disk(doc_id)?;
        let (path, disk, base) = {
            let open_pdfs = self.lock_open_pdfs()?;
            let track = find_track(&open_pdfs, doc_id)?;
            (track.path.clone(), track.disk.clone(), track.base.clone())
        };
        // The overlay belongs to the version the user was editing, whatever is on disk now. If
        // that was replaced before it was hashed, the empty hash matches no document.
        let edited_sha256 = disk.sha256.unwrap_or_default();
        let current_sha256 = if is_changed {
            overlay::sha256_file(&path)?
        } else {
            edited_sha256.clone()
        };
        let record =
            overlay::write_overlay(&self.app_data_dir, &path, &edited_sha256, data, base)?;
        Ok(PdfOverlaySnapshot::from_record(&record, &current_sha256))
    }

    /// Atomically embeds all **PDF Document** edits (pages, text edits, images,
    /// form fields, **Bookmarks**, and **Annotations**) into the source `.pdf`
    /// in one write/reload cycle and removes any existing **PDF Overlay**.
    /// Nothing is written if the document on disk is not the one that was opened.
    pub fn embed_pdf_document(
        &self,
        doc_id: &str,
        mut data: PdfOverlayData,
    ) -> Result<EmbedPdfResult, CoreError> {
        let path = self.open_pdf_path(doc_id)?;
        validate_overlay_data(&mut data)?;
        let _guard = PdfPollGuard::new(self, doc_id);
        if self.is_changed_on_disk(doc_id)? {
            return Ok(EmbedPdfResult::Conflict);
        }
        let expected_stamp = find_track(&*self.lock_open_pdfs()?, doc_id)?.disk.stamp;
        match worker::embed_pdf_document(doc_id, expected_stamp, &data)? {
            EmbedOutcome::ChangedOnDisk => {
                self.update_track(doc_id, |track| track.changed_on_disk = true);
                Ok(EmbedPdfResult::Conflict)
            }
            EmbedOutcome::Embedded { document, stamp } => {
                self.set_in_sync(
                    doc_id,
                    DiskState::of_stamp(stamp),
                    PdfSourceContent::of_document(&document),
                );
                // The edits are saved, so this must not be reported as a failed save: saving
                // them again would apply them twice. A leftover overlay no longer matches the
                // document, and the user is asked about it when they open it.
                let _ = overlay::delete_overlay(&self.app_data_dir, &path);
                Ok(EmbedPdfResult::Embedded { document })
            }
        }
    }

    /// Loads the **PDF Document** on disk and puts the user's edits on top of it, whether or not
    /// they were in a **PDF Overlay** before.
    pub fn keep_pdf_overlay(
        &self,
        doc_id: &str,
        mut data: PdfOverlayData,
    ) -> Result<PdfDocumentInfo, CoreError> {
        let path = self.open_pdf_path(doc_id)?;
        validate_overlay_data(&mut data)?;
        let _guard = PdfPollGuard::new(self, doc_id);
        let merge = self.merge_base_if_changed(doc_id)?;
        let disk = DiskState::read(&path)?;
        let mut reloaded = worker::reload_pdf_from_disk(doc_id, &path)?;
        let theirs = PdfSourceContent::of_document(&reloaded);
        if let Some(merge) = merge {
            data = merge_edits(data, &merge, &theirs);
            apply_page_plan_of_overlay(doc_id, &mut reloaded, &mut data);
            data.text_edits = locate_text_edits(&data.text_edits, |page_index| {
                worker::get_pdf_page_text_blocks(doc_id, page_index).unwrap_or_default()
            });
        } else {
            apply_page_plan_of_overlay(doc_id, &mut reloaded, &mut data);
        }
        apply_edits_of_overlay(doc_id, &mut reloaded, &data);
        let sha256 = disk.sha256.clone().unwrap_or_default();
        let record = overlay::write_overlay(
            &self.app_data_dir,
            &path,
            &sha256,
            data,
            Some(theirs.clone()),
        )?;
        reloaded.overlay = Some(PdfOverlaySnapshot::from_record(&record, &sha256));
        self.set_in_sync(doc_id, disk, theirs);
        Ok(reloaded)
    }

    /// What the edits were made on, if that is no longer what is on disk.
    fn merge_base_if_changed(&self, doc_id: &str) -> Result<Option<MergeBase>, CoreError> {
        if !self.is_changed_on_disk(doc_id)? {
            return Ok(None);
        }
        let base = find_track(&*self.lock_open_pdfs()?, doc_id)?.base.clone();
        Ok(Some(MergeBase { base }))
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
        let merge = self.merge_base_if_changed(doc_id)?;
        worker::save_pdf_copy(doc_id, &output_path, &data, merge)
    }

    /// Prepares the **PDF Document** with the user's edits for printing. Nothing is written.
    /// Returns `None` if the document on disk is not the one that the user sees.
    pub fn start_print_job(
        &self,
        doc_id: &str,
        mut data: PdfOverlayData,
    ) -> Result<Option<PrintJob>, CoreError> {
        let path = self.open_pdf_path(doc_id)?;
        validate_overlay_data(&mut data)?;
        if self.is_changed_on_disk(doc_id)? {
            return Ok(None);
        }
        PrintJob::start(
            &document_title(&path),
            PrintSource::OpenDocument {
                doc_id: doc_id.to_string(),
                data,
            },
        )
        .map(Some)
    }

    /// Loads the **PDF Document** on disk without the user's edits. The **PDF Overlay** is only
    /// deleted once that has worked, so the user can try again.
    pub fn clear_pdf_overlay(&self, doc_id: &str) -> Result<PdfDocumentInfo, CoreError> {
        let path = self.open_pdf_path(doc_id)?;
        let _guard = PdfPollGuard::new(self, doc_id);
        let disk = DiskState::of_stamp(read_file_stamp(&path));
        let reloaded = worker::reload_pdf_from_disk(doc_id, &path)?;
        overlay::delete_overlay(&self.app_data_dir, &path)?;
        self.set_in_sync(doc_id, disk, PdfSourceContent::of_document(&reloaded));
        Ok(reloaded)
    }

    /// Reports each open **PDF Document** once when another program changes it.
    pub fn poll_external_pdf_changes(&self) -> Vec<ExternalPdfChange> {
        let candidates: Vec<(String, PathBuf, DiskState)> = match self.open_pdfs.lock() {
            Ok(open_pdfs) => open_pdfs
                .iter()
                .filter(|(_, track)| !track.suppress_poll && !track.changed_on_disk)
                .map(|(id, track)| (id.clone(), track.path.clone(), track.disk.clone()))
                .collect(),
            Err(_) => return Vec::new(),
        };
        for (doc_id, path, disk) in candidates {
            // A document that is missing or locked right now is looked at again next time.
            let Ok(current) = disk.check(&path) else {
                continue;
            };
            self.update_track(&doc_id, |track| {
                // It may have been saved or reloaded while it was being read.
                if track.suppress_poll || track.disk != disk {
                    return;
                }
                match current {
                    Some(current) => track.disk = current,
                    None => track.changed_on_disk = true,
                }
            });
        }

        // Includes changes that were found by saving a copy or an overlay in the meantime.
        let Ok(mut open_pdfs) = self.open_pdfs.lock() else {
            return Vec::new();
        };
        open_pdfs
            .iter_mut()
            .filter(|(_, track)| {
                !track.suppress_poll && track.changed_on_disk && !track.change_reported
            })
            .map(|(doc_id, track)| {
                track.change_reported = true;
                ExternalPdfChange {
                    doc_id: doc_id.clone(),
                }
            })
            .collect()
    }

    /// The version that the edits in the open **PDF Document** are made on, for the **Recovery
    /// Cache**. `None` until the document has been hashed, which the poll does soon after opening.
    pub fn edited_version(&self, doc_id: &str) -> Option<PdfEditedVersion> {
        let open_pdfs = self.lock_open_pdfs().ok()?;
        let track = open_pdfs.get(doc_id)?;
        Some(PdfEditedVersion {
            sha256: track.disk.sha256.clone()?,
            base: track.base.clone(),
        })
    }

    /// Continues edits that were recovered after a crash. Returns whether another program has
    /// changed the **PDF Document** since they were made. The user then has to choose, just as
    /// if the document had stayed open.
    pub fn resume_pdf_edits(
        &self,
        doc_id: &str,
        edited: PdfEditedVersion,
    ) -> Result<bool, CoreError> {
        let path = self.open_pdf_path(doc_id)?;
        if overlay::sha256_file(&path)? == edited.sha256 {
            return Ok(false);
        }
        self.update_track(doc_id, |track| {
            track.disk.sha256 = Some(edited.sha256);
            track.base = edited.base;
            track.changed_on_disk = true;
            track.change_reported = true;
        });
        Ok(true)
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

/// Has to come before [`apply_edits_of_overlay`], because the edits are on the planned pages.
fn apply_page_plan_of_overlay(
    doc_id: &str,
    document: &mut PdfDocumentInfo,
    data: &mut PdfOverlayData,
) {
    // Overlays from older versions can hold the same id twice.
    let mut used_ids = HashSet::new();
    for annotation in &mut data.annotations {
        annotation.id = annotations::unused_id(std::mem::take(&mut annotation.id), &mut used_ids);
    }
    if let Some(specs) = data.page_specs.as_deref() {
        match validate_page_specs(specs)
            .and_then(|validated| worker::apply_pdf_page_plan(doc_id, &validated))
        {
            Ok(updated_pages) => {
                document.page_count = updated_pages.len();
                document.pages = updated_pages;
            }
            Err(_) => {
                // Pages are missing, here or in a merged document that has moved. The other
                // edits go back to the pages they were made on.
                undo_page_plan(data, &PdfSourceContent::of_document(document));
            }
        }
    }
}

fn apply_edits_of_overlay(doc_id: &str, document: &mut PdfDocumentInfo, data: &PdfOverlayData) {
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
