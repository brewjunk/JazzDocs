//! The desktop on Linux. Nothing is connected yet, so every request says so.

use super::{DesktopAdapter, PrintOutcome};
use crate::core::CoreError;
use crate::pdf::PrintJob;
use std::path::Path;

pub struct LinuxDesktopAdapter;

fn not_supported<T>(action: &str) -> Result<T, CoreError> {
    Err(CoreError::Desktop(format!(
        "{action} is not supported on Linux yet"
    )))
}

impl DesktopAdapter for LinuxDesktopAdapter {
    fn print_document(&self, job: &PrintJob) -> Result<PrintOutcome, CoreError> {
        not_supported(&format!("Printing '{}'", job.title()))
    }

    fn share_via_default_mail(&self, path: &Path, _subject: &str) -> Result<Option<String>, CoreError> {
        not_supported(&format!("Sharing '{}' via default mail", path.display()))
    }

    fn copy_file_to_clipboard(&self, path: &Path) -> Result<(), CoreError> {
        not_supported(&format!("Copying '{}' to the clipboard", path.display()))
    }

    fn open_url_in_browser(&self, url: &str) -> Result<(), CoreError> {
        not_supported(&format!("Opening '{url}' in the browser"))
    }

    fn open_default_apps_settings(&self) -> Result<(), CoreError> {
        not_supported("Setting the default app")
    }

    fn opens_with_jazzdocs(&self, extension: &str) -> Result<bool, CoreError> {
        not_supported(&format!("Finding the default app for '{extension}'"))
    }

    fn reveal_in_explorer(&self, path: &Path) -> Result<(), CoreError> {
        not_supported(&format!("Showing '{}' in the file manager", path.display()))
    }
}
