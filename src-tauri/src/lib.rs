mod context_menu;
pub mod core;
pub mod desktop;
pub mod fs_util;
pub mod ipc_validation;
mod last_pages;
pub mod launch;
pub mod local_image;
mod pdf_fonts;
pub mod markdown_pdf;
mod overlay;
pub mod pdf;
pub mod recovery;
pub mod templates;
pub mod webview_runtime;

use core::{
    AppCore, AppPreferences, CreateFromTemplateResult, MarkdownDocument, MarkdownPdfReport, MarkdownTemplateCatalog,
    MarkdownTemplateDraft, SaveTemplateResult,
    ExternalMarkdownChange, EmbedPdfResult, OpenPdfResponse, PrintPdfResult, PdfDocumentInfo, PdfEditedVersion, PdfOverlayData, PdfOverlaySnapshot, PdfPageDimension,
    PdfPageSpec, PdfSearchMatch, PdfTextBlock, PdfTextEdit, PdfTextSpan, RecentDocument,
    RecoverySnapshot, SaveMarkdownResult, SessionState, ShareDocumentRequest, ShareDocumentResponse, Theme,
};
use launch::{InstanceWindowAdapter, LaunchRouter, WindowInfo};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tauri::{Emitter, Manager, State, WebviewUrl, WebviewWindowBuilder};

static NEXT_WINDOW_ID: AtomicUsize = AtomicUsize::new(2);

/// Runs a command that reads or writes files, so that a slow disk never blocks the UI thread.
/// Commands may overlap. Where the order matters, `src/lib/orderedWrites.ts` sends the next one
/// only after the previous one has finished.
async fn run_blocking_core<T, F>(
    core: State<'_, Arc<AppCore>>,
    task_name: &'static str,
    f: F,
) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce(Arc<AppCore>) -> Result<T, String> + Send + 'static,
{
    let core = Arc::clone(core.inner());
    tauri::async_runtime::spawn_blocking(move || f(core))
        .await
        .map_err(|e| format!("{task_name} task failed: {e}"))?
}

#[tauri::command]
async fn get_preferences(core: State<'_, Arc<AppCore>>) -> Result<AppPreferences, String> {
    run_blocking_core(core, "Read preferences", move |core| {
        core.get_preferences().map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
async fn set_theme(core: State<'_, Arc<AppCore>>, theme: Theme) -> Result<AppPreferences, String> {
    run_blocking_core(core, "Save Theme", move |core| {
        core.set_theme(theme).map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
async fn set_reopen_last_session(
    core: State<'_, Arc<AppCore>>,
    enabled: bool,
) -> Result<AppPreferences, String> {
    run_blocking_core(core, "Save preferences", move |core| {
        core.set_reopen_last_session(enabled)
            .map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
async fn set_auto_save(
    core: State<'_, Arc<AppCore>>,
    enabled: bool,
) -> Result<AppPreferences, String> {
    run_blocking_core(core, "Save preferences", move |core| {
        core.set_auto_save(enabled).map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
async fn begin_recovery_session(
    core: State<'_, Arc<AppCore>>,
) -> Result<Option<RecoverySnapshot>, String> {
    run_blocking_core(core, "Read Recovery Cache", move |core| {
        core.begin_recovery_session().map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
async fn save_recovery_snapshot(
    window: tauri::Window,
    core: State<'_, Arc<AppCore>>,
    snapshot: RecoverySnapshot,
) -> Result<(), String> {
    run_blocking_core(core, "Save Recovery Cache", move |core| {
        core.save_recovery_snapshot_for_window(window.label(), snapshot)
            .map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
async fn clear_recovery_cache(core: State<'_, Arc<AppCore>>) -> Result<(), String> {
    run_blocking_core(core, "Clear Recovery Cache", move |core| {
        core.clear_recovery_cache().map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
async fn mark_clean_shutdown(
    app: tauri::AppHandle,
    window: tauri::Window,
    core: State<'_, Arc<AppCore>>,
) -> Result<(), String> {
    run_blocking_core(core, "Clean shutdown", move |core| {
        if app.webview_windows().len() <= 1 {
            core.mark_clean_shutdown().map_err(|e| e.to_string())
        } else {
            core.clear_recovery_snapshot_for_window(window.label())
                .map_err(|e| e.to_string())
        }
    })
    .await
}

#[tauri::command]
async fn get_session(core: State<'_, Arc<AppCore>>) -> Result<SessionState, String> {
    run_blocking_core(core, "Read Session", move |core| {
        core.get_session().map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
async fn save_session(
    core: State<'_, Arc<AppCore>>,
    session: SessionState,
) -> Result<SessionState, String> {
    run_blocking_core(core, "Save Session", move |core| {
        core.save_session(session).map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
async fn list_recent_documents(core: State<'_, Arc<AppCore>>) -> Result<Vec<RecentDocument>, String> {
    run_blocking_core(core, "Read recent Documents", move |core| {
        core.list_recent_documents().map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
async fn clear_recent_documents(core: State<'_, Arc<AppCore>>) -> Result<(), String> {
    run_blocking_core(core, "Clear recent Documents", move |core| {
        core.clear_recent_documents().map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
async fn get_last_page(
    core: State<'_, Arc<AppCore>>,
    path: String,
) -> Result<Option<usize>, String> {
    run_blocking_core(core, "Read last page", move |core| {
        Ok(core.get_last_page(&PathBuf::from(path)))
    })
    .await
}

#[tauri::command]
async fn save_last_page(
    core: State<'_, Arc<AppCore>>,
    path: String,
    page: usize,
) -> Result<(), String> {
    run_blocking_core(core, "Save last page", move |core| {
        core.save_last_page(&PathBuf::from(path), page)
            .map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
fn create_markdown_document(core: State<'_, Arc<AppCore>>) -> MarkdownDocument {
    core.create_markdown_document()
}

#[tauri::command]
async fn open_markdown_document(
    core: State<'_, Arc<AppCore>>,
    path: String,
) -> Result<MarkdownDocument, String> {
    run_blocking_core(core, "Open Markdown Document", move |core| {
        core.open_markdown_document(&PathBuf::from(path))
            .map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
async fn save_markdown_document(
    window: tauri::Window,
    core: State<'_, Arc<AppCore>>,
    path: String,
    content: String,
    expected_content: Option<String>,
) -> Result<SaveMarkdownResult, String> {
    run_blocking_core(core, "Save Markdown Document", move |core| {
        core.save_markdown_document_in_window(
            &TauriWindowAdapter(window.app_handle()),
            window.label(),
            &PathBuf::from(path),
            &content,
            expected_content.as_deref(),
        )
        .map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
fn unwatch_markdown_document(core: State<'_, Arc<AppCore>>, path: String) {
    core.unwatch_markdown_document(&PathBuf::from(path));
}

#[tauri::command]
async fn open_pdf_document(
    core: State<'_, Arc<AppCore>>,
    path: String,
    password: Option<String>,
) -> Result<OpenPdfResponse, String> {
    run_blocking_core(core, "PDF open", move |core| {
        core.open_pdf_document(&PathBuf::from(path), password.as_deref())
            .map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
async fn render_pdf_page(
    core: State<'_, Arc<AppCore>>,
    doc_id: String,
    page_index: usize,
    pixel_width: u32,
) -> Result<tauri::ipc::Response, String> {
    let framed = run_blocking_core(core, "PDF render", move |core| {
        let rendered = core
            .pdf()
            .render_pdf_page(&doc_id, page_index, pixel_width)
            .map_err(|e| e.to_string())?;
        let mut payload = Vec::with_capacity(12 + rendered.png_bytes.len());
        payload.extend_from_slice(&(rendered.page_index as u32).to_le_bytes());
        payload.extend_from_slice(&rendered.width.to_le_bytes());
        payload.extend_from_slice(&rendered.height.to_le_bytes());
        payload.extend_from_slice(&rendered.png_bytes);
        Ok(payload)
    })
    .await?;
    Ok(tauri::ipc::Response::new(framed))
}

#[tauri::command]
async fn search_pdf_document(
    core: State<'_, Arc<AppCore>>,
    doc_id: String,
    query: String,
    case_sensitive: bool,
) -> Result<Vec<PdfSearchMatch>, String> {
    run_blocking_core(core, "PDF search", move |core| {
        core.pdf()
            .search_pdf_document(&doc_id, &query, case_sensitive)
            .map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
async fn get_pdf_page_text(
    core: State<'_, Arc<AppCore>>,
    doc_id: String,
    page_index: usize,
) -> Result<Vec<PdfTextSpan>, String> {
    run_blocking_core(core, "PDF page text", move |core| {
        core.pdf()
            .get_pdf_page_text(&doc_id, page_index)
            .map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
async fn inspect_pdf_pages(
    core: State<'_, Arc<AppCore>>,
    path: String,
) -> Result<Vec<PdfPageDimension>, String> {
    run_blocking_core(core, "PDF page inspect", move |core| {
        core.pdf()
            .inspect_pdf_pages(&PathBuf::from(path))
            .map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
async fn apply_pdf_page_plan(
    core: State<'_, Arc<AppCore>>,
    doc_id: String,
    specs: Vec<PdfPageSpec>,
) -> Result<Vec<PdfPageDimension>, String> {
    run_blocking_core(core, "PDF page plan", move |core| {
        core.pdf()
            .apply_pdf_page_plan(&doc_id, &specs)
            .map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
async fn extract_pdf_pages(
    core: State<'_, Arc<AppCore>>,
    doc_id: String,
    page_indices: Vec<usize>,
    output_path: String,
) -> Result<(), String> {
    run_blocking_core(core, "PDF page extract", move |core| {
        core.pdf()
            .extract_pdf_pages(&doc_id, &page_indices, &PathBuf::from(output_path))
            .map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
async fn get_pdf_page_text_blocks(
    core: State<'_, Arc<AppCore>>,
    doc_id: String,
    page_index: usize,
) -> Result<Vec<PdfTextBlock>, String> {
    run_blocking_core(core, "PDF page text blocks", move |core| {
        core.pdf()
            .get_pdf_page_text_blocks(&doc_id, page_index)
            .map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
async fn apply_pdf_text_edits(
    core: State<'_, Arc<AppCore>>,
    doc_id: String,
    text_edits: Vec<PdfTextEdit>,
) -> Result<(), String> {
    run_blocking_core(core, "PDF apply text edits", move |core| {
        core.pdf()
            .apply_pdf_text_edits(&doc_id, &text_edits)
            .map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
async fn save_pdf_overlay(
    core: State<'_, Arc<AppCore>>,
    doc_id: String,
    data: PdfOverlayData,
) -> Result<PdfOverlaySnapshot, String> {
    run_blocking_core(core, "PDF save overlay", move |core| {
        core.pdf()
            .save_pdf_overlay(&doc_id, data)
            .map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
async fn embed_pdf_document(
    core: State<'_, Arc<AppCore>>,
    doc_id: String,
    data: PdfOverlayData,
) -> Result<EmbedPdfResult, String> {
    run_blocking_core(core, "PDF embed document", move |core| {
        core.pdf()
            .embed_pdf_document(&doc_id, data)
            .map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
async fn resume_pdf_edits(
    core: State<'_, Arc<AppCore>>,
    doc_id: String,
    edited_version: PdfEditedVersion,
) -> Result<bool, String> {
    run_blocking_core(core, "PDF resume edits", move |core| {
        core.pdf()
            .resume_pdf_edits(&doc_id, edited_version)
            .map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
async fn keep_pdf_overlay(
    core: State<'_, Arc<AppCore>>,
    doc_id: String,
    data: PdfOverlayData,
) -> Result<PdfDocumentInfo, String> {
    run_blocking_core(core, "PDF keep overlay", move |core| {
        core.pdf()
            .keep_pdf_overlay(&doc_id, data)
            .map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
async fn save_pdf_copy(
    core: State<'_, Arc<AppCore>>,
    doc_id: String,
    output_path: String,
    data: PdfOverlayData,
) -> Result<(), String> {
    run_blocking_core(core, "PDF save copy", move |core| {
        core.pdf()
            .save_pdf_copy(&doc_id, &PathBuf::from(output_path), data)
            .map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
async fn clear_pdf_overlay(
    core: State<'_, Arc<AppCore>>,
    doc_id: String,
) -> Result<PdfDocumentInfo, String> {
    run_blocking_core(core, "PDF clear overlay", move |core| {
        core.pdf()
            .clear_pdf_overlay(&doc_id)
            .map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
async fn read_image_as_data_url(
    core: State<'_, Arc<AppCore>>,
    path: String,
) -> Result<String, String> {
    run_blocking_core(core, "Read image as data URL", move |core| {
        core.pdf()
            .read_image_as_data_url(&PathBuf::from(path))
            .map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
async fn close_pdf_document(core: State<'_, Arc<AppCore>>, doc_id: String) -> Result<(), String> {
    // Waits for the PDF worker, which may be saving another PDF Document.
    run_blocking_core(core, "PDF close", move |core| {
        core.pdf().close_pdf_document(&doc_id);
        Ok(())
    })
    .await
}

#[tauri::command]
async fn print_pdf_document(
    core: State<'_, Arc<AppCore>>,
    doc_id: String,
    data: PdfOverlayData,
) -> Result<PrintPdfResult, String> {
    run_blocking_core(core, "PDF print", move |core| {
        core.print_pdf_document(&doc_id, data).map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
async fn export_markdown_to_pdf(
    core: State<'_, Arc<AppCore>>,
    content: String,
    source_path: Option<String>,
    output_path: String,
) -> Result<MarkdownPdfReport, String> {
    run_blocking_core(core, "Markdown PDF export", move |core| {
        let source = source_path.map(PathBuf::from);
        core.export_markdown_to_pdf(&content, source.as_deref(), &PathBuf::from(output_path))
            .map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
async fn print_markdown_document(
    core: State<'_, Arc<AppCore>>,
    content: String,
    source_path: Option<String>,
    title: String,
) -> Result<MarkdownPdfReport, String> {
    run_blocking_core(core, "Markdown print", move |core| {
        let source = source_path.map(PathBuf::from);
        core.print_markdown_document(&content, source.as_deref(), &title)
            .map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
async fn share_document(
    core: State<'_, Arc<AppCore>>,
    request: ShareDocumentRequest,
) -> Result<ShareDocumentResponse, String> {
    run_blocking_core(core, "Document share", move |core| {
        core.share_document(request).map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
fn set_context_menu_item(
    window: tauri::WebviewWindow,
    item: Option<context_menu::ContextMenuItem>,
) -> Result<(), String> {
    context_menu::set_item(&window, item).map_err(|e| e.to_string())
}

#[tauri::command]
fn take_launch_paths(router: State<'_, Arc<LaunchRouter>>) -> Vec<String> {
    router.take_pending_paths()
}

struct TauriWindowAdapter<'a>(&'a tauri::AppHandle);

impl InstanceWindowAdapter for TauriWindowAdapter<'_> {
    fn list_windows(&self) -> Vec<WindowInfo> {
        let mut windows: Vec<WindowInfo> = self
            .0
            .webview_windows()
            .into_iter()
            .map(|(label, window)| WindowInfo {
                label,
                is_focused: window.is_focused().unwrap_or(false),
            })
            .collect();
        windows.sort_by(|a, b| a.label.cmp(&b.label));
        windows
    }

    fn focus_window(&self, label: &str) {
        if let Some(window) = self.0.get_webview_window(label) {
            let _ = window.unminimize();
            let _ = window.show();
            let _ = window.set_focus();
        }
    }

    fn emit_open_documents(&self, label: &str, paths: &[String]) {
        let _ = self.0.emit_to(label, "open-documents", paths);
    }

    fn emit_markdown_change(&self, label: &str, change: &ExternalMarkdownChange) {
        let _ = self.0.emit_to(label, "markdown-external-change", change);
    }
}

#[tauri::command]
async fn reveal_in_explorer(core: State<'_, Arc<AppCore>>, path: String) -> Result<(), String> {
    run_blocking_core(core, "Reveal in Explorer", move |core| {
        core.reveal_in_explorer(&PathBuf::from(path))
            .map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
async fn list_markdown_templates(
    core: State<'_, Arc<AppCore>>,
) -> Result<MarkdownTemplateCatalog, String> {
    run_blocking_core(core, "List templates", move |core| {
        core.list_markdown_templates().map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn create_markdown_from_template(
    window: tauri::Window,
    core: State<'_, Arc<AppCore>>,
    template_id: String,
    target_path: String,
    title: Option<String>,
    date: Option<String>,
    allow_overwrite: bool,
) -> Result<CreateFromTemplateResult, String> {
    run_blocking_core(core, "Create from template", move |core| {
        core.create_markdown_from_template_in_window(
            &TauriWindowAdapter(window.app_handle()),
            window.label(),
            &template_id,
            &PathBuf::from(target_path),
            title.as_deref(),
            date.as_deref(),
            allow_overwrite,
        )
        .map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
async fn save_markdown_template(
    core: State<'_, Arc<AppCore>>,
    template_id: Option<String>,
    draft: MarkdownTemplateDraft,
    allow_replace: bool,
) -> Result<SaveTemplateResult, String> {
    run_blocking_core(core, "Save template", move |core| {
        core.save_markdown_template(template_id.as_deref(), &draft, allow_replace)
            .map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
async fn delete_markdown_template(
    core: State<'_, Arc<AppCore>>,
    template_id: String,
) -> Result<(), String> {
    run_blocking_core(core, "Delete template", move |core| {
        core.delete_markdown_template(&template_id)
            .map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
async fn open_custom_templates_dir(core: State<'_, Arc<AppCore>>) -> Result<String, String> {
    run_blocking_core(core, "Open templates folder", move |core| {
        core.open_custom_templates_dir().map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
async fn open_external_url(core: State<'_, Arc<AppCore>>, url: String) -> Result<(), String> {
    run_blocking_core(core, "Open link", move |core| {
        core.open_external_url(&url).map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
async fn open_default_apps_settings(core: State<'_, Arc<AppCore>>) -> Result<(), String> {
    run_blocking_core(core, "Open Default apps", move |core| {
        core.open_default_apps_settings().map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
async fn is_default_app(core: State<'_, Arc<AppCore>>) -> Result<bool, String> {
    run_blocking_core(core, "Find the default app", move |core| {
        core.is_default_app().map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
async fn open_new_window(app: tauri::AppHandle) -> Result<(), String> {
    let id = NEXT_WINDOW_ID.fetch_add(1, Ordering::Relaxed);
    let label = format!("window-{id}");
    // Must NOT run on the synchronous WebView2 IPC handler thread on Windows;
    // WebviewWindowBuilder::build() dispatches to the main UI thread and deadlocks
    // if invoked synchronously from a non-async Tauri command.
    tauri::async_runtime::spawn_blocking(move || {
        let win = WebviewWindowBuilder::new(
            &app,
            label,
            WebviewUrl::App("index.html?newWindow=1".into()),
        )
        .title("JazzDocs")
        .inner_size(1120.0, 760.0)
        .min_inner_size(640.0, 420.0)
        .decorations(false)
        .transparent(true)
        .shadow(true)
        .resizable(true)
        .build()
        .map_err(|e| e.to_string())?;
        let _ = win.show();
        let _ = win.set_focus();
        Ok(())
    })
    .await
    .map_err(|e| format!("New window task failed: {e}"))?
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(windows)]
    if !webview_runtime::check_before_start(&webview_runtime::WindowsWebViewRuntime) {
        return;
    }

    let initial_args: Vec<String> = std::env::args().collect();
    let initial_cwd = std::env::current_dir().ok();
    let launch_router = Arc::new(LaunchRouter::new(&initial_args, initial_cwd.as_deref()));
    let single_instance_router = Arc::clone(&launch_router);
    let focus_router = Arc::clone(&launch_router);

    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(move |app, argv, cwd| {
            let cwd_path = if cwd.is_empty() {
                None
            } else {
                Some(Path::new(&cwd))
            };
            let adapter = TauriWindowAdapter(app);
            single_instance_router.handle_second_instance(&argv, cwd_path, &adapter);
        }))
        .on_window_event(move |window, event| {
            if let tauri::WindowEvent::Focused(true) = event {
                focus_router.record_window_focused(window.label());
            }
        })
        .plugin(tauri_plugin_dialog::init())
        .register_asynchronous_uri_scheme_protocol(
            local_image::LOCAL_IMAGE_SCHEME,
            |_context, request, responder| {
                tauri::async_runtime::spawn_blocking(move || {
                    responder.respond(local_image::local_image_response(request.uri().path()));
                });
            },
        )
        .setup(move |app| {
            // A second instance has ended by now, so only the one that stays creates a Document.
            launch_router.create_requested_markdown();
            app.manage(Arc::clone(&launch_router));
            app.manage(context_menu::ContextMenuItems::default());
            let app_data_dir = match std::env::var_os("JAZZDOCS_APP_DATA_DIR") {
                Some(override_dir) if !override_dir.is_empty() => PathBuf::from(override_dir),
                _ => app
                    .path()
                    .app_data_dir()
                    .map_err(|e| std::io::Error::other(e.to_string()))?,
            };
            let core = Arc::new(AppCore::new(app_data_dir)?);
            app.manage(Arc::clone(&core));

            let handle = app.handle().clone();
            std::thread::spawn(move || loop {
                std::thread::sleep(Duration::from_millis(500));
                for change in core.poll_external_changes() {
                    let _ = handle.emit("markdown-external-change", &change);
                }
                for pdf_change in core.pdf().poll_external_pdf_changes() {
                    let _ = handle.emit("pdf-external-change", &pdf_change);
                }
            });

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_preferences,
            set_theme,
            set_reopen_last_session,
            set_auto_save,
            begin_recovery_session,
            save_recovery_snapshot,
            clear_recovery_cache,
            mark_clean_shutdown,
            get_session,
            save_session,
            list_recent_documents,
            clear_recent_documents,
            get_last_page,
            save_last_page,
            create_markdown_document,
            list_markdown_templates,
            create_markdown_from_template,
            save_markdown_template,
            delete_markdown_template,
            open_custom_templates_dir,
            open_markdown_document,
            save_markdown_document,
            unwatch_markdown_document,
            open_pdf_document,
            render_pdf_page,
            search_pdf_document,
            get_pdf_page_text,
            inspect_pdf_pages,
            apply_pdf_page_plan,
            extract_pdf_pages,
            get_pdf_page_text_blocks,
            apply_pdf_text_edits,
            save_pdf_overlay,
            embed_pdf_document,
            resume_pdf_edits,
            keep_pdf_overlay,
            save_pdf_copy,
            clear_pdf_overlay,
            read_image_as_data_url,
            close_pdf_document,
            print_pdf_document,
            export_markdown_to_pdf,
            print_markdown_document,
            share_document,
            reveal_in_explorer,
            open_external_url,
            open_default_apps_settings,
            is_default_app,
            take_launch_paths,
            set_context_menu_item,
            open_new_window,
        ])
        .build(tauri::generate_context!())
        .expect("error while building JazzDocs")
        .run(|app_handle, event| {
            if let tauri::RunEvent::Exit = event {
                if let Some(core) = app_handle.try_state::<Arc<AppCore>>() {
                    let _ = core.mark_clean_shutdown();
                }
            }
        });
}
