use crate::core::ExternalMarkdownChange;
use std::collections::HashSet;
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WindowInfo {
    pub label: String,
    pub is_focused: bool,
}

pub trait InstanceWindowAdapter {
    fn list_windows(&self) -> Vec<WindowInfo>;
    fn focus_window(&self, label: &str);
    fn emit_open_documents(&self, label: &str, paths: &[String]);
    fn emit_markdown_change(&self, label: &str, change: &ExternalMarkdownChange);
}

#[derive(Debug, Default)]
struct LaunchState {
    pending_paths: Vec<String>,
    frontend_ready: bool,
    last_focused_window: Option<String>,
}

pub struct LaunchRouter {
    state: Mutex<LaunchState>,
}

impl LaunchRouter {
    pub fn new(initial_args: &[String], initial_cwd: Option<&Path>) -> Self {
        let initial_paths = parse_cli_document_path_strings(initial_args, initial_cwd);
        Self {
            state: Mutex::new(LaunchState {
                pending_paths: initial_paths,
                frontend_ready: false,
                last_focused_window: None,
            }),
        }
    }

    pub fn record_window_focused(&self, label: &str) {
        let mut state = self.state.lock().expect("lock launch state");
        state.last_focused_window = Some(label.to_string());
    }

    pub fn take_pending_paths(&self) -> Vec<String> {
        let mut state = self.state.lock().expect("lock launch state");
        state.frontend_ready = true;
        std::mem::take(&mut state.pending_paths)
    }

    pub fn handle_second_instance(
        &self,
        args: &[String],
        cwd: Option<&Path>,
        windows: &dyn InstanceWindowAdapter,
    ) {
        let paths = parse_cli_document_path_strings(args, cwd);

        let last_focused = {
            let state = self.state.lock().expect("lock launch state");
            state.last_focused_window.clone()
        };

        let target = select_target_window(&windows.list_windows(), last_focused.as_deref());
        if let Some(ref label) = target {
            windows.focus_window(label);
        }

        if paths.is_empty() {
            return;
        }

        let should_emit = {
            let mut state = self.state.lock().expect("lock launch state");
            if state.frontend_ready && target.is_some() {
                true
            } else {
                append_unique_paths(&mut state.pending_paths, paths.iter().cloned());
                false
            }
        };

        if should_emit {
            if let Some(label) = target {
                windows.emit_open_documents(&label, &paths);
            }
        }
    }
}

fn parse_cli_document_path_strings(args: &[String], cwd: Option<&Path>) -> Vec<String> {
    parse_cli_document_paths(args, cwd)
        .into_iter()
        .map(|p| p.to_string_lossy().to_string())
        .collect()
}

fn select_target_window(windows: &[WindowInfo], last_focused: Option<&str>) -> Option<String> {
    if let Some(focused) = windows.iter().find(|w| w.is_focused) {
        return Some(focused.label.clone());
    }
    if let Some(last) = last_focused {
        if let Some(found) = windows.iter().find(|w| w.label == last) {
            return Some(found.label.clone());
        }
    }
    if let Some(main) = windows.iter().find(|w| w.label == "main") {
        return Some(main.label.clone());
    }
    windows.first().map(|w| w.label.clone())
}

pub fn parse_cli_document_paths(args: &[String], cwd: Option<&Path>) -> Vec<PathBuf> {
    let mut results = Vec::new();
    let mut seen = HashSet::new();
    let mut after_double_dash = false;

    for raw in args.iter().skip(1) {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        if !after_double_dash && trimmed == "--" {
            after_double_dash = true;
            continue;
        }
        if !after_double_dash && trimmed.starts_with('-') {
            continue;
        }

        let candidate = PathBuf::from(trimmed);
        if !is_supported_document_path(&candidate) {
            continue;
        }

        let resolved = if candidate.is_absolute() {
            normalize_lexical(&candidate)
        } else if let Some(base) = cwd {
            normalize_lexical(&base.join(&candidate))
        } else {
            normalize_lexical(&candidate)
        };

        let key = dedup_key(&resolved.to_string_lossy());
        if seen.insert(key) {
            results.push(resolved);
        }
    }

    results
}

fn is_supported_document_path(path: &Path) -> bool {
    let Some(ext) = path.extension().and_then(|e| e.to_str()) else {
        return false;
    };
    matches!(
        ext.to_ascii_lowercase().as_str(),
        "pdf" | "md" | "markdown"
    )
}

fn normalize_lexical(path: &Path) -> PathBuf {
    let mut normalized = PathBuf::new();
    for component in path.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                if !normalized.pop() {
                    normalized.push(component.as_os_str());
                }
            }
            other => normalized.push(other.as_os_str()),
        }
    }
    if normalized.as_os_str().is_empty() {
        path.to_path_buf()
    } else {
        normalized
    }
}

fn dedup_key(path: &str) -> String {
    crate::fs_util::normalize_path_key(path)
}

fn append_unique_paths<I>(target: &mut Vec<String>, incoming: I)
where
    I: IntoIterator<Item = String>,
{
    let mut seen: HashSet<String> = target.iter().map(|p| dedup_key(p)).collect();
    for path in incoming {
        if seen.insert(dedup_key(&path)) {
            target.push(path);
        }
    }
}
