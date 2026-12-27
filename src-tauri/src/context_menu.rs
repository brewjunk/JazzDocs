//! Adds one entry of the app to the right-click menu that WebView2 shows. The menu itself stays the
//! one of WebView2, so that copying, pasting and spelling suggestions keep working.

use serde::Deserialize;
use std::collections::HashMap;
use std::sync::{Arc, Mutex, PoisonError};
use tauri::{Emitter, Manager, WebviewWindow};
use webview2_com::Microsoft::Web::WebView2::Win32::*;
use webview2_com::{take_pwstr, ContextMenuRequestedEventHandler, CustomItemSelectedEventHandler};
use windows::core::{Interface, HSTRING, PWSTR};
use windows::Win32::System::Com::IStream;

/// What a window gets when the user picks its entry.
const SELECTED_EVENT: &str = "context-menu-item";
/// The first of the entries for developers, which stay last.
const TOOL_ENTRIES: [&str; 2] = ["moreTools", "inspectElement"];

#[derive(Debug, Clone, Deserialize)]
pub struct ContextMenuItem {
    label: String,
    checked: bool,
}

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
        // SAFETY: Tauri runs this on the UI thread that owns the WebView2 objects, and WebView2
        // calls the handlers on that thread, too.
        let connected = unsafe {
            connect(&webview.controller(), &webview.environment(), target, shared)
        };
        if let Err(err) = connected {
            // Older WebView2 versions have no such menu. The app has the same switch elsewhere.
            eprintln!("Right-click menu entry is not available: {err}");
        }
    })
}

unsafe fn connect(
    controller: &ICoreWebView2Controller,
    environment: &ICoreWebView2Environment,
    window: WebviewWindow,
    shared: SharedItem,
) -> windows::core::Result<()> {
    let webview: ICoreWebView2_11 = controller.CoreWebView2()?.cast()?;
    let environment: ICoreWebView2Environment9 = environment.cast()?;
    let mut token = 0;
    webview.add_ContextMenuRequested(
        &ContextMenuRequestedEventHandler::create(Box::new(move |_, args| {
            let item = shared.lock().unwrap_or_else(PoisonError::into_inner).clone();
            if let (Some(args), Some(item)) = (args, item) {
                insert(&args.MenuItems()?, &environment, &window, &item)?;
            }
            Ok(())
        })),
        &mut token,
    )
}

unsafe fn insert(
    entries: &ICoreWebView2ContextMenuItemCollection,
    environment: &ICoreWebView2Environment9,
    window: &WebviewWindow,
    item: &ContextMenuItem,
) -> windows::core::Result<()> {
    let entry = environment.CreateContextMenuItem(
        &HSTRING::from(item.label.as_str()),
        None::<&IStream>,
        COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND_CHECK_BOX,
    )?;
    entry.SetIsChecked(item.checked)?;
    let window = window.clone();
    let mut token = 0;
    entry.add_CustomItemSelected(
        &CustomItemSelectedEventHandler::create(Box::new(move |_, _| {
            let _ = window.emit_to(window.label(), SELECTED_EVENT, ());
            Ok(())
        })),
        &mut token,
    )?;

    let mut count = 0;
    entries.Count(&mut count)?;
    let mut position = count;
    for index in 0..count {
        let mut name = PWSTR::null();
        entries.GetValueAtIndex(index)?.Name(&mut name)?;
        let name = take_pwstr(name);
        if TOOL_ENTRIES.contains(&name.as_str()) {
            position = index;
            break;
        }
    }
    entries.InsertValueAtIndex(position, &entry)?;
    if position < count {
        let separator = environment.CreateContextMenuItem(
            &HSTRING::new(),
            None::<&IStream>,
            COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND_SEPARATOR,
        )?;
        entries.InsertValueAtIndex(position + 1, &separator)?;
    }
    Ok(())
}
