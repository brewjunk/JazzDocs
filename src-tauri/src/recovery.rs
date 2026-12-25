use crate::core::CoreError;
use crate::overlay::PdfOverlayData;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

pub const RECOVERY_FORMAT_VERSION: u32 = 1;

static TEMP_NONCE: AtomicU64 = AtomicU64::new(1);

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

fn write_atomic(target: &Path, bytes: &[u8]) -> Result<(), CoreError> {
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent)?;
    }
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let seq = TEMP_NONCE.fetch_add(1, Ordering::Relaxed);
    let file_name = target
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("recovery");
    let tmp_path = target.with_file_name(format!("{file_name}.tmp.{nanos}.{seq}"));
    fs::write(&tmp_path, bytes)?;
    if let Err(err) = fs::rename(&tmp_path, target) {
        let _ = fs::remove_file(&tmp_path);
        return Err(CoreError::Io(err));
    }
    Ok(())
}

fn remove_if_exists(path: &Path) -> Result<(), CoreError> {
    if path.exists() {
        fs::remove_file(path)?;
    }
    Ok(())
}

fn write_running_marker(app_data_dir: &Path) -> Result<(), CoreError> {
    let marker = marker_path(app_data_dir);
    let payload = format!("pid={}\n", std::process::id());
    write_atomic(&marker, payload.as_bytes())
}

pub fn begin_session(app_data_dir: &Path) -> Result<Option<RecoverySnapshot>, CoreError> {
    let marker = marker_path(app_data_dir);
    let snapshot_file = snapshot_path(app_data_dir);
    let had_unclean_exit = marker.exists();

    let recovered = if had_unclean_exit && snapshot_file.exists() {
        match fs::read_to_string(&snapshot_file)
            .ok()
            .and_then(|raw| serde_json::from_str::<RecoverySnapshot>(&raw).ok())
        {
            Some(snapshot) if !snapshot.tabs.is_empty() => Some(snapshot),
            _ => {
                let _ = remove_if_exists(&snapshot_file);
                None
            }
        }
    } else {
        if !had_unclean_exit {
            let _ = remove_if_exists(&snapshot_file);
        }
        None
    };

    write_running_marker(app_data_dir)?;
    Ok(recovered)
}

pub fn save_snapshot(
    app_data_dir: &Path,
    mut snapshot: RecoverySnapshot,
) -> Result<(), CoreError> {
    if !marker_path(app_data_dir).exists() {
        write_running_marker(app_data_dir)?;
    }
    let snapshot_file = snapshot_path(app_data_dir);
    if snapshot.tabs.is_empty() {
        return remove_if_exists(&snapshot_file);
    }
    snapshot.version = RECOVERY_FORMAT_VERSION;
    let json = serde_json::to_string_pretty(&snapshot)?;
    write_atomic(&snapshot_file, json.as_bytes())
}

pub fn clear_snapshot(app_data_dir: &Path) -> Result<(), CoreError> {
    remove_if_exists(&snapshot_path(app_data_dir))
}

pub fn mark_clean_shutdown(app_data_dir: &Path) -> Result<(), CoreError> {
    remove_if_exists(&snapshot_path(app_data_dir))?;
    remove_if_exists(&marker_path(app_data_dir))?;
    Ok(())
}
