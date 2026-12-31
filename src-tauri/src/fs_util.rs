use serde::de::DeserializeOwned;
use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime};

static TEMP_NONCE: AtomicU64 = AtomicU64::new(1);

/// Characters of the target's name used in a temporary name. Windows allows 255 per name,
/// and the rest of the temporary name has to fit as well.
const MAX_TEMP_STEM_CHARS: usize = 100;

/// Waits between attempts to use a file that a virus scanner or sync client holds open.
const LOCK_RETRY_DELAYS_MS: [u64; 5] = [10, 20, 40, 80, 160];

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

/// Where the files that come with the app can be: beside it, or where the `.deb` puts them.
pub fn resource_dirs() -> Vec<PathBuf> {
    let Some(exe_dir) = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(Path::to_path_buf))
    else {
        return Vec::new();
    };
    let mut dirs = vec![exe_dir.clone(), exe_dir.join("resources")];
    if cfg!(not(windows)) {
        dirs.push(exe_dir.join("../lib/JazzDocs"));
    }
    dirs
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
    let file_name: String = file_name.chars().take(MAX_TEMP_STEM_CHARS).collect();
    parent_dir.join(format!(".{file_name}.{label}-{nanos}-{seq}.tmp"))
}

/// Atomically writes `bytes` to `target` via a sibling temporary file and rename.
pub fn write_atomic(target: &Path, bytes: &[u8]) -> io::Result<()> {
    replace_file(target, bytes, false)
}

/// Like [`write_atomic`], and also makes sure the bytes are on disk before they replace the
/// previous version, so that a power cut cannot leave an empty **Document** behind.
pub fn write_document_atomic(target: &Path, bytes: &[u8]) -> io::Result<()> {
    replace_file(target, bytes, true)
}

/// Rejects replacing a read-only file, which writing in place would never have allowed.
pub fn check_not_readonly(target: &Path) -> io::Result<()> {
    if fs::metadata(target).is_ok_and(|metadata| metadata.permissions().readonly()) {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            format!("{} is read-only", target.display()),
        ));
    }
    Ok(())
}

/// Writes `bytes` to a new file and flushes it to disk (`sync_all`).
pub fn write_synced_file(path: &Path, bytes: &[u8]) -> io::Result<()> {
    write_new_file(path, bytes, true)
}

fn replace_file(target: &Path, bytes: &[u8], sync: bool) -> io::Result<()> {
    if let Some(parent) = target.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent)?;
        }
    }
    check_not_readonly(target)?;
    let tmp_path = temp_sibling_path(target, "jazzdocs");
    let result = write_new_file(&tmp_path, bytes, sync)
        .and_then(|()| rename_over(&tmp_path, target));
    if result.is_err() {
        let _ = fs::remove_file(&tmp_path);
    }
    result
}

/// Moves a finished temporary file over `target`, waiting out a short lock by another program.
pub fn rename_over(tmp_path: &Path, target: &Path) -> io::Result<()> {
    retry_while_locked(|| fs::rename(tmp_path, target))
}

fn write_new_file(path: &Path, bytes: &[u8], sync: bool) -> io::Result<()> {
    let mut file = fs::File::create(path)?;
    file.write_all(bytes)?;
    if sync {
        file.sync_all()?;
    }
    Ok(())
}

/// Reads text, waiting out a short lock by another program.
pub fn read_to_string(path: &Path) -> io::Result<String> {
    retry_while_locked(|| fs::read_to_string(path))
}

/// Tells whether a file has been written to without reading it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FileStamp {
    modified: Option<SystemTime>,
    pub len: u64,
}

impl FileStamp {
    /// Whether a later write is sure to give the file another stamp. File clocks tick slowly, on
    /// some drives every two seconds, so two quick writes can have the same time.
    pub fn is_settled(&self) -> bool {
        self.modified
            .and_then(|modified| modified.elapsed().ok())
            .is_some_and(|age| age > Duration::from_secs(2))
    }
}

pub fn read_file_stamp(path: &Path) -> Option<FileStamp> {
    let meta = fs::metadata(path).ok()?;
    Some(FileStamp {
        modified: meta.modified().ok(),
        len: meta.len(),
    })
}

/// Deletes the file if there is one, waiting out a short lock by another program.
pub fn remove_if_exists(path: &Path) -> io::Result<()> {
    match retry_while_locked(|| fs::remove_file(path)) {
        Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(()),
        result => result,
    }
}

/// Reads a JSON support file. A missing or damaged file gives `None`. An error means that the
/// file may well be fine but cannot be read right now, so it must not be replaced or deleted.
pub fn read_json<T: DeserializeOwned>(path: &Path) -> io::Result<Option<T>> {
    match retry_while_locked(|| fs::read(path)) {
        Ok(bytes) => Ok(serde_json::from_slice(&bytes).ok()),
        Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(err) => Err(err),
    }
}

/// Repeats `attempt` while another program has the file open for a moment.
pub fn retry_while_locked<T>(attempt: impl Fn() -> io::Result<T>) -> io::Result<T> {
    for delay in LOCK_RETRY_DELAYS_MS {
        match attempt() {
            Err(err) if is_transient_lock(&err) => {
                std::thread::sleep(Duration::from_millis(delay));
            }
            result => return result,
        }
    }
    attempt()
}

/// Access denied, sharing violation and lock violation: what Windows reports while another
/// process has the file open.
fn is_transient_lock(err: &io::Error) -> bool {
    cfg!(windows) && matches!(err.raw_os_error(), Some(5 | 32 | 33))
}
