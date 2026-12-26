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

/// Deletes as many snapshots as possible, and then reports the first problem.
fn remove_all_snapshots(app_data_dir: &Path) -> Result<(), CoreError> {
    let mut result = Ok(());
    for file in list_snapshot_files(app_data_dir) {
        result = result.and(fs_util::remove_if_exists(&file));
    }
    Ok(result?)
}

fn write_running_marker(app_data_dir: &Path) -> Result<(), CoreError> {
    let marker = marker_path(app_data_dir);
    let payload = format!("pid={}\n", std::process::id());
    fs_util::write_atomic(&marker, payload.as_bytes())?;
    Ok(())
}

pub fn begin_session(app_data_dir: &Path) -> Result<Option<RecoverySnapshot>, CoreError> {
    let recovered = if marker_path(app_data_dir).exists() {
        take_over_snapshots(app_data_dir)
    } else {
        let _ = remove_all_snapshots(app_data_dir);
        None
    };
    // Recovered drafts matter more than the marker, which is written again with each snapshot.
    let _ = write_running_marker(app_data_dir);
    Ok(recovered)
}

/// Merges the drafts of all windows into the snapshot of the main window, which is where they
/// are restored. The other windows are gone, so nothing would ever update their snapshots, and
/// a later crash would bring back old text.
fn take_over_snapshots(app_data_dir: &Path) -> Option<RecoverySnapshot> {
    let mut merged = RecoverySnapshot {
        version: RECOVERY_FORMAT_VERSION,
        ..RecoverySnapshot::default()
    };
    let mut merged_files: Vec<PathBuf> = Vec::new();
    for file in list_snapshot_files(app_data_dir) {
        match fs_util::read_json::<RecoverySnapshot>(&file) {
            Ok(Some(snapshot)) if !snapshot.tabs.is_empty() => {
                merged.active_tab_id = merged.active_tab_id.or(snapshot.active_tab_id);
                for tab in snapshot.tabs {
                    // The same draft is there twice if the last take-over was interrupted.
                    if !merged.tabs.contains(&tab) {
                        merged.tabs.push(tab);
                    }
                }
                merged_files.push(file);
            }
            Ok(_) => {
                let _ = fs_util::remove_if_exists(&file);
            }
            // Another program is using it. The drafts in it may be fine, so it stays.
            Err(_) => {}
        }
    }
    if merged.tabs.is_empty() {
        return None;
    }
    let main_file = snapshot_path(app_data_dir);
    if merged_files.iter().any(|file| *file != main_file)
        && write_snapshot(&main_file, &merged).is_ok()
    {
        for file in merged_files.iter().filter(|file| **file != main_file) {
            let _ = fs_util::remove_if_exists(file);
        }
    }
    Some(merged)
}

fn write_snapshot(file: &Path, snapshot: &RecoverySnapshot) -> Result<(), CoreError> {
    let json = serde_json::to_string_pretty(snapshot)?;
    fs_util::write_atomic(file, json.as_bytes())?;
    Ok(())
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
        return Ok(fs_util::remove_if_exists(&snapshot_file)?);
    }
    snapshot.version = RECOVERY_FORMAT_VERSION;
    write_snapshot(&snapshot_file, &snapshot)
}

pub fn clear_snapshot_for_window(
    app_data_dir: &Path,
    window_label: &str,
) -> Result<(), CoreError> {
    Ok(fs_util::remove_if_exists(&snapshot_path_for_window(
        app_data_dir,
        window_label,
    ))?)
}

pub fn clear_snapshot(app_data_dir: &Path) -> Result<(), CoreError> {
    remove_all_snapshots(app_data_dir)
}

pub fn mark_clean_shutdown(app_data_dir: &Path) -> Result<(), CoreError> {
    // Without the marker, a snapshot that could not be deleted is not offered either.
    let snapshots = remove_all_snapshots(app_data_dir);
    fs_util::remove_if_exists(&marker_path(app_data_dir))?;
    snapshots
}
