//! The page that the user was on last in each **PDF Document**, to return to it when the
//! **PDF Document** is opened again. This is a support file, so problems with it never get in the
//! way of a **Document**.

use crate::core::CoreError;
use crate::fs_util;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

const MAX_LAST_PAGES: usize = 200;

#[derive(Debug, Serialize, Deserialize)]
struct LastPage {
    path: String,
    /// Counts from 1.
    page: usize,
}

fn last_pages_path(app_data_dir: &Path) -> PathBuf {
    app_data_dir.join("last_pages.json")
}

pub(crate) fn find(app_data_dir: &Path, path: &str) -> Option<usize> {
    let stored: Vec<LastPage> = fs_util::read_json(&last_pages_path(app_data_dir)).ok()??;
    stored
        .into_iter()
        .find(|entry| fs_util::paths_equal(&entry.path, path))
        .map(|entry| entry.page)
}

/// Puts the **PDF Document** first, so that the one used longest ago is the one to go. Nothing
/// else may write the file meanwhile. Fails if the file cannot be read right now, because writing
/// it would lose the other entries.
pub(crate) fn store(app_data_dir: &Path, path: String, page: usize) -> Result<(), CoreError> {
    let file = last_pages_path(app_data_dir);
    let mut stored: Vec<LastPage> = fs_util::read_json(&file)?.unwrap_or_default();
    stored.retain(|entry| !fs_util::paths_equal(&entry.path, &path));
    stored.insert(0, LastPage { path, page });
    stored.truncate(MAX_LAST_PAGES);
    fs_util::write_atomic(&file, &serde_json::to_vec_pretty(&stored)?)?;
    Ok(())
}
