pub mod core;

use core::{AppCore, AppPreferences, MarkdownDocument, RecentDocument, SessionState, Theme};
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tauri::{Emitter, Manager, State, WebviewUrl, WebviewWindowBuilder};

static NEXT_WINDOW_ID: AtomicUsize = AtomicUsize::new(2);

#[tauri::command]
fn get_preferences(core: State<'_, Arc<AppCore>>) -> Result<AppPreferences, String> {
    core.get_preferences().map_err(|e| e.to_string())
}

#[tauri::command]
fn set_theme(core: State<'_, Arc<AppCore>>, theme: Theme) -> Result<AppPreferences, String> {
    core.set_theme(theme).map_err(|e| e.to_string())
}

#[tauri::command]
fn set_reopen_last_session(
    core: State<'_, Arc<AppCore>>,
    enabled: bool,
) -> Result<AppPreferences, String> {
    core.set_reopen_last_session(enabled)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn get_session(core: State<'_, Arc<AppCore>>) -> Result<SessionState, String> {
    core.get_session().map_err(|e| e.to_string())
}

#[tauri::command]
fn save_session(
    core: State<'_, Arc<AppCore>>,
    open_paths: Vec<String>,
    active_path: Option<String>,
) -> Result<SessionState, String> {
    core.save_session(open_paths, active_path)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn list_recent_documents(core: State<'_, Arc<AppCore>>) -> Result<Vec<RecentDocument>, String> {
    core.list_recent_documents().map_err(|e| e.to_string())
}

#[tauri::command]
fn create_markdown_document(core: State<'_, Arc<AppCore>>) -> MarkdownDocument {
    core.create_markdown_document()
}

#[tauri::command]
fn open_markdown_document(
    core: State<'_, Arc<AppCore>>,
    path: String,
) -> Result<MarkdownDocument, String> {
    core.open_markdown_document(&PathBuf::from(path))
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn save_markdown_document(
    core: State<'_, Arc<AppCore>>,
    path: String,
    content: String,
) -> Result<MarkdownDocument, String> {
    core.save_markdown_document(&PathBuf::from(path), &content)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn unwatch_markdown_document(core: State<'_, Arc<AppCore>>, path: String) {
    core.unwatch_markdown_document(&PathBuf::from(path));
}

#[tauri::command]
fn open_new_window(app: tauri::AppHandle) -> Result<(), String> {
    let id = NEXT_WINDOW_ID.fetch_add(1, Ordering::Relaxed);
    let label = format!("window-{id}");
    WebviewWindowBuilder::new(&app, label, WebviewUrl::App("index.html?newWindow=1".into()))
        .title("JazzDocs")
        .inner_size(1120.0, 760.0)
        .min_inner_size(640.0, 420.0)
        .decorations(false)
        .resizable(true)
        .build()
        .map(|_| ())
        .map_err(|e| e.to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let app_data_dir = app
                .path()
                .app_data_dir()
                .map_err(|e| std::io::Error::other(e.to_string()))?;
            let core = Arc::new(AppCore::new(app_data_dir)?);
            app.manage(Arc::clone(&core));

            let handle = app.handle().clone();
            std::thread::spawn(move || loop {
                std::thread::sleep(Duration::from_millis(500));
                for change in core.poll_external_changes() {
                    let _ = handle.emit("markdown-external-change", &change);
                }
            });

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_preferences,
            set_theme,
            set_reopen_last_session,
            get_session,
            save_session,
            list_recent_documents,
            create_markdown_document,
            open_markdown_document,
            save_markdown_document,
            unwatch_markdown_document,
            open_new_window,
        ])
        .run(tauri::generate_context!())
        .expect("error while running JazzDocs");
}
