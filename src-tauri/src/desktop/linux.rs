//! Links, folders, the trash and the default app on Linux. Printing and sharing are left out for
//! now, and the interface does not offer them.

use super::{DesktopAdapter, PrintOutcome};
use crate::core::CoreError;
use crate::pdf::PrintJob;
use gio::prelude::*;
use std::path::Path;

/// Starting a file manager that is not running yet can take a while.
const FILE_MANAGER_TIMEOUT_MS: i32 = 10_000;

/// The menu entry that the `.deb` installs. Its name comes from `productName`.
const DESKTOP_ENTRY: &str = "JazzDocs.desktop";
const DOCUMENT_TYPES: [&str; 2] = ["application/pdf", "text/markdown"];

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
        let jazzdocs = gio::AppInfo::all()
            .into_iter()
            .find(|app| app.id().as_deref() == Some(DESKTOP_ENTRY))
            .ok_or_else(|| {
                CoreError::Desktop("Install JazzDocs before you make it the default app.".into())
            })?;
        for document_type in DOCUMENT_TYPES {
            jazzdocs.set_as_default_for_type(document_type).map_err(|e| {
                CoreError::Desktop(format!("Failed to set the default app for {document_type}: {e}"))
            })?;
        }
        Ok(())
    }

    fn opens_with_jazzdocs(&self, extension: &str) -> Result<bool, CoreError> {
        let (document_type, _) = gio::content_type_guess(Some(format!("a{extension}")), None::<&[u8]>);
        let app = gio::AppInfo::default_for_type(&document_type, false);
        Ok(app.and_then(|app| app.id()).as_deref() == Some(DESKTOP_ENTRY))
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
