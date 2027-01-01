#[path = "common/paths.rs"]
mod paths;
#[path = "common/native_path.rs"]
mod native_path;

use jazzdocs_lib::core::{AppCore, ExternalMarkdownChange, SaveMarkdownResult};
use jazzdocs_lib::launch::{
    parse_cli_document_paths, InstanceWindowAdapter, LaunchRouter, WindowInfo,
};
use native_path::native_path;
use paths::canonical_path;
use std::path::Path;
use std::sync::Mutex;

#[derive(Default)]
struct RecordingWindowAdapter {
    windows: Vec<WindowInfo>,
    focused: Mutex<Vec<String>>,
    emitted: Mutex<Vec<(String, Vec<String>)>>,
    markdown_changes: Mutex<Vec<(String, ExternalMarkdownChange)>>,
}

impl RecordingWindowAdapter {
    fn new(windows: Vec<WindowInfo>) -> Self {
        Self {
            windows,
            focused: Mutex::new(Vec::new()),
            emitted: Mutex::new(Vec::new()),
            markdown_changes: Mutex::new(Vec::new()),
        }
    }

    fn focused(&self) -> Vec<String> {
        self.focused.lock().expect("lock focused").clone()
    }

    fn take_markdown_changes(&self) -> Vec<(String, ExternalMarkdownChange)> {
        std::mem::take(&mut *self.markdown_changes.lock().expect("lock changes"))
    }

    fn emitted(&self) -> Vec<(String, Vec<String>)> {
        self.emitted.lock().expect("lock emitted").clone()
    }
}

impl InstanceWindowAdapter for RecordingWindowAdapter {
    fn list_windows(&self) -> Vec<WindowInfo> {
        self.windows.clone()
    }

    fn focus_window(&self, label: &str) {
        self.focused
            .lock()
            .expect("lock focused")
            .push(label.to_string());
    }

    fn emit_open_documents(&self, label: &str, paths: &[String]) {
        self.emitted
            .lock()
            .expect("lock emitted")
            .push((label.to_string(), paths.to_vec()));
    }

    fn emit_markdown_change(&self, label: &str, change: &ExternalMarkdownChange) {
        self.markdown_changes
            .lock()
            .expect("lock changes")
            .push((label.to_string(), change.clone()));
    }
}

#[test]
fn parses_supported_pdf_and_markdown_paths_resolving_relative_cwd_and_ignoring_flags() {
    let args = vec![
        r"C:\Program Files\JazzDocs\jazzdocs.exe".to_string(),
        "--some-flag".to_string(),
        native_path(r"C:\Docs\report.PDF"),
        native_path(r"notes\draft.md"),
        r"readme.markdown".to_string(),
        native_path(r"C:\Docs\ignored.txt"),
        native_path(r"C:\Docs\report.PDF"),
    ];

    let parsed = parse_cli_document_paths(&args, Some(Path::new(&native_path(r"C:\Workspace"))));
    let as_strings: Vec<String> = parsed
        .iter()
        .map(|p| p.to_string_lossy().to_string())
        .collect();

    assert_eq!(
        as_strings,
        vec![
            native_path(r"C:\Docs\report.PDF"),
            native_path(r"C:\Workspace\notes\draft.md"),
            native_path(r"C:\Workspace\readme.markdown"),
        ]
    );
}

#[cfg(windows)]
#[test]
fn paths_that_differ_only_in_case_are_opened_once_on_windows() {
    let args = ["jazzdocs.exe", r"C:\Docs\report.PDF", r"C:\Docs\report.pdf"].map(String::from);
    assert_eq!(parse_cli_document_paths(&args, None), [Path::new(r"C:\Docs\report.PDF")]);
}

#[test]
fn parses_paths_after_double_dash_separator_even_when_starting_with_hyphen() {
    let args = vec![
        "jazzdocs.exe".to_string(),
        "--".to_string(),
        "-leading-dash.md".to_string(),
    ];

    let parsed = parse_cli_document_paths(&args, Some(Path::new(&native_path(r"C:\Docs"))));
    assert_eq!(parsed.len(), 1);
    assert_eq!(
        parsed[0].to_string_lossy(),
        native_path(r"C:\Docs\-leading-dash.md")
    );
}

#[test]
fn cold_launch_queues_initial_paths_and_drains_once_on_take() {
    let args = vec![
        "jazzdocs.exe".to_string(),
        r"C:\Docs\spec.pdf".to_string(),
        r"C:\Docs\notes.md".to_string(),
    ];
    let router = LaunchRouter::new(&args, None);

    assert_eq!(
        router.take_pending_paths(),
        vec![
            r"C:\Docs\spec.pdf".to_string(),
            r"C:\Docs\notes.md".to_string(),
        ]
    );
    assert!(router.take_pending_paths().is_empty());
}

#[test]
fn second_instance_focuses_active_window_and_routes_document_paths_to_it() {
    let router = LaunchRouter::new(&["jazzdocs.exe".to_string()], None);
    let _ = router.take_pending_paths(); // mark frontend ready

    let adapter = RecordingWindowAdapter::new(vec![
        WindowInfo {
            label: "main".to_string(),
            is_focused: false,
        },
        WindowInfo {
            label: "window-2".to_string(),
            is_focused: true,
        },
    ]);

    router.handle_second_instance(
        &[
            "jazzdocs.exe".to_string(),
            native_path(r"sub\second.pdf"),
        ],
        Some(Path::new(&native_path(r"C:\Work"))),
        &adapter,
    );

    assert_eq!(adapter.focused(), vec!["window-2".to_string()]);
    assert_eq!(
        adapter.emitted(),
        vec![(
            "window-2".to_string(),
            vec![native_path(r"C:\Work\sub\second.pdf")],
        )]
    );
}

#[test]
fn second_instance_prefers_main_window_when_no_window_is_focused_and_handles_empty_args() {
    let router = LaunchRouter::new(&["jazzdocs.exe".to_string()], None);
    let _ = router.take_pending_paths();

    let adapter = RecordingWindowAdapter::new(vec![
        WindowInfo {
            label: "window-2".to_string(),
            is_focused: false,
        },
        WindowInfo {
            label: "main".to_string(),
            is_focused: false,
        },
    ]);

    router.handle_second_instance(&["jazzdocs.exe".to_string()], None, &adapter);

    assert_eq!(adapter.focused(), vec!["main".to_string()]);
    assert!(adapter.emitted().is_empty());
}

#[test]
fn second_instance_arriving_before_frontend_ready_buffers_paths_for_take() {
    let router = LaunchRouter::new(&["jazzdocs.exe".to_string(), r"C:\Docs\first.md".to_string()], None);
    let adapter = RecordingWindowAdapter::new(vec![WindowInfo {
        label: "main".to_string(),
        is_focused: true,
    }]);

    router.handle_second_instance(
        &["jazzdocs.exe".to_string(), r"C:\Docs\second.pdf".to_string()],
        None,
        &adapter,
    );

    assert_eq!(adapter.focused(), vec!["main".to_string()]);
    assert!(adapter.emitted().is_empty());
    assert_eq!(
        router.take_pending_paths(),
        vec![
            r"C:\Docs\first.md".to_string(),
            r"C:\Docs\second.pdf".to_string(),
        ]
    );
}

#[test]
fn second_instance_routes_to_last_focused_secondary_window_when_explorer_has_os_focus() {
    let router = LaunchRouter::new(&["jazzdocs.exe".to_string()], None);
    let _ = router.take_pending_paths();
    router.record_window_focused("window-2");

    // Simulate Explorer having OS focus (no JazzDocs window has is_focused == true)
    let adapter = RecordingWindowAdapter::new(vec![
        WindowInfo {
            label: "main".to_string(),
            is_focused: false,
        },
        WindowInfo {
            label: "window-2".to_string(),
            is_focused: false,
        },
    ]);

    router.handle_second_instance(
        &["jazzdocs.exe".to_string(), r"C:\Docs\from-explorer.pdf".to_string()],
        None,
        &adapter,
    );

    assert_eq!(adapter.focused(), vec!["window-2".to_string()]);
    assert_eq!(
        adapter.emitted(),
        vec![(
            "window-2".to_string(),
            vec![r"C:\Docs\from-explorer.pdf".to_string()],
        )]
    );

    // If window-2 was closed, fall back to main cleanly
    let adapter_after_close = RecordingWindowAdapter::new(vec![WindowInfo {
        label: "main".to_string(),
        is_focused: false,
    }]);

    router.handle_second_instance(
        &["jazzdocs.exe".to_string(), r"C:\Docs\fallback.md".to_string()],
        None,
        &adapter_after_close,
    );

    assert_eq!(adapter_after_close.focused(), vec!["main".to_string()]);
    assert_eq!(
        adapter_after_close.emitted(),
        vec![(
            "main".to_string(),
            vec![r"C:\Docs\fallback.md".to_string()],
        )]
    );
}

fn windows(labels: &[&str]) -> RecordingWindowAdapter {
    RecordingWindowAdapter::new(
        labels
            .iter()
            .map(|label| WindowInfo {
                label: label.to_string(),
                is_focused: false,
            })
            .collect(),
    )
}

#[test]
fn saving_a_markdown_document_notifies_every_other_window() {
    let data_dir = tempfile::TempDir::new().expect("temp data dir");
    let docs_dir = tempfile::TempDir::new().expect("temp docs dir");
    let core = AppCore::new(data_dir.path().to_path_buf()).expect("init core");
    let doc_path = canonical_path(&docs_dir).join("shared.md");
    std::fs::write(&doc_path, "# One").expect("seed");
    let windows = windows(&["main", "window-2", "window-3"]);
    core.open_markdown_document(&doc_path).expect("open in main");
    core.open_markdown_document(&doc_path).expect("open in window-2");

    let saved = core
        .save_markdown_document_in_window(&windows, "window-2", &doc_path, "# Two", Some("# One"))
        .expect("save");
    assert!(matches!(saved, SaveMarkdownResult::Saved { .. }));

    let change = ExternalMarkdownChange {
        path: doc_path.to_string_lossy().to_string(),
        content: "# Two".to_string(),
    };
    assert_eq!(
        windows.take_markdown_changes(),
        [
            ("main".to_string(), change.clone()),
            ("window-3".to_string(), change)
        ]
    );
    assert!(core.poll_external_changes().is_empty());
}

#[test]
fn a_window_cannot_save_over_text_it_has_not_seen() {
    let data_dir = tempfile::TempDir::new().expect("temp data dir");
    let docs_dir = tempfile::TempDir::new().expect("temp docs dir");
    let core = AppCore::new(data_dir.path().to_path_buf()).expect("init core");
    let doc_path = canonical_path(&docs_dir).join("shared.md");
    std::fs::write(&doc_path, "# One").expect("seed");
    let windows = windows(&["main", "window-2"]);
    core.open_markdown_document(&doc_path).expect("open");
    std::fs::write(&doc_path, "# Newer").expect("change outside JazzDocs");
    let save = |content: &str, expected: Option<&str>| {
        core.save_markdown_document_in_window(&windows, "main", &doc_path, content, expected)
            .expect("save")
    };

    assert_eq!(
        save("# Mine", Some("# One")),
        SaveMarkdownResult::Conflict {
            path: doc_path.to_string_lossy().to_string(),
            content: "# Newer".to_string(),
        }
    );
    assert_eq!(std::fs::read_to_string(&doc_path).expect("read"), "# Newer");
    assert!(windows.take_markdown_changes().is_empty());
    // The other windows still have to hear about the newer text.
    assert_eq!(core.poll_external_changes().len(), 1);

    assert!(matches!(
        save("# Mine", Some("# Newer")),
        SaveMarkdownResult::Saved { .. }
    ));
    std::fs::remove_file(&doc_path).expect("delete");
    assert!(matches!(
        save("# Mine again", Some("# Mine")),
        SaveMarkdownResult::Saved { .. }
    ));
    // Without an expected version, as for Save As, the author has already agreed to replace it.
    assert!(matches!(
        save("# Replaced", None),
        SaveMarkdownResult::Saved { .. }
    ));
    assert_eq!(std::fs::read_to_string(&doc_path).expect("read"), "# Replaced");
}

#[test]
fn opening_a_changed_markdown_document_in_a_second_window_still_updates_the_first() {
    let data_dir = tempfile::TempDir::new().expect("temp data dir");
    let docs_dir = tempfile::TempDir::new().expect("temp docs dir");
    let core = AppCore::new(data_dir.path().to_path_buf()).expect("init core");
    let doc_path = canonical_path(&docs_dir).join("shared.md");
    std::fs::write(&doc_path, "# One").expect("seed");
    core.open_markdown_document(&doc_path).expect("open in main");
    std::fs::write(&doc_path, "# Two").expect("change outside JazzDocs");
    core.open_markdown_document(&doc_path).expect("open in window-2");

    let changes = core.poll_external_changes();
    assert_eq!(changes.len(), 1);
    assert_eq!(changes[0].content, "# Two");
}

#[test]
fn a_window_still_hears_of_changes_after_another_one_saved_over_its_document_and_closed_it() {
    let data_dir = tempfile::TempDir::new().expect("temp data dir");
    let docs_dir = tempfile::TempDir::new().expect("temp docs dir");
    let core = AppCore::new(data_dir.path().to_path_buf()).expect("init core");
    let doc_path = canonical_path(&docs_dir).join("shared.md");
    std::fs::write(&doc_path, "# One").expect("seed");
    let windows = windows(&["main", "window-2"]);
    core.open_markdown_document(&doc_path).expect("open in main");

    let save = |content: &str, expected: Option<&str>| {
        core.save_markdown_document_in_window(&windows, "window-2", &doc_path, content, expected)
            .expect("save")
    };
    save("# Saved As", None);
    // Further saves of the same tab do not count as another one.
    save("# Saved again", Some("# Saved As"));
    core.unwatch_markdown_document(&doc_path);

    std::fs::write(&doc_path, "# Changed outside JazzDocs").expect("change");
    let changes = core.poll_external_changes();
    assert_eq!(changes.len(), 1);
    assert_eq!(changes[0].content, "# Changed outside JazzDocs");

    core.unwatch_markdown_document(&doc_path);
    std::fs::write(&doc_path, "# Nobody watches").expect("change");
    assert!(core.poll_external_changes().is_empty());
}

#[test]
fn replacing_a_markdown_document_from_a_template_notifies_every_other_window() {
    let data_dir = tempfile::TempDir::new().expect("temp data dir");
    let docs_dir = tempfile::TempDir::new().expect("temp docs dir");
    let core = AppCore::new(data_dir.path().to_path_buf()).expect("init core");
    let doc_path = canonical_path(&docs_dir).join("shared.md");
    std::fs::write(&doc_path, "# One").expect("seed");
    let windows = windows(&["main", "window-2"]);
    core.open_markdown_document(&doc_path).expect("open in main");

    core.create_markdown_from_template_in_window(
        &windows,
        "window-2",
        "builtin:everyday-notes/meeting-notes.md",
        &doc_path,
        Some("Two"),
        None,
        true,
    )
    .expect("create");

    let changes = windows.take_markdown_changes();
    assert_eq!(changes.len(), 1);
    assert_eq!(changes[0].0, "main");
    assert_eq!(
        changes[0].1.content,
        std::fs::read_to_string(&doc_path).expect("read")
    );
    assert!(core.poll_external_changes().is_empty());
}

#[cfg(windows)]
#[test]
fn a_save_waits_out_a_short_lock_by_another_program() {
    use std::os::windows::fs::OpenOptionsExt;

    let data_dir = tempfile::TempDir::new().expect("temp data dir");
    let docs_dir = tempfile::TempDir::new().expect("temp docs dir");
    let core = AppCore::new(data_dir.path().to_path_buf()).expect("init core");
    let doc_path = docs_dir.path().join("scanned.md");
    std::fs::write(&doc_path, "# One").expect("seed");
    let held = std::fs::OpenOptions::new()
        .read(true)
        .share_mode(0)
        .open(&doc_path)
        .expect("hold exclusively");
    let release = std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(60));
        drop(held);
    });

    let saved = core
        .save_markdown_document_in_window(
            &windows(&["main"]),
            "main",
            &doc_path,
            "# Two",
            Some("# One"),
        )
        .expect("save");
    release.join().expect("release");
    assert!(matches!(saved, SaveMarkdownResult::Saved { .. }));
    assert_eq!(std::fs::read_to_string(&doc_path).expect("read"), "# Two");
}

fn new_markdown_args(folder: &Path) -> Vec<String> {
    vec![
        "jazzdocs.exe".to_string(),
        "--new-markdown".to_string(),
        // As Windows Explorer passes it.
        format!("{}{}.", folder.display(), std::path::MAIN_SEPARATOR),
    ]
}

fn names_in(folder: &Path) -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(folder)
        .expect("read folder")
        .map(|entry| entry.expect("entry").file_name().to_string_lossy().to_string())
        .collect();
    names.sort();
    names
}

#[test]
fn launch_for_a_new_markdown_document_creates_it_only_once_the_process_stays() {
    let parent = tempfile::TempDir::new().expect("temp dir");
    // A folder can be named like a Document.
    let folder = parent.path().join("notes.md");
    std::fs::create_dir(&folder).expect("create folder");

    let router = LaunchRouter::new(&new_markdown_args(&folder), None);
    assert!(names_in(&folder).is_empty());

    router.create_requested_markdown();
    router.create_requested_markdown();
    assert_eq!(names_in(&folder), ["new_file.md"]);
    let expected = folder.join("new_file.md").to_string_lossy().to_string();
    assert_eq!(router.take_pending_paths(), [expected]);
}

#[test]
fn second_instance_creates_a_new_markdown_document_without_replacing_others() {
    let folder = tempfile::TempDir::new().expect("temp dir");
    std::fs::write(folder.path().join("new_file.md"), "Mine").expect("write");
    let router = LaunchRouter::new(&["jazzdocs.exe".to_string()], None);
    router.take_pending_paths();
    let adapter = windows(&["main"]);

    router.handle_second_instance(&new_markdown_args(folder.path()), None, &adapter);

    let created = folder.path().join("new_file_2.md");
    assert_eq!(
        adapter.emitted(),
        [("main".to_string(), vec![created.to_string_lossy().to_string()])]
    );
    assert_eq!(std::fs::read_to_string(&created).expect("read"), "");
    let kept = std::fs::read_to_string(folder.path().join("new_file.md")).expect("read");
    assert_eq!(kept, "Mine");
}

#[test]
fn a_new_markdown_document_needs_a_folder() {
    let args = ["jazzdocs.exe".to_string(), "--new-markdown".to_string()];
    let router = LaunchRouter::new(&args, None);
    router.create_requested_markdown();
    assert!(router.take_pending_paths().is_empty());
}
