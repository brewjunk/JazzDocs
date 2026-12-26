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

/// Snapshots from before this start that still need attention.
#[derive(Debug, Default)]
pub struct EarlierSnapshots {
    /// Could not be read, so the author has not been offered these drafts. They are kept until
    /// a later start can read them.
    unread: Vec<PathBuf>,
    /// Offered already, but could not be merged or deleted. They go once the main window has
    /// saved a snapshot of its own.
    obsolete: Vec<PathBuf>,
}

impl EarlierSnapshots {
    /// Moves unread snapshots out of the way of the windows of this run, if they are free now.
    fn set_aside_unread(&mut self) {
        self.unread
            .retain(|file| fs_util::rename_over(file, &set_aside_path(file)).is_err());
    }

    fn remove_obsolete(&mut self) {
        self.obsolete
            .retain(|file| fs_util::remove_if_exists(file).is_err());
    }
}

const SET_ASIDE_PREFIX: &str = "snapshot.unread-";

fn set_aside_path(file: &Path) -> PathBuf {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let name = file.file_name().and_then(|n| n.to_str()).unwrap_or("snapshot.json");
    file.with_file_name(format!("{SET_ASIDE_PREFIX}{nanos}-{name}"))
}

fn is_set_aside(file: &Path) -> bool {
    file.file_name()
        .and_then(|n| n.to_str())
        .is_some_and(|name| name.starts_with(SET_ASIDE_PREFIX))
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

/// Deletes as many snapshots as possible, except the unread ones, and then reports the first
/// problem.
fn remove_all_snapshots(app_data_dir: &Path, unread: &[PathBuf]) -> Result<(), CoreError> {
    let mut result = Ok(());
    for file in list_snapshot_files(app_data_dir) {
        if is_set_aside(&file) || unread.contains(&file) {
            continue;
        }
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

pub fn begin_session(
    app_data_dir: &Path,
    earlier: &mut EarlierSnapshots,
) -> Result<Option<RecoverySnapshot>, CoreError> {
    let mut files = list_snapshot_files(app_data_dir);
    if !marker_path(app_data_dir).exists() {
        let _ = remove_all_snapshots(app_data_dir, &[]);
        files.retain(|file| is_set_aside(file));
    }
    let recovered = take_over_snapshots(app_data_dir, files, earlier);
    // Recovered drafts matter more than the marker, which is written again with each snapshot.
    let _ = write_running_marker(app_data_dir);
    Ok(recovered)
}

/// Merges the drafts of all windows into the snapshot of the main window, which is where they
/// are restored. The other windows are gone, so nothing would ever update their snapshots, and
/// a later crash would bring back old text.
fn take_over_snapshots(
    app_data_dir: &Path,
    files: Vec<PathBuf>,
    earlier: &mut EarlierSnapshots,
) -> Option<RecoverySnapshot> {
    *earlier = EarlierSnapshots::default();
    let mut merged = RecoverySnapshot {
        version: RECOVERY_FORMAT_VERSION,
        ..RecoverySnapshot::default()
    };
    let main_file = snapshot_path(app_data_dir);
    for file in files {
        match fs_util::read_json::<RecoverySnapshot>(&file) {
            Ok(Some(snapshot)) if !snapshot.tabs.is_empty() => {
                merged.active_tab_id = merged.active_tab_id.or(snapshot.active_tab_id);
                for tab in snapshot.tabs {
                    // The same draft is there twice if the last take-over was interrupted.
                    if !merged.tabs.contains(&tab) {
                        merged.tabs.push(tab);
                    }
                }
                if file != main_file {
                    earlier.obsolete.push(file);
                }
            }
            Ok(_) => {
                let _ = fs_util::remove_if_exists(&file);
            }
            // Another program is using it. The drafts in it may be fine.
            Err(_) => earlier.unread.push(file),
        }
    }
    if merged.tabs.is_empty() {
        return None;
    }
    earlier.set_aside_unread();
    if !earlier.obsolete.is_empty()
        && !earlier.unread.contains(&main_file)
        && write_snapshot(&main_file, &merged).is_ok()
    {
        earlier.remove_obsolete();
    }
    Some(merged)
}

fn write_snapshot(file: &Path, snapshot: &RecoverySnapshot) -> Result<(), CoreError> {
    let json = serde_json::to_string_pretty(snapshot)?;
    fs_util::write_atomic(file, json.as_bytes())?;
    Ok(())
}

pub fn save_snapshot_for_window(
    app_data_dir: &Path,
    earlier: &mut EarlierSnapshots,
    window_label: &str,
    mut snapshot: RecoverySnapshot,
) -> Result<(), CoreError> {
    earlier.set_aside_unread();
    if !marker_path(app_data_dir).exists() {
        write_running_marker(app_data_dir)?;
    }
    let snapshot_file = snapshot_path_for_window(app_data_dir, window_label);
    if earlier.unread.contains(&snapshot_file) {
        return Err(CoreError::InvalidInput(
            "Another program is using the Recovery Cache.".to_string(),
        ));
    }
    if snapshot.tabs.is_empty() {
        fs_util::remove_if_exists(&snapshot_file)?;
    } else {
        snapshot.version = RECOVERY_FORMAT_VERSION;
        write_snapshot(&snapshot_file, &snapshot)?;
    }
    // A new window can have the same label as one from before, and then owns the file now.
    earlier.obsolete.retain(|file| *file != snapshot_file);
    if snapshot_file == snapshot_path(app_data_dir) {
        earlier.remove_obsolete();
    }
    Ok(())
}

pub fn clear_snapshot_for_window(
    app_data_dir: &Path,
    earlier: &mut EarlierSnapshots,
    window_label: &str,
) -> Result<(), CoreError> {
    earlier.set_aside_unread();
    let snapshot_file = snapshot_path_for_window(app_data_dir, window_label);
    if earlier.unread.contains(&snapshot_file) {
        return Ok(());
    }
    Ok(fs_util::remove_if_exists(&snapshot_file)?)
}

pub fn clear_snapshot(
    app_data_dir: &Path,
    earlier: &mut EarlierSnapshots,
) -> Result<(), CoreError> {
    earlier.set_aside_unread();
    remove_all_snapshots(app_data_dir, &earlier.unread)
}

pub fn mark_clean_shutdown(
    app_data_dir: &Path,
    earlier: &mut EarlierSnapshots,
) -> Result<(), CoreError> {
    earlier.set_aside_unread();
    // Without the marker, a snapshot that could not be deleted is not offered either.
    let snapshots = remove_all_snapshots(app_data_dir, &earlier.unread);
    if !earlier.unread.is_empty() {
        // Still locked. Only the marker makes the next start look at them.
        return snapshots;
    }
    fs_util::remove_if_exists(&marker_path(app_data_dir))?;
    snapshots
}
