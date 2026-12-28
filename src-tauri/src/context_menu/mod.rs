//! The entry of the app in the right-click menu. Each system has its own file.

use serde::Deserialize;

/// What a window gets when the user picks its entry.
const SELECTED_EVENT: &str = "context-menu-item";

#[derive(Debug, Clone, Deserialize)]
pub struct ContextMenuItem {
    label: String,
    checked: bool,
}

#[cfg(windows)]
mod windows;
#[cfg(windows)]
pub use self::windows::{set_item, ContextMenuItems};

#[cfg(not(windows))]
mod linux;
#[cfg(not(windows))]
pub use self::linux::{set_item, ContextMenuItems};
