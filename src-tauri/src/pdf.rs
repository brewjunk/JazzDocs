use crate::core::CoreError;
use image::codecs::png::{CompressionType, FilterType, PngEncoder};
use image::ImageEncoder;
use pdfium_render::prelude::*;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex, OnceLock};

const MIN_RENDER_WIDTH_PX: u32 = 64;
const MAX_RENDER_WIDTH_PX: u32 = 4096;
const MAX_RENDER_HEIGHT_PX: u32 = 4096;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfPageDimension {
    pub page_index: usize,
    pub width_pt: f32,
    pub height_pt: f32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfBookmarkItem {
    pub id: String,
    pub title: String,
    pub page_index: Option<usize>,
    pub y_pt: Option<f32>,
    #[serde(default)]
    pub children: Vec<PdfBookmarkItem>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfDocumentInfo {
    pub doc_id: String,
    pub path: String,
    pub title: String,
    pub page_count: usize,
    pub pages: Vec<PdfPageDimension>,
    #[serde(default)]
    pub bookmarks: Vec<PdfBookmarkItem>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum OpenPdfResponse {
    Opened {
        document: PdfDocumentInfo,
    },
    PasswordRequired {
        path: String,
        title: String,
        #[serde(rename = "incorrectPassword")]
        incorrect_password: bool,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RenderedPdfPage {
    pub page_index: usize,
    pub width: u32,
    pub height: u32,
    pub png_bytes: Vec<u8>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfNormalizedRect {
    pub left: f32,
    pub top: f32,
    pub width: f32,
    pub height: f32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfSearchMatch {
    pub match_index: usize,
    pub page_index: usize,
    pub text: String,
    pub rects: Vec<PdfNormalizedRect>,
}

enum PdfRequest {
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
    SaveBookmarks {
        doc_id: String,
        bookmarks: Vec<PdfBookmarkItem>,
        reply: mpsc::SyncSender<Result<Vec<PdfBookmarkItem>, CoreError>>,
    },
    Close {
        doc_id: String,
        reply: mpsc::SyncSender<()>,
    },
}

struct OpenPdfEntry<'a> {
    doc: PdfDocument<'a>,
    path: PathBuf,
    password: Option<String>,
}

struct PdfWorker {
    sender: Mutex<mpsc::Sender<PdfRequest>>,
    search_generations: Mutex<HashMap<String, Arc<AtomicU64>>>,
}

static PDFIUM_WORKER: OnceLock<Result<PdfWorker, String>> = OnceLock::new();
static NEXT_PDF_DOC_ID: AtomicU64 = AtomicU64::new(1);

pub fn next_doc_id() -> String {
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

fn extract_destination_y(dest: &PdfDestination<'_>) -> Option<f32> {
    match dest.view_settings().ok()? {
        PdfDestinationViewSettings::SpecificCoordinatesAndZoom(_, y, _) => y.map(|p| p.value),
        PdfDestinationViewSettings::FitPageHorizontallyToWindow(y) => y.map(|p| p.value),
        PdfDestinationViewSettings::FitBoundsHorizontallyToWindow(y) => y.map(|p| p.value),
        PdfDestinationViewSettings::FitPageToRectangle(rect) => Some(rect.top().value),
        _ => None,
    }
}

fn read_bookmark_siblings<'a>(
    first: Option<PdfBookmark<'a>>,
    visited: &mut HashSet<PdfBookmark<'a>>,
    next_id: &mut usize,
) -> Vec<PdfBookmarkItem> {
    let mut items = Vec::new();
    let mut current = first;
    while let Some(bm) = current {
        let next = bm.next_sibling();
        if visited.insert(bm.clone()) {
            let id = format!("bm-{}", *next_id);
            *next_id += 1;
            let title = bm.title().unwrap_or_default();
            let (page_index, y_pt) = if let Some(d) = bm.destination() {
                (
                    d.page_index().ok().map(|idx| idx as usize),
                    extract_destination_y(&d),
                )
            } else if let Some(action) = bm.action() {
                if let Some(d) = action
                    .as_local_destination_action()
                    .and_then(|local| local.destination().ok())
                {
                    (
                        d.page_index().ok().map(|idx| idx as usize),
                        extract_destination_y(&d),
                    )
                } else {
                    (None, None)
                }
            } else {
                (None, None)
            };
            let children = read_bookmark_siblings(bm.first_child(), visited, next_id);
            items.push(PdfBookmarkItem {
                id,
                title,
                page_index,
                y_pt,
                children,
            });
        }
        current = next;
    }
    items
}

fn read_bookmarks(doc: &PdfDocument<'_>) -> Vec<PdfBookmarkItem> {
    let mut visited = HashSet::new();
    let mut next_id = 1;
    read_bookmark_siblings(doc.bookmarks().root(), &mut visited, &mut next_id)
}

fn encode_pdf_title(title: &str) -> lopdf::Object {
    if title.is_ascii() {
        lopdf::Object::String(title.as_bytes().to_vec(), lopdf::StringFormat::Literal)
    } else {
        let mut bytes = Vec::with_capacity(2 + title.len() * 2);
        bytes.push(0xFE);
        bytes.push(0xFF);
        for unit in title.encode_utf16() {
            bytes.extend_from_slice(&unit.to_be_bytes());
        }
        lopdf::Object::String(bytes, lopdf::StringFormat::Hexadecimal)
    }
}

fn insert_outline_level(
    doc: &mut lopdf::Document,
    pages: &std::collections::BTreeMap<u32, lopdf::ObjectId>,
    parent_id: lopdf::ObjectId,
    items: &[PdfBookmarkItem],
) -> (Option<lopdf::ObjectId>, Option<lopdf::ObjectId>, i64) {
    if items.is_empty() {
        return (None, None, 0);
    }

    let ids: Vec<lopdf::ObjectId> = items.iter().map(|_| doc.new_object_id()).collect();
    let mut total_visible: i64 = 0;

    for (idx, item) in items.iter().enumerate() {
        let obj_id = ids[idx];
        let (first_child, last_child, child_visible) =
            insert_outline_level(doc, pages, obj_id, &item.children);
        total_visible += 1 + child_visible;

        let mut dict = lopdf::Dictionary::new();
        dict.set("Title", encode_pdf_title(&item.title));
        dict.set("Parent", lopdf::Object::Reference(parent_id));
        if idx > 0 {
            dict.set("Prev", lopdf::Object::Reference(ids[idx - 1]));
        }
        if idx + 1 < ids.len() {
            dict.set("Next", lopdf::Object::Reference(ids[idx + 1]));
        }
        if let (Some(fc), Some(lc)) = (first_child, last_child) {
            dict.set("First", lopdf::Object::Reference(fc));
            dict.set("Last", lopdf::Object::Reference(lc));
            dict.set("Count", lopdf::Object::Integer(child_visible));
        }
        if let Some(page_index) = item.page_index {
            let page_num = (page_index + 1) as u32;
            if let Some(&page_obj_id) = pages.get(&page_num) {
                let y_obj = match item.y_pt {
                    Some(y) if y.is_finite() => lopdf::Object::Real(f64::from(y)),
                    _ => lopdf::Object::Null,
                };
                dict.set(
                    "Dest",
                    lopdf::Object::Array(vec![
                        lopdf::Object::Reference(page_obj_id),
                        lopdf::Object::Name(b"XYZ".to_vec()),
                        lopdf::Object::Null,
                        y_obj,
                        lopdf::Object::Null,
                    ]),
                );
            }
        }
        doc.objects.insert(obj_id, lopdf::Object::Dictionary(dict));
    }

    (Some(ids[0]), Some(*ids.last().unwrap()), total_visible)
}

fn embed_bookmarks_in_pdf(path: &Path, bookmarks: &[PdfBookmarkItem]) -> Result<(), CoreError> {
    let mut doc = lopdf::Document::load(path).map_err(|e| {
        CoreError::Pdf(format!(
            "Failed to load PDF Document '{}' for saving Bookmarks: {e}",
            path.display()
        ))
    })?;

    if doc.is_encrypted() {
        return Err(CoreError::Pdf(
            "Saving embedded Bookmarks into encrypted PDF Documents is not supported yet."
                .to_string(),
        ));
    }

    let pages = doc.get_pages();
    let catalog_id = doc
        .trailer
        .get(b"Root")
        .and_then(lopdf::Object::as_reference)
        .map_err(|e| CoreError::Pdf(format!("PDF Document is missing a valid Catalog: {e}")))?;

    if bookmarks.is_empty() {
        if let Ok(catalog) = doc.get_object_mut(catalog_id).and_then(lopdf::Object::as_dict_mut) {
            catalog.remove(b"Outlines");
        }
    } else {
        let outlines_root_id = doc.new_object_id();
        let (first_id, last_id, total_visible) =
            insert_outline_level(&mut doc, &pages, outlines_root_id, bookmarks);

        let mut root_dict = lopdf::Dictionary::new();
        root_dict.set("Type", lopdf::Object::Name(b"Outlines".to_vec()));
        if let (Some(first), Some(last)) = (first_id, last_id) {
            root_dict.set("First", lopdf::Object::Reference(first));
            root_dict.set("Last", lopdf::Object::Reference(last));
            root_dict.set("Count", lopdf::Object::Integer(total_visible));
        }
        doc.objects
            .insert(outlines_root_id, lopdf::Object::Dictionary(root_dict));

        let catalog = doc
            .get_object_mut(catalog_id)
            .and_then(lopdf::Object::as_dict_mut)
            .map_err(|e| CoreError::Pdf(format!("PDF Catalog is not a dictionary: {e}")))?;
        catalog.set("Outlines", lopdf::Object::Reference(outlines_root_id));
    }

    let parent_dir = path.parent().unwrap_or_else(|| Path::new("."));
    let nonce = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("document.pdf");
    let tmp_path = parent_dir.join(format!(".{file_name}.jazzdocs-{nonce}.tmp"));

    if let Err(err) = doc.save(&tmp_path) {
        let _ = std::fs::remove_file(&tmp_path);
        return Err(CoreError::Pdf(format!(
            "Failed to write updated PDF Document '{}': {err}",
            path.display()
        )));
    }

    if let Err(err) = std::fs::rename(&tmp_path, path) {
        let _ = std::fs::remove_file(&tmp_path);
        return Err(CoreError::Io(err));
    }

    Ok(())
}

fn read_page_dimensions(doc: &PdfDocument<'_>) -> Result<Vec<PdfPageDimension>, CoreError> {
    let page_count = doc.pages().len() as usize;
    let mut pages = Vec::with_capacity(page_count);
    for idx in 0..page_count {
        let size = doc
            .pages()
            .page_size(idx as PdfPageIndex)
            .map_err(|e| CoreError::Pdf(format!("Failed to read size of page {idx}: {e}")))?;
        pages.push(PdfPageDimension {
            page_index: idx,
            width_pt: size.width().value,
            height_pt: size.height().value,
        });
    }
    Ok(pages)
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

    // Explicitly render onto clean white paper so Dark Mode never alters PDF Document colors.
    let render_config = PdfRenderConfig::new()
        .set_target_width(clamped_width as Pixels)
        .set_maximum_height(MAX_RENDER_HEIGHT_PX as Pixels)
        .set_clear_color(PdfColor::WHITE)
        .clear_before_rendering(true);

    let bitmap = page
        .render_with_config(&render_config)
        .map_err(|e| CoreError::Pdf(format!("Failed to render page {page_index}: {e}")))?;

    let rgba = bitmap
        .as_image()
        .map_err(|e| CoreError::Pdf(format!("Failed to convert page {page_index} bitmap: {e}")))?
        .to_rgba8();
    let width = rgba.width();
    let height = rgba.height();

    let mut png_bytes = Vec::new();
    let encoder =
        PngEncoder::new_with_quality(&mut png_bytes, CompressionType::Fast, FilterType::Sub);
    encoder
        .write_image(rgba.as_raw(), width, height, image::ExtendedColorType::Rgba8)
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

        let page_bounds = page
            .boundaries()
            .crop()
            .or_else(|_| page.boundaries().media())
            .map(|b| b.bounds)
            .unwrap_or_else(|_| {
                PdfRect::new(
                    PdfPoints::ZERO,
                    PdfPoints::ZERO,
                    page.height(),
                    page.width(),
                )
            });
        let origin_x = page_bounds.left().value;
        let origin_y = page_bounds.bottom().value;
        let page_width = page_bounds.width().value;
        let page_height = page_bounds.height().value;
        if page_width <= 0.0 || page_height <= 0.0 {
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
                let b = segment.bounds();
                let left = ((b.left().value - origin_x) / page_width).clamp(0.0, 1.0);
                let right = ((b.right().value - origin_x) / page_width).clamp(0.0, 1.0);
                let top = (1.0 - ((b.top().value - origin_y) / page_height)).clamp(0.0, 1.0);
                let bottom = (1.0 - ((b.bottom().value - origin_y) / page_height)).clamp(0.0, 1.0);
                let width = (right - left).max(0.0);
                let height = (bottom - top).max(0.0);
                if width > 0.0 && height > 0.0 {
                    rects.push(PdfNormalizedRect {
                        left,
                        top,
                        width,
                        height,
                    });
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
                match request {
                    PdfRequest::Open {
                        doc_id,
                        path,
                        title,
                        password,
                        reply,
                    } => {
                        let path_str = path.to_string_lossy().to_string();
                        match pdfium.load_pdf_from_file(&path, password.as_deref()) {
                            Ok(doc) => match read_page_dimensions(&doc) {
                                Ok(pages) => {
                                    let page_count = pages.len();
                                    let bookmarks = read_bookmarks(&doc);
                                    open_docs.insert(
                                        doc_id.clone(),
                                        OpenPdfEntry {
                                            doc,
                                            path,
                                            password,
                                        },
                                    );
                                    let _ = reply.send(Ok(OpenPdfResponse::Opened {
                                        document: PdfDocumentInfo {
                                            doc_id,
                                            path: path_str,
                                            title,
                                            page_count,
                                            pages,
                                            bookmarks,
                                        },
                                    }));
                                }
                                Err(err) => {
                                    let _ = reply.send(Err(err));
                                }
                            },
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
                        reply,
                    } => {
                        let res = match open_docs.get(&doc_id) {
                            Some(entry) => render_page_to_png(&entry.doc, page_index, pixel_width),
                            None => Err(CoreError::Pdf(format!(
                                "PDF Document '{doc_id}' is not open"
                            ))),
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
                    PdfRequest::SaveBookmarks {
                        doc_id,
                        bookmarks,
                        reply,
                    } => {
                        let res = match open_docs.remove(&doc_id) {
                            Some(entry) => {
                                let path = entry.path;
                                let password = entry.password;
                                // Drop PDFium document handle first so Windows does not hold a file lock
                                drop(entry.doc);
                                let embed_result = embed_bookmarks_in_pdf(&path, &bookmarks);
                                match pdfium.load_pdf_from_file(&path, password.as_deref()) {
                                    Ok(reloaded) => {
                                        let refreshed = read_bookmarks(&reloaded);
                                        open_docs.insert(
                                            doc_id,
                                            OpenPdfEntry {
                                                doc: reloaded,
                                                path,
                                                password,
                                            },
                                        );
                                        embed_result.map(|()| refreshed)
                                    }
                                    Err(reload_err) => match embed_result {
                                        Err(embed_err) => Err(embed_err),
                                        Ok(()) => Err(CoreError::Pdf(format!(
                                            "Saved Bookmarks, but failed to reload PDF Document '{}': {reload_err}",
                                            path.display()
                                        ))),
                                    },
                                }
                            }
                            None => Err(CoreError::Pdf(format!(
                                "PDF Document '{doc_id}' is not open"
                            ))),
                        };
                        let _ = reply.send(res);
                    }
                    PdfRequest::Close { doc_id, reply } => {
                        open_docs.remove(&doc_id);
                        let _ = reply.send(());
                    }
                }
            }
        })
        .map_err(|e| format!("Failed to spawn PDFium worker thread: {e}"))?;

    init_rx
        .recv()
        .map_err(|e| format!("PDFium worker initialization aborted: {e}"))??;

    Ok(PdfWorker {
        sender: Mutex::new(req_tx),
        search_generations: Mutex::new(HashMap::new()),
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
    rx.recv()
        .map_err(|_| CoreError::Pdf("PDFium worker dropped response".to_string()))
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

pub fn open_pdf(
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

pub fn render_pdf_page(
    doc_id: &str,
    page_index: usize,
    pixel_width: u32,
) -> Result<RenderedPdfPage, CoreError> {
    let doc_id_owned = doc_id.to_string();
    request_worker(|reply| PdfRequest::RenderPage {
        doc_id: doc_id_owned,
        page_index,
        pixel_width,
        reply,
    })?
}

pub fn search_pdf(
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

pub fn save_pdf_bookmarks(
    doc_id: &str,
    bookmarks: &[PdfBookmarkItem],
) -> Result<Vec<PdfBookmarkItem>, CoreError> {
    let doc_id_owned = doc_id.to_string();
    let bookmarks_owned = bookmarks.to_vec();
    request_worker(|reply| PdfRequest::SaveBookmarks {
        doc_id: doc_id_owned,
        bookmarks: bookmarks_owned,
        reply,
    })?
}

pub fn close_pdf(doc_id: &str) {
    if let Ok(w) = worker() {
        if let Ok(mut map) = w.search_generations.lock() {
            if let Some(counter) = map.remove(doc_id) {
                counter.fetch_add(1, Ordering::Relaxed);
            }
        }
    }
    let doc_id_owned = doc_id.to_string();
    let _ = request_worker(|reply| PdfRequest::Close {
        doc_id: doc_id_owned,
        reply,
    });
}
