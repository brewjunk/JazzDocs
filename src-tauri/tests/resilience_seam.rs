//! Damaged or locked support files must never get in the way of a **Document**.

use jazzdocs_lib::core::{
    AppCore, AppPreferences, ExternalMarkdownChange, RecoverySnapshot,
    RecoveryTab, SaveMarkdownResult, SessionState, Theme,
};
use jazzdocs_lib::launch::{InstanceWindowAdapter, WindowInfo};
use std::fs;
#[cfg(windows)]
use std::path::Path;
use std::sync::{mpsc, Mutex};
use std::time::Duration;
use tempfile::TempDir;

const DAMAGED: [&[u8]; 4] = [b"", b"{\"theme\":", &[0; 64], &[0xff, 0xfe, 0x00]];

fn new_core(data_dir: &TempDir) -> AppCore {
    AppCore::new(data_dir.path().to_path_buf()).expect("init core")
}

fn draft(tab_id: &str, content: &str) -> RecoveryTab {
    RecoveryTab::Markdown {
        tab_id: tab_id.to_string(),
        path: None,
        title: "Untitled.md".to_string(),
        content: content.to_string(),
        disk_content: String::new(),
        has_unsaved_changes: true,
    }
}

fn snapshot(tabs: Vec<RecoveryTab>) -> RecoverySnapshot {
    RecoverySnapshot {
        version: 1,
        active_tab_id: None,
        tabs,
    }
}

fn draft_texts(recovered: Option<RecoverySnapshot>) -> Vec<String> {
    recovered
        .map(|snapshot| snapshot.tabs)
        .unwrap_or_default()
        .into_iter()
        .map(|tab| match tab {
            RecoveryTab::Markdown { content, .. } => content,
            other => panic!("expected a Markdown Document, got {other:?}"),
        })
        .collect()
}

/// Opens the file so that no other handle can use it, as some backup programs do.
#[cfg(windows)]
fn lock_exclusively(path: &Path) -> fs::File {
    use std::os::windows::fs::OpenOptionsExt;
    fs::OpenOptions::new()
        .read(true)
        .write(true)
        .share_mode(0)
        .open(path)
        .expect("lock file")
}

#[test]
fn damaged_preferences_session_and_recent_list_fall_back_to_defaults_and_can_be_saved_again() {
    for damaged in DAMAGED {
        let data_dir = TempDir::new().expect("temp dir");
        for name in ["preferences.json", "session.json", "recent_documents.json"] {
            fs::write(data_dir.path().join(name), damaged).expect("damage file");
        }
        let core = new_core(&data_dir);

        assert_eq!(core.get_preferences().expect("preferences"), AppPreferences::default());
        assert_eq!(core.get_session().expect("session"), SessionState::default());
        assert!(core.list_recent_documents().expect("recent").is_empty());

        core.set_auto_save(true).expect("turn on Auto-Save");
        let doc_path = data_dir.path().join("note.md");
        core.save_markdown_document(&doc_path, "text").expect("save");
        assert!(new_core(&data_dir).get_preferences().expect("preferences").auto_save);
        assert_eq!(core.list_recent_documents().expect("recent").len(), 1);
    }
}

#[cfg(windows)]
#[test]
fn locked_preferences_do_not_stop_startup_and_are_not_overwritten_with_defaults() {
    let data_dir = TempDir::new().expect("temp dir");
    let core = new_core(&data_dir);
    core.set_theme(Theme::Dark).expect("set theme");

    let lock = lock_exclusively(&data_dir.path().join("preferences.json"));
    assert_eq!(core.get_preferences().expect("preferences"), AppPreferences::default());
    core.set_auto_save(true).expect_err("the stored preferences are unknown");
    drop(lock);

    assert_eq!(core.get_preferences().expect("preferences").theme, Theme::Dark);
}

#[cfg(windows)]
#[test]
fn a_locked_recent_list_does_not_fail_opening_or_saving_and_keeps_its_entries() {
    let data_dir = TempDir::new().expect("temp dir");
    let core = new_core(&data_dir);
    let first = data_dir.path().join("first.md");
    let second = data_dir.path().join("second.md");
    core.save_markdown_document(&first, "first").expect("save");

    let lock = lock_exclusively(&data_dir.path().join("recent_documents.json"));
    core.save_markdown_document(&second, "second").expect("save");
    let opened = core.open_markdown_document(&second).expect("open");
    assert_eq!(opened.content, "second");
    let pdf_path = data_dir.path().join("exported.pdf");
    core.export_markdown_to_pdf("# Title", None, &pdf_path).expect("export");
    let opened = core.open_pdf_document(&pdf_path, None).expect("open PDF Document");
    assert!(matches!(opened, jazzdocs_lib::core::OpenPdfResponse::Opened { .. }));
    assert!(core.list_recent_documents().expect("recent").is_empty());
    drop(lock);

    let titles: Vec<_> = core
        .list_recent_documents()
        .expect("recent")
        .into_iter()
        .map(|entry| entry.title)
        .collect();
    assert_eq!(titles, ["first.md"]);
}

#[test]
fn clearing_the_recent_list_lasts_and_keeps_the_documents() {
    let data_dir = TempDir::new().expect("temp dir");
    let core = new_core(&data_dir);
    core.clear_recent_documents().expect("clear a list that was never stored");
    let doc_path = data_dir.path().join("note.md");
    core.save_markdown_document(&doc_path, "text").expect("save");

    core.clear_recent_documents().expect("clear");
    assert!(new_core(&data_dir).list_recent_documents().expect("recent").is_empty());
    assert_eq!(fs::read_to_string(&doc_path).expect("read"), "text");

    core.open_markdown_document(&doc_path).expect("open");
    assert_eq!(core.list_recent_documents().expect("recent").len(), 1);
}

#[test]
fn preferences_changed_at_the_same_time_are_all_kept() {
    let data_dir = TempDir::new().expect("temp dir");
    let core = new_core(&data_dir);
    for _ in 0..20 {
        core.set_theme(Theme::Light).expect("reset theme");
        core.set_auto_save(false).expect("reset Auto-Save");
        std::thread::scope(|scope| {
            scope.spawn(|| core.set_theme(Theme::Dark).expect("set theme"));
            scope.spawn(|| core.set_auto_save(true).expect("set Auto-Save"));
        });
        let prefs = core.get_preferences().expect("preferences");
        assert_eq!((prefs.theme, prefs.auto_save), (Theme::Dark, true));
    }
}

#[test]
fn a_damaged_recovery_cache_file_does_not_hide_the_drafts_of_other_windows() {
    for damaged in DAMAGED {
        let data_dir = TempDir::new().expect("temp dir");
        let core = new_core(&data_dir);
        core.begin_recovery_session().expect("begin");
        core.save_recovery_snapshot_for_window("window-2", snapshot(vec![draft("a", "draft")]))
            .expect("save");
        fs::write(data_dir.path().join("recovery/snapshot.json"), damaged).expect("damage");

        let core = new_core(&data_dir);
        assert_eq!(draft_texts(core.begin_recovery_session().expect("begin")), ["draft"]);
        core.save_recovery_snapshot(snapshot(vec![draft("a", "newer")]))
            .expect("crash protection still works");
        assert_eq!(
            draft_texts(new_core(&data_dir).begin_recovery_session().expect("begin")),
            ["newer"]
        );
    }
}

#[cfg(windows)]
#[test]
fn drafts_are_recovered_even_if_the_crash_marker_cannot_be_written() {
    let data_dir = TempDir::new().expect("temp dir");
    let core = new_core(&data_dir);
    core.begin_recovery_session().expect("begin");
    core.save_recovery_snapshot(snapshot(vec![draft("a", "draft")])).expect("save");

    let _lock = lock_exclusively(&data_dir.path().join("recovery/running.marker"));
    assert_eq!(
        draft_texts(new_core(&data_dir).begin_recovery_session().expect("begin")),
        ["draft"]
    );
}

#[cfg(windows)]
#[test]
fn a_locked_recovery_cache_file_is_not_deleted_as_damaged() {
    let data_dir = TempDir::new().expect("temp dir");
    let core = new_core(&data_dir);
    core.begin_recovery_session().expect("begin");
    core.save_recovery_snapshot_for_window("window-2", snapshot(vec![draft("a", "draft")]))
        .expect("save");

    let file = data_dir.path().join("recovery/snapshot.window-2.json");
    {
        let _lock = lock_against_reading(&file);
        assert!(new_core(&data_dir).begin_recovery_session().expect("begin").is_none());
    }
    assert_eq!(
        draft_texts(new_core(&data_dir).begin_recovery_session().expect("begin")),
        ["draft"]
    );
}

#[test]
fn drafts_of_a_second_window_are_not_offered_again_after_a_later_crash() {
    let data_dir = TempDir::new().expect("temp dir");
    let core = new_core(&data_dir);
    core.begin_recovery_session().expect("begin");
    core.save_recovery_snapshot(snapshot(vec![draft("a", "main")])).expect("save");
    core.save_recovery_snapshot_for_window("window-2", snapshot(vec![draft("a", "old")]))
        .expect("save");

    // Crash before the recovered drafts were saved again: both are still there.
    let core = new_core(&data_dir);
    assert_eq!(draft_texts(core.begin_recovery_session().expect("begin")), ["main", "old"]);
    let core = new_core(&data_dir);
    assert_eq!(draft_texts(core.begin_recovery_session().expect("begin")), ["main", "old"]);

    // The author goes on with the second draft in the main window, then JazzDocs crashes.
    core.save_recovery_snapshot(snapshot(vec![draft("b", "new")])).expect("save");
    assert_eq!(
        draft_texts(new_core(&data_dir).begin_recovery_session().expect("begin")),
        ["new"]
    );
}

/// Lets others rename or delete the file, but not read it.
#[cfg(windows)]
fn lock_against_reading(path: &Path) -> fs::File {
    use std::os::windows::fs::OpenOptionsExt;
    const FILE_SHARE_DELETE: u32 = 4;
    fs::OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_DELETE)
        .open(path)
        .expect("lock file")
}

#[cfg(windows)]
#[test]
fn drafts_that_were_locked_at_startup_are_offered_on_the_next_start_whatever_happens_in_between() {
    type Lock = fn(&Path) -> fs::File;
    for lock in [lock_exclusively as Lock, lock_against_reading as Lock] {
        for (main_file, others) in [(true, vec![]), (true, vec!["other"]), (false, vec![])] {
            for is_clean_exit in [false, true] {
                let data_dir = TempDir::new().expect("temp dir");
                let core = new_core(&data_dir);
                core.begin_recovery_session().expect("begin");
                let label = if main_file { "main" } else { "window-2" };
                core.save_recovery_snapshot_for_window(label, snapshot(vec![draft("a", "locked")]))
                    .expect("save");
                for text in &others {
                    core.save_recovery_snapshot_for_window(
                        "window-3",
                        snapshot(vec![draft("a", text)]),
                    )
                    .expect("save");
                }

                let core = new_core(&data_dir);
                let name = if main_file { "snapshot.json" } else { "snapshot.window-2.json" };
                let locked = lock(&data_dir.path().join("recovery").join(name));
                assert_eq!(draft_texts(core.begin_recovery_session().expect("begin")), others);
                drop(locked);

                // The windows of this run save their own snapshots, and may have none.
                core.save_recovery_snapshot(snapshot(vec![])).expect("save");
                core.save_recovery_snapshot_for_window("window-2", snapshot(vec![draft("b", "")]))
                    .expect("save");
                core.clear_recovery_snapshot_for_window("window-2").expect("close window");
                core.clear_recovery_cache().expect("discard all");
                if is_clean_exit {
                    core.mark_clean_shutdown().expect("exit");
                }

                let core = new_core(&data_dir);
                assert_eq!(draft_texts(core.begin_recovery_session().expect("begin")), ["locked"]);
                core.mark_clean_shutdown().expect("exit");
                let core = new_core(&data_dir);
                assert!(core.begin_recovery_session().expect("begin").is_none());
            }
        }
    }
}

#[cfg(windows)]
#[test]
fn a_second_window_draft_that_could_not_be_deleted_at_startup_is_deleted_later() {
    use std::os::windows::fs::OpenOptionsExt;
    const FILE_SHARE_READ: u32 = 1;
    for is_label_reused in [false, true] {
        let data_dir = TempDir::new().expect("temp dir");
        let core = new_core(&data_dir);
        core.begin_recovery_session().expect("begin");
        core.save_recovery_snapshot_for_window("window-2", snapshot(vec![draft("a", "old")]))
            .expect("save");

        let core = new_core(&data_dir);
        let undeletable = fs::OpenOptions::new()
            .read(true)
            .share_mode(FILE_SHARE_READ)
            .open(data_dir.path().join("recovery/snapshot.window-2.json"))
            .expect("open");
        assert_eq!(draft_texts(core.begin_recovery_session().expect("begin")), ["old"]);
        drop(undeletable);

        let mut expected = vec!["new"];
        if is_label_reused {
            core.save_recovery_snapshot_for_window("window-2", snapshot(vec![draft("c", "live")]))
                .expect("save");
            expected.push("live");
        }
        core.save_recovery_snapshot(snapshot(vec![draft("a", "new")])).expect("save");
        assert_eq!(
            draft_texts(new_core(&data_dir).begin_recovery_session().expect("begin")),
            expected
        );
    }
}

/// Tells the test that the first change is being reported, and takes its time to do so.
struct SlowWindows<'a> {
    label: &'a str,
    delay: Duration,
    reporting: Mutex<mpsc::Sender<()>>,
    reported: &'a Mutex<Vec<String>>,
}

impl InstanceWindowAdapter for SlowWindows<'_> {
    fn list_windows(&self) -> Vec<WindowInfo> {
        vec![WindowInfo {
            label: self.label.to_string(),
            is_focused: false,
        }]
    }
    fn focus_window(&self, _label: &str) {}
    fn emit_open_documents(&self, _label: &str, _paths: &[String]) {}
    fn emit_markdown_change(&self, _label: &str, change: &ExternalMarkdownChange) {
        let _ = self.reporting.lock().expect("lock").send(());
        std::thread::sleep(self.delay);
        self.reported.lock().expect("lock").push(change.content.clone());
    }
}

#[test]
fn windows_hear_about_saves_of_the_same_document_in_the_order_they_were_made() {
    let data_dir = TempDir::new().expect("temp dir");
    let core = new_core(&data_dir);
    let path = data_dir.path().join("shared.md");
    let reported = Mutex::new(Vec::new());
    let (sender, receiver) = mpsc::channel();
    let windows = |label, delay_ms| SlowWindows {
        label,
        delay: Duration::from_millis(delay_ms),
        reporting: Mutex::new(sender.clone()),
        reported: &reported,
    };
    let (from_main, from_second) = (windows("window-2", 200), windows("main", 0));

    std::thread::scope(|scope| {
        scope.spawn(|| {
            core.save_markdown_document_in_window(&from_main, "main", &path, "one", None)
                .expect("first save");
        });
        receiver.recv_timeout(Duration::from_secs(10)).expect("first save is reported");
        let second = core
            .save_markdown_document_in_window(&from_second, "window-2", &path, "two", Some("one"))
            .expect("second save");
        assert!(matches!(second, SaveMarkdownResult::Saved { .. }));
    });

    assert_eq!(*reported.lock().expect("lock"), ["one", "two"]);
    assert_eq!(fs::read_to_string(&path).expect("read"), "two");
}
