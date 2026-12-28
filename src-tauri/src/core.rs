use crate::desktop::{DesktopAdapter, PrintOutcome, WindowsDesktopAdapter};
use crate::fs_util::{self, read_file_stamp, FileStamp};
use crate::ipc_validation::{
    self, DOCUMENT_EXTENSIONS, MARKDOWN_EXTENSIONS, PDF_EXTENSIONS,
};
use crate::last_pages;
use crate::launch::InstanceWindowAdapter;
use crate::markdown_pdf;
use crate::pdf::{PdfStore, PrintJob};
use crate::recovery::{self, EarlierSnapshots};
use crate::templates;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use thiserror::Error;

pub use crate::overlay::{
    ExternalPdfChange, PdfEditedVersion, PdfOverlayData, PdfOverlaySnapshot,
};
pub use crate::recovery::{RecoverySnapshot, RecoveryTab};
pub use crate::templates::{
    MarkdownTemplateCatalog, MarkdownTemplateDraft, MarkdownTemplateInfo, MarkdownTemplateSource,
    SaveTemplateResult,
};
pub use crate::pdf::{
    EmbedPdfResult, OpenPdfResponse, PrintPdfResult, PdfAnnotation, PdfAnnotationKind, PdfBookmarkItem, PdfDocumentInfo,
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
#[serde(tag = "status", rename_all = "camelCase")]
pub enum SaveMarkdownResult {
    Saved {
        document: MarkdownDocument,
    },
    /// The **Document** on disk is not the version the author was editing. Nothing was written.
    Conflict {
        path: String,
        content: String,
    },
}

/// What the user has to know about an exported or printed Markdown **Document**.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MarkdownPdfReport {
    /// The characters that could not be shown and were replaced with a question mark.
    pub unsupported_characters: Vec<String>,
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
    /// The file that `last_known_content` was read from, once its stamp can be trusted.
    stamp: Option<FileStamp>,
    /// How many tabs show the **Document**, in all windows.
    ref_count: usize,
}

pub struct AppCore {
    app_data_dir: PathBuf,
    desktop_adapter: Arc<dyn DesktopAdapter>,
    watched_markdown: Mutex<HashMap<String, WatchedMarkdown>>,
    /// Held while the text of a Markdown **Document** and its watched baseline are out of
    /// step, so that polling never mistakes a save in progress for an external change.
    /// Other windows are told about a save under the same lock, so that they hear about saves
    /// in the order they were made. Never take it on the UI thread, which has to stay free to
    /// answer questions about windows in the meantime.
    markdown_io: Mutex<()>,
    /// Held while preferences, the recent list or the last pages are read, changed and written
    /// back.
    support_files_io: Mutex<()>,
    /// Held while the **Recovery Cache** changes.
    recovery_io: Mutex<EarlierSnapshots>,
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
        // Earlier versions kept the copies they printed.
        let _ = fs::remove_dir_all(app_data_dir.join("print"));
        let pdf_store = PdfStore::new(app_data_dir.clone());
        Ok(Self {
            app_data_dir,
            desktop_adapter,
            watched_markdown: Mutex::new(HashMap::new()),
            markdown_io: Mutex::new(()),
            support_files_io: Mutex::new(()),
            recovery_io: Mutex::new(EarlierSnapshots::default()),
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

    fn write_json<T: Serialize>(&self, path: &Path, value: &T) -> Result<(), CoreError> {
        let json = serde_json::to_string_pretty(value)?;
        fs_util::write_atomic(path, json.as_bytes())?;
        Ok(())
    }

    pub fn get_preferences(&self) -> Result<AppPreferences, CoreError> {
        let stored = fs_util::read_json(&self.preferences_path());
        Ok(stored.ok().flatten().unwrap_or_default())
    }

    /// Fails if the stored preferences cannot be read right now, because writing the defaults
    /// back would lose the other ones.
    fn update_preferences(
        &self,
        update: impl FnOnce(&mut AppPreferences),
    ) -> Result<AppPreferences, CoreError> {
        let _io = lock(&self.support_files_io);
        let path = self.preferences_path();
        let mut prefs: AppPreferences = fs_util::read_json(&path)?.unwrap_or_default();
        update(&mut prefs);
        self.write_json(&path, &prefs)?;
        Ok(prefs)
    }

    pub fn set_theme(&self, theme: Theme) -> Result<AppPreferences, CoreError> {
        self.update_preferences(|prefs| prefs.theme = theme)
    }

    pub fn set_reopen_last_session(&self, enabled: bool) -> Result<AppPreferences, CoreError> {
        self.update_preferences(|prefs| prefs.reopen_last_session = enabled)
    }

    pub fn set_auto_save(&self, enabled: bool) -> Result<AppPreferences, CoreError> {
        self.update_preferences(|prefs| prefs.auto_save = enabled)
    }

    pub fn get_session(&self) -> Result<SessionState, CoreError> {
        let stored = fs_util::read_json(&self.session_path());
        Ok(stored.ok().flatten().unwrap_or_default())
    }

    pub fn save_session(&self, session: SessionState) -> Result<SessionState, CoreError> {
        self.write_json(&self.session_path(), &session)?;
        Ok(session)
    }

    pub fn begin_recovery_session(&self) -> Result<Option<RecoverySnapshot>, CoreError> {
        let mut earlier = lock(&self.recovery_io);
        recovery::begin_session(&self.app_data_dir, &mut earlier)
    }

    pub fn save_recovery_snapshot(&self, snapshot: RecoverySnapshot) -> Result<(), CoreError> {
        let mut earlier = lock(&self.recovery_io);
        recovery::save_snapshot_for_window(&self.app_data_dir, &mut earlier, "main", snapshot)
    }

    pub fn save_recovery_snapshot_for_window(
        &self,
        window_label: &str,
        mut snapshot: RecoverySnapshot,
    ) -> Result<(), CoreError> {
        for tab in &mut snapshot.tabs {
            if let RecoveryTab::Pdf {
                doc_id: Some(doc_id),
                edited_version,
                ..
            } = tab
            {
                *edited_version = self.pdf_store.edited_version(doc_id);
            }
        }
        let mut earlier = lock(&self.recovery_io);
        recovery::save_snapshot_for_window(&self.app_data_dir, &mut earlier, window_label, snapshot)
    }

    pub fn clear_recovery_snapshot_for_window(
        &self,
        window_label: &str,
    ) -> Result<(), CoreError> {
        let mut earlier = lock(&self.recovery_io);
        recovery::clear_snapshot_for_window(&self.app_data_dir, &mut earlier, window_label)
    }

    pub fn clear_recovery_cache(&self) -> Result<(), CoreError> {
        let mut earlier = lock(&self.recovery_io);
        recovery::clear_snapshot(&self.app_data_dir, &mut earlier)
    }

    pub fn mark_clean_shutdown(&self) -> Result<(), CoreError> {
        let mut earlier = lock(&self.recovery_io);
        recovery::mark_clean_shutdown(&self.app_data_dir, &mut earlier)
    }

    pub fn list_recent_documents(&self) -> Result<Vec<RecentDocument>, CoreError> {
        let stored = fs_util::read_json(&self.recent_documents_path());
        Ok(stored.ok().flatten().unwrap_or_default())
    }

    /// Best effort: a problem with the recent list must not make opening or saving fail.
    fn record_recent_document(&self, path: &Path, kind: DocumentKind) {
        let _ = self.try_record_recent_document(path, kind);
    }

    fn try_record_recent_document(
        &self,
        path: &Path,
        kind: DocumentKind,
    ) -> Result<(), CoreError> {
        let _io = lock(&self.support_files_io);
        let recent_path = self.recent_documents_path();
        let mut recent: Vec<RecentDocument> =
            fs_util::read_json(&recent_path)?.unwrap_or_default();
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
        self.write_json(&recent_path, &recent)
    }

    /// The page of a **PDF Document** that the user was on last, from 1.
    pub fn get_last_page(&self, path: &Path) -> Option<usize> {
        last_pages::find(&self.app_data_dir, &path.to_string_lossy())
    }

    pub fn save_last_page(&self, path: &Path, page: usize) -> Result<(), CoreError> {
        ipc_validation::validate_path_syntax(path, PDF_EXTENSIONS)?;
        let _io = lock(&self.support_files_io);
        last_pages::store(&self.app_data_dir, path.to_string_lossy().to_string(), page)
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

    /// Stores a template of the user's own. `template_id` names the one that is edited, and is
    /// `None` for a new one.
    pub fn save_markdown_template(
        &self,
        template_id: Option<&str>,
        draft: &MarkdownTemplateDraft,
        allow_replace: bool,
    ) -> Result<SaveTemplateResult, CoreError> {
        let builtin_dir = templates::resolve_builtin_templates_dir();
        let custom_dir = templates::custom_templates_dir(&self.app_data_dir);
        let _io = self.lock_markdown_io();
        templates::save_custom_template(
            builtin_dir.as_deref(),
            &custom_dir,
            template_id,
            draft,
            allow_replace,
        )
    }

    /// Moves a template of the user's own to the Recycle Bin.
    pub fn delete_markdown_template(&self, template_id: &str) -> Result<(), CoreError> {
        let custom_dir = templates::custom_templates_dir(&self.app_data_dir);
        let path = templates::custom_template_path(&custom_dir, template_id)?;
        self.desktop_adapter.move_to_recycle_bin(&path)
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

        {
            let _io = self.lock_markdown_io();
            if let Some(suggested) =
                templates::write_rendered_template(&target_path, &rendered, allow_overwrite)?
            {
                return Ok(CreateFromTemplateResult::AlreadyExists {
                    path: target_path.to_string_lossy().to_string(),
                    suggested_path: suggested.to_string_lossy().to_string(),
                });
            }
            let key = normalize_path_key(&target_path.to_string_lossy());
            if let Ok(mut watched) = self.watched_markdown.lock() {
                if let Some(entry) = watched.get_mut(&key) {
                    entry.last_known_content = rendered;
                }
            }
        }

        let document = self.open_markdown_document(&target_path)?;
        Ok(CreateFromTemplateResult::Created { document })
    }

    /// Creates for the window `label` and tells the other windows, which may show the
    /// **Document** that was replaced.
    #[allow(clippy::too_many_arguments)]
    pub fn create_markdown_from_template_in_window(
        &self,
        windows: &dyn InstanceWindowAdapter,
        label: &str,
        template_id: &str,
        target_path: &Path,
        title: Option<&str>,
        date: Option<&str>,
        allow_overwrite: bool,
    ) -> Result<CreateFromTemplateResult, CoreError> {
        let result = self.create_markdown_from_template(
            template_id,
            target_path,
            title,
            date,
            allow_overwrite,
        )?;
        if let CreateFromTemplateResult::Created { document } = &result {
            notify_other_windows(windows, label, document);
        }
        Ok(result)
    }

    pub fn open_markdown_document(&self, path: &Path) -> Result<MarkdownDocument, CoreError> {
        let path = ipc_validation::validate_existing_file_path(path, MARKDOWN_EXTENSIONS)?;
        let content = {
            let _io = self.lock_markdown_io();
            let content = fs_util::read_to_string(&path)?;
            self.watch_markdown(&path, &content);
            content
        };
        self.record_recent_document(&path, DocumentKind::Markdown);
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
            self.record_recent_document(&canonical, DocumentKind::Pdf);
        }
        Ok(response)
    }

    /// Prints the **PDF Document** with the edits in `data`, saved or not.
    pub fn print_pdf_document(&self, doc_id: &str, data: PdfOverlayData) -> Result<PrintPdfResult, CoreError> {
        let Some(job) = self.pdf_store.start_print_job(doc_id, data)? else {
            return Ok(PrintPdfResult::Conflict);
        };
        Ok(match self.desktop_adapter.print_document(&job)? {
            PrintOutcome::Printed => PrintPdfResult::Printed {
                unsupported_characters: job.unsupported_characters().to_vec(),
            },
            PrintOutcome::Cancelled => PrintPdfResult::Cancelled,
        })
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

    pub fn open_default_apps_settings(&self) -> Result<(), CoreError> {
        self.desktop_adapter.open_default_apps_settings()
    }

    /// Whether JazzDocs is the default app for both PDF and Markdown Documents.
    pub fn is_default_app(&self) -> Result<bool, CoreError> {
        Ok(self.desktop_adapter.opens_with_jazzdocs(".pdf")?
            && self.desktop_adapter.opens_with_jazzdocs(".md")?)
    }

    pub fn export_markdown_to_pdf(
        &self,
        content: &str,
        source_path: Option<&Path>,
        output_path: &Path,
    ) -> Result<MarkdownPdfReport, CoreError> {
        let validated_source = validate_optional_markdown_source(source_path)?;
        let output_path =
            ipc_validation::validate_writable_file_path(output_path, PDF_EXTENSIONS)?;
        let pdf = markdown_pdf::render_markdown_to_pdf_bytes(content, validated_source.as_deref())?;
        fs_util::write_document_atomic(&output_path, &pdf.bytes)?;
        Ok(MarkdownPdfReport {
            unsupported_characters: pdf.unsupported_characters,
        })
    }

    pub fn print_markdown_document(
        &self,
        content: &str,
        source_path: Option<&Path>,
        title: &str,
    ) -> Result<MarkdownPdfReport, CoreError> {
        let validated_source = validate_optional_markdown_source(source_path)?;
        let pdf = markdown_pdf::render_markdown_to_pdf_bytes(content, validated_source.as_deref())?;
        let job = PrintJob::from_pdf_bytes(title, pdf.bytes)?;
        let outcome = self.desktop_adapter.print_document(&job)?;
        Ok(MarkdownPdfReport {
            unsupported_characters: match outcome {
                PrintOutcome::Printed => pdf.unsupported_characters,
                PrintOutcome::Cancelled => Vec::new(),
            },
        })
    }

    /// Replaces whatever is at `path` and tells no window. Windows save with
    /// [`Self::save_markdown_document_in_window`].
    pub fn save_markdown_document(
        &self,
        path: &Path,
        content: &str,
    ) -> Result<MarkdownDocument, CoreError> {
        let path = ipc_validation::validate_writable_file_path(path, MARKDOWN_EXTENSIONS)?;
        let document = {
            let _io = self.lock_markdown_io();
            self.write_markdown(&path, content, false)?
        };
        self.record_recent_document(&path, DocumentKind::Markdown);
        Ok(document)
    }

    /// Saves for the window `label` and tells the other windows about the new text.
    ///
    /// `expected_content` is the text on disk that the author's changes are based on. If the
    /// **Document** holds something else by now, nothing is written. Without it, `path` is one the
    /// author has just picked, and the window watches it from now on.
    pub fn save_markdown_document_in_window(
        &self,
        windows: &dyn InstanceWindowAdapter,
        label: &str,
        path: &Path,
        content: &str,
        expected_content: Option<&str>,
    ) -> Result<SaveMarkdownResult, CoreError> {
        let path = ipc_validation::validate_writable_file_path(path, MARKDOWN_EXTENSIONS)?;
        let document = {
            let _io = self.lock_markdown_io();
            if let Some(expected) = expected_content {
                match fs_util::read_to_string(&path) {
                    Ok(current) if current != expected && current != content => {
                        return Ok(SaveMarkdownResult::Conflict {
                            path: path.to_string_lossy().to_string(),
                            content: current,
                        });
                    }
                    Ok(_) => {}
                    // A deleted **Document** is written again: there is nothing newer to lose.
                    Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
                    Err(err) => return Err(err.into()),
                }
            }
            let document = self.write_markdown(&path, content, expected_content.is_none())?;
            notify_other_windows(windows, label, &document);
            document
        };
        self.record_recent_document(&path, DocumentKind::Markdown);
        Ok(SaveMarkdownResult::Saved { document })
    }

    fn lock_markdown_io(&self) -> MutexGuard<'_, ()> {
        lock(&self.markdown_io)
    }

    /// Writes a Markdown **Document**. The caller holds the `markdown_io` lock.
    fn write_markdown(
        &self,
        path: &Path,
        content: &str,
        starts_watching: bool,
    ) -> Result<MarkdownDocument, CoreError> {
        let prev_entry = self.track_saved_markdown(path, content, starts_watching);
        if let Err(err) = fs_util::write_document_atomic(path, content.as_bytes()) {
            self.restore_watched_markdown(path, prev_entry);
            return Err(err.into());
        }
        Ok(MarkdownDocument {
            path: Some(path.to_string_lossy().to_string()),
            title: document_title(path),
            content: content.to_string(),
        })
    }

    /// Starts watching for a window that opened `path`. If another window watches it already,
    /// the baseline stays, so that window still hears about a change this one has just read.
    fn watch_markdown(&self, path: &Path, content: &str) {
        let path_str = path.to_string_lossy().to_string();
        if let Ok(mut watched) = self.watched_markdown.lock() {
            watched
                .entry(normalize_path_key(&path_str))
                .and_modify(|entry| entry.ref_count += 1)
                .or_insert_with(|| WatchedMarkdown {
                    path: path.to_path_buf(),
                    path_str,
                    last_known_content: content.to_string(),
                    stamp: None,
                    ref_count: 1,
                });
        }
    }

    fn track_saved_markdown(
        &self,
        path: &Path,
        content: &str,
        starts_watching: bool,
    ) -> Option<WatchedMarkdown> {
        let path_str = path.to_string_lossy().to_string();
        let key = normalize_path_key(&path_str);
        if let Ok(mut watched) = self.watched_markdown.lock() {
            let previous = watched.get(&key).cloned();
            if let Some(entry) = watched.get_mut(&key) {
                entry.last_known_content = content.to_string();
                if starts_watching {
                    entry.ref_count += 1;
                }
            } else {
                watched.insert(
                    key,
                    WatchedMarkdown {
                        path: path.to_path_buf(),
                        path_str,
                        last_known_content: content.to_string(),
                        stamp: None,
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
        let keys: Vec<String> = match self.watched_markdown.lock() {
            Ok(watched) => watched.keys().cloned().collect(),
            Err(_) => return Vec::new(),
        };
        keys.iter()
            .filter_map(|key| self.poll_markdown(key))
            .collect()
    }

    fn poll_markdown(&self, key: &str) -> Option<ExternalMarkdownChange> {
        let _io = self.lock_markdown_io();
        let (path, known_stamp) = {
            let watched = self.watched_markdown.lock().ok()?;
            let entry = watched.get(key)?;
            (entry.path.clone(), entry.stamp)
        };
        // Taken before reading, so that a change in between is noticed next time.
        let stamp = read_file_stamp(&path).filter(FileStamp::is_settled);
        if stamp.is_some() && stamp == known_stamp {
            return None;
        }
        let content = fs::read_to_string(&path).ok()?;
        let mut watched = self.watched_markdown.lock().ok()?;
        let entry = watched.get_mut(key)?;
        entry.stamp = stamp;
        if entry.last_known_content == content {
            return None;
        }
        entry.last_known_content = content.clone();
        Some(ExternalMarkdownChange {
            path: entry.path_str.clone(),
            content,
        })
    }
}

/// Locks a mutex that guards files, which stay usable after a panic elsewhere.
fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

fn notify_other_windows(
    windows: &dyn InstanceWindowAdapter,
    label: &str,
    document: &MarkdownDocument,
) {
    let Some(path) = &document.path else {
        return;
    };
    let change = ExternalMarkdownChange {
        path: path.clone(),
        content: document.content.clone(),
    };
    for window in windows.list_windows() {
        if window.label != label {
            windows.emit_markdown_change(&window.label, &change);
        }
    }
}

fn validate_optional_markdown_source(
    source_path: Option<&Path>,
) -> Result<Option<PathBuf>, CoreError> {
    source_path
        .map(|src| ipc_validation::validate_writable_file_path(src, MARKDOWN_EXTENSIONS))
        .transpose()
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
