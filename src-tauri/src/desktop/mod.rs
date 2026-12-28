//! What JazzDocs asks of the desktop it runs on. Each system has its own file and adapter.

use crate::core::CoreError;
use crate::pdf::PrintJob;
use std::path::Path;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PrintOutcome {
    Printed,
    /// The user closed the print dialog.
    Cancelled,
}

pub trait DesktopAdapter: Send + Sync {
    fn print_document(&self, job: &PrintJob) -> Result<PrintOutcome, CoreError>;
    fn share_via_default_mail(&self, path: &Path, subject: &str) -> Result<Option<String>, CoreError>;
    fn copy_file_to_clipboard(&self, path: &Path) -> Result<(), CoreError>;
    fn open_url_in_browser(&self, url: &str) -> Result<(), CoreError>;
    /// Opens the setting for the default app. On systems without such a page, JazzDocs becomes the
    /// default app at once.
    fn open_default_apps_settings(&self) -> Result<(), CoreError>;
    /// Whether the system opens files with this extension, such as `.pdf`, with JazzDocs. It counts
    /// as no when the system cannot name the app.
    fn opens_with_jazzdocs(&self, extension: &str) -> Result<bool, CoreError>;
    fn reveal_in_explorer(&self, path: &Path) -> Result<(), CoreError>;
    fn open_folder_in_explorer(&self, path: &Path) -> Result<(), CoreError> {
        self.reveal_in_explorer(path)
    }
    fn move_to_recycle_bin(&self, path: &Path) -> Result<(), CoreError> {
        Err(CoreError::Desktop(format!(
            "Moving '{}' to the Recycle Bin is not supported on this system",
            path.display()
        )))
    }
}

#[cfg(windows)]
mod windows;
#[cfg(windows)]
pub use self::windows::{default_apps_settings_uri, is_jazzdocs, WindowsDesktopAdapter};
#[cfg(windows)]
pub use self::windows::WindowsDesktopAdapter as SystemDesktopAdapter;

#[cfg(not(windows))]
mod linux;
#[cfg(not(windows))]
pub use self::linux::LinuxDesktopAdapter as SystemDesktopAdapter;
