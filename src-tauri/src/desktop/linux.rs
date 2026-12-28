//! Links, folders and the trash on Linux. Printing, sharing and default apps are not connected yet.

use super::{DesktopAdapter, PrintOutcome};
use crate::core::CoreError;
use crate::pdf::PrintJob;
use gio::prelude::*;
use std::path::Path;

/// Starting a file manager that is not running yet can take a while.
const FILE_MANAGER_TIMEOUT_MS: i32 = 10_000;

pub struct LinuxDesktopAdapter;

fn not_supported<T>(action: &str) -> Result<T, CoreError> {
    Err(CoreError::Desktop(format!(
        "{action} is not supported on Linux yet"
    )))
}

/// Opens a link or `file://` address in the app that the user has chosen for it.
fn open_uri(uri: &str) -> Result<(), CoreError> {
    gio::AppInfo::launch_default_for_uri(uri, gio::AppLaunchContext::NONE)
        .map_err(|e| CoreError::Desktop(format!("Failed to open {uri}: {e}")))
}

/// Asks the file manager to open the folder of a file and select it.
fn select_in_file_manager(path: &Path) -> Result<(), gio::glib::Error> {
    let uri = gio::File::for_path(path).uri();
    let startup_id = "";
    gio::bus_get_sync(gio::BusType::Session, gio::Cancellable::NONE)?.call_sync(
        Some("org.freedesktop.FileManager1"),
        "/org/freedesktop/FileManager1",
        "org.freedesktop.FileManager1",
        "ShowItems",
        Some(&(vec![uri.as_str()], startup_id).to_variant()),
        None,
        gio::DBusCallFlags::NONE,
        FILE_MANAGER_TIMEOUT_MS,
        gio::Cancellable::NONE,
    )?;
    Ok(())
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
        open_uri(url)
    }

    fn open_default_apps_settings(&self) -> Result<(), CoreError> {
        not_supported("Setting the default app")
    }

    fn opens_with_jazzdocs(&self, extension: &str) -> Result<bool, CoreError> {
        not_supported(&format!("Finding the default app for '{extension}'"))
    }

    fn reveal_in_explorer(&self, path: &Path) -> Result<(), CoreError> {
        // Not every file manager can select a file. Its folder is the next best thing.
        select_in_file_manager(path).or_else(|_| match path.parent() {
            Some(folder) => self.open_folder_in_explorer(folder),
            None => Ok(()),
        })
    }

    fn open_folder_in_explorer(&self, path: &Path) -> Result<(), CoreError> {
        open_uri(&gio::File::for_path(path).uri())
    }

    fn move_to_recycle_bin(&self, path: &Path) -> Result<(), CoreError> {
        gio::File::for_path(path).trash(gio::Cancellable::NONE).map_err(|e| {
            CoreError::Desktop(format!("Failed to move {} to the trash: {e}", path.display()))
        })
    }
}
