use super::annotations::read_page_text_spans;
use super::content::{apply_text_edits_to_entry, read_page_text_blocks};
use super::disk_state::{read_file_stamp, FileStamp};
use super::geometry::PageBox;
use super::guardrails::{
    validate_pdf_file_on_disk, validate_pdf_page_count, validate_pdf_page_dimensions,
};
use super::merge::MergeBase;
use super::pages::{apply_page_plan_to_entry, extract_pages_to_file, read_page_dimensions};
use super::save::{read_document_info, save_embedded_copy, write_embedded_document_to_temp_file};
use super::types::*;
use crate::core::CoreError;
use image::codecs::png::{CompressionType, FilterType, PngEncoder};
use image::ImageEncoder;
use pdfium_render::prelude::*;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex, OnceLock};

const MAX_IN_FLIGHT_RENDER_WINDOW: u64 = 8;
const MAX_IN_FLIGHT_TEXT_WINDOW: u64 = 10;

struct ViewportRenderState {
    closed: AtomicBool,
    /// The width last asked for of each page. Widths differ between pages, so only another
    /// width of the same page makes a render outdated.
    target_pixel_widths: Mutex<HashMap<usize, u32>>,
    latest_render_seq: AtomicU64,
    latest_text_seq: AtomicU64,
}

impl ViewportRenderState {
    fn new() -> Self {
        Self {
            closed: AtomicBool::new(false),
            target_pixel_widths: Mutex::new(HashMap::new()),
            latest_render_seq: AtomicU64::new(0),
            latest_text_seq: AtomicU64::new(0),
        }
    }

    fn set_target_width(&self, page_index: usize, pixel_width: u32) {
        if let Ok(mut widths) = self.target_pixel_widths.lock() {
            widths.insert(page_index, pixel_width);
        }
    }

    fn is_target_width(&self, page_index: usize, pixel_width: u32) -> bool {
        self.target_pixel_widths
            .lock()
            .map_or(true, |widths| widths.get(&page_index).is_none_or(|w| *w == pixel_width))
    }

    fn invalidate_queued_work(&self) {
        self.latest_render_seq
            .fetch_add(MAX_IN_FLIGHT_RENDER_WINDOW + 16, Ordering::Relaxed);
        self.latest_text_seq
            .fetch_add(MAX_IN_FLIGHT_TEXT_WINDOW + 16, Ordering::Relaxed);
    }
}
pub struct PrintedPdfPage {
    pub width: u32,
    pub height: u32,
    pub bgra_bytes: Vec<u8>,
}

enum PdfRequest {
    RenderFilePagesForPrint {
        path: PathBuf,
        from_page: usize,
        to_page: usize,
        max_width: u32,
        max_height: u32,
        reply: mpsc::SyncSender<Result<Vec<PrintedPdfPage>, CoreError>>,
    },
    Open {
        doc_id: String,
        path: PathBuf,
        title: String,
        password: Option<String>,
        reply: mpsc::SyncSender<Result<OpenPdfResponse, CoreError>>,
    },
    RenderPage {
        doc_id: String,
        page_index: usize,
        pixel_width: u32,
        req_seq: u64,
        viewport_state: Arc<ViewportRenderState>,
        reply: mpsc::SyncSender<Result<RenderedPdfPage, CoreError>>,
    },
    Search {
        doc_id: String,
        query: String,
        case_sensitive: bool,
        generation: u64,
        latest_generation: Arc<AtomicU64>,
        reply: mpsc::SyncSender<Result<Vec<PdfSearchMatch>, CoreError>>,
    },
    GetPageText {
        doc_id: String,
        page_index: usize,
        req_seq: u64,
        viewport_state: Arc<ViewportRenderState>,
        reply: mpsc::SyncSender<Result<Vec<PdfTextSpan>, CoreError>>,
    },
    InspectPages {
        path: PathBuf,
        reply: mpsc::SyncSender<Result<Vec<PdfPageDimension>, CoreError>>,
    },
    ApplyPagePlan {
        doc_id: String,
        specs: Vec<PdfPageSpec>,
        reply: mpsc::SyncSender<Result<Vec<PdfPageDimension>, CoreError>>,
    },
    ExtractPages {
        doc_id: String,
        page_indices: Vec<usize>,
        output_path: PathBuf,
        reply: mpsc::SyncSender<Result<(), CoreError>>,
    },
    GetPageTextBlocks {
        doc_id: String,
        page_index: usize,
        reply: mpsc::SyncSender<Result<Vec<PdfTextBlock>, CoreError>>,
    },
    ApplyTextEdits {
        doc_id: String,
        text_edits: Vec<PdfTextEdit>,
        reply: mpsc::SyncSender<Result<(), CoreError>>,
    },
    EmbedDocument {
        doc_id: String,
        expected_stamp: Option<FileStamp>,
        data: crate::overlay::PdfOverlayData,
        reply: mpsc::SyncSender<Result<EmbedOutcome, CoreError>>,
    },
    SaveCopy {
        doc_id: String,
        output_path: PathBuf,
        data: crate::overlay::PdfOverlayData,
        merge: Option<MergeBase>,
        reply: mpsc::SyncSender<Result<(), CoreError>>,
    },
    ReloadFromDisk {
        doc_id: String,
        path: PathBuf,
        reply: mpsc::SyncSender<Result<PdfDocumentInfo, CoreError>>,
    },
    Close {
        doc_id: String,
        reply: mpsc::SyncSender<()>,
    },
}

pub(super) struct OpenPdfEntry<'a> {
    pub(super) doc: PdfDocument<'a>,
    pub(super) base_doc: Option<PdfDocument<'a>>,
    pub(super) page_plan_base_doc: Option<PdfDocument<'a>>,
    pub(super) external_docs: HashMap<PathBuf, PdfDocument<'a>>,
    pub(super) page_specs: Option<Vec<PdfPageSpec>>,
    pub(super) text_edits: Vec<PdfTextEdit>,
    pub(super) path: PathBuf,
    pub(super) password: Option<String>,
}

impl<'a> OpenPdfEntry<'a> {
    fn new(doc: PdfDocument<'a>, path: PathBuf, password: Option<String>) -> Self {
        Self {
            doc,
            base_doc: None,
            page_plan_base_doc: None,
            external_docs: HashMap::new(),
            page_specs: None,
            text_edits: Vec::new(),
            path,
            password,
        }
    }
}

struct PdfWorker {
    sender: Mutex<mpsc::Sender<PdfRequest>>,
    search_generations: Mutex<HashMap<String, Arc<AtomicU64>>>,
    viewport_states: Mutex<HashMap<String, Arc<ViewportRenderState>>>,
}

static PDFIUM_WORKER: OnceLock<Result<PdfWorker, String>> = OnceLock::new();
static NEXT_PDF_DOC_ID: AtomicU64 = AtomicU64::new(1);

pub(super) fn next_doc_id() -> String {
    let id = NEXT_PDF_DOC_ID.fetch_add(1, Ordering::Relaxed);
    format!("pdf-{id}")
}

fn candidate_pdfium_paths() -> Vec<PathBuf> {
    let mut candidates = Vec::new();

    if let Ok(explicit_dll) = std::env::var("PDFIUM_DLL_PATH") {
        let path = PathBuf::from(explicit_dll);
        if path.is_file() {
            candidates.push(path);
        }
    }

    if let Ok(lib_dir) = std::env::var("PDFIUM_LIB_DIR") {
        candidates.push(Pdfium::pdfium_platform_library_name_at_path(&lib_dir));
    }

    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(exe_dir) = exe_path.parent() {
            candidates.push(Pdfium::pdfium_platform_library_name_at_path(exe_dir));
            candidates.push(Pdfium::pdfium_platform_library_name_at_path(
                &exe_dir.join("resources"),
            ));
        }
    }

    if let Some(build_dir) = option_env!("JAZZDOCS_PDFIUM_DIR") {
        candidates.push(Pdfium::pdfium_platform_library_name_at_path(build_dir));
    }

    let manifest_resources = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources");
    candidates.push(Pdfium::pdfium_platform_library_name_at_path(
        &manifest_resources,
    ));

    candidates
}

fn bind_pdfium() -> Result<Pdfium, String> {
    let mut tried = Vec::new();
    for path in candidate_pdfium_paths() {
        if path.exists() {
            match Pdfium::bind_to_library(&path) {
                Ok(bindings) => return Ok(Pdfium::new(bindings)),
                Err(err) => tried.push(format!("{}: {err}", path.display())),
            }
        }
    }

    match Pdfium::bind_to_system_library() {
        Ok(bindings) => Ok(Pdfium::new(bindings)),
        Err(err) => Err(format!(
            "Could not load Apache-2.0 pdfium library ({err}). Checked: [{}]",
            tried.join("; ")
        )),
    }
}

fn is_password_error(err: &PdfiumError) -> bool {
    matches!(
        err,
        PdfiumError::PdfiumLibraryInternalError(PdfiumInternalError::PasswordError)
    )
}

pub(super) fn temp_atomic_pdf_path(path: &Path) -> PathBuf {
    crate::fs_util::temp_sibling_path(path, "jazzdocs")
}

fn render_page_to_png(
    doc: &PdfDocument<'_>,
    page_index: usize,
    pixel_width: u32,
) -> Result<RenderedPdfPage, CoreError> {
    let page_count = doc.pages().len() as usize;
    if page_index >= page_count {
        return Err(CoreError::Pdf(format!(
            "Page index {page_index} out of bounds (document has {page_count} pages)"
        )));
    }

    let clamped_width = pixel_width.clamp(MIN_RENDER_WIDTH_PX, MAX_RENDER_WIDTH_PX);
    let page = doc
        .pages()
        .get(page_index as PdfPageIndex)
        .map_err(|e| CoreError::Pdf(format!("Failed to load page {page_index}: {e}")))?;
    validate_pdf_page_dimensions(page_index, page.width().value, page.height().value)?;

    // Explicitly render onto clean white paper so Dark Mode never alters PDF Document colors.
    // Suppress baked annotation rendering so JazzDocs's interactive annotation layer is the single
    // visual source of truth (no double-rendering or stale pixels before Ctrl+S).
    let render_config = PdfRenderConfig::new()
        .set_target_width(clamped_width as Pixels)
        .set_maximum_height(MAX_RENDER_HEIGHT_PX as Pixels)
        .set_clear_color(PdfColor::WHITE)
        .clear_before_rendering(true)
        .render_annotations(false)
        .render_form_data(true);

    let bitmap = page
        .render_with_config(&render_config)
        .map_err(|e| CoreError::Pdf(format!("Failed to render page {page_index}: {e}")))?;

    let rgb = bitmap
        .as_image()
        .map_err(|e| CoreError::Pdf(format!("Failed to convert page {page_index} bitmap: {e}")))?
        .into_rgb8();
    let width = rgb.width();
    let height = rgb.height();

    let mut png_bytes = Vec::new();
    let encoder =
        PngEncoder::new_with_quality(&mut png_bytes, CompressionType::Fast, FilterType::Sub);
    encoder
        .write_image(rgb.as_raw(), width, height, image::ExtendedColorType::Rgb8)
        .map_err(|e| CoreError::Pdf(format!("Failed to encode rendered page PNG: {e}")))?;

    Ok(RenderedPdfPage {
        page_index,
        width,
        height,
        png_bytes,
    })
}

fn search_document_text(
    doc: &PdfDocument<'_>,
    query: &str,
    case_sensitive: bool,
    generation: u64,
    latest_generation: &AtomicU64,
) -> Result<Vec<PdfSearchMatch>, CoreError> {
    if query.is_empty() {
        return Ok(Vec::new());
    }

    let options = PdfSearchOptions::new().match_case(case_sensitive);
    let page_count = doc.pages().len() as usize;
    let mut matches = Vec::new();

    for page_index in 0..page_count {
        // Abort superseded scans promptly so rapid typing on 500+ page PDFs never stalls rendering.
        if latest_generation.load(Ordering::Relaxed) != generation {
            return Ok(Vec::new());
        }

        let page = doc
            .pages()
            .get(page_index as PdfPageIndex)
            .map_err(|e| CoreError::Pdf(format!("Failed to load page {page_index}: {e}")))?;

        let page_box = PageBox::of_page(&page);
        if page_box.is_empty() {
            continue;
        }

        let page_text = page.text().map_err(|e| {
            CoreError::Pdf(format!("Failed to extract text on page {page_index}: {e}"))
        })?;

        let search = page_text
            .search(query, &options)
            .map_err(|e| CoreError::Pdf(format!("Failed to search page {page_index}: {e}")))?;

        for segments in search.iter(PdfSearchDirection::SearchForward) {
            let mut rects = Vec::new();
            let mut matched_text = String::new();
            for segment in segments.iter() {
                if let Some(rect) = page_box.normalized_rect(segment.bounds()) {
                    rects.push(rect);
                }
                if !matched_text.is_empty() {
                    matched_text.push(' ');
                }
                matched_text.push_str(&segment.text());
            }

            if !rects.is_empty() {
                let match_index = matches.len();
                matches.push(PdfSearchMatch {
                    match_index,
                    page_index,
                    text: matched_text,
                    rects,
                });
            }
        }
    }

    Ok(matches)
}

/// What came of embedding into the **PDF Document** on disk.
pub(super) enum EmbedOutcome {
    Embedded {
        document: PdfDocumentInfo,
        stamp: Option<FileStamp>,
    },
    /// Another program changed the document in the meantime. Nothing was written.
    ChangedOnDisk,
}

/// Replaces the document on disk with the edited one, which is loaded and read before it takes
/// the place of the old one. A failure therefore leaves both the disk and the open document as
/// they were.
fn embed_document_and_reload<'a>(
    open_docs: &mut HashMap<String, OpenPdfEntry<'a>>,
    pdfium: &'a Pdfium,
    doc_id: String,
    expected_stamp: Option<FileStamp>,
    data: &crate::overlay::PdfOverlayData,
) -> Result<EmbedOutcome, CoreError> {
    let entry = open_docs
        .get(&doc_id)
        .ok_or_else(|| CoreError::Pdf(format!("PDF Document '{doc_id}' is not open")))?;
    let path = entry.path.clone();
    let tmp_path = temp_atomic_pdf_path(&path);

    let written = write_embedded_document_to_temp_file(
        &path,
        entry.password.as_deref(),
        pdfium,
        data,
        None,
        &tmp_path,
    )
    .and_then(|()| {
        let embedded = load_pdf_from_disk(pdfium, &tmp_path, None).map_err(|_| {
            CoreError::Pdf(format!(
                "Your edits could not be saved into '{}'. The PDF Document was not changed.",
                path.display()
            ))
        })?;
        let mut document = read_document_info(doc_id.clone(), &tmp_path, None, &embedded)?;
        document.path = path.to_string_lossy().to_string();
        document.title = super::document_title(&path);
        Ok((embedded, document))
    });
    let (embedded, document) = match written {
        Ok(written) => written,
        Err(err) => {
            let _ = std::fs::remove_file(&tmp_path);
            return Err(err);
        }
    };

    let stamp = read_file_stamp(&tmp_path);
    // Release the handles on the old document, because Windows does not let us replace it
    // otherwise.
    let previous = open_docs
        .remove(&doc_id)
        .map(|entry| (entry.page_specs, entry.text_edits));
    // Checked in every attempt: whoever has the document locked may be writing it.
    let is_replaced = crate::fs_util::retry_while_locked(|| {
        if read_file_stamp(&path) != expected_stamp {
            return Ok(false);
        }
        std::fs::rename(&tmp_path, &path).map(|()| true)
    });
    if !matches!(is_replaced, Ok(true)) {
        drop(embedded);
        let _ = std::fs::remove_file(&tmp_path);
        if let Ok(reopened) = load_pdf_from_disk(pdfium, &path, None) {
            let mut entry = OpenPdfEntry::new(reopened, path, None);
            let (page_specs, text_edits) = previous.unwrap_or_default();
            if let Some(specs) = page_specs {
                let _ = apply_page_plan_to_entry(&mut entry, pdfium, &specs);
            }
            if !text_edits.is_empty() {
                let _ = apply_text_edits_to_entry(&mut entry, pdfium, &text_edits);
            }
            open_docs.insert(doc_id, entry);
        }
        is_replaced?;
        return Ok(EmbedOutcome::ChangedOnDisk);
    }

    open_docs.insert(doc_id, OpenPdfEntry::new(embedded, path, None));
    Ok(EmbedOutcome::Embedded { document, stamp })
}

fn load_pdf_from_disk<'a>(
    pdfium: &'a Pdfium,
    path: &Path,
    password: Option<&str>,
) -> Result<PdfDocument<'a>, CoreError> {
    validate_pdf_file_on_disk(path)?;
    pdfium.load_pdf_from_file(path, password).map_err(|e| {
        CoreError::Pdf(format!(
            "Failed to load PDF Document '{}': {e}",
            path.display()
        ))
    })
}

/// Loads the document again. If that fails, the open one stays, so the user can go on with it
/// and try again.
fn reload_open_pdf_from_disk<'a>(
    open_docs: &mut HashMap<String, OpenPdfEntry<'a>>,
    pdfium: &'a Pdfium,
    doc_id: String,
    path: PathBuf,
) -> Result<PdfDocumentInfo, CoreError> {
    let password = open_docs
        .get(&doc_id)
        .and_then(|entry| entry.password.clone());
    let reloaded = load_pdf_from_disk(pdfium, &path, password.as_deref())?;
    let info = read_document_info(doc_id.clone(), &path, password.as_deref(), &reloaded)?;
    open_docs.insert(doc_id, OpenPdfEntry::new(reloaded, path, password));
    Ok(info)
}

fn spawn_pdf_worker() -> Result<PdfWorker, String> {
    let (init_tx, init_rx) = mpsc::sync_channel::<Result<(), String>>(1);
    let (req_tx, req_rx) = mpsc::channel::<PdfRequest>();

    std::thread::Builder::new()
        .name("jazzdocs-pdfium".to_string())
        .spawn(move || {
            let pdfium = match bind_pdfium() {
                Ok(instance) => {
                    let _ = init_tx.send(Ok(()));
                    instance
                }
                Err(err) => {
                    let _ = init_tx.send(Err(err));
                    return;
                }
            };

            let mut open_docs: HashMap<String, OpenPdfEntry<'_>> = HashMap::new();

            while let Ok(request) = req_rx.recv() {
                let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                match request {
                    PdfRequest::RenderFilePagesForPrint {
                        path,
                        from_page,
                        to_page,
                        max_width,
                        max_height,
                        reply,
                    } => {
                        let res = (|| -> Result<Vec<PrintedPdfPage>, CoreError> {
                            let doc = pdfium
                                .load_pdf_from_file(&path, None)
                                .map_err(|e| {
                                    CoreError::Pdf(format!(
                                        "Failed to open PDF Document '{}' for printing: {e}",
                                        path.display()
                                    ))
                                })?;
                            let page_count = doc.pages().len() as usize;
                            validate_pdf_page_count(page_count)?;
                            let start = from_page.min(page_count - 1);
                            let end = to_page.min(page_count - 1);
                            let mut rendered = Vec::with_capacity(end.saturating_sub(start) + 1);
                            for idx in start..=end {
                                let page = doc.pages().get(idx as PdfPageIndex).map_err(|e| {
                                    CoreError::Pdf(format!(
                                        "Failed to load page {idx} for printing: {e}"
                                    ))
                                })?;
                                let page_w = page.width().value;
                                let page_h = page.height().value;
                                validate_pdf_page_dimensions(idx, page_w, page_h)?;
                                let scale = ((max_width as f32) / page_w)
                                    .min((max_height as f32) / page_h);
                                let target_w = ((page_w * scale).round() as u32)
                                    .clamp(MIN_RENDER_WIDTH_PX, max_width.max(MIN_RENDER_WIDTH_PX));
                                let render_config = PdfRenderConfig::new()
                                    .set_target_width(target_w as Pixels)
                                    .set_maximum_height(max_height.max(MIN_RENDER_WIDTH_PX) as Pixels)
                                    .set_clear_color(PdfColor::WHITE)
                                    .clear_before_rendering(true)
                                    .render_annotations(true)
                                    .render_form_data(true);
                                let bitmap =
                                    page.render_with_config(&render_config).map_err(|e| {
                                        CoreError::Pdf(format!(
                                            "Failed to render page {idx} for printing: {e}"
                                        ))
                                    })?;
                                let rgba = bitmap
                                    .as_image()
                                    .map_err(|e| {
                                        CoreError::Pdf(format!(
                                            "Failed to convert page {idx} print bitmap: {e}"
                                        ))
                                    })?
                                    .to_rgba8();
                                let width = rgba.width();
                                let height = rgba.height();
                                let mut bgra_bytes = rgba.into_raw();
                                for px in bgra_bytes.chunks_exact_mut(4) {
                                    px.swap(0, 2);
                                }
                                rendered.push(PrintedPdfPage {
                                    width,
                                    height,
                                    bgra_bytes,
                                });
                            }
                            Ok(rendered)
                        })();
                        let _ = reply.send(res);
                    }
                    PdfRequest::Open {
                        doc_id,
                        path,
                        title,
                        password,
                        reply,
                    } => {
                        let path_str = path.to_string_lossy().to_string();
                        match pdfium.load_pdf_from_file(&path, password.as_deref()) {
                            Ok(doc) => {
                                let info = read_document_info(
                                    doc_id.clone(),
                                    &path,
                                    password.as_deref(),
                                    &doc,
                                );
                                if info.is_ok() {
                                    open_docs
                                        .insert(doc_id, OpenPdfEntry::new(doc, path, password));
                                }
                                let _ = reply
                                    .send(info.map(|document| OpenPdfResponse::Opened { document }));
                            }
                            Err(err) if is_password_error(&err) => {
                                let _ = reply.send(Ok(OpenPdfResponse::PasswordRequired {
                                    path: path_str,
                                    title,
                                    incorrect_password: password.is_some(),
                                }));
                            }
                            Err(err) => {
                                let _ = reply.send(Err(CoreError::Pdf(format!(
                                    "Failed to open PDF Document '{}': {err}",
                                    path.display()
                                ))));
                            }
                        }
                    }
                    PdfRequest::RenderPage {
                        doc_id,
                        page_index,
                        pixel_width,
                        req_seq,
                        viewport_state,
                        reply,
                    } => {
                        let latest_seq = viewport_state.latest_render_seq.load(Ordering::Relaxed);
                        let superseded = viewport_state.closed.load(Ordering::Relaxed)
                            || !viewport_state.is_target_width(page_index, pixel_width)
                            || latest_seq.saturating_sub(req_seq) > MAX_IN_FLIGHT_RENDER_WINDOW;
                        let res = if superseded {
                            Err(CoreError::Pdf("PDF page render superseded".to_string()))
                        } else {
                            match open_docs.get(&doc_id) {
                                Some(entry) => {
                                    render_page_to_png(&entry.doc, page_index, pixel_width)
                                }
                                None => Err(CoreError::Pdf(format!(
                                    "PDF Document '{doc_id}' is not open"
                                ))),
                            }
                        };
                        let _ = reply.send(res);
                    }
                    PdfRequest::Search {
                        doc_id,
                        query,
                        case_sensitive,
                        generation,
                        latest_generation,
                        reply,
                    } => {
                        let res = match open_docs.get(&doc_id) {
                            Some(entry) => search_document_text(
                                &entry.doc,
                                &query,
                                case_sensitive,
                                generation,
                                &latest_generation,
                            ),
                            None => Err(CoreError::Pdf(format!(
                                "PDF Document '{doc_id}' is not open"
                            ))),
                        };
                        let _ = reply.send(res);
                    }
                    PdfRequest::GetPageText {
                        doc_id,
                        page_index,
                        req_seq,
                        viewport_state,
                        reply,
                    } => {
                        let latest_seq = viewport_state.latest_text_seq.load(Ordering::Relaxed);
                        let superseded = viewport_state.closed.load(Ordering::Relaxed)
                            || latest_seq.saturating_sub(req_seq) > MAX_IN_FLIGHT_TEXT_WINDOW;
                        let res = if superseded {
                            Err(CoreError::Pdf("PDF page text extraction superseded".to_string()))
                        } else {
                            match open_docs.get(&doc_id) {
                                Some(entry) => read_page_text_spans(&entry.doc, page_index),
                                None => Err(CoreError::Pdf(format!(
                                    "PDF Document '{doc_id}' is not open"
                                ))),
                            }
                        };
                        let _ = reply.send(res);
                    }
                    PdfRequest::InspectPages { path, reply } => {
                        let res = pdfium
                            .load_pdf_from_file(&path, None)
                            .map_err(|e| {
                                CoreError::Pdf(format!(
                                    "Failed to inspect PDF Document '{}': {e}",
                                    path.display()
                                ))
                            })
                            .and_then(|doc| read_page_dimensions(&doc));
                        let _ = reply.send(res);
                    }
                    PdfRequest::ApplyPagePlan {
                        doc_id,
                        specs,
                        reply,
                    } => {
                        let res = match open_docs.get_mut(&doc_id) {
                            Some(entry) => apply_page_plan_to_entry(entry, &pdfium, &specs),
                            None => Err(CoreError::Pdf(format!(
                                "PDF Document '{doc_id}' is not open"
                            ))),
                        };
                        let _ = reply.send(res);
                    }
                    PdfRequest::ExtractPages {
                        doc_id,
                        page_indices,
                        output_path,
                        reply,
                    } => {
                        let res = match open_docs.get(&doc_id) {
                            Some(entry) => extract_pages_to_file(
                                &entry.doc,
                                &pdfium,
                                &page_indices,
                                &output_path,
                            ),
                            None => Err(CoreError::Pdf(format!(
                                "PDF Document '{doc_id}' is not open"
                            ))),
                        };
                        let _ = reply.send(res);
                    }
                    PdfRequest::GetPageTextBlocks {
                        doc_id,
                        page_index,
                        reply,
                    } => {
                        let res = match open_docs.get(&doc_id) {
                            Some(entry) => {
                                // Read from the un-edited base snapshot (either base_doc or
                                // page_plan_base_doc when a page plan is active) so object_index
                                // never shifts after subsetted-font replacements.
                                let source_doc = if entry.page_specs.is_some() {
                                    entry.page_plan_base_doc.as_ref().unwrap_or(&entry.doc)
                                } else {
                                    entry.base_doc.as_ref().unwrap_or(&entry.doc)
                                };
                                read_page_text_blocks(source_doc, page_index, &entry.text_edits)
                            }
                            None => Err(CoreError::Pdf(format!(
                                "PDF Document '{doc_id}' is not open"
                            ))),
                        };
                        let _ = reply.send(res);
                    }
                    PdfRequest::ApplyTextEdits {
                        doc_id,
                        text_edits,
                        reply,
                    } => {
                        let res = match open_docs.get_mut(&doc_id) {
                            Some(entry) => apply_text_edits_to_entry(entry, &pdfium, &text_edits),
                            None => Err(CoreError::Pdf(format!(
                                "PDF Document '{doc_id}' is not open"
                            ))),
                        };
                        let _ = reply.send(res);
                    }
                    PdfRequest::EmbedDocument {
                        doc_id,
                        expected_stamp,
                        data,
                        reply,
                    } => {
                        let res = embed_document_and_reload(
                            &mut open_docs,
                            &pdfium,
                            doc_id,
                            expected_stamp,
                            &data,
                        );
                        let _ = reply.send(res);
                    }
                    PdfRequest::SaveCopy {
                        doc_id,
                        output_path,
                        data,
                        merge,
                        reply,
                    } => {
                        let res = match open_docs.get(&doc_id) {
                            Some(entry) => save_embedded_copy(
                                &entry.path,
                                entry.password.as_deref(),
                                &pdfium,
                                &output_path,
                                &data,
                                merge.as_ref(),
                            ),
                            None => Err(CoreError::Pdf(format!(
                                "PDF Document '{doc_id}' is not open"
                            ))),
                        };
                        let _ = reply.send(res);
                    }
                    PdfRequest::ReloadFromDisk {
                        doc_id,
                        path,
                        reply,
                    } => {
                        let res =
                            reload_open_pdf_from_disk(&mut open_docs, &pdfium, doc_id, path);
                        let _ = reply.send(res);
                    }
                    PdfRequest::Close { doc_id, reply } => {
                        open_docs.remove(&doc_id);
                        let _ = reply.send(());
                    }
                }
                }));
            }
        })
        .map_err(|e| format!("Failed to spawn PDFium worker thread: {e}"))?;

    init_rx
        .recv()
        .map_err(|e| format!("PDFium worker initialization aborted: {e}"))??;

    Ok(PdfWorker {
        sender: Mutex::new(req_tx),
        search_generations: Mutex::new(HashMap::new()),
        viewport_states: Mutex::new(HashMap::new()),
    })
}

fn worker() -> Result<&'static PdfWorker, CoreError> {
    let result = PDFIUM_WORKER.get_or_init(spawn_pdf_worker);
    match result {
        Ok(w) => Ok(w),
        Err(msg) => Err(CoreError::Pdf(msg.clone())),
    }
}

fn request_worker<T>(build: impl FnOnce(mpsc::SyncSender<T>) -> PdfRequest) -> Result<T, CoreError> {
    let w = worker()?;
    let (tx, rx) = mpsc::sync_channel(1);
    {
        let sender = w
            .sender
            .lock()
            .map_err(|_| CoreError::Pdf("PDFium worker channel lock poisoned".to_string()))?;
        sender
            .send(build(tx))
            .map_err(|_| CoreError::Pdf("PDFium worker thread stopped".to_string()))?;
    }
    rx.recv().map_err(|_| {
        CoreError::Pdf("PDF Document is malformed or could not be processed safely.".to_string())
    })
}

fn next_search_generation(doc_id: &str) -> Result<(u64, Arc<AtomicU64>), CoreError> {
    let w = worker()?;
    let mut map = w
        .search_generations
        .lock()
        .map_err(|_| CoreError::Pdf("PDF search generation lock poisoned".to_string()))?;
    let counter = map
        .entry(doc_id.to_string())
        .or_insert_with(|| Arc::new(AtomicU64::new(0)))
        .clone();
    let generation = counter.fetch_add(1, Ordering::Relaxed) + 1;
    Ok((generation, counter))
}

fn get_viewport_state(doc_id: &str) -> Result<Arc<ViewportRenderState>, CoreError> {
    let w = worker()?;
    let mut map = w
        .viewport_states
        .lock()
        .map_err(|_| CoreError::Pdf("PDF viewport state lock poisoned".to_string()))?;
    Ok(map
        .entry(doc_id.to_string())
        .or_insert_with(|| Arc::new(ViewportRenderState::new()))
        .clone())
}

fn invalidate_doc_viewport_work(doc_id: &str) {
    if let Ok(w) = worker() {
        if let Ok(map) = w.viewport_states.lock() {
            if let Some(state) = map.get(doc_id) {
                state.invalidate_queued_work();
            }
        }
    }
}

pub(super) fn open_pdf(
    doc_id: String,
    path: &Path,
    title: String,
    password: Option<&str>,
) -> Result<OpenPdfResponse, CoreError> {
    let path_buf = path.to_path_buf();
    let password_owned = password.map(|s| s.to_string());
    request_worker(|reply| PdfRequest::Open {
        doc_id,
        path: path_buf,
        title,
        password: password_owned,
        reply,
    })?
}

pub(super) fn render_pdf_page(
    doc_id: &str,
    page_index: usize,
    pixel_width: u32,
) -> Result<RenderedPdfPage, CoreError> {
    let viewport_state = get_viewport_state(doc_id)?;
    viewport_state.set_target_width(page_index, pixel_width);
    let req_seq = viewport_state
        .latest_render_seq
        .fetch_add(1, Ordering::Relaxed)
        + 1;
    let doc_id_owned = doc_id.to_string();
    request_worker(|reply| PdfRequest::RenderPage {
        doc_id: doc_id_owned,
        page_index,
        pixel_width,
        req_seq,
        viewport_state,
        reply,
    })?
}

pub(super) fn search_pdf(
    doc_id: &str,
    query: &str,
    case_sensitive: bool,
) -> Result<Vec<PdfSearchMatch>, CoreError> {
    let (generation, latest_generation) = next_search_generation(doc_id)?;
    let doc_id_owned = doc_id.to_string();
    let query_owned = query.to_string();
    request_worker(|reply| PdfRequest::Search {
        doc_id: doc_id_owned,
        query: query_owned,
        case_sensitive,
        generation,
        latest_generation,
        reply,
    })?
}

pub(super) fn get_pdf_page_text(
    doc_id: &str,
    page_index: usize,
) -> Result<Vec<PdfTextSpan>, CoreError> {
    let viewport_state = get_viewport_state(doc_id)?;
    let req_seq = viewport_state
        .latest_text_seq
        .fetch_add(1, Ordering::Relaxed)
        + 1;
    let doc_id_owned = doc_id.to_string();
    request_worker(|reply| PdfRequest::GetPageText {
        doc_id: doc_id_owned,
        page_index,
        req_seq,
        viewport_state,
        reply,
    })?
}

pub(super) fn inspect_pdf_pages(path: &Path) -> Result<Vec<PdfPageDimension>, CoreError> {
    let path_buf = path.to_path_buf();
    request_worker(|reply| PdfRequest::InspectPages {
        path: path_buf,
        reply,
    })?
}

pub(super) fn apply_pdf_page_plan(
    doc_id: &str,
    specs: &[PdfPageSpec],
) -> Result<Vec<PdfPageDimension>, CoreError> {
    invalidate_doc_viewport_work(doc_id);
    let doc_id_owned = doc_id.to_string();
    let specs_owned = specs.to_vec();
    request_worker(|reply| PdfRequest::ApplyPagePlan {
        doc_id: doc_id_owned,
        specs: specs_owned,
        reply,
    })?
}

pub(super) fn extract_pdf_pages(
    doc_id: &str,
    page_indices: &[usize],
    output_path: &Path,
) -> Result<(), CoreError> {
    let doc_id_owned = doc_id.to_string();
    let indices_owned = page_indices.to_vec();
    let out_buf = output_path.to_path_buf();
    request_worker(|reply| PdfRequest::ExtractPages {
        doc_id: doc_id_owned,
        page_indices: indices_owned,
        output_path: out_buf,
        reply,
    })?
}

pub(super) fn get_pdf_page_text_blocks(
    doc_id: &str,
    page_index: usize,
) -> Result<Vec<PdfTextBlock>, CoreError> {
    let doc_id_owned = doc_id.to_string();
    request_worker(|reply| PdfRequest::GetPageTextBlocks {
        doc_id: doc_id_owned,
        page_index,
        reply,
    })?
}

pub(super) fn apply_pdf_text_edits(doc_id: &str, text_edits: &[PdfTextEdit]) -> Result<(), CoreError> {
    invalidate_doc_viewport_work(doc_id);
    let doc_id_owned = doc_id.to_string();
    let edits_owned = text_edits.to_vec();
    request_worker(|reply| PdfRequest::ApplyTextEdits {
        doc_id: doc_id_owned,
        text_edits: edits_owned,
        reply,
    })?
}

pub(super) fn embed_pdf_document(
    doc_id: &str,
    expected_stamp: Option<FileStamp>,
    data: &crate::overlay::PdfOverlayData,
) -> Result<EmbedOutcome, CoreError> {
    invalidate_doc_viewport_work(doc_id);
    let doc_id_owned = doc_id.to_string();
    let data_owned = data.clone();
    request_worker(|reply| PdfRequest::EmbedDocument {
        doc_id: doc_id_owned,
        expected_stamp,
        data: data_owned,
        reply,
    })?
}

pub(super) fn save_pdf_copy(
    doc_id: &str,
    output_path: &Path,
    data: &crate::overlay::PdfOverlayData,
    merge: Option<MergeBase>,
) -> Result<(), CoreError> {
    let doc_id_owned = doc_id.to_string();
    let output_owned = output_path.to_path_buf();
    let data_owned = data.clone();
    request_worker(|reply| PdfRequest::SaveCopy {
        doc_id: doc_id_owned,
        output_path: output_owned,
        data: data_owned,
        merge,
        reply,
    })?
}

pub(super) fn reload_pdf_from_disk(
    doc_id: &str,
    path: &Path,
) -> Result<PdfDocumentInfo, CoreError> {
    invalidate_doc_viewport_work(doc_id);
    let doc_id_owned = doc_id.to_string();
    let path_owned = path.to_path_buf();
    request_worker(|reply| PdfRequest::ReloadFromDisk {
        doc_id: doc_id_owned,
        path: path_owned,
        reply,
    })?
}

pub(super) fn render_pdf_file_for_print(
    path: &Path,
    from_page: usize,
    to_page: usize,
    max_width: u32,
    max_height: u32,
) -> Result<Vec<PrintedPdfPage>, CoreError> {
    let path_owned = path.to_path_buf();
    request_worker(|reply| PdfRequest::RenderFilePagesForPrint {
        path: path_owned,
        from_page,
        to_page,
        max_width,
        max_height,
        reply,
    })?
}

pub(super) fn close_pdf(doc_id: &str) {
    if let Ok(w) = worker() {
        if let Ok(mut map) = w.search_generations.lock() {
            if let Some(counter) = map.remove(doc_id) {
                counter.fetch_add(1, Ordering::Relaxed);
            }
        }
        if let Ok(mut map) = w.viewport_states.lock() {
            if let Some(state) = map.remove(doc_id) {
                state.closed.store(true, Ordering::Relaxed);
                state.invalidate_queued_work();
            }
        }
    }
    let doc_id_owned = doc_id.to_string();
    let _ = request_worker(|reply| PdfRequest::Close {
        doc_id: doc_id_owned,
        reply,
    });
}


