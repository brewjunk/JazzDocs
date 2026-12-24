pub mod core;

use core::{AppCore, AppPreferences, MarkdownDocument, RecentDocument, Theme};
use std::path::PathBuf;
use tauri::{Manager, State};

#[tauri::command]
fn get_preferences(core: State<'_, AppCore>) -> Result<AppPreferences, String> {
    core.get_preferences().map_err(|e| e.to_string())
}

#[tauri::command]
fn set_theme(core: State<'_, AppCore>, theme: Theme) -> Result<AppPreferences, String> {
    core.set_theme(theme).map_err(|e| e.to_string())
}

#[tauri::command]
fn list_recent_documents(core: State<'_, AppCore>) -> Result<Vec<RecentDocument>, String> {
    core.list_recent_documents().map_err(|e| e.to_string())
}

#[tauri::command]
fn create_markdown_document(core: State<'_, AppCore>) -> MarkdownDocument {
    core.create_markdown_document()
}

#[tauri::command]
fn open_markdown_document(
    core: State<'_, AppCore>,
    path: String,
) -> Result<MarkdownDocument, String> {
    core.open_markdown_document(&PathBuf::from(path))
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn save_markdown_document(
    core: State<'_, AppCore>,
    path: String,
    content: String,
) -> Result<MarkdownDocument, String> {
    core.save_markdown_document(&PathBuf::from(path), &content)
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
            let core = AppCore::new(app_data_dir)?;
            app.manage(core);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_preferences,
            set_theme,
            list_recent_documents,
            create_markdown_document,
            open_markdown_document,
            save_markdown_document,
        ])
        .run(tauri::generate_context!())
        .expect("error while running JazzDocs");
}
