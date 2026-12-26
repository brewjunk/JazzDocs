use jazzdocs_lib::ipc_validation::strip_windows_verbatim_prefix;
use std::path::PathBuf;
use tempfile::TempDir;

/// The directory as the app reports it. Windows may hand out a temporary directory by its short
/// name (`RUNNER~1`), while the app always resolves the long one.
pub fn canonical_path(dir: &TempDir) -> PathBuf {
    strip_windows_verbatim_prefix(
        std::fs::canonicalize(dir.path()).expect("canonicalize temp dir"),
    )
}
