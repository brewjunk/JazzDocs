//! Adds one entry of the app to the right-click menu that WebKitGTK shows. The menu itself stays the
//! one of WebKitGTK, so that copying and pasting keep working.

use super::{ContextMenuItem, SELECTED_EVENT};
use gio::prelude::*;
use std::collections::HashMap;
use std::sync::{Arc, Mutex, PoisonError};
use tauri::{Emitter, Manager, WebviewWindow};
use webkit2gtk::{
    ContextMenu, ContextMenuAction, ContextMenuExt, ContextMenuItem as MenuEntry,
    ContextMenuItemExt, WebViewExt,
};

type SharedItem = Arc<Mutex<Option<ContextMenuItem>>>;

/// The entry of each window, by window label.
#[derive(Default)]
pub struct ContextMenuItems(Mutex<HashMap<String, SharedItem>>);

/// Sets the entry of this window, or removes it. The first call connects the window's menu.
pub fn set_item(window: &WebviewWindow, item: Option<ContextMenuItem>) -> tauri::Result<()> {
    let items = window.state::<ContextMenuItems>();
    let mut items = items.0.lock().unwrap_or_else(PoisonError::into_inner);
    if let Some(shared) = items.get(window.label()) {
        *shared.lock().unwrap_or_else(PoisonError::into_inner) = item;
        return Ok(());
    }
    let shared: SharedItem = Arc::new(Mutex::new(item));
    items.insert(window.label().to_string(), Arc::clone(&shared));
    drop(items);

    let target = window.clone();
    window.with_webview(move |webview| {
        webview.inner().connect_context_menu(move |_, menu, _, _| {
            let item = shared.lock().unwrap_or_else(PoisonError::into_inner).clone();
            if let Some(item) = item {
                insert(menu, &target, &item);
            }
            // The menu is shown as usual.
            false
        });
    })
}

fn insert(menu: &ContextMenu, window: &WebviewWindow, item: &ContextMenuItem) {
    // An action with a boolean state gets a check mark.
    let action = gio::SimpleAction::new_stateful("jazzdocs-switch", None, &item.checked.to_variant());
    let window = window.clone();
    action.connect_activate(move |_, _| {
        let _ = window.emit_to(window.label(), SELECTED_EVENT, ());
    });
    let entry = MenuEntry::from_gaction(&action, &item.label, None);

    // The entry for developers stays last.
    let entries = menu.items();
    let tools = entries
        .iter()
        .position(|entry| entry.stock_action() == ContextMenuAction::InspectElement);
    match tools {
        Some(position) => {
            menu.insert(&entry, position as i32);
            menu.insert(&MenuEntry::new_separator(), position as i32 + 1);
        }
        None => {
            if !entries.is_empty() {
                menu.append(&MenuEntry::new_separator());
            }
            menu.append(&entry);
        }
    }
}
