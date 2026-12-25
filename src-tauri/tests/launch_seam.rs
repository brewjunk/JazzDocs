use jazzdocs_lib::launch::{
    parse_cli_document_paths, InstanceWindowAdapter, LaunchRouter, WindowInfo,
};
use std::path::Path;
use std::sync::Mutex;

#[derive(Default)]
struct RecordingWindowAdapter {
    windows: Vec<WindowInfo>,
    focused: Mutex<Vec<String>>,
    emitted: Mutex<Vec<(String, Vec<String>)>>,
}

impl RecordingWindowAdapter {
    fn new(windows: Vec<WindowInfo>) -> Self {
        Self {
            windows,
            focused: Mutex::new(Vec::new()),
            emitted: Mutex::new(Vec::new()),
        }
    }

    fn focused(&self) -> Vec<String> {
        self.focused.lock().expect("lock focused").clone()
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
}

#[test]
fn parses_supported_pdf_and_markdown_paths_resolving_relative_cwd_and_ignoring_flags() {
    let args = vec![
        r"C:\Program Files\JazzDocs\jazzdocs.exe".to_string(),
        "--some-flag".to_string(),
        r"C:\Docs\report.PDF".to_string(),
        r"notes\draft.md".to_string(),
        r"readme.markdown".to_string(),
        r"C:\Docs\ignored.txt".to_string(),
        r"C:\Docs\report.pdf".to_string(), // duplicate of report.PDF on Windows
    ];

    let parsed = parse_cli_document_paths(&args, Some(Path::new(r"C:\Workspace")));
    let as_strings: Vec<String> = parsed
        .iter()
        .map(|p| p.to_string_lossy().to_string())
        .collect();

    assert_eq!(
        as_strings,
        vec![
            r"C:\Docs\report.PDF",
            r"C:\Workspace\notes\draft.md",
            r"C:\Workspace\readme.markdown",
        ]
    );
}

#[test]
fn parses_paths_after_double_dash_separator_even_when_starting_with_hyphen() {
    let args = vec![
        "jazzdocs.exe".to_string(),
        "--".to_string(),
        "-leading-dash.md".to_string(),
    ];

    let parsed = parse_cli_document_paths(&args, Some(Path::new(r"C:\Docs")));
    assert_eq!(parsed.len(), 1);
    assert_eq!(
        parsed[0].to_string_lossy(),
        r"C:\Docs\-leading-dash.md"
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
            r"sub\second.pdf".to_string(),
        ],
        Some(Path::new(r"C:\Work")),
        &adapter,
    );

    assert_eq!(adapter.focused(), vec!["window-2".to_string()]);
    assert_eq!(
        adapter.emitted(),
        vec![(
            "window-2".to_string(),
            vec![r"C:\Work\sub\second.pdf".to_string()],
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
