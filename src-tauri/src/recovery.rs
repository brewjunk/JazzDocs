use crate::core::CoreError;
use crate::fs_util;
use crate::overlay::{PdfEditedVersion, PdfOverlayData};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

pub const RECOVERY_FORMAT_VERSION: u32 = 1;

fn default_version() -> u32 {
    RECOVERY_FORMAT_VERSION
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum RecoveryTab {
    #[serde(rename_all = "camelCase")]
    Markdown {
        tab_id: String,
        path: Option<String>,
        title: String,
        content: String,
        disk_content: String,
        has_unsaved_changes: bool,
    },
    #[serde(rename_all = "camelCase")]
    Pdf {
        tab_id: String,
        path: String,
        title: String,
        pending_overlay: PdfOverlayData,
        has_unsaved_changes: bool,
        #[serde(default)]
        doc_id: Option<String>,
        /// Filled in when the snapshot is saved, from the open **PDF Document**.
        #[serde(default)]
        edited_version: Option<PdfEditedVersion>,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct RecoverySnapshot {
    #[serde(default = "default_version")]
    pub version: u32,
    #[serde(default)]
    pub active_tab_id: Option<String>,
    #[serde(default)]
    pub tabs: Vec<RecoveryTab>,
}

fn recovery_dir(app_data_dir: &Path) -> PathBuf {
    app_data_dir.join("recovery")
}

fn marker_path(app_data_dir: &Path) -> PathBuf {
    recovery_dir(app_data_dir).join("running.marker")
}

fn snapshot_path(app_data_dir: &Path) -> PathBuf {
    recovery_dir(app_data_dir).join("snapshot.json")
}

fn sanitize_window_label(window_label: &str) -> String {
    let cleaned: String = window_label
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
        "window".to_string()
    } else {
        cleaned
    }
}

fn snapshot_path_for_window(app_data_dir: &Path, window_label: &str) -> PathBuf {
    if window_label.is_empty() || window_label == "main" {
        snapshot_path(app_data_dir)
    } else {
        recovery_dir(app_data_dir)
            .join(format!("snapshot.{}.json", sanitize_window_label(window_label)))
    }
}

fn list_snapshot_files(app_data_dir: &Path) -> Vec<PathBuf> {
    let dir = recovery_dir(app_data_dir);
    let Ok(entries) = fs::read_dir(&dir) else {
        return Vec::new();
    };
    let mut main_file: Option<PathBuf> = None;
    let mut secondary_files: Vec<PathBuf> = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if name == "snapshot.json" {
            main_file = Some(path);
        } else if name.starts_with("snapshot.") && name.ends_with(".json") {
            secondary_files.push(path);
        }
    }
    secondary_files.sort();
    let mut ordered = Vec::new();
    if let Some(main) = main_file {
        ordered.push(main);
    }
    ordered.extend(secondary_files);
    ordered
}

fn remove_if_exists(path: &Path) -> Result<(), CoreError> {
    if path.exists() {
        fs::remove_file(path)?;
    }
    Ok(())
}

fn remove_all_snapshots(app_data_dir: &Path) -> Result<(), CoreError> {
    for file in list_snapshot_files(app_data_dir) {
        remove_if_exists(&file)?;
    }
    Ok(())
}

fn write_running_marker(app_data_dir: &Path) -> Result<(), CoreError> {
    let marker = marker_path(app_data_dir);
    let payload = format!("pid={}\n", std::process::id());
    fs_util::write_atomic(&marker, payload.as_bytes())?;
    Ok(())
}

pub fn begin_session(app_data_dir: &Path) -> Result<Option<RecoverySnapshot>, CoreError> {
    let marker = marker_path(app_data_dir);
    let had_unclean_exit = marker.exists();
    let snapshot_files = list_snapshot_files(app_data_dir);

    let recovered = if had_unclean_exit && !snapshot_files.is_empty() {
        let mut merged_tabs: Vec<RecoveryTab> = Vec::new();
        let mut active_tab_id: Option<String> = None;
        for file in &snapshot_files {
            if let Some(snapshot) = fs::read_to_string(file)
                .ok()
                .and_then(|raw| serde_json::from_str::<RecoverySnapshot>(&raw).ok())
            {
                if !snapshot.tabs.is_empty() {
                    if active_tab_id.is_none() {
                        active_tab_id = snapshot.active_tab_id;
                    }
                    merged_tabs.extend(snapshot.tabs);
                }
            } else {
                let _ = remove_if_exists(file);
            }
        }
        if merged_tabs.is_empty() {
            let _ = remove_all_snapshots(app_data_dir);
            None
        } else {
            Some(RecoverySnapshot {
                version: RECOVERY_FORMAT_VERSION,
                active_tab_id,
                tabs: merged_tabs,
            })
        }
    } else {
        if !had_unclean_exit {
            let _ = remove_all_snapshots(app_data_dir);
        }
        None
    };

    write_running_marker(app_data_dir)?;
    Ok(recovered)
}

pub fn save_snapshot(
    app_data_dir: &Path,
    snapshot: RecoverySnapshot,
) -> Result<(), CoreError> {
    save_snapshot_for_window(app_data_dir, "main", snapshot)
}

pub fn save_snapshot_for_window(
    app_data_dir: &Path,
    window_label: &str,
    mut snapshot: RecoverySnapshot,
) -> Result<(), CoreError> {
    if !marker_path(app_data_dir).exists() {
        write_running_marker(app_data_dir)?;
    }
    let snapshot_file = snapshot_path_for_window(app_data_dir, window_label);
    if snapshot.tabs.is_empty() {
        return remove_if_exists(&snapshot_file);
    }
    snapshot.version = RECOVERY_FORMAT_VERSION;
    let json = serde_json::to_string_pretty(&snapshot)?;
    fs_util::write_atomic(&snapshot_file, json.as_bytes())?;
    Ok(())
}

pub fn clear_snapshot_for_window(
    app_data_dir: &Path,
    window_label: &str,
) -> Result<(), CoreError> {
    remove_if_exists(&snapshot_path_for_window(app_data_dir, window_label))
}

pub fn clear_snapshot(app_data_dir: &Path) -> Result<(), CoreError> {
    remove_all_snapshots(app_data_dir)
}

pub fn mark_clean_shutdown(app_data_dir: &Path) -> Result<(), CoreError> {
    remove_all_snapshots(app_data_dir)?;
    remove_if_exists(&marker_path(app_data_dir))?;
    Ok(())
}
