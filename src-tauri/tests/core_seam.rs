use jazzdocs_lib::core::{
    AppCore, CoreError, DocumentKind, PdfAnnotation, PdfAnnotationKind, PdfBookmarkItem,
    PdfNormalizedRect, PdfOverlayData, RecoverySnapshot, RecoveryTab, SessionState, Theme,
};
use std::fs;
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

    let first_path = docs_dir.path().join("draft.md");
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

    let second_path = docs_dir.path().join("meeting.md");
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

    let txt_path = docs_dir.path().join("notes.txt");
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

    let txt_path = docs_dir.path().join("draft.txt");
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

    let first_path = docs_dir.path().join("one.md");
    let second_path = docs_dir.path().join("two.md");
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

    let doc_path = docs_dir.path().join("watched.md");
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

    let md_path = docs_dir.path().join("notes.md");
    fs::write(&md_path, "# Original Notes").expect("seed markdown");
    let pdf_path = docs_dir.path().join("report.pdf");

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
                            font_size: None,
                        }],
                        page_specs: None,
                        text_edits: vec![],
                        images: vec![],
                        form_fields: vec![],
                    },
                    has_unsaved_changes: true,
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
