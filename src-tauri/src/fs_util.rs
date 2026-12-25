use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

static TEMP_NONCE: AtomicU64 = AtomicU64::new(1);

/// Normalizes a path string for cross-source equality/deduplication.
/// On Windows, normalizes `/` to `\` and ASCII-lowercases.
pub fn normalize_path_key(path: &str) -> String {
    if cfg!(windows) {
        path.replace('/', "\\").to_ascii_lowercase()
    } else {
        path.to_string()
    }
}

pub fn paths_equal(a: &str, b: &str) -> bool {
    normalize_path_key(a) == normalize_path_key(b)
}

/// Builds a unique sibling temporary path next to `target` using a timestamp
/// and monotonic sequence counter so concurrent writers never collide.
pub fn temp_sibling_path(target: &Path, label: &str) -> PathBuf {
    let parent_dir = target.parent().unwrap_or_else(|| Path::new("."));
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let seq = TEMP_NONCE.fetch_add(1, Ordering::Relaxed);
    let file_name = target
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or(label);
    parent_dir.join(format!(".{file_name}.{label}-{nanos}-{seq}.tmp"))
}

/// Atomically writes `bytes` to `target` via a sibling temporary file and rename.
pub fn write_atomic(target: &Path, bytes: &[u8]) -> io::Result<()> {
    if let Some(parent) = target.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent)?;
        }
    }
    let tmp_path = temp_sibling_path(target, "jazzdocs");
    fs::write(&tmp_path, bytes)?;
    if let Err(err) = fs::rename(&tmp_path, target) {
        let _ = fs::remove_file(&tmp_path);
        return Err(err);
    }
    Ok(())
}
