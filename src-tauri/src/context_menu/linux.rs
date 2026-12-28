//! WebKitGTK shows its own right-click menu, which has no entry of the app yet.

use super::ContextMenuItem;
use tauri::WebviewWindow;

#[derive(Default)]
pub struct ContextMenuItems;

/// Does nothing. The app has the same switch elsewhere.
pub fn set_item(_window: &WebviewWindow, _item: Option<ContextMenuItem>) -> tauri::Result<()> {
    Ok(())
}
