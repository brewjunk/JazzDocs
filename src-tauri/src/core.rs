use crate::desktop::{DesktopAdapter, WindowsDesktopAdapter};
use crate::fs_util;
use crate::ipc_validation::{
    self, DOCUMENT_EXTENSIONS, MARKDOWN_EXTENSIONS, PDF_EXTENSIONS,
};
use crate::markdown_pdf;
use crate::pdf::PdfStore;
use crate::recovery;
use crate::templates;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use thiserror::Error;

pub use crate::overlay::{ExternalPdfChange, PdfOverlayData, PdfOverlaySnapshot};
pub use crate::recovery::{RecoverySnapshot, RecoveryTab};
pub use crate::templates::{
    MarkdownTemplateCatalog, MarkdownTemplateInfo, MarkdownTemplateSource,
};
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
    #[error("Invalid input: {0}")]
    InvalidInput(String),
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
#[serde(tag = "status", rename_all = "camelCase")]
pub enum CreateFromTemplateResult {
    Created {
        document: MarkdownDocument,
    },
    AlreadyExists {
        path: String,
        #[serde(rename = "suggestedPath")]
        suggested_path: String,
    },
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

pub struct AppCore {
    app_data_dir: PathBuf,
    desktop_adapter: Arc<dyn DesktopAdapter>,
    watched_markdown: Mutex<HashMap<String, WatchedMarkdown>>,
    pdf_store: PdfStore,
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
        let pdf_store = PdfStore::new(app_data_dir.clone());
        Ok(Self {
            app_data_dir,
            desktop_adapter,
            watched_markdown: Mutex::new(HashMap::new()),
            pdf_store,
        })
    }

    pub fn pdf(&self) -> &PdfStore {
        &self.pdf_store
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
        fs_util::write_atomic(path, json.as_bytes())?;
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

    pub fn save_recovery_snapshot_for_window(
        &self,
        window_label: &str,
        snapshot: RecoverySnapshot,
    ) -> Result<(), CoreError> {
        recovery::save_snapshot_for_window(&self.app_data_dir, window_label, snapshot)
    }

    pub fn clear_recovery_snapshot_for_window(
        &self,
        window_label: &str,
    ) -> Result<(), CoreError> {
        recovery::clear_snapshot_for_window(&self.app_data_dir, window_label)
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

    pub fn list_markdown_templates(&self) -> Result<MarkdownTemplateCatalog, CoreError> {
        let builtin_dir = templates::resolve_builtin_templates_dir();
        let custom_dir = templates::custom_templates_dir(&self.app_data_dir);
        templates::list_markdown_templates(builtin_dir.as_deref(), &custom_dir)
    }

    pub fn open_custom_templates_dir(&self) -> Result<String, CoreError> {
        let custom_dir = templates::ensure_custom_templates_dir(&self.app_data_dir)?;
        self.desktop_adapter.open_folder_in_explorer(&custom_dir)?;
        Ok(custom_dir.to_string_lossy().to_string())
    }

    pub fn create_markdown_from_template(
        &self,
        template_id: &str,
        target_path: &Path,
        title: Option<&str>,
        date: Option<&str>,
        allow_overwrite: bool,
    ) -> Result<CreateFromTemplateResult, CoreError> {
        let target_path =
            ipc_validation::validate_writable_file_path(target_path, MARKDOWN_EXTENSIONS)?;
        let catalog = self.list_markdown_templates()?;
        let template = catalog
            .templates
            .into_iter()
            .find(|t| t.id == template_id)
            .ok_or_else(|| {
                std::io::Error::new(
                    std::io::ErrorKind::NotFound,
                    format!("Markdown template not found: {template_id}"),
                )
            })?;

        let resolved_title = title
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string())
            .unwrap_or_else(|| templates::derive_title_from_path(&target_path));
        let resolved_date = date
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string())
            .unwrap_or_else(templates::current_utc_date_iso);

        let rendered = templates::render_template_body(
            &template.body,
            &resolved_title,
            &resolved_date,
        );

        if let Some(suggested) =
            templates::write_rendered_template(&target_path, &rendered, allow_overwrite)?
        {
            return Ok(CreateFromTemplateResult::AlreadyExists {
                path: target_path.to_string_lossy().to_string(),
                suggested_path: suggested.to_string_lossy().to_string(),
            });
        }

        let document = self.open_markdown_document(&target_path)?;
        Ok(CreateFromTemplateResult::Created { document })
    }

    pub fn open_markdown_document(&self, path: &Path) -> Result<MarkdownDocument, CoreError> {
        let path = ipc_validation::validate_existing_file_path(path, MARKDOWN_EXTENSIONS)?;
        let content = fs::read_to_string(&path)?;
        self.record_recent_document(&path, DocumentKind::Markdown)?;
        self.track_watched_markdown(&path, &content, true);
        Ok(MarkdownDocument {
            path: Some(path.to_string_lossy().to_string()),
            title: document_title(&path),
            content,
        })
    }

    pub fn open_pdf_document(
        &self,
        path: &Path,
        password: Option<&str>,
    ) -> Result<OpenPdfResponse, CoreError> {
        let canonical = ipc_validation::validate_existing_file_path(path, PDF_EXTENSIONS)?;
        let response = self.pdf_store.open_pdf_document(&canonical, password)?;
        if matches!(response, OpenPdfResponse::Opened { .. }) {
            self.record_recent_document(&canonical, DocumentKind::Pdf)?;
        }
        Ok(response)
    }

    pub fn print_pdf_document(&self, doc_id: &str) -> Result<(), CoreError> {
        let path = self.pdf_store.open_pdf_path(doc_id)?;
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

        let raw_path_buf = PathBuf::from(raw_path);
        let allowed_extensions = match request.kind {
            DocumentKind::Markdown => MARKDOWN_EXTENSIONS,
            DocumentKind::Pdf => PDF_EXTENSIONS,
        };
        ipc_validation::validate_path_syntax(&raw_path_buf, allowed_extensions)?;

        if request.kind == DocumentKind::Pdf {
            let has_disk_overlay = self.pdf_store.has_overlay(&raw_path_buf)?;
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

        let path = ipc_validation::validate_existing_file_path(&raw_path_buf, allowed_extensions)?;
        let canonical_str = path.to_string_lossy().to_string();

        let file_name = document_title(&path);
        match request.channel {
            ShareChannel::Outlook => {
                let hint = self
                    .desktop_adapter
                    .share_via_default_mail(&path, &file_name)?;
                Ok(ShareDocumentResponse::Shared {
                    channel: ShareChannel::Outlook,
                    path: canonical_str,
                    file_name,
                    hint,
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
                    path: canonical_str,
                    file_name,
                    hint: Some("Document copied. Press Ctrl+V in Gmail to attach.".to_string()),
                })
            }
        }
    }

    pub fn reveal_in_explorer(&self, path: &Path) -> Result<(), CoreError> {
        let canonical = ipc_validation::validate_existing_file_path(path, DOCUMENT_EXTENSIONS)?;
        self.desktop_adapter.reveal_in_explorer(&canonical)
    }

    pub fn open_external_url(&self, url: &str) -> Result<(), CoreError> {
        let validated = ipc_validation::validate_external_url(url)?;
        self.desktop_adapter.open_url_in_browser(&validated)
    }

    pub fn export_markdown_to_pdf(
        &self,
        content: &str,
        source_path: Option<&Path>,
        output_path: &Path,
    ) -> Result<(), CoreError> {
        let validated_source = match source_path {
            Some(src) => Some(ipc_validation::validate_writable_file_path(
                src,
                MARKDOWN_EXTENSIONS,
            )?),
            None => None,
        };
        let output_path =
            ipc_validation::validate_writable_file_path(output_path, PDF_EXTENSIONS)?;
        if let Some(parent) = output_path.parent() {
            if !parent.as_os_str().is_empty() {
                fs::create_dir_all(parent)?;
            }
        }
        let pdf_bytes =
            markdown_pdf::render_markdown_to_pdf_bytes(content, validated_source.as_deref())?;
        fs::write(&output_path, pdf_bytes)?;
        Ok(())
    }

    pub fn print_markdown_document(
        &self,
        content: &str,
        source_path: Option<&Path>,
        title: &str,
    ) -> Result<(), CoreError> {
        let validated_source = match source_path {
            Some(src) => Some(ipc_validation::validate_writable_file_path(
                src,
                MARKDOWN_EXTENSIONS,
            )?),
            None => None,
        };
        let print_dir = self.app_data_dir.join("print");
        fs::create_dir_all(&print_dir)?;
        prune_old_print_pdfs(&print_dir, 5);
        let stem = sanitize_print_stem(title);
        let nonce = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let temp_pdf_path = print_dir.join(format!("{stem}-{nonce}.pdf"));
        self.export_markdown_to_pdf(content, validated_source.as_deref(), &temp_pdf_path)?;
        self.desktop_adapter.print_document(&temp_pdf_path)
    }

    pub fn save_markdown_document(
        &self,
        path: &Path,
        content: &str,
    ) -> Result<MarkdownDocument, CoreError> {
        let path = ipc_validation::validate_writable_file_path(path, MARKDOWN_EXTENSIONS)?;
        if let Some(parent) = path.parent() {
            if !parent.as_os_str().is_empty() {
                fs::create_dir_all(parent)?;
            }
        }
        // Update watched baseline before writing so background polling never
        // observes JazzDocs's own save as an external modification.
        let prev_entry = self.track_watched_markdown(&path, content, false);
        if let Err(err) = fs::write(&path, content) {
            self.restore_watched_markdown(&path, prev_entry);
            return Err(err.into());
        }
        self.record_recent_document(&path, DocumentKind::Markdown)?;
        Ok(MarkdownDocument {
            path: Some(path.to_string_lossy().to_string()),
            title: document_title(&path),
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
    fs_util::paths_equal(a, b)
}

fn normalize_path_key(path: &str) -> String {
    fs_util::normalize_path_key(path)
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
