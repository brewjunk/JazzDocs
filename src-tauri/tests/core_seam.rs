#[path = "common/paths.rs"]
mod paths;

use jazzdocs_lib::core::{
    AppCore, CoreError, DocumentKind, PdfAnnotation, PdfAnnotationKind, PdfBookmarkItem,
    PdfNormalizedRect, PdfOverlayData, RecoverySnapshot, RecoveryTab, SessionState,
    ShareBlockedReason, ShareChannel, ShareDocumentRequest, ShareDocumentResponse, Theme,
};
use jazzdocs_lib::desktop::DesktopAdapter;
use jazzdocs_lib::pdf::PrintJob;
use paths::canonical_path;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime};
use tempfile::TempDir;

#[test]
fn theme_defaults_to_light_and_persists_across_restarts() {
    let data_dir = TempDir::new().expect("temp dir");

    let core = AppCore::new(data_dir.path().to_path_buf()).expect("init core");
    assert_eq!(core.get_preferences().expect("get prefs").theme, Theme::Light);

    let updated = core.set_theme(Theme::Dark).expect("set dark theme");
    assert_eq!(updated.theme, Theme::Dark);

    // Simulate app restart with a fresh AppCore instance over the same data dir
    let restarted = AppCore::new(data_dir.path().to_path_buf()).expect("reinit core");
    assert_eq!(restarted.get_preferences().expect("get prefs after restart").theme, Theme::Dark);
}

#[test]
fn creates_saves_and_reopens_markdown_document_updating_recent_documents() {
    let data_dir = TempDir::new().expect("temp data dir");
    let docs_dir = TempDir::new().expect("temp docs dir");
    let core = AppCore::new(data_dir.path().to_path_buf()).expect("init core");

    let blank = core.create_markdown_document();
    assert_eq!(blank.path, None);
    assert_eq!(blank.title, "Untitled.md");
    assert_eq!(blank.content, "");

    let first_path = canonical_path(&docs_dir).join("draft.md");
    let saved = core
        .save_markdown_document(&first_path, "# First Draft\n\nHello world.")
        .expect("save first markdown");
    assert_eq!(saved.path.as_deref(), Some(first_path.to_string_lossy().as_ref()));
    assert_eq!(saved.title, "draft.md");
    assert_eq!(saved.content, "# First Draft\n\nHello world.");
    assert_eq!(
        fs::read_to_string(&first_path).expect("read from disk"),
        "# First Draft\n\nHello world."
    );

    let second_path = canonical_path(&docs_dir).join("meeting.md");
    fs::write(&second_path, "## Agenda").expect("seed second file");
    let opened = core
        .open_markdown_document(&second_path)
        .expect("open second markdown");
    assert_eq!(opened.title, "meeting.md");
    assert_eq!(opened.content, "## Agenda");

    // Reopening the first document moves it back to the top without duplicating
    core.open_markdown_document(&first_path)
        .expect("reopen first markdown");

    let restarted = AppCore::new(data_dir.path().to_path_buf()).expect("reinit core");
    let recent = restarted
        .list_recent_documents()
        .expect("list recent after restart");
    assert_eq!(recent.len(), 2);
    assert_eq!(recent[0].title, "draft.md");
    assert_eq!(recent[0].kind, DocumentKind::Markdown);
    assert_eq!(recent[1].title, "meeting.md");
}

#[test]
fn opening_unsupported_format_returns_error_and_does_not_record_recent() {
    let data_dir = TempDir::new().expect("temp data dir");
    let docs_dir = TempDir::new().expect("temp docs dir");
    let core = AppCore::new(data_dir.path().to_path_buf()).expect("init core");

    let txt_path = canonical_path(&docs_dir).join("notes.txt");
    fs::write(&txt_path, "plain text").expect("seed txt");

    let err = core
        .open_markdown_document(&txt_path)
        .expect_err("should reject .txt");
    assert!(matches!(err, CoreError::UnsupportedFormat(_)));
    assert!(core.list_recent_documents().expect("recent").is_empty());
}

#[test]
fn saving_markdown_document_with_unsupported_extension_returns_error() {
    let data_dir = TempDir::new().expect("temp data dir");
    let docs_dir = TempDir::new().expect("temp docs dir");
    let core = AppCore::new(data_dir.path().to_path_buf()).expect("init core");

    let txt_path = canonical_path(&docs_dir).join("draft.txt");
    let err = core
        .save_markdown_document(&txt_path, "# Draft")
        .expect_err("should reject non-markdown save path");
    assert!(matches!(err, CoreError::UnsupportedFormat(_)));
    assert!(!txt_path.exists());
    assert!(core.list_recent_documents().expect("recent").is_empty());
}

#[test]
fn reopen_last_session_defaults_to_false_and_persists_with_session_tabs() {
    let data_dir = TempDir::new().expect("temp data dir");
    let docs_dir = TempDir::new().expect("temp docs dir");

    let first_path = canonical_path(&docs_dir).join("one.md");
    let second_path = canonical_path(&docs_dir).join("two.md");
    fs::write(&first_path, "# One").expect("write one");
    fs::write(&second_path, "# Two").expect("write two");

    let core = AppCore::new(data_dir.path().to_path_buf()).expect("init core");
    assert!(!core.get_preferences().expect("prefs").reopen_last_session);

    let prefs = core
        .set_reopen_last_session(true)
        .expect("enable reopen_last_session");
    assert!(prefs.reopen_last_session);

    let first_str = first_path.to_string_lossy().to_string();
    let second_str = second_path.to_string_lossy().to_string();
    core.save_session(SessionState {
        open_paths: vec![first_str.clone(), second_str.clone()],
        active_path: Some(second_str.clone()),
    })
    .expect("save session");

    // Simulate app restart with a fresh AppCore instance
    let restarted = AppCore::new(data_dir.path().to_path_buf()).expect("reinit core");
    assert!(
        restarted
            .get_preferences()
            .expect("prefs after restart")
            .reopen_last_session
    );

    let session = restarted.get_session().expect("get session after restart");
    assert_eq!(session.open_paths, vec![first_str, second_str.clone()]);
    assert_eq!(session.active_path, Some(second_str));
}

#[test]
fn detects_external_markdown_changes_without_false_positives_on_self_save() {
    let data_dir = TempDir::new().expect("temp data dir");
    let docs_dir = TempDir::new().expect("temp docs dir");
    let core = AppCore::new(data_dir.path().to_path_buf()).expect("init core");

    let doc_path = canonical_path(&docs_dir).join("watched.md");
    fs::write(&doc_path, "# Initial").expect("seed watched file");

    core.open_markdown_document(&doc_path).expect("open doc");

    // No external edits yet
    assert!(core.poll_external_changes().is_empty());

    // Saving through AppCore must not trigger an external change event
    core.save_markdown_document(&doc_path, "# Saved Inside JazzDocs")
        .expect("save doc");
    assert!(core.poll_external_changes().is_empty());

    // External modification on disk is detected once
    fs::write(&doc_path, "# Modified Externally").expect("external write");
    let changes = core.poll_external_changes();
    assert_eq!(changes.len(), 1);
    assert_eq!(changes[0].path, doc_path.to_string_lossy().as_ref());
    assert_eq!(changes[0].content, "# Modified Externally");

    // Polling again without further edits reports nothing
    assert!(core.poll_external_changes().is_empty());

    // Unwatching stops further notifications once all references are released
    core.open_markdown_document(&doc_path)
        .expect("second window opens same doc");
    core.unwatch_markdown_document(&doc_path);
    fs::write(&doc_path, "# Still Watched By Second Window").expect("write while second open");
    let still_watched = core.poll_external_changes();
    assert_eq!(still_watched.len(), 1);
    assert_eq!(still_watched[0].content, "# Still Watched By Second Window");

    core.unwatch_markdown_document(&doc_path);
    fs::write(&doc_path, "# After Final Unwatch").expect("write after final unwatch");
    assert!(core.poll_external_changes().is_empty());
}

#[test]
fn auto_save_defaults_to_false_and_persists_across_restarts() {
    let data_dir = TempDir::new().expect("temp data dir");

    let core = AppCore::new(data_dir.path().to_path_buf()).expect("init core");
    assert!(!core.get_preferences().expect("get prefs").auto_save);

    let updated = core.set_auto_save(true).expect("enable auto-save");
    assert!(updated.auto_save);

    let restarted = AppCore::new(data_dir.path().to_path_buf()).expect("reinit core");
    assert!(
        restarted
            .get_preferences()
            .expect("get prefs after restart")
            .auto_save
    );

    let disabled = restarted.set_auto_save(false).expect("disable auto-save");
    assert!(!disabled.auto_save);
}

#[test]
fn recovery_cache_restores_markdown_untitled_and_pdf_edits_after_simulated_crash() {
    let data_dir = TempDir::new().expect("temp data dir");
    let docs_dir = TempDir::new().expect("temp docs dir");

    let md_path = canonical_path(&docs_dir).join("notes.md");
    fs::write(&md_path, "# Original Notes").expect("seed markdown");
    let pdf_path = canonical_path(&docs_dir).join("report.pdf");

    {
        let core = AppCore::new(data_dir.path().to_path_buf()).expect("init core");
        // Fresh launch has no prior crash marker, so no recovery snapshot is returned.
        assert!(
            core.begin_recovery_session()
                .expect("begin clean session")
                .is_none()
        );

        let snapshot = RecoverySnapshot {
            version: 1,
            active_tab_id: Some("tab-2".to_string()),
            tabs: vec![
                RecoveryTab::Markdown {
                    tab_id: "tab-1".to_string(),
                    path: Some(md_path.to_string_lossy().to_string()),
                    title: "notes.md".to_string(),
                    content: "# Unsaved Edited Notes".to_string(),
                    disk_content: "# Original Notes".to_string(),
                    has_unsaved_changes: true,
                },
                RecoveryTab::Markdown {
                    tab_id: "tab-2".to_string(),
                    path: None,
                    title: "Untitled.md".to_string(),
                    content: "# Brand-new draft".to_string(),
                    disk_content: String::new(),
                    has_unsaved_changes: true,
                },
                RecoveryTab::Pdf {
                    tab_id: "tab-3".to_string(),
                    path: pdf_path.to_string_lossy().to_string(),
                    title: "report.pdf".to_string(),
                    pending_overlay: PdfOverlayData {
                        overlay_mode: false,
                        bookmarks: vec![PdfBookmarkItem {
                            id: "bm-1".to_string(),
                            title: "Pending Chapter".to_string(),
                            page_index: Some(0),
                            y_pt: Some(720.0),
                            children: vec![],
                        }],
                        annotations: vec![PdfAnnotation {
                            id: "ann-1".to_string(),
                            kind: PdfAnnotationKind::Highlight,
                            page_index: 0,
                            rects: vec![PdfNormalizedRect {
                                left: 0.1,
                                top: 0.2,
                                width: 0.3,
                                height: 0.04,
                            }],
                            color: "#fde047".to_string(),
                            quoted_text: "Important quote".to_string(),
                            note: "Check before publishing".to_string(),
                            ink_strokes: vec![],
                            stroke_width: None,
                            opacity: None,
                            font_size: None,
                            text_rotation: 0,
                        }],
                        page_specs: None,
                        text_edits: vec![],
                        images: vec![],
                        form_fields: vec![],
                    },
                    has_unsaved_changes: true,
                    doc_id: None,
                    edited_version: None,
                },
            ],
        };

        core.save_recovery_snapshot(snapshot.clone())
            .expect("save recovery snapshot");

        // Verify atomic write left no stray temporary files in recovery directory.
        let recovery_dir = data_dir.path().join("recovery");
        let leftover_temps: Vec<_> = fs::read_dir(&recovery_dir)
            .expect("read recovery dir")
            .filter_map(|e| e.ok())
            .filter(|e| e.file_name().to_string_lossy().contains(".tmp."))
            .collect();
        assert!(leftover_temps.is_empty());

        // Drop `core` WITHOUT calling `mark_clean_shutdown()` to simulate a crash.
    }

    // Relaunch after crash: must automatically surface the exact snapshot.
    let restarted = AppCore::new(data_dir.path().to_path_buf()).expect("reinit core");
    let recovered = restarted
        .begin_recovery_session()
        .expect("begin session after crash")
        .expect("expected recovery snapshot after unclean exit");

    assert_eq!(recovered.active_tab_id.as_deref(), Some("tab-2"));
    assert_eq!(recovered.tabs.len(), 3);
    match &recovered.tabs[0] {
        RecoveryTab::Markdown {
            path,
            content,
            disk_content,
            has_unsaved_changes,
            ..
        } => {
            assert_eq!(path.as_deref(), Some(md_path.to_string_lossy().as_ref()));
            assert_eq!(content, "# Unsaved Edited Notes");
            assert_eq!(disk_content, "# Original Notes");
            assert!(*has_unsaved_changes);
        }
        other => panic!("expected Markdown recovery tab, got {other:?}"),
    }
    match &recovered.tabs[1] {
        RecoveryTab::Markdown {
            path,
            title,
            content,
            has_unsaved_changes,
            ..
        } => {
            assert_eq!(*path, None);
            assert_eq!(title, "Untitled.md");
            assert_eq!(content, "# Brand-new draft");
            assert!(*has_unsaved_changes);
        }
        other => panic!("expected untitled Markdown recovery tab, got {other:?}"),
    }
    match &recovered.tabs[2] {
        RecoveryTab::Pdf {
            path,
            pending_overlay,
            has_unsaved_changes,
            ..
        } => {
            assert_eq!(path, pdf_path.to_string_lossy().as_ref());
            assert_eq!(pending_overlay.bookmarks.len(), 1);
            assert_eq!(pending_overlay.bookmarks[0].title, "Pending Chapter");
            assert_eq!(pending_overlay.annotations.len(), 1);
            assert_eq!(pending_overlay.annotations[0].note, "Check before publishing");
            assert!(*has_unsaved_changes);
        }
        other => panic!("expected Pdf recovery tab, got {other:?}"),
    }
}

#[test]
fn clean_shutdown_clears_crash_marker_and_recovery_cache() {
    let data_dir = TempDir::new().expect("temp data dir");

    {
        let core = AppCore::new(data_dir.path().to_path_buf()).expect("init core");
        assert!(core.begin_recovery_session().expect("begin").is_none());

        core.save_recovery_snapshot(RecoverySnapshot {
            version: 1,
            active_tab_id: Some("tab-1".to_string()),
            tabs: vec![RecoveryTab::Markdown {
                tab_id: "tab-1".to_string(),
                path: None,
                title: "Untitled.md".to_string(),
                content: "# Temporary draft".to_string(),
                disk_content: String::new(),
                has_unsaved_changes: true,
            }],
        })
        .expect("save snapshot");

        // Clean shutdown removes both the crash marker and recovery snapshot.
        core.mark_clean_shutdown().expect("mark clean shutdown");
    }

    let restarted = AppCore::new(data_dir.path().to_path_buf()).expect("reinit core");
    assert!(
        restarted
            .begin_recovery_session()
            .expect("begin after clean shutdown")
            .is_none()
    );
}

#[test]
fn clearing_recovery_cache_prevents_restoring_discarded_snapshot_on_later_crash() {
    let data_dir = TempDir::new().expect("temp data dir");

    {
        let core = AppCore::new(data_dir.path().to_path_buf()).expect("init core");
        assert!(core.begin_recovery_session().expect("begin").is_none());

        core.save_recovery_snapshot(RecoverySnapshot {
            version: 1,
            active_tab_id: Some("tab-1".to_string()),
            tabs: vec![RecoveryTab::Markdown {
                tab_id: "tab-1".to_string(),
                path: None,
                title: "Untitled.md".to_string(),
                content: "# Discarded draft".to_string(),
                disk_content: String::new(),
                has_unsaved_changes: true,
            }],
        })
        .expect("save snapshot");

        core.clear_recovery_cache().expect("clear recovery cache");
        // Drop without clean shutdown: crash marker still exists, but snapshot was cleared.
    }

    let restarted = AppCore::new(data_dir.path().to_path_buf()).expect("reinit core");
    assert!(
        restarted
            .begin_recovery_session()
            .expect("begin after clear + crash")
            .is_none()
    );
}

#[derive(Default)]
struct RecordingDesktopAdapter {
    default_mail_shares: Mutex<Vec<(PathBuf, String)>>,
    clipboard_files: Mutex<Vec<PathBuf>>,
    opened_urls: Mutex<Vec<String>>,
    /// The extensions that Windows opens with JazzDocs.
    jazzdocs_extensions: Vec<&'static str>,
}

impl RecordingDesktopAdapter {
    fn new() -> Self {
        Self::default()
    }

    fn default_mail_shares(&self) -> Vec<(PathBuf, String)> {
        self.default_mail_shares.lock().expect("lock").clone()
    }

    fn clipboard_files(&self) -> Vec<PathBuf> {
        self.clipboard_files.lock().expect("lock").clone()
    }

    fn opened_urls(&self) -> Vec<String> {
        self.opened_urls.lock().expect("lock").clone()
    }
}

impl DesktopAdapter for RecordingDesktopAdapter {
    fn print_document(&self, _job: &PrintJob) -> Result<jazzdocs_lib::desktop::PrintOutcome, CoreError> {
        Ok(jazzdocs_lib::desktop::PrintOutcome::Printed)
    }

    fn share_via_default_mail(&self, path: &Path, subject: &str) -> Result<Option<String>, CoreError> {
        self.default_mail_shares
            .lock()
            .expect("lock")
            .push((path.to_path_buf(), subject.to_string()));
        Ok(None)
    }

    fn copy_file_to_clipboard(&self, path: &Path) -> Result<(), CoreError> {
        self.clipboard_files
            .lock()
            .expect("lock")
            .push(path.to_path_buf());
        Ok(())
    }

    fn open_url_in_browser(&self, url: &str) -> Result<(), CoreError> {
        self.opened_urls
            .lock()
            .expect("lock")
            .push(url.to_string());
        Ok(())
    }

    fn open_default_apps_settings(&self) -> Result<(), CoreError> {
        Ok(())
    }

    fn opens_with_jazzdocs(&self, extension: &str) -> Result<bool, CoreError> {
        Ok(self.jazzdocs_extensions.contains(&extension))
    }

    fn reveal_in_explorer(&self, _path: &Path) -> Result<(), CoreError> {
        Ok(())
    }
}

#[test]
fn is_the_default_app_only_for_both_pdf_and_markdown_documents() {
    let is_default_for = |extensions: &[&'static str]| {
        let data_dir = TempDir::new().expect("temp data dir");
        let adapter = RecordingDesktopAdapter {
            jazzdocs_extensions: extensions.to_vec(),
            ..Default::default()
        };
        AppCore::with_desktop_adapter(data_dir.path().to_path_buf(), Arc::new(adapter))
            .expect("init core")
            .is_default_app()
            .expect("ask Windows")
    };
    assert!(is_default_for(&[".pdf", ".md"]));
    assert!(!is_default_for(&[".pdf"]));
    assert!(!is_default_for(&[".md"]));
    assert!(!is_default_for(&[]));
}

#[test]
fn shares_saved_markdown_document_directly_via_outlook_and_gmail() {
    let data_dir = TempDir::new().expect("temp data dir");
    let docs_dir = TempDir::new().expect("temp docs dir");
    let adapter = Arc::new(RecordingDesktopAdapter::new());
    let core = AppCore::with_desktop_adapter(data_dir.path().to_path_buf(), adapter.clone())
        .expect("init core");

    let md_path = canonical_path(&docs_dir).join("Q3 Review & Notes.md");
    core.save_markdown_document(&md_path, "# Q3 Review\n\nAll good.")
        .expect("save markdown");

    let outlook_res = core
        .share_document(ShareDocumentRequest {
            channel: ShareChannel::Outlook,
            kind: DocumentKind::Markdown,
            path: Some(md_path.to_string_lossy().to_string()),
            has_unsaved_changes: false,
            has_unembedded_overlay: false,
        })
        .expect("share via outlook");

    assert_eq!(
        outlook_res,
        ShareDocumentResponse::Shared {
            channel: ShareChannel::Outlook,
            path: md_path.to_string_lossy().to_string(),
            file_name: "Q3 Review & Notes.md".to_string(),
            hint: None,
        }
    );
    assert_eq!(
        adapter.default_mail_shares(),
        vec![(md_path.clone(), "Q3 Review & Notes.md".to_string())]
    );

    let gmail_res = core
        .share_document(ShareDocumentRequest {
            channel: ShareChannel::Gmail,
            kind: DocumentKind::Markdown,
            path: Some(md_path.to_string_lossy().to_string()),
            has_unsaved_changes: false,
            has_unembedded_overlay: false,
        })
        .expect("share via gmail");

    assert_eq!(
        gmail_res,
        ShareDocumentResponse::Shared {
            channel: ShareChannel::Gmail,
            path: md_path.to_string_lossy().to_string(),
            file_name: "Q3 Review & Notes.md".to_string(),
            hint: Some("Document copied. Press Ctrl+V in Gmail to attach.".to_string()),
        }
    );
    assert_eq!(adapter.clipboard_files(), vec![md_path.clone()]);
    assert_eq!(
        adapter.opened_urls(),
        vec!["https://mail.google.com/mail/?view=cm&fs=1&su=Q3%20Review%20%26%20Notes.md".to_string()]
    );
}

#[test]
fn blocks_sharing_untitled_dirty_or_unembedded_overlay_documents_and_allows_after_embed() {
    let data_dir = TempDir::new().expect("temp data dir");
    let docs_dir = TempDir::new().expect("temp docs dir");
    let adapter = Arc::new(RecordingDesktopAdapter::new());
    let core = AppCore::with_desktop_adapter(data_dir.path().to_path_buf(), adapter.clone())
        .expect("init core");

    // 1. Untitled Document is blocked without spawning apps or creating temp files
    let untitled = core
        .share_document(ShareDocumentRequest {
            channel: ShareChannel::Outlook,
            kind: DocumentKind::Markdown,
            path: None,
            has_unsaved_changes: true,
            has_unembedded_overlay: false,
        })
        .expect("share untitled");
    assert!(matches!(
        untitled,
        ShareDocumentResponse::Blocked {
            reason: ShareBlockedReason::Untitled,
            ..
        }
    ));

    // 2. Dirty Markdown Document is blocked
    let md_path = canonical_path(&docs_dir).join("draft.md");
    core.save_markdown_document(&md_path, "# Saved")
        .expect("save md");
    let dirty_md = core
        .share_document(ShareDocumentRequest {
            channel: ShareChannel::Gmail,
            kind: DocumentKind::Markdown,
            path: Some(md_path.to_string_lossy().to_string()),
            has_unsaved_changes: true,
            has_unembedded_overlay: false,
        })
        .expect("share dirty md");
    assert!(matches!(
        dirty_md,
        ShareDocumentResponse::Blocked {
            reason: ShareBlockedReason::UnsavedChanges,
            ..
        }
    ));

    // 3. PDF Document with un-embedded PDF Overlay on disk is blocked
    let pdf_path = canonical_path(&docs_dir).join("contract.pdf");
    core.export_markdown_to_pdf("# Contract\n\nTerms.", None, &pdf_path)
        .expect("create pdf");
    let doc = match core.open_pdf_document(&pdf_path, None).expect("open pdf") {
        jazzdocs_lib::core::OpenPdfResponse::Opened { document } => document,
        other => panic!("expected Opened, got {other:?}"),
    };
    let overlay_data = PdfOverlayData {
        overlay_mode: true,
        bookmarks: vec![PdfBookmarkItem {
            id: "bm-1".to_string(),
            title: "Section 1".to_string(),
            page_index: Some(0),
            y_pt: None,
            children: vec![],
        }],
        annotations: vec![],
        page_specs: None,
        text_edits: vec![],
        images: vec![],
        form_fields: vec![],
    };
    core.pdf()
        .save_pdf_overlay(&doc.doc_id, overlay_data.clone())
        .expect("save pdf overlay");

    // Even when caller passes has_unembedded_overlay: false, AppCore checks the overlay store on disk
    let unembedded = core
        .share_document(ShareDocumentRequest {
            channel: ShareChannel::Outlook,
            kind: DocumentKind::Pdf,
            path: Some(pdf_path.to_string_lossy().to_string()),
            has_unsaved_changes: false,
            has_unembedded_overlay: false,
        })
        .expect("share unembedded pdf");
    assert!(matches!(
        unembedded,
        ShareDocumentResponse::Blocked {
            reason: ShareBlockedReason::UnembeddedPdfOverlay,
            ..
        }
    ));

    // Confirm no external apps were called and no temp files were created in docs_dir
    assert!(adapter.default_mail_shares().is_empty());
    assert!(adapter.clipboard_files().is_empty());
    assert!(adapter.opened_urls().is_empty());
    let dir_entries: Vec<_> = fs::read_dir(&canonical_path(&docs_dir))
        .expect("read docs dir")
        .map(|e| e.expect("entry").file_name())
        .collect();
    assert_eq!(dir_entries.len(), 2, "no hidden temp files should be created");

    // 4. After embedding the PDF Overlay, sharing the PDF succeeds via Outlook and Gmail
    core.pdf()
        .embed_pdf_document(&doc.doc_id, overlay_data)
        .expect("embed pdf overlay");

    let shared_outlook = core
        .share_document(ShareDocumentRequest {
            channel: ShareChannel::Outlook,
            kind: DocumentKind::Pdf,
            path: Some(pdf_path.to_string_lossy().to_string()),
            has_unsaved_changes: false,
            has_unembedded_overlay: false,
        })
        .expect("share embedded pdf via outlook");
    assert_eq!(
        shared_outlook,
        ShareDocumentResponse::Shared {
            channel: ShareChannel::Outlook,
            path: pdf_path.to_string_lossy().to_string(),
            file_name: "contract.pdf".to_string(),
            hint: None,
        }
    );

    let shared_gmail = core
        .share_document(ShareDocumentRequest {
            channel: ShareChannel::Gmail,
            kind: DocumentKind::Pdf,
            path: Some(pdf_path.to_string_lossy().to_string()),
            has_unsaved_changes: false,
            has_unembedded_overlay: false,
        })
        .expect("share embedded pdf via gmail");
    assert_eq!(
        shared_gmail,
        ShareDocumentResponse::Shared {
            channel: ShareChannel::Gmail,
            path: pdf_path.to_string_lossy().to_string(),
            file_name: "contract.pdf".to_string(),
            hint: Some("Document copied. Press Ctrl+V in Gmail to attach.".to_string()),
        }
    );
    assert_eq!(
        adapter.default_mail_shares(),
        vec![(pdf_path.clone(), "contract.pdf".to_string())]
    );
    assert_eq!(adapter.clipboard_files(), vec![pdf_path.clone()]);
    assert_eq!(
        adapter.opened_urls(),
        vec!["https://mail.google.com/mail/?view=cm&fs=1&su=contract.pdf".to_string()]
    );

    core.pdf().close_pdf_document(&doc.doc_id);
}

#[test]
fn recovery_cache_merges_secondary_windows_and_preserves_marker_until_last_window_closes() {
    let dir = tempfile::tempdir().expect("tempdir");
    let core = AppCore::new(dir.path().to_path_buf()).expect("create core");
    assert!(core.begin_recovery_session().expect("begin").is_none());

    // Main window saves a tab, secondary window saves an untitled draft
    core.save_recovery_snapshot_for_window(
        "main",
        RecoverySnapshot {
            version: 1,
            active_tab_id: Some("tab-main".to_string()),
            tabs: vec![RecoveryTab::Markdown {
                tab_id: "tab-main".to_string(),
                path: None,
                title: "Main.md".to_string(),
                content: "Main draft".to_string(),
                disk_content: String::new(),
                has_unsaved_changes: true,
            }],
        },
    )
    .expect("save main snapshot");

    core.save_recovery_snapshot_for_window(
        "window-2",
        RecoverySnapshot {
            version: 1,
            active_tab_id: Some("tab-sec".to_string()),
            tabs: vec![RecoveryTab::Markdown {
                tab_id: "tab-sec".to_string(),
                path: None,
                title: "Secondary.md".to_string(),
                content: "Secondary unsaved draft".to_string(),
                disk_content: String::new(),
                has_unsaved_changes: true,
            }],
        },
    )
    .expect("save secondary snapshot");

    // Closing the main window while window-2 is still open clears only main's snapshot
    core.clear_recovery_snapshot_for_window("main")
        .expect("clear main snapshot");

    // Simulate crash of remaining secondary window -> next launch recovers secondary draft
    let core2 = AppCore::new(dir.path().to_path_buf()).expect("recreate core");
    let recovered = core2
        .begin_recovery_session()
        .expect("begin after crash")
        .expect("should recover secondary window draft");
    assert_eq!(recovered.tabs.len(), 1);
    match &recovered.tabs[0] {
        RecoveryTab::Markdown { title, content, .. } => {
            assert_eq!(title, "Secondary.md");
            assert_eq!(content, "Secondary unsaved draft");
        }
        other => panic!("expected Markdown tab, got {other:?}"),
    }
}

/// Files left in `dir`, to show that an interrupted or failed write cleans up after itself.
fn file_names(dir: &Path) -> Vec<String> {
    let mut names: Vec<String> = fs::read_dir(dir)
        .expect("read dir")
        .map(|entry| entry.expect("entry").file_name().to_string_lossy().to_string())
        .collect();
    names.sort();
    names
}

#[test]
fn saving_and_exporting_never_write_into_the_previous_document() {
    let data_dir = TempDir::new().expect("temp data dir");
    let docs_dir = TempDir::new().expect("temp docs dir");
    let core = AppCore::new(data_dir.path().to_path_buf()).expect("init core");

    // A second name for the same file on disk still shows the previous version only if the
    // new one was written elsewhere first, so an interruption could not have damaged it.
    let doc_path = canonical_path(&docs_dir).join("notes.md");
    let previous_doc = canonical_path(&docs_dir).join("previous.md");
    fs::write(&doc_path, "# Previous").expect("seed markdown");
    fs::hard_link(&doc_path, &previous_doc).expect("link markdown");
    core.save_markdown_document(&doc_path, "# Next").expect("save");
    assert_eq!(fs::read_to_string(&doc_path).expect("read saved"), "# Next");
    assert_eq!(fs::read_to_string(&previous_doc).expect("read previous"), "# Previous");

    let pdf_path = canonical_path(&docs_dir).join("notes.pdf");
    let previous_pdf = canonical_path(&docs_dir).join("previous.pdf");
    fs::write(&pdf_path, "previous export").expect("seed pdf");
    fs::hard_link(&pdf_path, &previous_pdf).expect("link pdf");
    core.export_markdown_to_pdf("# Next", Some(&doc_path), &pdf_path)
        .expect("export");
    assert!(fs::read(&pdf_path).expect("read export").starts_with(b"%PDF"));
    assert_eq!(fs::read(&previous_pdf).expect("read previous"), b"previous export");

    assert_eq!(
        file_names(&canonical_path(&docs_dir)),
        ["notes.md", "notes.pdf", "previous.md", "previous.pdf"]
    );
}

#[cfg(windows)]
#[test]
fn a_failed_save_or_export_leaves_the_previous_document_intact() {
    use std::os::windows::fs::OpenOptionsExt;
    const FILE_SHARE_READ_WRITE: u32 = 0x3;

    let data_dir = TempDir::new().expect("temp data dir");
    let docs_dir = TempDir::new().expect("temp docs dir");
    let core = AppCore::new(data_dir.path().to_path_buf()).expect("init core");
    let doc_path = canonical_path(&docs_dir).join("notes.md");
    let pdf_path = canonical_path(&docs_dir).join("notes.pdf");
    fs::write(&doc_path, "# Previous").expect("seed markdown");
    fs::write(&pdf_path, "previous export").expect("seed pdf");
    core.open_markdown_document(&doc_path).expect("open");

    {
        // Another program holds both files open and does not allow them to be replaced.
        let hold = |path: &Path| {
            fs::OpenOptions::new()
                .read(true)
                .share_mode(FILE_SHARE_READ_WRITE)
                .open(path)
                .expect("hold file")
        };
        let _held = (hold(&doc_path), hold(&pdf_path));
        core.save_markdown_document(&doc_path, "# Next")
            .expect_err("save fails");
        core.export_markdown_to_pdf("# Next", None, &pdf_path)
            .expect_err("export fails");
    }

    assert_eq!(fs::read_to_string(&doc_path).expect("read"), "# Previous");
    assert_eq!(fs::read(&pdf_path).expect("read"), b"previous export");
    assert_eq!(file_names(&canonical_path(&docs_dir)), ["notes.md", "notes.pdf"]);
    assert!(core.poll_external_changes().is_empty());
}

#[test]
fn saves_a_markdown_document_whose_name_is_as_long_as_windows_allows() {
    let data_dir = TempDir::new().expect("temp data dir");
    let docs_dir = TempDir::new().expect("temp docs dir");
    let core = AppCore::new(data_dir.path().to_path_buf()).expect("init core");
    let long_name = format!("{}.md", "é".repeat(120));
    let doc_path = canonical_path(&docs_dir).join(long_name);
    core.save_markdown_document(&doc_path, "# Long name")
        .expect("save");
    assert_eq!(fs::read_to_string(&doc_path).expect("read"), "# Long name");
}

#[test]
fn polling_during_saves_never_reports_an_older_version_of_the_document() {
    let data_dir = TempDir::new().expect("temp data dir");
    let docs_dir = TempDir::new().expect("temp docs dir");
    let core = Arc::new(AppCore::new(data_dir.path().to_path_buf()).expect("init core"));
    let doc_path = canonical_path(&docs_dir).join("busy.md");
    fs::write(&doc_path, "# 0").expect("seed");
    core.open_markdown_document(&doc_path).expect("open");

    let saver = {
        let core = Arc::clone(&core);
        let doc_path = doc_path.clone();
        std::thread::spawn(move || {
            for n in 1..=300 {
                core.save_markdown_document(&doc_path, &format!("# {n}"))
                    .expect("save");
            }
        })
    };
    let mut reported = Vec::new();
    while !saver.is_finished() {
        reported.extend(core.poll_external_changes());
    }
    saver.join().expect("saver thread");
    assert_eq!(reported, vec![]);
}

fn set_modified(path: &Path, modified: SystemTime) {
    fs::File::options()
        .write(true)
        .open(path)
        .and_then(|file| file.set_modified(modified))
        .expect("set modified time");
}

#[test]
fn polling_reads_a_markdown_document_again_only_when_its_time_or_length_changes() {
    let data_dir = TempDir::new().expect("temp data dir");
    let docs_dir = TempDir::new().expect("temp docs dir");
    let core = AppCore::new(data_dir.path().to_path_buf()).expect("init core");
    let doc_path = canonical_path(&docs_dir).join("idle.md");
    let long_ago = SystemTime::now() - Duration::from_secs(60);
    fs::write(&doc_path, "# One").expect("seed");
    set_modified(&doc_path, long_ago);
    core.open_markdown_document(&doc_path).expect("open");
    assert!(core.poll_external_changes().is_empty());

    // Only reading the text could tell this from the version that is known.
    fs::write(&doc_path, "# Two").expect("change");
    set_modified(&doc_path, long_ago);
    assert!(core.poll_external_changes().is_empty());

    set_modified(&doc_path, long_ago + Duration::from_secs(1));
    assert_eq!(core.poll_external_changes()[0].content, "# Two");

    fs::write(&doc_path, "# Longer").expect("change");
    set_modified(&doc_path, long_ago + Duration::from_secs(1));
    assert_eq!(core.poll_external_changes()[0].content, "# Longer");
}

#[test]
fn polling_notices_a_second_change_within_the_same_tick_of_the_file_clock() {
    let data_dir = TempDir::new().expect("temp data dir");
    let docs_dir = TempDir::new().expect("temp docs dir");
    let core = AppCore::new(data_dir.path().to_path_buf()).expect("init core");
    let doc_path = canonical_path(&docs_dir).join("busy.md");
    let now = SystemTime::now();
    fs::write(&doc_path, "# One").expect("seed");
    set_modified(&doc_path, now);
    core.open_markdown_document(&doc_path).expect("open");
    assert!(core.poll_external_changes().is_empty());

    fs::write(&doc_path, "# Two").expect("change");
    set_modified(&doc_path, now);
    assert_eq!(core.poll_external_changes()[0].content, "# Two");
}

#[test]
fn a_read_only_document_is_not_replaced() {
    let data_dir = TempDir::new().expect("temp data dir");
    let docs_dir = TempDir::new().expect("temp docs dir");
    let core = AppCore::new(data_dir.path().to_path_buf()).expect("init core");
    let doc_path = canonical_path(&docs_dir).join("locked.md");
    fs::write(&doc_path, "# Previous").expect("seed");
    let mut permissions = fs::metadata(&doc_path).expect("metadata").permissions();
    permissions.set_readonly(true);
    fs::set_permissions(&doc_path, permissions).expect("make read-only");

    core.save_markdown_document(&doc_path, "# Next")
        .expect_err("save fails");
    assert_eq!(fs::read_to_string(&doc_path).expect("read"), "# Previous");
    assert_eq!(file_names(&canonical_path(&docs_dir)), ["locked.md"]);

    #[allow(clippy::permissions_set_readonly_false)]
    {
        let mut permissions = fs::metadata(&doc_path).expect("metadata").permissions();
        permissions.set_readonly(false);
        fs::set_permissions(&doc_path, permissions).expect("restore for cleanup");
    }
}
