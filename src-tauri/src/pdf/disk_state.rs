//! Tells whether a **PDF Document** on disk is still the one that was opened.

use crate::core::CoreError;
use crate::overlay::sha256_file;
use std::fs;
use std::path::Path;
use std::time::SystemTime;

/// From this size on, an unchanged stamp is trusted without reading the document again.
const TRUST_STAMP_FROM_BYTES: u64 = 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct FileStamp {
    modified: Option<SystemTime>,
    len: u64,
}

pub(super) fn read_file_stamp(path: &Path) -> Option<FileStamp> {
    let meta = fs::metadata(path).ok()?;
    Some(FileStamp {
        modified: meta.modified().ok(),
        len: meta.len(),
    })
}

/// Must be recorded before the document is loaded, so that a change in between is noticed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct DiskState {
    /// Unknown until it is needed, so that opening a large document does not wait for it.
    pub(super) sha256: Option<String>,
    pub(super) stamp: Option<FileStamp>,
}

impl DiskState {
    pub(super) fn of_stamp(stamp: Option<FileStamp>) -> Self {
        Self {
            sha256: None,
            stamp,
        }
    }

    pub(super) fn read(path: &Path) -> Result<Self, CoreError> {
        let stamp = read_file_stamp(path);
        Ok(Self {
            sha256: Some(sha256_file(path)?),
            stamp,
        })
    }

    /// Compares with the document at `path`. Returns its present state if it still has the same
    /// content, and `None` if it has changed.
    pub(super) fn check(&self, path: &Path) -> Result<Option<Self>, CoreError> {
        let stamp = fs::metadata(path).map(|_| read_file_stamp(path))?;
        let has_same_stamp = stamp.is_some() && stamp == self.stamp;
        let is_large = stamp.is_some_and(|stamp| stamp.len >= TRUST_STAMP_FROM_BYTES);
        match &self.sha256 {
            Some(_) if has_same_stamp && is_large => Ok(Some(self.clone())),
            Some(known) => {
                let current = Self::read(path)?;
                Ok((current.sha256.as_ref() == Some(known)).then_some(current))
            }
            None if has_same_stamp => {
                let current = Self::read(path)?;
                // The hash only counts if the document was not replaced while it was read.
                let is_settled = read_file_stamp(path) == self.stamp && current.stamp == self.stamp;
                Ok(is_settled.then_some(current))
            }
            None => Ok(None),
        }
    }
}
