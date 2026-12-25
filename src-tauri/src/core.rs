use crate::desktop::{DesktopAdapter, WindowsDesktopAdapter};
use crate::markdown_pdf;
use crate::overlay;
use crate::pdf;
use crate::recovery;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use thiserror::Error;

pub use crate::overlay::{ExternalPdfChange, PdfOverlayData, PdfOverlaySnapshot};
pub use crate::recovery::{RecoverySnapshot, RecoveryTab};
pub use crate::pdf::{
    OpenPdfResponse, PdfAnnotation, PdfAnnotationKind, PdfBookmarkItem, PdfDocumentInfo,
    PdfFormFieldInfo, PdfFormFieldKind, PdfImagePlacement, PdfNormalizedPoint, PdfNormalizedRect,
    PdfPageDimension, PdfPageSource, PdfPageSpec, PdfSearchMatch, PdfTextBlock, PdfTextEdit,
    PdfTextSpan, RenderedPdfPage,
};

const MAX_RECENT_DOCUMENTS: usize = 10;

#[derive(Debug, Error)]
pub enum CoreError {
    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),
    #[error("Serialization error: {0}")]
    Serialization(#[from] serde_json::Error),
    #[error("Unsupported document format: {0}")]
    UnsupportedFormat(String),
    #[error("PDF error: {0}")]
    Pdf(String),
    #[error("Desktop action error: {0}")]
    Desktop(String),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum Theme {
    #[default]
    Light,
    Dark,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct AppPreferences {
    #[serde(default)]
    pub theme: Theme,
    #[serde(default)]
    pub reopen_last_session: bool,
    #[serde(default)]
    pub auto_save: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SessionState {
    #[serde(default)]
    pub open_paths: Vec<String>,
    #[serde(default)]
    pub active_path: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DocumentKind {
    Markdown,
    Pdf,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RecentDocument {
    pub path: String,
    pub title: String,
    pub kind: DocumentKind,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MarkdownDocument {
    pub path: Option<String>,
    pub title: String,
    pub content: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ExternalMarkdownChange {
    pub path: String,
    pub content: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ShareChannel {
    Outlook,
    Gmail,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ShareBlockedReason {
    Untitled,
    UnsavedChanges,
    UnembeddedPdfOverlay,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShareDocumentRequest {
    pub channel: ShareChannel,
    pub kind: DocumentKind,
    pub path: Option<String>,
    pub has_unsaved_changes: bool,
    pub has_unembedded_overlay: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum ShareDocumentResponse {
    Shared {
        channel: ShareChannel,
        path: String,
        #[serde(rename = "fileName")]
        file_name: String,
        hint: Option<String>,
    },
    Blocked {
        reason: ShareBlockedReason,
        message: String,
    },
}

#[derive(Debug, Clone)]
struct WatchedMarkdown {
    path: PathBuf,
    path_str: String,
    last_known_content: String,
    ref_count: usize,
}

#[derive(Debug, Clone)]
struct OpenPdfTrack {
    path: PathBuf,
    last_known_sha256: String,
    suppress_poll: bool,
}

struct PdfPollGuard<'a> {
    core: &'a AppCore,
    doc_id: String,
}

impl<'a> PdfPollGuard<'a> {
    fn new(core: &'a AppCore, doc_id: &str) -> Self {
        if let Ok(mut open_pdfs) = core.open_pdfs.lock() {
            if let Some(track) = open_pdfs.get_mut(doc_id) {
                track.suppress_poll = true;
            }
        }
        Self {
            core,
            doc_id: doc_id.to_string(),
        }
    }
}

impl Drop for PdfPollGuard<'_> {
    fn drop(&mut self) {
        self.core.refresh_open_pdf_sha256(&self.doc_id);
        if let Ok(mut open_pdfs) = self.core.open_pdfs.lock() {
            if let Some(track) = open_pdfs.get_mut(&self.doc_id) {
                track.suppress_poll = false;
            }
        }
    }
}

pub struct AppCore {
    app_data_dir: PathBuf,
    desktop_adapter: Arc<dyn DesktopAdapter>,
    watched_markdown: Mutex<HashMap<String, WatchedMarkdown>>,
    open_pdfs: Mutex<HashMap<String, OpenPdfTrack>>,
}

impl Drop for AppCore {
    fn drop(&mut self) {
        if let Ok(mut docs) = self.open_pdfs.lock() {
            for doc_id in docs.keys() {
                pdf::close_pdf(doc_id);
            }
            docs.clear();
        }
    }
}

impl AppCore {
    pub fn new(app_data_dir: PathBuf) -> Result<Self, CoreError> {
        Self::with_desktop_adapter(app_data_dir, Arc::new(WindowsDesktopAdapter))
    }

    pub fn with_desktop_adapter(
        app_data_dir: PathBuf,
        desktop_adapter: Arc<dyn DesktopAdapter>,
    ) -> Result<Self, CoreError> {
        fs::create_dir_all(&app_data_dir)?;
        Ok(Self {
            app_data_dir,
            desktop_adapter,
            watched_markdown: Mutex::new(HashMap::new()),
            open_pdfs: Mutex::new(HashMap::new()),
        })
    }

    fn preferences_path(&self) -> PathBuf {
        self.app_data_dir.join("preferences.json")
    }

    fn recent_documents_path(&self) -> PathBuf {
        self.app_data_dir.join("recent_documents.json")
    }

    fn session_path(&self) -> PathBuf {
        self.app_data_dir.join("session.json")
    }

    fn read_json_or_default<T: DeserializeOwned + Default>(
        &self,
        path: &Path,
    ) -> Result<T, CoreError> {
        if !path.exists() {
            return Ok(T::default());
        }
        let raw = fs::read_to_string(path)?;
        Ok(serde_json::from_str(&raw)?)
    }

    fn write_json<T: Serialize>(&self, path: &Path, value: &T) -> Result<(), CoreError> {
        let json = serde_json::to_string_pretty(value)?;
        fs::write(path, json)?;
        Ok(())
    }

    pub fn get_preferences(&self) -> Result<AppPreferences, CoreError> {
        self.read_json_or_default(&self.preferences_path())
    }

    pub fn set_theme(&self, theme: Theme) -> Result<AppPreferences, CoreError> {
        let mut prefs = self.get_preferences()?;
        prefs.theme = theme;
        self.write_json(&self.preferences_path(), &prefs)?;
        Ok(prefs)
    }

    pub fn set_reopen_last_session(&self, enabled: bool) -> Result<AppPreferences, CoreError> {
        let mut prefs = self.get_preferences()?;
        prefs.reopen_last_session = enabled;
        self.write_json(&self.preferences_path(), &prefs)?;
        Ok(prefs)
    }

    pub fn set_auto_save(&self, enabled: bool) -> Result<AppPreferences, CoreError> {
        let mut prefs = self.get_preferences()?;
        prefs.auto_save = enabled;
        self.write_json(&self.preferences_path(), &prefs)?;
        Ok(prefs)
    }

    pub fn get_session(&self) -> Result<SessionState, CoreError> {
        self.read_json_or_default(&self.session_path())
    }

    pub fn save_session(&self, session: SessionState) -> Result<SessionState, CoreError> {
        self.write_json(&self.session_path(), &session)?;
        Ok(session)
    }

    pub fn begin_recovery_session(&self) -> Result<Option<RecoverySnapshot>, CoreError> {
        recovery::begin_session(&self.app_data_dir)
    }

    pub fn save_recovery_snapshot(&self, snapshot: RecoverySnapshot) -> Result<(), CoreError> {
        recovery::save_snapshot(&self.app_data_dir, snapshot)
    }

    pub fn clear_recovery_cache(&self) -> Result<(), CoreError> {
        recovery::clear_snapshot(&self.app_data_dir)
    }

    pub fn mark_clean_shutdown(&self) -> Result<(), CoreError> {
        recovery::mark_clean_shutdown(&self.app_data_dir)
    }

    pub fn list_recent_documents(&self) -> Result<Vec<RecentDocument>, CoreError> {
        self.read_json_or_default(&self.recent_documents_path())
    }

    fn record_recent_document(&self, path: &Path, kind: DocumentKind) -> Result<(), CoreError> {
        let mut recent = self.list_recent_documents()?;
        let path_str = path.to_string_lossy().to_string();
        let title = document_title(path);
        recent.retain(|entry| !paths_equal(&entry.path, &path_str));
        recent.insert(
            0,
            RecentDocument {
                path: path_str,
                title,
                kind,
            },
        );
        recent.truncate(MAX_RECENT_DOCUMENTS);
        self.write_json(&self.recent_documents_path(), &recent)
    }

    pub fn create_markdown_document(&self) -> MarkdownDocument {
        MarkdownDocument {
            path: None,
            title: "Untitled.md".to_string(),
            content: String::new(),
        }
    }

    pub fn open_markdown_document(&self, path: &Path) -> Result<MarkdownDocument, CoreError> {
        ensure_markdown_extension(path)?;
        let content = fs::read_to_string(path)?;
        self.record_recent_document(path, DocumentKind::Markdown)?;
        self.track_watched_markdown(path, &content, true);
        Ok(MarkdownDocument {
            path: Some(path.to_string_lossy().to_string()),
            title: document_title(path),
            content,
        })
    }

    pub fn open_pdf_document(
        &self,
        path: &Path,
        password: Option<&str>,
    ) -> Result<OpenPdfResponse, CoreError> {
        ensure_pdf_extension(path)?;
        if !path.exists() {
            return Err(std::io::Error::new(
                std::io::ErrorKind::NotFound,
                format!("PDF Document not found: {}", path.display()),
            )
            .into());
        }
        let doc_id = pdf::next_doc_id();
        let title = document_title(path);
        let current_sha256 = overlay::sha256_file(path)?;
        let mut response = pdf::open_pdf(doc_id.clone(), path, title, password)?;
        if let OpenPdfResponse::Opened { ref mut document } = response {
            if let Ok(mut open_pdfs) = self.open_pdfs.lock() {
                open_pdfs.insert(
                    doc_id.clone(),
                    OpenPdfTrack {
                        path: path.to_path_buf(),
                        last_known_sha256: current_sha256.clone(),
                        suppress_poll: false,
                    },
                );
            }
            if let Some(record) = overlay::read_overlay(&self.app_data_dir, path)? {
                let mut snapshot = PdfOverlaySnapshot::from_record(&record, &current_sha256);
                if let Some(ref specs) = record.data.page_specs {
                    match pdf::apply_pdf_page_plan(&doc_id, specs) {
                        Ok(updated_pages) => {
                            document.page_count = updated_pages.len();
                            document.pages = updated_pages;
                        }
                        Err(_) => {
                            // External modification invalidated saved page indices; drop stale page_specs
                            // while preserving annotations, bookmarks, and other overlay data.
                            snapshot.data.page_specs = None;
                        }
                    }
                }
                if !record.data.text_edits.is_empty() {
                    let _ = pdf::apply_pdf_text_edits(&doc_id, &record.data.text_edits);
                }
                document.bookmarks = record.data.bookmarks.clone();
                document.annotations = record.data.annotations.clone();
                if !record.data.form_fields.is_empty() {
                    document.form_fields = record.data.form_fields.clone();
                }
                document.overlay = Some(snapshot);
            }
            self.record_recent_document(path, DocumentKind::Pdf)?;
        }
        Ok(response)
    }

    fn ensure_open_pdf(&self, doc_id: &str) -> Result<PathBuf, CoreError> {
        self.open_pdfs
            .lock()
            .map_err(|_| CoreError::Pdf("Open PDF map lock poisoned".to_string()))?
            .get(doc_id)
            .map(|track| track.path.clone())
            .ok_or_else(|| CoreError::Pdf(format!("PDF Document '{doc_id}' is not open")))
    }

    fn refresh_open_pdf_sha256(&self, doc_id: &str) {
        let path = match self.ensure_open_pdf(doc_id) {
            Ok(p) => p,
            Err(_) => return,
        };
        if let Ok(sha) = overlay::sha256_file(&path) {
            if let Ok(mut open_pdfs) = self.open_pdfs.lock() {
                if let Some(track) = open_pdfs.get_mut(doc_id) {
                    track.last_known_sha256 = sha;
                }
            }
        }
    }

    pub fn save_pdf_overlay(
        &self,
        doc_id: &str,
        data: PdfOverlayData,
    ) -> Result<PdfOverlaySnapshot, CoreError> {
        let path = self.ensure_open_pdf(doc_id)?;
        let current_sha256 = overlay::sha256_file(&path)?;
        let record = overlay::write_overlay(&self.app_data_dir, &path, &current_sha256, data)?;
        if let Ok(mut open_pdfs) = self.open_pdfs.lock() {
            if let Some(track) = open_pdfs.get_mut(doc_id) {
                track.last_known_sha256 = current_sha256.clone();
            }
        }
        Ok(PdfOverlaySnapshot::from_record(&record, &current_sha256))
    }

    pub fn embed_pdf_overlay(
        &self,
        doc_id: &str,
        data: PdfOverlayData,
    ) -> Result<PdfDocumentInfo, CoreError> {
        let path = self.ensure_open_pdf(doc_id)?;
        let _guard = PdfPollGuard::new(self, doc_id);
        let embedded = pdf::embed_pdf_overlay(doc_id, &data)?;
        let _ = overlay::delete_overlay(&self.app_data_dir, &path)?;
        Ok(embedded)
    }

    pub fn keep_pdf_overlay(
        &self,
        doc_id: &str,
        mut data: PdfOverlayData,
    ) -> Result<PdfDocumentInfo, CoreError> {
        let path = self.ensure_open_pdf(doc_id)?;
        let _guard = PdfPollGuard::new(self, doc_id);
        let mut reloaded = pdf::reload_pdf_from_disk(doc_id)?;
        if let Some(ref specs) = data.page_specs {
            match pdf::apply_pdf_page_plan(doc_id, specs) {
                Ok(updated_pages) => {
                    reloaded.page_count = updated_pages.len();
                    reloaded.pages = updated_pages;
                }
                Err(_) => {
                    data.page_specs = None;
                }
            }
        }
        if !data.text_edits.is_empty() {
            let _ = pdf::apply_pdf_text_edits(doc_id, &data.text_edits);
        }
        let current_sha256 = overlay::sha256_file(&path)?;
        let record = overlay::write_overlay(&self.app_data_dir, &path, &current_sha256, data)?;
        let snapshot = PdfOverlaySnapshot::from_record(&record, &current_sha256);
        reloaded.bookmarks = record.data.bookmarks.clone();
        reloaded.annotations = record.data.annotations.clone();
        if !record.data.form_fields.is_empty() {
            reloaded.form_fields = record.data.form_fields.clone();
        }
        reloaded.overlay = Some(snapshot);
        Ok(reloaded)
    }

    pub fn save_pdf_copy(
        &self,
        doc_id: &str,
        output_path: &Path,
        data: PdfOverlayData,
    ) -> Result<(), CoreError> {
        let source_path = self.ensure_open_pdf(doc_id)?;
        ensure_pdf_extension(output_path)?;
        if overlay::canonical_pdf_path(&source_path) == overlay::canonical_pdf_path(output_path) {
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
        pdf::save_pdf_copy(doc_id, output_path, &data)
    }

    pub fn clear_pdf_overlay(&self, doc_id: &str) -> Result<PdfDocumentInfo, CoreError> {
        let path = self.ensure_open_pdf(doc_id)?;
        let _guard = PdfPollGuard::new(self, doc_id);
        let _ = overlay::delete_overlay(&self.app_data_dir, &path)?;
        pdf::reload_pdf_from_disk(doc_id)
    }

    pub fn poll_external_pdf_changes(&self) -> Vec<ExternalPdfChange> {
        let snapshot: Vec<(String, PathBuf, String)> = match self.open_pdfs.lock() {
            Ok(open_pdfs) => open_pdfs
                .iter()
                .filter(|(_, track)| !track.suppress_poll)
                .map(|(id, track)| {
                    (
                        id.clone(),
                        track.path.clone(),
                        track.last_known_sha256.clone(),
                    )
                })
                .collect(),
            Err(_) => return Vec::new(),
        };

        let mut changes = Vec::new();
        for (doc_id, path, prev_sha256) in snapshot {
            let Ok(current_sha256) = overlay::sha256_file(&path) else {
                continue;
            };
            if current_sha256 == prev_sha256 {
                continue;
            }
            let overlay_record = match overlay::read_overlay(&self.app_data_dir, &path) {
                Ok(rec) => rec,
                Err(_) => None,
            };
            if let Ok(mut open_pdfs) = self.open_pdfs.lock() {
                if let Some(track) = open_pdfs.get_mut(&doc_id) {
                    if !track.suppress_poll
                        && track.last_known_sha256 == prev_sha256
                        && track.last_known_sha256 != current_sha256
                    {
                        track.last_known_sha256 = current_sha256.clone();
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
        self.ensure_open_pdf(doc_id)?;
        pdf::render_pdf_page(doc_id, page_index, pixel_width)
    }

    pub fn search_pdf_document(
        &self,
        doc_id: &str,
        query: &str,
        case_sensitive: bool,
    ) -> Result<Vec<PdfSearchMatch>, CoreError> {
        self.ensure_open_pdf(doc_id)?;
        pdf::search_pdf(doc_id, query, case_sensitive)
    }

    pub fn save_pdf_bookmarks(
        &self,
        doc_id: &str,
        bookmarks: &[PdfBookmarkItem],
    ) -> Result<Vec<PdfBookmarkItem>, CoreError> {
        self.ensure_open_pdf(doc_id)?;
        let _guard = PdfPollGuard::new(self, doc_id);
        pdf::save_pdf_bookmarks(doc_id, bookmarks)
    }

    pub fn get_pdf_page_text(
        &self,
        doc_id: &str,
        page_index: usize,
    ) -> Result<Vec<PdfTextSpan>, CoreError> {
        self.ensure_open_pdf(doc_id)?;
        pdf::get_pdf_page_text(doc_id, page_index)
    }

    pub fn save_pdf_annotations(
        &self,
        doc_id: &str,
        annotations: &[PdfAnnotation],
    ) -> Result<Vec<PdfAnnotation>, CoreError> {
        self.ensure_open_pdf(doc_id)?;
        let _guard = PdfPollGuard::new(self, doc_id);
        pdf::save_pdf_annotations(doc_id, annotations)
    }

    pub fn inspect_pdf_pages(&self, path: &Path) -> Result<Vec<PdfPageDimension>, CoreError> {
        ensure_pdf_extension(path)?;
        if !path.exists() {
            return Err(std::io::Error::new(
                std::io::ErrorKind::NotFound,
                format!("PDF Document not found: {}", path.display()),
            )
            .into());
        }
        pdf::inspect_pdf_pages(path)
    }

    pub fn apply_pdf_page_plan(
        &self,
        doc_id: &str,
        specs: &[PdfPageSpec],
    ) -> Result<Vec<PdfPageDimension>, CoreError> {
        self.ensure_open_pdf(doc_id)?;
        pdf::apply_pdf_page_plan(doc_id, specs)
    }

    pub fn save_pdf_pages(&self, doc_id: &str) -> Result<Vec<PdfPageDimension>, CoreError> {
        self.ensure_open_pdf(doc_id)?;
        let _guard = PdfPollGuard::new(self, doc_id);
        pdf::save_pdf_pages(doc_id)
    }

    pub fn extract_pdf_pages(
        &self,
        doc_id: &str,
        page_indices: &[usize],
        output_path: &Path,
    ) -> Result<(), CoreError> {
        self.ensure_open_pdf(doc_id)?;
        ensure_pdf_extension(output_path)?;
        pdf::extract_pdf_pages(doc_id, page_indices, output_path)
    }

    pub fn get_pdf_page_text_blocks(
        &self,
        doc_id: &str,
        page_index: usize,
    ) -> Result<Vec<PdfTextBlock>, CoreError> {
        self.ensure_open_pdf(doc_id)?;
        pdf::get_pdf_page_text_blocks(doc_id, page_index)
    }

    pub fn apply_pdf_text_edits(
        &self,
        doc_id: &str,
        text_edits: &[PdfTextEdit],
    ) -> Result<(), CoreError> {
        self.ensure_open_pdf(doc_id)?;
        pdf::apply_pdf_text_edits(doc_id, text_edits)
    }

    pub fn save_pdf_content_edits(
        &self,
        doc_id: &str,
        text_edits: &[PdfTextEdit],
        images: &[PdfImagePlacement],
        form_fields: &[PdfFormFieldInfo],
    ) -> Result<Vec<PdfFormFieldInfo>, CoreError> {
        self.ensure_open_pdf(doc_id)?;
        let _guard = PdfPollGuard::new(self, doc_id);
        pdf::save_pdf_content_edits(doc_id, text_edits, images, form_fields)
    }

    pub fn read_image_as_data_url(&self, path: &Path) -> Result<String, CoreError> {
        pdf::read_image_as_data_url(path)
    }

    pub fn close_pdf_document(&self, doc_id: &str) {
        let removed = self
            .open_pdfs
            .lock()
            .map(|mut docs| docs.remove(doc_id).is_some())
            .unwrap_or(false);
        if removed {
            pdf::close_pdf(doc_id);
        }
    }

    pub fn print_pdf_document(&self, doc_id: &str) -> Result<(), CoreError> {
        let path = self.ensure_open_pdf(doc_id)?;
        self.desktop_adapter.print_document(&path)
    }

    pub fn share_document(
        &self,
        request: ShareDocumentRequest,
    ) -> Result<ShareDocumentResponse, CoreError> {
        let Some(raw_path) = request
            .path
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        else {
            return Ok(ShareDocumentResponse::Blocked {
                reason: ShareBlockedReason::Untitled,
                message: "Save this Document before sharing.".to_string(),
            });
        };

        let path = PathBuf::from(raw_path);
        match request.kind {
            DocumentKind::Markdown => ensure_markdown_extension(&path)?,
            DocumentKind::Pdf => ensure_pdf_extension(&path)?,
        }

        if request.kind == DocumentKind::Pdf {
            let has_disk_overlay = overlay::read_overlay(&self.app_data_dir, &path)?.is_some();
            if request.has_unembedded_overlay || has_disk_overlay {
                return Ok(ShareDocumentResponse::Blocked {
                    reason: ShareBlockedReason::UnembeddedPdfOverlay,
                    message: "Embed your PDF Overlay into the PDF Document before sharing."
                        .to_string(),
                });
            }
        }

        if request.has_unsaved_changes {
            return Ok(ShareDocumentResponse::Blocked {
                reason: ShareBlockedReason::UnsavedChanges,
                message: "Save your changes before sharing.".to_string(),
            });
        }

        if !path.exists() {
            return Err(std::io::Error::new(
                std::io::ErrorKind::NotFound,
                format!("Document not found for sharing: {}", path.display()),
            )
            .into());
        }

        let file_name = document_title(&path);
        match request.channel {
            ShareChannel::Outlook => {
                self.desktop_adapter
                    .share_via_default_mail(&path, &file_name)?;
                Ok(ShareDocumentResponse::Shared {
                    channel: ShareChannel::Outlook,
                    path: raw_path.to_string(),
                    file_name,
                    hint: None,
                })
            }
            ShareChannel::Gmail => {
                self.desktop_adapter.copy_file_to_clipboard(&path)?;
                let gmail_url = format!(
                    "https://mail.google.com/mail/?view=cm&fs=1&su={}",
                    percent_encode_query_component(&file_name)
                );
                self.desktop_adapter.open_url_in_browser(&gmail_url)?;
                Ok(ShareDocumentResponse::Shared {
                    channel: ShareChannel::Gmail,
                    path: raw_path.to_string(),
                    file_name,
                    hint: Some("File copied — press Ctrl+V in Gmail to attach".to_string()),
                })
            }
        }
    }

    pub fn export_markdown_to_pdf(
        &self,
        content: &str,
        source_path: Option<&Path>,
        output_path: &Path,
    ) -> Result<(), CoreError> {
        ensure_pdf_extension(output_path)?;
        if let Some(parent) = output_path.parent() {
            if !parent.as_os_str().is_empty() {
                fs::create_dir_all(parent)?;
            }
        }
        let pdf_bytes = markdown_pdf::render_markdown_to_pdf_bytes(content, source_path)?;
        fs::write(output_path, pdf_bytes)?;
        Ok(())
    }

    pub fn print_markdown_document(
        &self,
        content: &str,
        source_path: Option<&Path>,
        title: &str,
    ) -> Result<(), CoreError> {
        let print_dir = self.app_data_dir.join("print");
        fs::create_dir_all(&print_dir)?;
        prune_old_print_pdfs(&print_dir, 5);
        let stem = sanitize_print_stem(title);
        let nonce = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let temp_pdf_path = print_dir.join(format!("{stem}-{nonce}.pdf"));
        self.export_markdown_to_pdf(content, source_path, &temp_pdf_path)?;
        self.desktop_adapter.print_document(&temp_pdf_path)
    }

    pub fn save_markdown_document(
        &self,
        path: &Path,
        content: &str,
    ) -> Result<MarkdownDocument, CoreError> {
        ensure_markdown_extension(path)?;
        if let Some(parent) = path.parent() {
            if !parent.as_os_str().is_empty() {
                fs::create_dir_all(parent)?;
            }
        }
        // Update watched baseline before writing so background polling never
        // observes JazzDocs's own save as an external modification.
        let prev_entry = self.track_watched_markdown(path, content, false);
        if let Err(err) = fs::write(path, content) {
            self.restore_watched_markdown(path, prev_entry);
            return Err(err.into());
        }
        self.record_recent_document(path, DocumentKind::Markdown)?;
        Ok(MarkdownDocument {
            path: Some(path.to_string_lossy().to_string()),
            title: document_title(path),
            content: content.to_string(),
        })
    }

    fn track_watched_markdown(
        &self,
        path: &Path,
        content: &str,
        increment_ref: bool,
    ) -> Option<WatchedMarkdown> {
        let path_str = path.to_string_lossy().to_string();
        let key = normalize_path_key(&path_str);
        if let Ok(mut watched) = self.watched_markdown.lock() {
            let previous = watched.get(&key).cloned();
            if let Some(entry) = watched.get_mut(&key) {
                entry.last_known_content = content.to_string();
                if increment_ref {
                    entry.ref_count += 1;
                }
            } else {
                watched.insert(
                    key,
                    WatchedMarkdown {
                        path: path.to_path_buf(),
                        path_str,
                        last_known_content: content.to_string(),
                        ref_count: 1,
                    },
                );
            }
            return previous;
        }
        None
    }

    fn restore_watched_markdown(&self, path: &Path, previous: Option<WatchedMarkdown>) {
        let key = normalize_path_key(&path.to_string_lossy());
        if let Ok(mut watched) = self.watched_markdown.lock() {
            match previous {
                Some(entry) => {
                    watched.insert(key, entry);
                }
                None => {
                    watched.remove(&key);
                }
            }
        }
    }

    pub fn unwatch_markdown_document(&self, path: &Path) {
        let key = normalize_path_key(&path.to_string_lossy());
        if let Ok(mut watched) = self.watched_markdown.lock() {
            if let Some(entry) = watched.get_mut(&key) {
                if entry.ref_count > 1 {
                    entry.ref_count -= 1;
                } else {
                    watched.remove(&key);
                }
            }
        }
    }

    pub fn poll_external_changes(&self) -> Vec<ExternalMarkdownChange> {
        let snapshot: Vec<(String, PathBuf, String)> = match self.watched_markdown.lock() {
            Ok(watched) => watched
                .iter()
                .map(|(k, v)| (k.clone(), v.path.clone(), v.last_known_content.clone()))
                .collect(),
            Err(_) => return Vec::new(),
        };

        let mut changes = Vec::new();
        for (key, path, prev_content) in snapshot {
            let Ok(disk_content) = fs::read_to_string(&path) else {
                continue;
            };
            if disk_content == prev_content {
                continue;
            }
            if let Ok(mut watched) = self.watched_markdown.lock() {
                if let Some(entry) = watched.get_mut(&key) {
                    if entry.last_known_content == prev_content
                        && entry.last_known_content != disk_content
                    {
                        entry.last_known_content = disk_content.clone();
                        changes.push(ExternalMarkdownChange {
                            path: entry.path_str.clone(),
                            content: disk_content,
                        });
                    }
                }
            }
        }
        changes
    }
}

fn ensure_extension(path: &Path, allowed: &[&str]) -> Result<(), CoreError> {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase());
    if ext
        .as_deref()
        .is_some_and(|actual| allowed.contains(&actual))
    {
        Ok(())
    } else {
        Err(CoreError::UnsupportedFormat(
            path.to_string_lossy().to_string(),
        ))
    }
}

fn ensure_markdown_extension(path: &Path) -> Result<(), CoreError> {
    ensure_extension(path, &["md", "markdown"])
}

fn ensure_pdf_extension(path: &Path) -> Result<(), CoreError> {
    ensure_extension(path, &["pdf"])
}

fn document_title(path: &Path) -> String {
    path.file_name()
        .and_then(|n| n.to_str())
        .map(|s| s.to_string())
        .unwrap_or_else(|| "Untitled.md".to_string())
}

fn percent_encode_query_component(input: &str) -> String {
    let mut encoded = String::with_capacity(input.len());
    for byte in input.as_bytes() {
        let is_unreserved = byte.is_ascii_alphanumeric()
            || matches!(byte, b'-' | b'_' | b'.' | b'~');
        if is_unreserved {
            encoded.push(*byte as char);
        } else {
            use std::fmt::Write;
            let _ = write!(&mut encoded, "%{byte:02X}");
        }
    }
    encoded
}

fn paths_equal(a: &str, b: &str) -> bool {
    if cfg!(windows) {
        a.eq_ignore_ascii_case(b)
    } else {
        a == b
    }
}

fn normalize_path_key(path: &str) -> String {
    if cfg!(windows) {
        path.to_ascii_lowercase()
    } else {
        path.to_string()
    }
}

fn sanitize_print_stem(title: &str) -> String {
    let raw_stem = Path::new(title)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("Document");
    let cleaned: String = raw_stem
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect();
    if cleaned.is_empty() {
        "Document".to_string()
    } else {
        cleaned
    }
}

fn prune_old_print_pdfs(print_dir: &Path, keep_recent: usize) {
    let Ok(entries) = fs::read_dir(print_dir) else {
        return;
    };
    let mut files: Vec<(std::time::SystemTime, PathBuf)> = entries
        .filter_map(|e| e.ok())
        .filter(|e| {
            e.path()
                .extension()
                .and_then(|ext| ext.to_str())
                .is_some_and(|ext| ext.eq_ignore_ascii_case("pdf"))
        })
        .map(|e| {
            let mtime = e
                .metadata()
                .and_then(|m| m.modified())
                .unwrap_or(std::time::UNIX_EPOCH);
            (mtime, e.path())
        })
        .collect();

    if files.len() <= keep_recent {
        return;
    }
    files.sort_by(|a, b| b.0.cmp(&a.0));
    for (_, stale_path) in files.into_iter().skip(keep_recent) {
        let _ = fs::remove_file(stale_path);
    }
}
