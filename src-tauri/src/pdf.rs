use crate::core::CoreError;
use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
use base64::Engine;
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
const DEFAULT_ANNOTATION_COLOR: &str = "#F4D06F";
const DEFAULT_TEXT_BOX_COLOR: &str = "#18181B";
const DEFAULT_TEXT_BOX_FONT_SIZE: f32 = 12.0;
const DEFAULT_INK_STROKE_WIDTH: f32 = 2.5;

#[derive(Debug, Clone, Copy)]
struct PageBox {
    origin_x: f64,
    origin_y: f64,
    width: f64,
    height: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfPageDimension {
    pub page_index: usize,
    pub width_pt: f32,
    pub height_pt: f32,
    #[serde(default)]
    pub rotation_degrees: u16,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum PdfPageSource {
    #[serde(rename_all = "camelCase")]
    Original { page_index: usize },
    #[serde(rename_all = "camelCase")]
    External { path: String, page_index: usize },
    #[serde(rename_all = "camelCase")]
    Blank { width_pt: f32, height_pt: f32 },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfPageSpec {
    pub source: PdfPageSource,
    #[serde(default)]
    pub rotation_delta: i32,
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
pub struct PdfTextSpan {
    pub text: String,
    pub rect: PdfNormalizedRect,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfTextBlock {
    pub object_index: usize,
    pub page_index: usize,
    pub text: String,
    pub rect: PdfNormalizedRect,
    pub font_name: String,
    pub font_size_pt: f32,
    pub is_subset_font: bool,
    pub fallback_font: String,
    pub color: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfTextEdit {
    pub page_index: usize,
    pub object_index: usize,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfImagePlacement {
    pub id: String,
    pub page_index: usize,
    pub rect: PdfNormalizedRect,
    pub image_data_url: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PdfFormFieldKind {
    Text,
    Checkbox,
    Radio,
    Select,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfFormFieldInfo {
    pub id: String,
    pub name: String,
    pub page_index: usize,
    pub kind: PdfFormFieldKind,
    pub rect: PdfNormalizedRect,
    #[serde(default)]
    pub value: String,
    #[serde(default)]
    pub checked: bool,
    #[serde(default)]
    pub options: Vec<String>,
    #[serde(default)]
    pub export_value: String,
    #[serde(default)]
    pub multiline: bool,
    #[serde(default)]
    pub read_only: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PdfAnnotationKind {
    Highlight,
    Underline,
    Strikethrough,
    Note,
    TextBox,
    Ink,
}

impl PdfAnnotationKind {
    fn is_text_markup(self) -> bool {
        matches!(
            self,
            Self::Highlight | Self::Underline | Self::Strikethrough
        )
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfNormalizedPoint {
    pub x: f32,
    pub y: f32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfAnnotation {
    pub id: String,
    pub kind: PdfAnnotationKind,
    pub page_index: usize,
    pub rects: Vec<PdfNormalizedRect>,
    pub color: String,
    #[serde(default)]
    pub quoted_text: String,
    #[serde(default)]
    pub note: String,
    #[serde(default)]
    pub ink_strokes: Vec<Vec<PdfNormalizedPoint>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stroke_width: Option<f32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub font_size: Option<f32>,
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
    #[serde(default)]
    pub annotations: Vec<PdfAnnotation>,
    #[serde(default)]
    pub form_fields: Vec<PdfFormFieldInfo>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub overlay: Option<crate::overlay::PdfOverlaySnapshot>,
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
    GetPageText {
        doc_id: String,
        page_index: usize,
        reply: mpsc::SyncSender<Result<Vec<PdfTextSpan>, CoreError>>,
    },
    SaveAnnotations {
        doc_id: String,
        annotations: Vec<PdfAnnotation>,
        reply: mpsc::SyncSender<Result<Vec<PdfAnnotation>, CoreError>>,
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
    SavePages {
        doc_id: String,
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
    SaveContentEdits {
        doc_id: String,
        text_edits: Vec<PdfTextEdit>,
        images: Vec<PdfImagePlacement>,
        form_fields: Vec<PdfFormFieldInfo>,
        reply: mpsc::SyncSender<Result<Vec<PdfFormFieldInfo>, CoreError>>,
    },
    EmbedOverlay {
        doc_id: String,
        data: crate::overlay::PdfOverlayData,
        reply: mpsc::SyncSender<Result<PdfDocumentInfo, CoreError>>,
    },
    SaveCopy {
        doc_id: String,
        output_path: PathBuf,
        data: crate::overlay::PdfOverlayData,
        reply: mpsc::SyncSender<Result<(), CoreError>>,
    },
    ReloadFromDisk {
        doc_id: String,
        reply: mpsc::SyncSender<Result<PdfDocumentInfo, CoreError>>,
    },
    Close {
        doc_id: String,
        reply: mpsc::SyncSender<()>,
    },
}

struct OpenPdfEntry<'a> {
    doc: PdfDocument<'a>,
    base_doc: Option<PdfDocument<'a>>,
    external_docs: HashMap<PathBuf, PdfDocument<'a>>,
    page_specs: Option<Vec<PdfPageSpec>>,
    text_edits: Vec<PdfTextEdit>,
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

fn extract_destination(dest: &PdfDestination<'_>) -> (Option<usize>, Option<f32>) {
    (
        dest.page_index().ok().map(|idx| idx as usize),
        extract_destination_y(dest),
    )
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
                extract_destination(&d)
            } else if let Some(action) = bm.action() {
                action
                    .as_local_destination_action()
                    .and_then(|local| local.destination().ok())
                    .map(|d| extract_destination(&d))
                    .unwrap_or((None, None))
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

fn encode_pdf_string(value: &str) -> lopdf::Object {
    if value.is_ascii() {
        lopdf::Object::String(value.as_bytes().to_vec(), lopdf::StringFormat::Literal)
    } else {
        let mut bytes = Vec::with_capacity(2 + value.len() * 2);
        bytes.push(0xFE);
        bytes.push(0xFF);
        for unit in value.encode_utf16() {
            bytes.extend_from_slice(&unit.to_be_bytes());
        }
        lopdf::Object::String(bytes, lopdf::StringFormat::Hexadecimal)
    }
}

fn save_lopdf_atomically(doc: &mut lopdf::Document, path: &Path) -> Result<(), CoreError> {
    let tmp_path = temp_atomic_pdf_path(path);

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
        dict.set("Title", encode_pdf_string(&item.title));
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

    save_lopdf_atomically(&mut doc, path)
}

fn page_box_points(page: &PdfPage<'_>) -> PageBox {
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
    PageBox {
        origin_x: f64::from(page_bounds.left().value),
        origin_y: f64::from(page_bounds.bottom().value),
        width: f64::from(page_bounds.width().value),
        height: f64::from(page_bounds.height().value),
    }
}

fn normalize_pdf_rect(rect: PdfRect, page_box: PageBox) -> Option<PdfNormalizedRect> {
    if page_box.width <= 0.0 || page_box.height <= 0.0 {
        return None;
    }
    let left = ((f64::from(rect.left().value) - page_box.origin_x) / page_box.width)
        .clamp(0.0, 1.0) as f32;
    let right = ((f64::from(rect.right().value) - page_box.origin_x) / page_box.width)
        .clamp(0.0, 1.0) as f32;
    let top = (1.0 - ((f64::from(rect.top().value) - page_box.origin_y) / page_box.height))
        .clamp(0.0, 1.0) as f32;
    let bottom = (1.0 - ((f64::from(rect.bottom().value) - page_box.origin_y) / page_box.height))
        .clamp(0.0, 1.0) as f32;
    let width = (right - left).max(0.0);
    let height = (bottom - top).max(0.0);
    if width > 0.0 && height > 0.0 {
        Some(PdfNormalizedRect {
            left,
            top,
            width,
            height,
        })
    } else {
        None
    }
}

fn format_hex_color(color: PdfColor) -> String {
    format!("#{:02X}{:02X}{:02X}", color.red(), color.green(), color.blue())
}

fn parse_hex_color_rgb(hex: &str) -> (f64, f64, f64) {
    let parse_trimmed = |s: &str| -> Option<(f64, f64, f64)> {
        let trimmed = s.trim().trim_start_matches('#');
        if trimmed.len() != 6 {
            return None;
        }
        let r = u8::from_str_radix(&trimmed[0..2], 16).ok()?;
        let g = u8::from_str_radix(&trimmed[2..4], 16).ok()?;
        let b = u8::from_str_radix(&trimmed[4..6], 16).ok()?;
        Some((
            f64::from(r) / 255.0,
            f64::from(g) / 255.0,
            f64::from(b) / 255.0,
        ))
    };
    parse_trimmed(hex)
        .or_else(|| parse_trimmed(DEFAULT_ANNOTATION_COLOR))
        .unwrap_or((1.0, 1.0, 0.0))
}

fn read_page_text_spans(
    doc: &PdfDocument<'_>,
    page_index: usize,
) -> Result<Vec<PdfTextSpan>, CoreError> {
    let page_count = doc.pages().len() as usize;
    if page_index >= page_count {
        return Err(CoreError::Pdf(format!(
            "Page index {page_index} out of bounds (document has {page_count} pages)"
        )));
    }
    let page = doc
        .pages()
        .get(page_index as PdfPageIndex)
        .map_err(|e| CoreError::Pdf(format!("Failed to load page {page_index}: {e}")))?;
    let page_box = page_box_points(&page);
    if page_box.width <= 0.0 || page_box.height <= 0.0 {
        return Ok(Vec::new());
    }

    let page_text = page.text().map_err(|e| {
        CoreError::Pdf(format!("Failed to extract text on page {page_index}: {e}"))
    })?;

    let mut spans = Vec::new();
    for segment in page_text.segments().iter() {
        let text = segment.text();
        if text.trim().is_empty() {
            continue;
        }
        if let Some(rect) = normalize_pdf_rect(segment.bounds(), page_box) {
            spans.push(PdfTextSpan { text, rect });
        }
    }
    Ok(spans)
}

#[derive(Debug, Default)]
struct LopdfAnnotationExtra {
    ink_strokes: Vec<Vec<PdfNormalizedPoint>>,
    stroke_width: Option<f32>,
    font_size: Option<f32>,
    da_color: Option<String>,
}

fn parse_da_appearance(da: &str) -> (Option<f32>, Option<String>) {
    let tokens: Vec<&str> = da.split_whitespace().collect();
    let mut font_size = None;
    let mut color = None;
    for i in 0..tokens.len() {
        if tokens[i] == "Tf" && i >= 1 {
            if let Ok(sz) = tokens[i - 1].parse::<f32>() {
                if sz.is_finite() && sz > 0.0 {
                    font_size = Some(sz);
                }
            }
        } else if tokens[i] == "rg" && i >= 3 {
            if let (Ok(r), Ok(g), Ok(b)) = (
                tokens[i - 3].parse::<f64>(),
                tokens[i - 2].parse::<f64>(),
                tokens[i - 1].parse::<f64>(),
            ) {
                let clamp_u8 = |v: f64| (v.clamp(0.0, 1.0) * 255.0).round() as u8;
                color = Some(format!(
                    "#{:02X}{:02X}{:02X}",
                    clamp_u8(r),
                    clamp_u8(g),
                    clamp_u8(b)
                ));
            }
        }
    }
    (font_size, color)
}

fn resolve_lopdf_dict<'a>(
    doc: &'a lopdf::Document,
    obj: &'a lopdf::Object,
) -> Option<&'a lopdf::Dictionary> {
    match obj {
        lopdf::Object::Dictionary(d) => Some(d),
        lopdf::Object::Reference(r) => doc.get_object(*r).ok()?.as_dict().ok(),
        _ => None,
    }
}

fn resolve_lopdf_array<'a>(
    doc: &'a lopdf::Document,
    obj: &'a lopdf::Object,
) -> Option<&'a Vec<lopdf::Object>> {
    match obj {
        lopdf::Object::Array(a) => Some(a),
        lopdf::Object::Reference(r) => doc.get_object(*r).ok()?.as_array().ok(),
        _ => None,
    }
}

fn read_lopdf_annotation_extras(
    path: &Path,
) -> HashMap<(usize, usize), LopdfAnnotationExtra> {
    let mut extras = HashMap::new();
    let Ok(doc) = lopdf::Document::load(path) else {
        return extras;
    };
    if doc.is_encrypted() {
        return extras;
    }

    for (&page_num, &page_id) in &doc.get_pages() {
        let page_index = (page_num - 1) as usize;
        let page_box = resolve_lopdf_page_box(&doc, page_id);
        if page_box.width <= 0.0 || page_box.height <= 0.0 {
            continue;
        }
        let Some(page_dict) = doc.get_object(page_id).ok().and_then(|o| o.as_dict().ok()) else {
            continue;
        };
        let Some(annots_obj) = page_dict.get(b"Annots").ok() else {
            continue;
        };
        let Some(items) = resolve_lopdf_array(&doc, annots_obj) else {
            continue;
        };

        for (annot_idx, entry) in items.iter().enumerate() {
            let Some(dict) = resolve_lopdf_dict(&doc, entry) else {
                continue;
            };
            let Ok(subtype) = dict.get(b"Subtype").and_then(lopdf::Object::as_name) else {
                continue;
            };
            if !matches!(subtype, b"FreeText" | b"Ink") {
                continue;
            }

            let mut extra = LopdfAnnotationExtra::default();

            if let Some(bs_obj) = dict.get(b"BS").ok() {
                if let Some(bs_dict) = resolve_lopdf_dict(&doc, bs_obj) {
                    if let Some(w) = bs_dict.get(b"W").ok().and_then(lopdf_object_to_f64) {
                        if w.is_finite() && w > 0.0 {
                            extra.stroke_width = Some(w as f32);
                        }
                    }
                }
            }

            if subtype == b"FreeText" {
                if let Ok(lopdf::Object::String(bytes, _)) = dict.get(b"DA") {
                    let da_str = String::from_utf8_lossy(bytes);
                    let (font_size, da_color) = parse_da_appearance(&da_str);
                    extra.font_size = font_size;
                    extra.da_color = da_color;
                }
            }

            if subtype == b"Ink" {
                if let Some(ink_list_obj) = dict.get(b"InkList").ok() {
                    if let Some(paths) = resolve_lopdf_array(&doc, ink_list_obj) {
                        for path_obj in paths {
                            let Some(coords) = resolve_lopdf_array(&doc, path_obj) else {
                                continue;
                            };
                            let mut stroke = Vec::with_capacity(coords.len() / 2);
                            for pair in coords.chunks_exact(2) {
                                let (Some(px), Some(py)) = (
                                    lopdf_object_to_f64(&pair[0]),
                                    lopdf_object_to_f64(&pair[1]),
                                ) else {
                                    continue;
                                };
                                let x = ((px - page_box.origin_x) / page_box.width)
                                    .clamp(0.0, 1.0) as f32;
                                let y = (1.0 - ((py - page_box.origin_y) / page_box.height))
                                    .clamp(0.0, 1.0) as f32;
                                stroke.push(PdfNormalizedPoint { x, y });
                            }
                            if !stroke.is_empty() {
                                extra.ink_strokes.push(stroke);
                            }
                        }
                    }
                }
            }

            extras.insert((page_index, annot_idx), extra);
        }
    }

    extras
}

fn read_annotations(doc: &PdfDocument<'_>, path: &Path) -> Vec<PdfAnnotation> {
    let mut result = Vec::new();
    let page_count = doc.pages().len() as usize;
    let mut lopdf_extras = read_lopdf_annotation_extras(path);

    for page_index in 0..page_count {
        let Ok(page) = doc.pages().get(page_index as PdfPageIndex) else {
            continue;
        };
        let page_box = page_box_points(&page);
        if page_box.width <= 0.0 || page_box.height <= 0.0 {
            continue;
        }

        let mut page_text_opt: Option<Option<PdfPageText<'_>>> = None;

        for (annot_idx, annot) in page.annotations().iter().enumerate() {
            let kind = match annot.annotation_type() {
                PdfPageAnnotationType::Highlight => PdfAnnotationKind::Highlight,
                PdfPageAnnotationType::Underline => PdfAnnotationKind::Underline,
                PdfPageAnnotationType::Strikeout => PdfAnnotationKind::Strikethrough,
                PdfPageAnnotationType::Text => PdfAnnotationKind::Note,
                PdfPageAnnotationType::FreeText => PdfAnnotationKind::TextBox,
                PdfPageAnnotationType::Ink => PdfAnnotationKind::Ink,
                _ => continue,
            };

            let extra = lopdf_extras
                .remove(&(page_index, annot_idx))
                .unwrap_or_default();

            let mut rects = Vec::new();
            if kind.is_text_markup() {
                for qp in annot.attachment_points().iter() {
                    if let Some(r) = normalize_pdf_rect(qp.to_rect(), page_box) {
                        rects.push(r);
                    }
                }
            }
            if rects.is_empty() {
                if let Ok(bounds) = annot.bounds() {
                    if let Some(r) = normalize_pdf_rect(bounds, page_box) {
                        rects.push(r);
                    }
                }
            }
            if rects.is_empty() && extra.ink_strokes.is_empty() {
                continue;
            }

            // Per ISO 32000-1 Table 174, /FreeText text color lives in /DA (rg),
            // whereas /C is the background fill color.
            let color = if kind == PdfAnnotationKind::TextBox {
                extra
                    .da_color
                    .unwrap_or_else(|| DEFAULT_TEXT_BOX_COLOR.to_string())
            } else {
                annot
                    .stroke_color()
                    .or_else(|_| annot.fill_color())
                    .map(format_hex_color)
                    .unwrap_or_else(|_| DEFAULT_ANNOTATION_COLOR.to_string())
            };

            let note = annot.contents().unwrap_or_default();
            let id = annot
                .name()
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| format!("annot-p{page_index}-{annot_idx}"));

            let quoted_text = if kind.is_text_markup() {
                let text_ref = page_text_opt.get_or_insert_with(|| page.text().ok());
                text_ref
                    .as_ref()
                    .and_then(|pt| pt.for_annotation(&annot).ok())
                    .map(|raw| raw.split_whitespace().collect::<Vec<_>>().join(" "))
                    .unwrap_or_default()
            } else {
                String::new()
            };

            let stroke_width = if kind == PdfAnnotationKind::Ink {
                Some(extra.stroke_width.unwrap_or(DEFAULT_INK_STROKE_WIDTH))
            } else {
                None
            };
            let font_size = if kind == PdfAnnotationKind::TextBox {
                Some(extra.font_size.unwrap_or(DEFAULT_TEXT_BOX_FONT_SIZE))
            } else {
                None
            };

            result.push(PdfAnnotation {
                id,
                kind,
                page_index,
                rects,
                color,
                quoted_text,
                note,
                ink_strokes: if kind == PdfAnnotationKind::Ink {
                    extra.ink_strokes
                } else {
                    Vec::new()
                },
                stroke_width,
                font_size,
            });
        }
    }

    result
}

fn lopdf_object_to_f64(obj: &lopdf::Object) -> Option<f64> {
    match obj {
        lopdf::Object::Real(v) => Some(f64::from(*v)),
        lopdf::Object::Integer(v) => Some(*v as f64),
        _ => None,
    }
}

fn lopdf_rect_from_dict(
    doc: &lopdf::Document,
    dict: &lopdf::Dictionary,
    key: &[u8],
) -> Option<PageBox> {
    let obj = dict.get(key).ok()?;
    let arr = match obj {
        lopdf::Object::Array(a) => a,
        lopdf::Object::Reference(r) => doc.get_object(*r).ok()?.as_array().ok()?,
        _ => return None,
    };
    if arr.len() < 4 {
        return None;
    }
    let x1 = lopdf_object_to_f64(&arr[0])?;
    let y1 = lopdf_object_to_f64(&arr[1])?;
    let x2 = lopdf_object_to_f64(&arr[2])?;
    let y2 = lopdf_object_to_f64(&arr[3])?;
    let width = (x2 - x1).abs();
    let height = (y2 - y1).abs();
    if width > 0.0 && height > 0.0 {
        Some(PageBox {
            origin_x: x1.min(x2),
            origin_y: y1.min(y2),
            width,
            height,
        })
    } else {
        None
    }
}

fn resolve_lopdf_page_box(doc: &lopdf::Document, page_id: lopdf::ObjectId) -> PageBox {
    let mut current = Some(page_id);
    let mut depth = 0;
    while let Some(obj_id) = current {
        if depth > 32 {
            break;
        }
        depth += 1;
        let Ok(dict) = doc.get_object(obj_id).and_then(lopdf::Object::as_dict) else {
            break;
        };
        if let Some(crop) = lopdf_rect_from_dict(doc, dict, b"CropBox") {
            return crop;
        }
        if let Some(media) = lopdf_rect_from_dict(doc, dict, b"MediaBox") {
            return media;
        }
        current = dict
            .get(b"Parent")
            .ok()
            .and_then(|o| o.as_reference().ok());
    }
    PageBox {
        origin_x: 0.0,
        origin_y: 0.0,
        width: 612.0,
        height: 792.0,
    }
}

fn is_managed_annotation_subtype(doc: &lopdf::Document, obj: &lopdf::Object) -> bool {
    let dict = match obj {
        lopdf::Object::Dictionary(d) => Some(d),
        lopdf::Object::Reference(r) => doc.get_object(*r).ok().and_then(|o| o.as_dict().ok()),
        _ => None,
    };
    let Some(dict) = dict else {
        return false;
    };
    let Ok(subtype) = dict.get(b"Subtype").and_then(lopdf::Object::as_name) else {
        return false;
    };
    matches!(
        subtype,
        b"Highlight" | b"Underline" | b"StrikeOut" | b"Text" | b"FreeText" | b"Ink"
    )
}

fn resolved_stroke_width(annot: &PdfAnnotation) -> f64 {
    f64::from(
        annot
            .stroke_width
            .filter(|w| w.is_finite() && *w > 0.0)
            .unwrap_or(DEFAULT_INK_STROKE_WIDTH),
    )
}

fn solid_border_style(width: f64) -> lopdf::Dictionary {
    let mut bs = lopdf::Dictionary::new();
    bs.set("W", lopdf::Object::Real(width));
    bs.set("S", lopdf::Object::Name(b"S".to_vec()));
    bs
}

fn embed_annotations_in_pdf(
    path: &Path,
    annotations: &[PdfAnnotation],
) -> Result<(), CoreError> {
    let mut doc = lopdf::Document::load(path).map_err(|e| {
        CoreError::Pdf(format!(
            "Failed to load PDF Document '{}' for saving Annotations: {e}",
            path.display()
        ))
    })?;

    if doc.is_encrypted() {
        return Err(CoreError::Pdf(
            "Saving embedded Annotations into encrypted PDF Documents is not supported yet."
                .to_string(),
        ));
    }

    let pages = doc.get_pages();
    let mut by_page: HashMap<usize, Vec<&PdfAnnotation>> = HashMap::new();
    for annot in annotations {
        by_page.entry(annot.page_index).or_default().push(annot);
    }

    for (&page_num, &page_id) in &pages {
        let page_index = (page_num - 1) as usize;
        let page_box = resolve_lopdf_page_box(&doc, page_id);

        // Preserve any non-managed annotations (e.g. Link, Widget, FreeText, Ink)
        let mut retained: Vec<lopdf::Object> = Vec::new();
        let existing_annots = doc
            .get_object(page_id)
            .ok()
            .and_then(|o| o.as_dict().ok())
            .and_then(|d| d.get(b"Annots").ok())
            .cloned();

        if let Some(annots_obj) = existing_annots {
            let items = match annots_obj {
                lopdf::Object::Array(a) => Some(a),
                lopdf::Object::Reference(r) => doc
                    .get_object(r)
                    .ok()
                    .and_then(|o| o.as_array().ok())
                    .cloned(),
                _ => None,
            };
            if let Some(items) = items {
                for entry in items {
                    if !is_managed_annotation_subtype(&doc, &entry) {
                        retained.push(entry);
                    }
                }
            }
        }

        if let Some(page_annots) = by_page.get(&page_index) {
            for annot in page_annots {
                let mut min_llx = f64::INFINITY;
                let mut min_lly = f64::INFINITY;
                let mut max_urx = f64::NEG_INFINITY;
                let mut max_ury = f64::NEG_INFINITY;
                let mut quad_points: Vec<lopdf::Object> = Vec::new();
                let mut ink_list: Vec<lopdf::Object> = Vec::new();

                if annot.kind == PdfAnnotationKind::Ink {
                    let stroke_w = resolved_stroke_width(annot);
                    for stroke in &annot.ink_strokes {
                        if stroke.is_empty() {
                            continue;
                        }
                        let mut coords = Vec::with_capacity(stroke.len() * 2);
                        for pt in stroke {
                            let nx = f64::from(pt.x).clamp(0.0, 1.0);
                            let ny = f64::from(pt.y).clamp(0.0, 1.0);
                            let px = page_box.origin_x + nx * page_box.width;
                            let py = page_box.origin_y + (1.0 - ny) * page_box.height;
                            min_llx = min_llx.min(px - stroke_w);
                            min_lly = min_lly.min(py - stroke_w);
                            max_urx = max_urx.max(px + stroke_w);
                            max_ury = max_ury.max(py + stroke_w);
                            coords.push(lopdf::Object::Real(px));
                            coords.push(lopdf::Object::Real(py));
                        }
                        ink_list.push(lopdf::Object::Array(coords));
                    }
                    if ink_list.is_empty() {
                        continue;
                    }
                    min_llx = min_llx.max(page_box.origin_x);
                    min_lly = min_lly.max(page_box.origin_y);
                    max_urx = max_urx.min(page_box.origin_x + page_box.width);
                    max_ury = max_ury.min(page_box.origin_y + page_box.height);
                } else {
                    if annot.rects.is_empty() {
                        continue;
                    }
                    for r in &annot.rects {
                        let left = f64::from(r.left).clamp(0.0, 1.0);
                        let top = f64::from(r.top).clamp(0.0, 1.0);
                        let width = f64::from(r.width).clamp(0.0, 1.0 - left);
                        let height = f64::from(r.height).clamp(0.0, 1.0 - top);

                        let llx = page_box.origin_x + left * page_box.width;
                        let urx = page_box.origin_x + (left + width) * page_box.width;
                        let ury = page_box.origin_y + (1.0 - top) * page_box.height;
                        let lly = page_box.origin_y + (1.0 - (top + height)) * page_box.height;

                        min_llx = min_llx.min(llx);
                        min_lly = min_lly.min(lly);
                        max_urx = max_urx.max(urx);
                        max_ury = max_ury.max(ury);

                        if annot.kind.is_text_markup() {
                            // ISO 32000-1 Table 179 QuadPoints: top-left, top-right, bottom-left, bottom-right
                            quad_points.push(lopdf::Object::Real(llx));
                            quad_points.push(lopdf::Object::Real(ury));
                            quad_points.push(lopdf::Object::Real(urx));
                            quad_points.push(lopdf::Object::Real(ury));
                            quad_points.push(lopdf::Object::Real(llx));
                            quad_points.push(lopdf::Object::Real(lly));
                            quad_points.push(lopdf::Object::Real(urx));
                            quad_points.push(lopdf::Object::Real(lly));
                        }
                    }
                }

                if !min_llx.is_finite() || !max_urx.is_finite() {
                    continue;
                }

                let subtype: &[u8] = match annot.kind {
                    PdfAnnotationKind::Highlight => b"Highlight",
                    PdfAnnotationKind::Underline => b"Underline",
                    PdfAnnotationKind::Strikethrough => b"StrikeOut",
                    PdfAnnotationKind::Note => b"Text",
                    PdfAnnotationKind::TextBox => b"FreeText",
                    PdfAnnotationKind::Ink => b"Ink",
                };
                let (r, g, b) = parse_hex_color_rgb(&annot.color);

                let mut dict = lopdf::Dictionary::new();
                dict.set("Type", lopdf::Object::Name(b"Annot".to_vec()));
                dict.set("Subtype", lopdf::Object::Name(subtype.to_vec()));
                dict.set(
                    "Rect",
                    lopdf::Object::Array(vec![
                        lopdf::Object::Real(min_llx),
                        lopdf::Object::Real(min_lly),
                        lopdf::Object::Real(max_urx),
                        lopdf::Object::Real(max_ury),
                    ]),
                );
                if !quad_points.is_empty() {
                    dict.set("QuadPoints", lopdf::Object::Array(quad_points));
                }
                if !ink_list.is_empty() {
                    dict.set("InkList", lopdf::Object::Array(ink_list));
                }
                // For /FreeText, /C specifies background fill color (ISO 32000-1 Table 174),
                // while text color lives in /DA. Omit /C on TextBox to keep a transparent background.
                if annot.kind != PdfAnnotationKind::TextBox {
                    dict.set(
                        "C",
                        lopdf::Object::Array(vec![
                            lopdf::Object::Real(r),
                            lopdf::Object::Real(g),
                            lopdf::Object::Real(b),
                        ]),
                    );
                }
                let opacity = if annot.kind == PdfAnnotationKind::Highlight {
                    0.4_f64
                } else {
                    1.0_f64
                };
                dict.set("CA", lopdf::Object::Real(opacity));
                dict.set("F", lopdf::Object::Integer(4));
                if !annot.id.is_empty() {
                    dict.set("NM", encode_pdf_string(&annot.id));
                }
                if !annot.note.is_empty() {
                    dict.set("Contents", encode_pdf_string(&annot.note));
                }
                if annot.kind == PdfAnnotationKind::Note {
                    dict.set("Name", lopdf::Object::Name(b"Comment".to_vec()));
                }
                if annot.kind == PdfAnnotationKind::TextBox {
                    let font_size = annot
                        .font_size
                        .filter(|s| s.is_finite() && *s > 0.0)
                        .unwrap_or(DEFAULT_TEXT_BOX_FONT_SIZE);
                    let da = format!("/Helv {font_size:.1} Tf {r:.4} {g:.4} {b:.4} rg");
                    dict.set("DA", encode_pdf_string(&da));
                    dict.set("BS", lopdf::Object::Dictionary(solid_border_style(1.0)));
                }
                if annot.kind == PdfAnnotationKind::Ink {
                    let stroke_w = resolved_stroke_width(annot);
                    dict.set("BS", lopdf::Object::Dictionary(solid_border_style(stroke_w)));
                }

                let annot_id = doc.new_object_id();
                doc.objects.insert(annot_id, lopdf::Object::Dictionary(dict));
                retained.push(lopdf::Object::Reference(annot_id));
            }
        }

        if let Ok(page_dict) = doc
            .get_object_mut(page_id)
            .and_then(lopdf::Object::as_dict_mut)
        {
            if retained.is_empty() {
                page_dict.remove(b"Annots");
            } else {
                page_dict.set("Annots", lopdf::Object::Array(retained));
            }
        }
    }

    save_lopdf_atomically(&mut doc, path)
}

fn rotation_to_degrees(rotation: PdfPageRenderRotation) -> u16 {
    match rotation {
        PdfPageRenderRotation::None => 0,
        PdfPageRenderRotation::Degrees90 => 90,
        PdfPageRenderRotation::Degrees180 => 180,
        PdfPageRenderRotation::Degrees270 => 270,
    }
}

fn degrees_to_rotation(degrees: i32) -> PdfPageRenderRotation {
    match degrees.rem_euclid(360) {
        90 => PdfPageRenderRotation::Degrees90,
        180 => PdfPageRenderRotation::Degrees180,
        270 => PdfPageRenderRotation::Degrees270,
        _ => PdfPageRenderRotation::None,
    }
}

fn temp_atomic_pdf_path(path: &Path) -> PathBuf {
    let parent_dir = path.parent().unwrap_or_else(|| Path::new("."));
    let nonce = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("document.pdf");
    parent_dir.join(format!(".{file_name}.jazzdocs-{nonce}.tmp"))
}

fn read_page_dimensions(doc: &PdfDocument<'_>) -> Result<Vec<PdfPageDimension>, CoreError> {
    let page_count = doc.pages().len() as usize;
    let mut pages = Vec::with_capacity(page_count);
    for idx in 0..page_count {
        let page = doc
            .pages()
            .get(idx as PdfPageIndex)
            .map_err(|e| CoreError::Pdf(format!("Failed to load page {idx}: {e}")))?;
        let rotation_degrees =
            rotation_to_degrees(page.rotation().unwrap_or(PdfPageRenderRotation::None));
        pages.push(PdfPageDimension {
            page_index: idx,
            width_pt: page.width().value,
            height_pt: page.height().value,
            rotation_degrees,
        });
    }
    Ok(pages)
}

fn apply_page_plan_to_entry<'a>(
    entry: &mut OpenPdfEntry<'a>,
    pdfium: &'a Pdfium,
    specs: &[PdfPageSpec],
) -> Result<Vec<PdfPageDimension>, CoreError> {
    if specs.is_empty() {
        return Err(CoreError::Pdf(
            "A PDF Document must contain at least one page.".to_string(),
        ));
    }

    if entry.base_doc.is_none() {
        let base = pdfium
            .load_pdf_from_file(&entry.path, entry.password.as_deref())
            .map_err(|e| {
                CoreError::Pdf(format!(
                    "Failed to load base PDF Document '{}': {e}",
                    entry.path.display()
                ))
            })?;
        entry.base_doc = Some(base);
    }

    // Pre-load any referenced external PDF Documents into entry.external_docs
    let mut referenced_external: HashSet<PathBuf> = HashSet::new();
    for spec in specs {
        if let PdfPageSource::External { path, .. } = &spec.source {
            let ext_path = PathBuf::from(path);
            referenced_external.insert(ext_path.clone());
            if !entry.external_docs.contains_key(&ext_path) {
                let ext_doc = pdfium.load_pdf_from_file(&ext_path, None).map_err(|e| {
                    CoreError::Pdf(format!(
                        "Failed to open PDF Document '{}' for merge: {e}",
                        ext_path.display()
                    ))
                })?;
                entry.external_docs.insert(ext_path, ext_doc);
            }
        }
    }
    // Release handles to external PDF Documents no longer referenced (e.g. after Undo)
    entry
        .external_docs
        .retain(|path, _| referenced_external.contains(path));

    let base_doc = entry
        .base_doc
        .as_ref()
        .ok_or_else(|| CoreError::Pdf("Base PDF Document unavailable".to_string()))?;

    let mut new_doc = pdfium
        .create_new_pdf()
        .map_err(|e| CoreError::Pdf(format!("Failed to create PDFium working document: {e}")))?;

    for (dest_idx, spec) in specs.iter().enumerate() {
        let dest_page_index = dest_idx as PdfPageIndex;
        match &spec.source {
            PdfPageSource::Original { page_index } => {
                let src_len = base_doc.pages().len() as usize;
                if *page_index >= src_len {
                    return Err(CoreError::Pdf(format!(
                        "Source page index {page_index} out of bounds (base document has {src_len} pages)"
                    )));
                }
                new_doc
                    .pages_mut()
                    .copy_page_from_document(base_doc, *page_index as PdfPageIndex, dest_page_index)
                    .map_err(|e| {
                        CoreError::Pdf(format!("Failed to copy page {page_index}: {e}"))
                    })?;
            }
            PdfPageSource::External { path, page_index } => {
                let ext_path = PathBuf::from(path);
                let ext_doc = entry.external_docs.get(&ext_path).ok_or_else(|| {
                    CoreError::Pdf(format!("Merged PDF Document '{path}' is not loaded"))
                })?;
                let src_len = ext_doc.pages().len() as usize;
                if *page_index >= src_len {
                    return Err(CoreError::Pdf(format!(
                        "Merged page index {page_index} out of bounds in '{path}' ({src_len} pages)"
                    )));
                }
                new_doc
                    .pages_mut()
                    .copy_page_from_document(ext_doc, *page_index as PdfPageIndex, dest_page_index)
                    .map_err(|e| {
                        CoreError::Pdf(format!(
                            "Failed to copy page {page_index} from '{path}': {e}"
                        ))
                    })?;
            }
            PdfPageSource::Blank {
                width_pt,
                height_pt,
            } => {
                let w = if width_pt.is_finite() && *width_pt > 0.0 {
                    *width_pt
                } else {
                    612.0
                };
                let h = if height_pt.is_finite() && *height_pt > 0.0 {
                    *height_pt
                } else {
                    792.0
                };
                new_doc
                    .pages_mut()
                    .create_page_at_index(
                        PdfPagePaperSize::Custom(PdfPoints::new(w), PdfPoints::new(h)),
                        dest_page_index,
                    )
                    .map_err(|e| {
                        CoreError::Pdf(format!(
                            "Failed to insert blank page at index {dest_idx}: {e}"
                        ))
                    })?;
            }
        }

        let delta = spec.rotation_delta.rem_euclid(360);
        if delta != 0 {
            let mut page = new_doc.pages_mut().get(dest_page_index).map_err(|e| {
                CoreError::Pdf(format!("Failed to load page {dest_idx} for rotation: {e}"))
            })?;
            let current =
                rotation_to_degrees(page.rotation().unwrap_or(PdfPageRenderRotation::None)) as i32;
            page.set_rotation(degrees_to_rotation(current + delta));
        }
    }

    let dimensions = read_page_dimensions(&new_doc)?;
    entry.doc = new_doc;
    entry.page_specs = Some(specs.to_vec());
    entry.text_edits.clear();
    Ok(dimensions)
}

fn save_pages_and_reload<'a>(
    open_docs: &mut HashMap<String, OpenPdfEntry<'a>>,
    pdfium: &'a Pdfium,
    doc_id: String,
) -> Result<Vec<PdfPageDimension>, CoreError> {
    if let Some(entry) = open_docs.get(&doc_id) {
        if entry.password.is_some() {
            return Err(CoreError::Pdf(
                "Saving page edits into encrypted PDF Documents is not supported yet.".to_string(),
            ));
        }
    }
    let entry = open_docs
        .remove(&doc_id)
        .ok_or_else(|| CoreError::Pdf(format!("PDF Document '{doc_id}' is not open")))?;
    let path = entry.path;
    let password = entry.password;
    let tmp_path = temp_atomic_pdf_path(&path);

    if let Err(err) = entry.doc.save_to_file(&tmp_path) {
        let _ = std::fs::remove_file(&tmp_path);
        // Restore entry so the open document stays usable
        open_docs.insert(
            doc_id,
            OpenPdfEntry {
                doc: entry.doc,
                base_doc: entry.base_doc,
                external_docs: entry.external_docs,
                page_specs: entry.page_specs,
                text_edits: entry.text_edits,
                path: path.clone(),
                password,
            },
        );
        return Err(CoreError::Pdf(format!(
            "Failed to write updated PDF Document '{}': {err}",
            path.display()
        )));
    }

    // Release all PDFium handles before atomic rename so Windows does not hold a file lock
    drop(entry.doc);
    drop(entry.base_doc);
    drop(entry.external_docs);

    if let Err(err) = std::fs::rename(&tmp_path, &path) {
        let _ = std::fs::remove_file(&tmp_path);
        // Attempt to reopen original file so the handle isn't lost
        if let Ok(reopened) = pdfium.load_pdf_from_file(&path, password.as_deref()) {
            open_docs.insert(
                doc_id,
                OpenPdfEntry {
                    doc: reopened,
                    base_doc: None,
                    external_docs: HashMap::new(),
                    page_specs: None,
                    text_edits: Vec::new(),
                    path,
                    password,
                },
            );
        }
        return Err(CoreError::Io(err));
    }

    let reloaded = pdfium
        .load_pdf_from_file(&path, password.as_deref())
        .map_err(|e| {
            CoreError::Pdf(format!(
                "Saved PDF pages, but failed to reload PDF Document '{}': {e}",
                path.display()
            ))
        })?;
    let dimensions = read_page_dimensions(&reloaded)?;
    open_docs.insert(
        doc_id,
        OpenPdfEntry {
            doc: reloaded,
            base_doc: None,
            external_docs: HashMap::new(),
            page_specs: None,
            text_edits: Vec::new(),
            path,
            password,
        },
    );
    Ok(dimensions)
}

fn is_subset_font_name(name: &str) -> bool {
    let bytes = name.as_bytes();
    bytes.len() > 7 && bytes[6] == b'+' && bytes[..6].iter().all(|b| b.is_ascii_uppercase())
}

fn is_standard_font_name(name: &str) -> bool {
    let lower = name.trim().to_ascii_lowercase();
    matches!(
        lower.as_str(),
        "helvetica"
            | "helvetica-bold"
            | "helvetica-oblique"
            | "helvetica-boldoblique"
            | "times-roman"
            | "times-bold"
            | "times-italic"
            | "times-bolditalic"
            | "courier"
            | "courier-bold"
            | "courier-oblique"
            | "courier-boldoblique"
            | "symbol"
            | "zapfdingbats"
    )
}

fn is_subset_or_non_builtin(font: &PdfFont<'_>) -> bool {
    let name = font.name();
    if is_subset_font_name(&name) {
        return true;
    }
    if font.is_built_in() || is_standard_font_name(&name) {
        return false;
    }
    font.is_embedded().unwrap_or(true)
}

fn matching_builtin_font(font: &PdfFont<'_>) -> (PdfFontBuiltin, &'static str) {
    let name_lower = font.name().to_ascii_lowercase();
    let is_mono = font.is_fixed_pitch()
        || name_lower.contains("courier")
        || name_lower.contains("mono")
        || name_lower.contains("consolas");
    let is_serif = !is_mono
        && (font.is_serif()
            || name_lower.contains("times")
            || name_lower.contains("serif")
            || name_lower.contains("georgia")
            || name_lower.contains("garamond"));
    let is_bold = font.is_bold_reenforced()
        || matches!(
            font.weight(),
            Ok(PdfFontWeight::Weight600
                | PdfFontWeight::Weight700Bold
                | PdfFontWeight::Weight800
                | PdfFontWeight::Weight900)
        )
        || name_lower.contains("bold")
        || name_lower.contains("black")
        || name_lower.contains("heavy");
    let is_italic = font.is_italic()
        || name_lower.contains("italic")
        || name_lower.contains("oblique");

    match (is_mono, is_serif, is_bold, is_italic) {
        (true, _, true, true) => (PdfFontBuiltin::CourierBoldOblique, "Courier-BoldOblique"),
        (true, _, true, false) => (PdfFontBuiltin::CourierBold, "Courier-Bold"),
        (true, _, false, true) => (PdfFontBuiltin::CourierOblique, "Courier-Oblique"),
        (true, _, false, false) => (PdfFontBuiltin::Courier, "Courier"),
        (false, true, true, true) => (PdfFontBuiltin::TimesBoldItalic, "Times-BoldItalic"),
        (false, true, true, false) => (PdfFontBuiltin::TimesBold, "Times-Bold"),
        (false, true, false, true) => (PdfFontBuiltin::TimesItalic, "Times-Italic"),
        (false, true, false, false) => (PdfFontBuiltin::TimesRoman, "Times-Roman"),
        (false, false, true, true) => (PdfFontBuiltin::HelveticaBoldOblique, "Helvetica-BoldOblique"),
        (false, false, true, false) => (PdfFontBuiltin::HelveticaBold, "Helvetica-Bold"),
        (false, false, false, true) => (PdfFontBuiltin::HelveticaOblique, "Helvetica-Oblique"),
        (false, false, false, false) => (PdfFontBuiltin::Helvetica, "Helvetica"),
    }
}

fn resolved_text_font_size(text_obj: &PdfPageTextObject<'_>) -> f32 {
    let scaled_sz = text_obj.scaled_font_size().value;
    if scaled_sz.is_finite() && scaled_sz > 0.5 {
        scaled_sz
    } else {
        let unscaled = text_obj.unscaled_font_size().value;
        if unscaled.is_finite() && unscaled > 0.5 {
            unscaled
        } else {
            12.0
        }
    }
}

fn form_field_id(page_index: usize, annot_idx: usize) -> String {
    format!("form-p{page_index}-{annot_idx}")
}

fn read_page_text_blocks(
    doc: &PdfDocument<'_>,
    page_index: usize,
    active_edits: &[PdfTextEdit],
) -> Result<Vec<PdfTextBlock>, CoreError> {
    let page_count = doc.pages().len() as usize;
    if page_index >= page_count {
        return Err(CoreError::Pdf(format!(
            "Page index {page_index} out of bounds (document has {page_count} pages)"
        )));
    }
    let page = doc
        .pages()
        .get(page_index as PdfPageIndex)
        .map_err(|e| CoreError::Pdf(format!("Failed to load page {page_index}: {e}")))?;
    let page_box = page_box_points(&page);
    if page_box.width <= 0.0 || page_box.height <= 0.0 {
        return Ok(Vec::new());
    }

    let edit_map: HashMap<usize, &str> = active_edits
        .iter()
        .filter(|e| e.page_index == page_index)
        .map(|e| (e.object_index, e.text.as_str()))
        .collect();

    let mut blocks = Vec::new();
    for (object_index, obj) in page.objects().iter().enumerate() {
        let Some(text_obj) = obj.as_text_object() else {
            continue;
        };
        if !text_obj.is_visible() {
            continue;
        }
        let orig_text = text_obj.text();
        if orig_text.trim().is_empty() {
            continue;
        }
        let text = edit_map
            .get(&object_index)
            .map(|s| (*s).to_string())
            .unwrap_or(orig_text);
        let Ok(quad) = text_obj.bounds() else {
            continue;
        };
        let Some(rect) = normalize_pdf_rect(quad.to_rect(), page_box) else {
            continue;
        };
        let font = text_obj.font();
        let font_name = font.name();
        let is_subset = is_subset_or_non_builtin(&font);
        let (_, fallback_name) = matching_builtin_font(&font);
        let font_size_pt = resolved_text_font_size(text_obj);
        let color = text_obj
            .fill_color()
            .map(format_hex_color)
            .unwrap_or_else(|_| "#000000".to_string());

        blocks.push(PdfTextBlock {
            object_index,
            page_index,
            text,
            rect,
            font_name,
            font_size_pt,
            is_subset_font: is_subset,
            fallback_font: fallback_name.to_string(),
            color,
        });
    }
    Ok(blocks)
}

fn apply_text_edits_to_doc(
    doc: &mut PdfDocument<'_>,
    text_edits: &[PdfTextEdit],
) -> Result<(), CoreError> {
    if text_edits.is_empty() {
        return Ok(());
    }

    // Deduplicate edits per (page_index, object_index), keeping the last edit
    let mut by_page: HashMap<usize, HashMap<usize, String>> = HashMap::new();
    for edit in text_edits {
        by_page
            .entry(edit.page_index)
            .or_default()
            .insert(edit.object_index, edit.text.clone());
    }

    struct ResolvedTextReplacement {
        object_index: usize,
        x: PdfPoints,
        y: PdfPoints,
        font_size: PdfPoints,
        fill_color: PdfColor,
        fallback_builtin: PdfFontBuiltin,
        needs_fallback: bool,
        new_text: String,
    }

    let page_count = doc.pages().len() as usize;
    let mut page_indices: Vec<usize> = by_page.keys().copied().collect();
    page_indices.sort_unstable();

    for page_index in page_indices {
        if page_index >= page_count {
            return Err(CoreError::Pdf(format!(
                "Text edit page index {page_index} out of bounds (document has {page_count} pages)"
            )));
        }
        let edits_map = &by_page[&page_index];
        let mut replacements: Vec<ResolvedTextReplacement> = Vec::new();

        {
            let page = doc
                .pages()
                .get(page_index as PdfPageIndex)
                .map_err(|e| CoreError::Pdf(format!("Failed to load page {page_index}: {e}")))?;

            for (&object_index, new_text) in edits_map {
                let obj = page.objects().get(object_index).map_err(|e| {
                    CoreError::Pdf(format!(
                        "Text object {object_index} not found on page {page_index}: {e}"
                    ))
                })?;
                let Some(text_obj) = obj.as_text_object() else {
                    return Err(CoreError::Pdf(format!(
                        "Page object {object_index} on page {page_index} is not a text object"
                    )));
                };
                let bounds = text_obj
                    .bounds()
                    .map_err(|e| CoreError::Pdf(format!("Failed to read text bounds: {e}")))?
                    .to_rect();
                let font = text_obj.font();
                let needs_fallback = is_subset_or_non_builtin(&font);
                let (fallback_builtin, _) = matching_builtin_font(&font);
                let font_size_val = resolved_text_font_size(text_obj);
                let fill_color = text_obj.fill_color().unwrap_or(PdfColor::BLACK);

                replacements.push(ResolvedTextReplacement {
                    object_index,
                    x: bounds.left(),
                    y: bounds.bottom(),
                    font_size: PdfPoints::new(font_size_val),
                    fill_color,
                    fallback_builtin,
                    needs_fallback,
                    new_text: new_text.clone(),
                });
            }
        }

        // Sort descending by object_index so removals never shift lower object indices
        replacements.sort_by(|a, b| b.object_index.cmp(&a.object_index));

        // Pre-register any fallback standard fonts before mutably borrowing pages
        let mut font_tokens: Vec<PdfFontToken> = Vec::with_capacity(replacements.len());
        for rep in &replacements {
            font_tokens.push(doc.fonts_mut().new_built_in(rep.fallback_builtin));
        }

        let mut page = doc
            .pages_mut()
            .get(page_index as PdfPageIndex)
            .map_err(|e| CoreError::Pdf(format!("Failed to load page {page_index}: {e}")))?;

        for (rep, font_token) in replacements.into_iter().zip(font_tokens.into_iter()) {
            let mut updated_in_place = false;
            if !rep.needs_fallback && !rep.new_text.is_empty() {
                if let Ok(mut existing) = page.objects_mut().get(rep.object_index) {
                    if let Some(text_mut) = existing.as_text_object_mut() {
                        if text_mut.set_text(&rep.new_text).is_ok() {
                            updated_in_place = true;
                        }
                    }
                }
            }

            if !updated_in_place {
                page.objects_mut()
                    .remove_object_at_index(rep.object_index)
                    .map_err(|e| {
                        CoreError::Pdf(format!(
                            "Failed to remove original text object {}: {e}",
                            rep.object_index
                        ))
                    })?;

                if !rep.new_text.is_empty() {
                    let mut created = page
                        .objects_mut()
                        .create_text_object(
                            rep.x,
                            rep.y,
                            &rep.new_text,
                            font_token,
                            rep.font_size,
                        )
                        .map_err(|e| {
                            CoreError::Pdf(format!("Failed to create replacement text object: {e}"))
                        })?;
                    let _ = created.set_fill_color(rep.fill_color);
                }
            }
        }

        page.regenerate_content().map_err(|e| {
            CoreError::Pdf(format!(
                "Failed to regenerate PDF page {page_index} content after text edits: {e}"
            ))
        })?;
    }

    Ok(())
}

fn decode_image_data_url(data_url: &str) -> Result<image::DynamicImage, CoreError> {
    let base64_part = data_url
        .split_once(",")
        .map(|(_, b64)| b64)
        .unwrap_or(data_url)
        .trim();
    let bytes = BASE64_STANDARD
        .decode(base64_part)
        .map_err(|e| CoreError::Pdf(format!("Invalid base64 image data: {e}")))?;
    image::load_from_memory(&bytes)
        .map_err(|e| CoreError::Pdf(format!("Failed to decode image data: {e}")))
}

pub fn read_image_as_data_url(path: &Path) -> Result<String, CoreError> {
    let raw = std::fs::read(path)?;
    let img = image::load_from_memory(&raw).map_err(|e| {
        CoreError::Pdf(format!(
            "Failed to decode image '{}': {e}",
            path.display()
        ))
    })?;
    let rgba = img.to_rgba8();
    let mut png_bytes = Vec::new();
    let encoder =
        PngEncoder::new_with_quality(&mut png_bytes, CompressionType::Fast, FilterType::Sub);
    encoder
        .write_image(
            rgba.as_raw(),
            rgba.width(),
            rgba.height(),
            image::ExtendedColorType::Rgba8,
        )
        .map_err(|e| CoreError::Pdf(format!("Failed to encode image as PNG: {e}")))?;
    let encoded = BASE64_STANDARD.encode(&png_bytes);
    Ok(format!("data:image/png;base64,{encoded}"))
}

fn apply_image_placements_to_doc(
    doc: &mut PdfDocument<'_>,
    images: &[PdfImagePlacement],
) -> Result<(), CoreError> {
    if images.is_empty() {
        return Ok(());
    }
    let page_count = doc.pages().len() as usize;
    let mut by_page: HashMap<usize, Vec<&PdfImagePlacement>> = HashMap::new();
    for placement in images {
        by_page.entry(placement.page_index).or_default().push(placement);
    }

    for (page_index, placements) in by_page {
        if page_index >= page_count {
            return Err(CoreError::Pdf(format!(
                "Image placement page index {page_index} out of bounds (document has {page_count} pages)"
            )));
        }
        let mut page = doc
            .pages_mut()
            .get(page_index as PdfPageIndex)
            .map_err(|e| CoreError::Pdf(format!("Failed to load page {page_index}: {e}")))?;
        let page_box = page_box_points(&page);

        for placement in placements {
            let dyn_img = decode_image_data_url(&placement.image_data_url)?;
            let left = f64::from(placement.rect.left).clamp(0.0, 1.0);
            let top = f64::from(placement.rect.top).clamp(0.0, 1.0);
            let width = f64::from(placement.rect.width).clamp(0.005, 1.0 - left);
            let height = f64::from(placement.rect.height).clamp(0.005, 1.0 - top);

            let x_pt = (page_box.origin_x + left * page_box.width) as f32;
            let w_pt = (width * page_box.width) as f32;
            let h_pt = (height * page_box.height) as f32;
            let y_pt = (page_box.origin_y + (1.0 - (top + height)) * page_box.height) as f32;

            page.objects_mut()
                .create_image_object(
                    PdfPoints::new(x_pt),
                    PdfPoints::new(y_pt),
                    &dyn_img,
                    Some(PdfPoints::new(w_pt)),
                    Some(PdfPoints::new(h_pt)),
                )
                .map_err(|e| {
                    CoreError::Pdf(format!(
                        "Failed to insert image '{}' on page {page_index}: {e}",
                        placement.id
                    ))
                })?;
        }

        page.regenerate_content().map_err(|e| {
            CoreError::Pdf(format!(
                "Failed to regenerate PDF page {page_index} content after inserting images: {e}"
            ))
        })?;
    }

    Ok(())
}

#[derive(Debug, Default)]
struct LopdfWidgetExtra {
    export_value: Option<String>,
    raw_value: Option<String>,
    options: Vec<String>,
}

fn decode_lopdf_string(obj: &lopdf::Object) -> Option<String> {
    match obj {
        lopdf::Object::String(bytes, _) => {
            if bytes.len() >= 2 && bytes[0] == 0xFE && bytes[1] == 0xFF {
                let units: Vec<u16> = bytes[2..]
                    .chunks_exact(2)
                    .map(|pair| u16::from_be_bytes([pair[0], pair[1]]))
                    .collect();
                Some(String::from_utf16_lossy(&units))
            } else {
                Some(String::from_utf8_lossy(bytes).to_string())
            }
        }
        lopdf::Object::Name(bytes) => Some(String::from_utf8_lossy(bytes).to_string()),
        _ => None,
    }
}

fn resolve_lopdf_inherited<'a>(
    doc: &'a lopdf::Document,
    dict: &'a lopdf::Dictionary,
    key: &[u8],
) -> Option<&'a lopdf::Object> {
    if let Ok(val) = dict.get(key) {
        return Some(val);
    }
    let mut parent = dict.get(b"Parent").ok().and_then(|o| o.as_reference().ok());
    let mut depth = 0;
    while let Some(pid) = parent {
        if depth > 16 {
            break;
        }
        depth += 1;
        let Ok(pdict) = doc.get_object(pid).and_then(lopdf::Object::as_dict) else {
            break;
        };
        if let Ok(val) = pdict.get(key) {
            return Some(val);
        }
        parent = pdict.get(b"Parent").ok().and_then(|o| o.as_reference().ok());
    }
    None
}

fn read_lopdf_widget_extras(path: &Path) -> HashMap<(usize, usize), LopdfWidgetExtra> {
    let mut extras = HashMap::new();
    let Ok(doc) = lopdf::Document::load(path) else {
        return extras;
    };
    if doc.is_encrypted() {
        return extras;
    }

    for (&page_num, &page_id) in &doc.get_pages() {
        let page_index = (page_num - 1) as usize;
        let Some(page_dict) = doc.get_object(page_id).ok().and_then(|o| o.as_dict().ok()) else {
            continue;
        };
        let Some(annots_obj) = page_dict.get(b"Annots").ok() else {
            continue;
        };
        let Some(items) = resolve_lopdf_array(&doc, annots_obj) else {
            continue;
        };

        for (annot_idx, entry) in items.iter().enumerate() {
            let Some(dict) = resolve_lopdf_dict(&doc, entry) else {
                continue;
            };
            let Ok(subtype) = dict.get(b"Subtype").and_then(lopdf::Object::as_name) else {
                continue;
            };
            if subtype != b"Widget" {
                continue;
            }

            let mut extra = LopdfWidgetExtra::default();

            // Extract on-state export value from /AP /N dictionary keys (first key != "Off")
            if let Some(ap_obj) = dict.get(b"AP").ok() {
                if let Some(ap_dict) = resolve_lopdf_dict(&doc, ap_obj) {
                    if let Some(n_obj) = ap_dict.get(b"N").ok() {
                        if let Some(n_dict) = resolve_lopdf_dict(&doc, n_obj) {
                            for (key, _) in n_dict.iter() {
                                let name = String::from_utf8_lossy(key).to_string();
                                if name != "Off" {
                                    extra.export_value = Some(name);
                                    break;
                                }
                            }
                        }
                    }
                }
            }

            if let Some(v_obj) = resolve_lopdf_inherited(&doc, dict, b"V") {
                extra.raw_value = decode_lopdf_string(v_obj);
            }

            if let Some(opt_obj) = resolve_lopdf_inherited(&doc, dict, b"Opt") {
                if let Some(opt_arr) = resolve_lopdf_array(&doc, opt_obj) {
                    for item in opt_arr {
                        if let Some(label) = decode_lopdf_string(item) {
                            extra.options.push(label);
                        } else if let Some(pair) = resolve_lopdf_array(&doc, item) {
                            if let Some(label) = pair.get(1).or_else(|| pair.first()).and_then(decode_lopdf_string) {
                                extra.options.push(label);
                            }
                        }
                    }
                }
            }

            extras.insert((page_index, annot_idx), extra);
        }
    }

    extras
}

fn read_form_fields(doc: &PdfDocument<'_>, path: &Path) -> Vec<PdfFormFieldInfo> {
    let mut fields = Vec::new();
    let page_count = doc.pages().len() as usize;
    let mut widget_extras = read_lopdf_widget_extras(path);

    for page_index in 0..page_count {
        let Ok(page) = doc.pages().get(page_index as PdfPageIndex) else {
            continue;
        };
        let page_box = page_box_points(&page);
        if page_box.width <= 0.0 || page_box.height <= 0.0 {
            continue;
        }

        for (annot_idx, annot) in page.annotations().iter().enumerate() {
            let Some(widget) = annot.as_widget_annotation() else {
                continue;
            };
            let Some(form_field) = widget.form_field() else {
                continue;
            };
            let Ok(bounds) = annot.bounds() else {
                continue;
            };
            let Some(rect) = normalize_pdf_rect(bounds, page_box) else {
                continue;
            };

            let extra = widget_extras
                .remove(&(page_index, annot_idx))
                .unwrap_or_default();
            let id = form_field_id(page_index, annot_idx);
            let name = form_field.name().unwrap_or_else(|| id.clone());
            let read_only = form_field.is_read_only();

            match form_field {
                PdfFormField::Text(tf) => {
                    fields.push(PdfFormFieldInfo {
                        id,
                        name,
                        page_index,
                        kind: PdfFormFieldKind::Text,
                        rect,
                        value: tf.value().or(extra.raw_value).unwrap_or_default(),
                        checked: false,
                        options: Vec::new(),
                        export_value: String::new(),
                        multiline: tf.is_multiline(),
                        read_only,
                    });
                }
                PdfFormField::Checkbox(cb) => {
                    let export_value = extra.export_value.unwrap_or_else(|| "Yes".to_string());
                    let checked = cb.is_checked().unwrap_or_else(|_| {
                        extra
                            .raw_value
                            .as_deref()
                            .is_some_and(|v| v == export_value || v == "Yes")
                    });
                    fields.push(PdfFormFieldInfo {
                        id,
                        name,
                        page_index,
                        kind: PdfFormFieldKind::Checkbox,
                        rect,
                        value: String::new(),
                        checked,
                        options: Vec::new(),
                        export_value,
                        multiline: false,
                        read_only,
                    });
                }
                PdfFormField::RadioButton(rb) => {
                    let export_value = extra
                        .export_value
                        .unwrap_or_else(|| format!("Option{}", rb.index_in_group() + 1));
                    let checked = rb.is_checked().unwrap_or(false)
                        || rb
                            .group_value()
                            .or(extra.raw_value)
                            .as_deref()
                            .is_some_and(|v| v == export_value);
                    fields.push(PdfFormFieldInfo {
                        id,
                        name,
                        page_index,
                        kind: PdfFormFieldKind::Radio,
                        rect,
                        value: String::new(),
                        checked,
                        options: Vec::new(),
                        export_value,
                        multiline: false,
                        read_only,
                    });
                }
                PdfFormField::ComboBox(cb) => {
                    let mut options: Vec<String> = cb
                        .options()
                        .iter()
                        .filter_map(|o| o.label().cloned())
                        .collect();
                    if options.is_empty() {
                        options = extra.options;
                    }
                    let value = cb.value().or(extra.raw_value).unwrap_or_default();
                    fields.push(PdfFormFieldInfo {
                        id,
                        name,
                        page_index,
                        kind: PdfFormFieldKind::Select,
                        rect,
                        value,
                        checked: false,
                        options,
                        export_value: String::new(),
                        multiline: false,
                        read_only,
                    });
                }
                PdfFormField::ListBox(lb) => {
                    let mut options: Vec<String> = lb
                        .options()
                        .iter()
                        .filter_map(|o| o.label().cloned())
                        .collect();
                    if options.is_empty() {
                        options = extra.options;
                    }
                    let value = lb.value().or(extra.raw_value).unwrap_or_default();
                    fields.push(PdfFormFieldInfo {
                        id,
                        name,
                        page_index,
                        kind: PdfFormFieldKind::Select,
                        rect,
                        value,
                        checked: false,
                        options,
                        export_value: String::new(),
                        multiline: false,
                        read_only,
                    });
                }
                _ => {}
            }
        }
    }

    fields
}

fn embed_form_fields_in_pdf(
    path: &Path,
    form_fields: &[PdfFormFieldInfo],
) -> Result<(), CoreError> {
    if form_fields.is_empty() {
        return Ok(());
    }

    let mut doc = lopdf::Document::load(path).map_err(|e| {
        CoreError::Pdf(format!(
            "Failed to load PDF Document '{}' for saving AcroForm fields: {e}",
            path.display()
        ))
    })?;

    if doc.is_encrypted() {
        return Err(CoreError::Pdf(
            "Saving AcroForm edits into encrypted PDF Documents is not supported yet.".to_string(),
        ));
    }

    let by_id: HashMap<&str, &PdfFormFieldInfo> = form_fields
        .iter()
        .map(|f| (f.id.as_str(), f))
        .collect();
    // Track which radio groups have any checked option so all-unchecked groups reset /V to /Off
    let mut radio_group_selected: HashMap<&str, Option<&str>> = HashMap::new();
    for f in form_fields {
        if f.kind == PdfFormFieldKind::Radio {
            let entry = radio_group_selected.entry(f.name.as_str()).or_insert(None);
            if f.checked {
                let on_name = if f.export_value.is_empty() {
                    "Yes"
                } else {
                    f.export_value.as_str()
                };
                *entry = Some(on_name);
            }
        }
    }

    // Ensure /AcroForm has /NeedAppearances true so viewers regenerate text/select appearances
    if let Ok(catalog_id) = doc
        .trailer
        .get(b"Root")
        .and_then(lopdf::Object::as_reference)
    {
        let acroform_ref = doc
            .get_object(catalog_id)
            .ok()
            .and_then(|o| o.as_dict().ok())
            .and_then(|d| d.get(b"AcroForm").ok())
            .and_then(|o| o.as_reference().ok());
        if let Some(af_id) = acroform_ref {
            if let Ok(af_dict) = doc
                .get_object_mut(af_id)
                .and_then(lopdf::Object::as_dict_mut)
            {
                af_dict.set("NeedAppearances", lopdf::Object::Boolean(true));
            }
        } else if let Ok(cat_dict) = doc
            .get_object_mut(catalog_id)
            .and_then(lopdf::Object::as_dict_mut)
        {
            if let Ok(lopdf::Object::Dictionary(af_dict)) = cat_dict.get_mut(b"AcroForm") {
                af_dict.set("NeedAppearances", lopdf::Object::Boolean(true));
            }
        }
    }

    let pages = doc.get_pages();
    for (&page_num, &page_id) in &pages {
        let page_index = (page_num - 1) as usize;
        let annot_refs: Vec<(usize, lopdf::ObjectId)> = {
            let Some(page_dict) = doc.get_object(page_id).ok().and_then(|o| o.as_dict().ok())
            else {
                continue;
            };
            let Some(annots_obj) = page_dict.get(b"Annots").ok() else {
                continue;
            };
            let Some(items) = resolve_lopdf_array(&doc, annots_obj) else {
                continue;
            };
            items
                .iter()
                .enumerate()
                .filter_map(|(idx, obj)| obj.as_reference().ok().map(|r| (idx, r)))
                .collect()
        };

        for (annot_idx, widget_id) in annot_refs {
            let id = form_field_id(page_index, annot_idx);
            let matched_field = by_id.get(id.as_str()).copied().or_else(|| {
                // Fallback match by (page_index, /T name, /AP /N export_value) in case annot_idx shifted
                let dict = doc.get_object(widget_id).ok()?.as_dict().ok()?;
                let field_name = resolve_lopdf_inherited(&doc, dict, b"T")
                    .and_then(decode_lopdf_string)?;
                let mut export_name = None;
                if let Some(ap_dict) = dict.get(b"AP").ok().and_then(|o| resolve_lopdf_dict(&doc, o)) {
                    if let Some(n_dict) = ap_dict.get(b"N").ok().and_then(|o| resolve_lopdf_dict(&doc, o)) {
                        for (k, _) in n_dict.iter() {
                            let s = String::from_utf8_lossy(k).to_string();
                            if s != "Off" {
                                export_name = Some(s);
                                break;
                            }
                        }
                    }
                }
                form_fields.iter().find(|f| {
                    f.page_index == page_index
                        && f.name == field_name
                        && (f.kind != PdfFormFieldKind::Radio
                            || export_name.as_deref() == Some(f.export_value.as_str()))
                })
            });
            let Some(field) = matched_field else {
                continue;
            };

            let parent_id = doc
                .get_object(widget_id)
                .ok()
                .and_then(|o| o.as_dict().ok())
                .and_then(|d| d.get(b"Parent").ok())
                .and_then(|o| o.as_reference().ok());

            match field.kind {
                PdfFormFieldKind::Text => {
                    let target_id = parent_id.unwrap_or(widget_id);
                    if let Ok(target_dict) = doc
                        .get_object_mut(target_id)
                        .and_then(lopdf::Object::as_dict_mut)
                    {
                        target_dict.set("V", encode_pdf_string(&field.value));
                    }
                    if let Ok(widget_dict) = doc
                        .get_object_mut(widget_id)
                        .and_then(lopdf::Object::as_dict_mut)
                    {
                        if parent_id.is_none() {
                            widget_dict.set("V", encode_pdf_string(&field.value));
                        }
                        widget_dict.remove(b"AP");
                    }
                }
                PdfFormFieldKind::Checkbox => {
                    let on_name = if field.export_value.is_empty() {
                        "Yes"
                    } else {
                        field.export_value.as_str()
                    };
                    let state_name = if field.checked { on_name } else { "Off" };
                    let name_obj = lopdf::Object::Name(state_name.as_bytes().to_vec());
                    if let Some(pid) = parent_id {
                        if let Ok(pdict) = doc
                            .get_object_mut(pid)
                            .and_then(lopdf::Object::as_dict_mut)
                        {
                            pdict.set("V", name_obj.clone());
                        }
                    }
                    if let Ok(widget_dict) = doc
                        .get_object_mut(widget_id)
                        .and_then(lopdf::Object::as_dict_mut)
                    {
                        if parent_id.is_none() {
                            widget_dict.set("V", name_obj.clone());
                        }
                        widget_dict.set("AS", name_obj);
                    }
                }
                PdfFormFieldKind::Radio => {
                    let on_name = if field.export_value.is_empty() {
                        "Yes"
                    } else {
                        field.export_value.as_str()
                    };
                    let state_name = if field.checked { on_name } else { "Off" };
                    let state_obj = lopdf::Object::Name(state_name.as_bytes().to_vec());
                    let group_v = radio_group_selected
                        .get(field.name.as_str())
                        .copied()
                        .flatten()
                        .unwrap_or("Off");
                    let group_v_obj = lopdf::Object::Name(group_v.as_bytes().to_vec());
                    if let Ok(widget_dict) = doc
                        .get_object_mut(widget_id)
                        .and_then(lopdf::Object::as_dict_mut)
                    {
                        widget_dict.set("AS", state_obj);
                        if parent_id.is_none() {
                            widget_dict.set("V", group_v_obj.clone());
                        }
                    }
                    if let Some(pid) = parent_id {
                        if let Ok(pdict) = doc
                            .get_object_mut(pid)
                            .and_then(lopdf::Object::as_dict_mut)
                        {
                            pdict.set("V", group_v_obj);
                        }
                    }
                }
                PdfFormFieldKind::Select => {
                    let target_id = parent_id.unwrap_or(widget_id);
                    let selected_idx = field.options.iter().position(|o| o == &field.value);
                    if let Ok(target_dict) = doc
                        .get_object_mut(target_id)
                        .and_then(lopdf::Object::as_dict_mut)
                    {
                        target_dict.set("V", encode_pdf_string(&field.value));
                        if let Some(idx) = selected_idx {
                            target_dict.set(
                                "I",
                                lopdf::Object::Array(vec![lopdf::Object::Integer(idx as i64)]),
                            );
                        } else {
                            target_dict.remove(b"I");
                        }
                    }
                    if let Ok(widget_dict) = doc
                        .get_object_mut(widget_id)
                        .and_then(lopdf::Object::as_dict_mut)
                    {
                        widget_dict.remove(b"AP");
                    }
                }
            }
        }
    }

    save_lopdf_atomically(&mut doc, path)
}

fn apply_text_edits_to_entry<'a>(
    entry: &mut OpenPdfEntry<'a>,
    pdfium: &'a Pdfium,
    text_edits: &[PdfTextEdit],
) -> Result<(), CoreError> {
    if let Some(specs) = entry.page_specs.clone() {
        apply_page_plan_to_entry(entry, pdfium, &specs)?;
        apply_text_edits_to_doc(&mut entry.doc, text_edits)?;
        entry.text_edits = text_edits.to_vec();
        return Ok(());
    }

    if entry.base_doc.is_none() {
        let base = pdfium
            .load_pdf_from_file(&entry.path, entry.password.as_deref())
            .map_err(|e| {
                CoreError::Pdf(format!(
                    "Failed to load base PDF Document '{}' for text edits: {e}",
                    entry.path.display()
                ))
            })?;
        entry.base_doc = Some(base);
    }

    let mut fresh = pdfium
        .load_pdf_from_file(&entry.path, entry.password.as_deref())
        .map_err(|e| {
            CoreError::Pdf(format!(
                "Failed to reload base PDF Document '{}' for text edits: {e}",
                entry.path.display()
            ))
        })?;
    apply_text_edits_to_doc(&mut fresh, text_edits)?;
    entry.doc = fresh;
    entry.text_edits = text_edits.to_vec();
    Ok(())
}

fn save_content_edits_and_reload<'a>(
    open_docs: &mut HashMap<String, OpenPdfEntry<'a>>,
    pdfium: &'a Pdfium,
    doc_id: String,
    text_edits: &[PdfTextEdit],
    images: &[PdfImagePlacement],
    form_fields: &[PdfFormFieldInfo],
) -> Result<Vec<PdfFormFieldInfo>, CoreError> {
    if let Some(entry) = open_docs.get(&doc_id) {
        if entry.password.is_some() {
            return Err(CoreError::Pdf(
                "Saving content edits into encrypted PDF Documents is not supported yet."
                    .to_string(),
            ));
        }
    }

    let entry = open_docs
        .remove(&doc_id)
        .ok_or_else(|| CoreError::Pdf(format!("PDF Document '{doc_id}' is not open")))?;
    let path = entry.path.clone();
    let password = entry.password.clone();

    let has_object_edits = !text_edits.is_empty() || !images.is_empty();
    if has_object_edits {
        let mut working = match pdfium.load_pdf_from_file(&path, password.as_deref()) {
            Ok(doc) => doc,
            Err(err) => {
                open_docs.insert(doc_id, entry);
                return Err(CoreError::Pdf(format!(
                    "Failed to load PDF Document '{}' for saving content edits: {err}",
                    path.display()
                )));
            }
        };

        if let Err(err) = apply_text_edits_to_doc(&mut working, text_edits)
            .and_then(|()| apply_image_placements_to_doc(&mut working, images))
        {
            open_docs.insert(doc_id, entry);
            return Err(err);
        }

        let tmp_path = temp_atomic_pdf_path(&path);
        if let Err(err) = working.save_to_file(&tmp_path) {
            let _ = std::fs::remove_file(&tmp_path);
            open_docs.insert(doc_id, entry);
            return Err(CoreError::Pdf(format!(
                "Failed to write updated PDF Document '{}': {err}",
                path.display()
            )));
        }
        drop(working);
        drop(entry.doc);
        drop(entry.base_doc);
        drop(entry.external_docs);

        if let Err(err) = std::fs::rename(&tmp_path, &path) {
            let _ = std::fs::remove_file(&tmp_path);
            if let Ok(reopened) = pdfium.load_pdf_from_file(&path, password.as_deref()) {
                open_docs.insert(
                    doc_id,
                    OpenPdfEntry {
                        doc: reopened,
                        base_doc: None,
                        external_docs: HashMap::new(),
                        page_specs: None,
                        text_edits: Vec::new(),
                        path,
                        password,
                    },
                );
            }
            return Err(CoreError::Io(err));
        }
    } else {
        drop(entry.doc);
        drop(entry.base_doc);
        drop(entry.external_docs);
    }

    let form_result = if !form_fields.is_empty() {
        embed_form_fields_in_pdf(&path, form_fields)
    } else {
        Ok(())
    };

    match pdfium.load_pdf_from_file(&path, password.as_deref()) {
        Ok(reloaded) => {
            let refreshed_fields = read_form_fields(&reloaded, &path);
            open_docs.insert(
                doc_id,
                OpenPdfEntry {
                    doc: reloaded,
                    base_doc: None,
                    external_docs: HashMap::new(),
                    page_specs: None,
                    text_edits: Vec::new(),
                    path,
                    password,
                },
            );
            form_result.map(|()| refreshed_fields)
        }
        Err(reload_err) => match form_result {
            Err(form_err) => Err(form_err),
            Ok(()) => Err(CoreError::Pdf(format!(
                "Saved content edits, but failed to reload PDF Document '{}': {reload_err}",
                path.display()
            ))),
        },
    }
}

fn extract_pages_to_file<'a>(
    doc: &PdfDocument<'a>,
    pdfium: &'a Pdfium,
    page_indices: &[usize],
    output_path: &Path,
) -> Result<(), CoreError> {
    if page_indices.is_empty() {
        return Err(CoreError::Pdf(
            "Select at least one page to extract.".to_string(),
        ));
    }
    let total_pages = doc.pages().len() as usize;
    for &idx in page_indices {
        if idx >= total_pages {
            return Err(CoreError::Pdf(format!(
                "Extract page index {idx} out of bounds (document has {total_pages} pages)"
            )));
        }
    }

    if let Some(parent) = output_path.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent)?;
        }
    }

    let mut extracted = pdfium
        .create_new_pdf()
        .map_err(|e| CoreError::Pdf(format!("Failed to create PDFium extract document: {e}")))?;

    for (dest_idx, &src_idx) in page_indices.iter().enumerate() {
        extracted
            .pages_mut()
            .copy_page_from_document(doc, src_idx as PdfPageIndex, dest_idx as PdfPageIndex)
            .map_err(|e| {
                CoreError::Pdf(format!("Failed to extract page {src_idx}: {e}"))
            })?;
    }

    let tmp_path = temp_atomic_pdf_path(output_path);
    if let Err(err) = extracted.save_to_file(&tmp_path) {
        let _ = std::fs::remove_file(&tmp_path);
        return Err(CoreError::Pdf(format!(
            "Failed to save extracted PDF Document '{}': {err}",
            output_path.display()
        )));
    }
    drop(extracted);

    if let Err(err) = std::fs::rename(&tmp_path, output_path) {
        let _ = std::fs::remove_file(&tmp_path);
        return Err(CoreError::Io(err));
    }
    Ok(())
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

        let page_box = page_box_points(&page);
        if page_box.width <= 0.0 || page_box.height <= 0.0 {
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
                if let Some(rect) = normalize_pdf_rect(segment.bounds(), page_box) {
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

fn is_identity_page_specs(specs: &[PdfPageSpec], page_count: usize) -> bool {
    if specs.len() != page_count {
        return false;
    }
    specs.iter().enumerate().all(|(idx, spec)| {
        matches!(spec.source, PdfPageSource::Original { page_index } if page_index == idx)
            && spec.rotation_delta.rem_euclid(360) == 0
    })
}

fn build_pdf_from_page_specs<'a>(
    pdfium: &'a Pdfium,
    base_doc: &PdfDocument<'a>,
    specs: &[PdfPageSpec],
) -> Result<PdfDocument<'a>, CoreError> {
    if specs.is_empty() {
        return Err(CoreError::Pdf(
            "A PDF Document must contain at least one page.".to_string(),
        ));
    }

    let mut external_docs: HashMap<PathBuf, PdfDocument<'a>> = HashMap::new();
    for spec in specs {
        if let PdfPageSource::External { path, .. } = &spec.source {
            let ext_path = PathBuf::from(path);
            if !external_docs.contains_key(&ext_path) {
                let ext_doc = pdfium.load_pdf_from_file(&ext_path, None).map_err(|e| {
                    CoreError::Pdf(format!(
                        "Failed to open PDF Document '{}' for merge: {e}",
                        ext_path.display()
                    ))
                })?;
                external_docs.insert(ext_path, ext_doc);
            }
        }
    }

    let mut new_doc = pdfium
        .create_new_pdf()
        .map_err(|e| CoreError::Pdf(format!("Failed to create PDFium working document: {e}")))?;

    for (dest_idx, spec) in specs.iter().enumerate() {
        let dest_page_index = dest_idx as PdfPageIndex;
        match &spec.source {
            PdfPageSource::Original { page_index } => {
                let src_len = base_doc.pages().len() as usize;
                if *page_index >= src_len {
                    return Err(CoreError::Pdf(format!(
                        "Source page index {page_index} out of bounds (base document has {src_len} pages)"
                    )));
                }
                new_doc
                    .pages_mut()
                    .copy_page_from_document(base_doc, *page_index as PdfPageIndex, dest_page_index)
                    .map_err(|e| {
                        CoreError::Pdf(format!("Failed to copy page {page_index}: {e}"))
                    })?;
            }
            PdfPageSource::External { path, page_index } => {
                let ext_path = PathBuf::from(path);
                let ext_doc = external_docs.get(&ext_path).ok_or_else(|| {
                    CoreError::Pdf(format!("Merged PDF Document '{path}' is not loaded"))
                })?;
                let src_len = ext_doc.pages().len() as usize;
                if *page_index >= src_len {
                    return Err(CoreError::Pdf(format!(
                        "Merged page index {page_index} out of bounds in '{path}' ({src_len} pages)"
                    )));
                }
                new_doc
                    .pages_mut()
                    .copy_page_from_document(ext_doc, *page_index as PdfPageIndex, dest_page_index)
                    .map_err(|e| {
                        CoreError::Pdf(format!(
                            "Failed to copy page {page_index} from '{path}': {e}"
                        ))
                    })?;
            }
            PdfPageSource::Blank {
                width_pt,
                height_pt,
            } => {
                let w = if width_pt.is_finite() && *width_pt > 0.0 {
                    *width_pt
                } else {
                    612.0
                };
                let h = if height_pt.is_finite() && *height_pt > 0.0 {
                    *height_pt
                } else {
                    792.0
                };
                new_doc
                    .pages_mut()
                    .create_page_at_index(
                        PdfPagePaperSize::Custom(PdfPoints::new(w), PdfPoints::new(h)),
                        dest_page_index,
                    )
                    .map_err(|e| {
                        CoreError::Pdf(format!(
                            "Failed to insert blank page at index {dest_idx}: {e}"
                        ))
                    })?;
            }
        }

        let delta = spec.rotation_delta.rem_euclid(360);
        if delta != 0 {
            let mut page = new_doc.pages_mut().get(dest_page_index).map_err(|e| {
                CoreError::Pdf(format!("Failed to load page {dest_idx} for rotation: {e}"))
            })?;
            let current =
                rotation_to_degrees(page.rotation().unwrap_or(PdfPageRenderRotation::None)) as i32;
            page.set_rotation(degrees_to_rotation(current + delta));
        }
    }

    Ok(new_doc)
}

fn write_embedded_overlay_to_temp_file(
    source_path: &Path,
    password: Option<&str>,
    pdfium: &Pdfium,
    data: &crate::overlay::PdfOverlayData,
    tmp_path: &Path,
) -> Result<(), CoreError> {
    if password.is_some() {
        return Err(CoreError::Pdf(
            "Embedding overlay edits into encrypted PDF Documents is not supported yet."
                .to_string(),
        ));
    }

    let base_doc = pdfium.load_pdf_from_file(source_path, None).map_err(|e| {
        CoreError::Pdf(format!(
            "Failed to load PDF Document '{}' for embedding: {e}",
            source_path.display()
        ))
    })?;
    let base_len = base_doc.pages().len() as usize;
    let needs_page_rebuild = data
        .page_specs
        .as_ref()
        .is_some_and(|specs| !is_identity_page_specs(specs, base_len));
    let needs_pdfium_write =
        needs_page_rebuild || !data.text_edits.is_empty() || !data.images.is_empty();

    if needs_pdfium_write {
        let mut working = if needs_page_rebuild {
            let specs = data.page_specs.as_deref().unwrap_or(&[]);
            build_pdf_from_page_specs(pdfium, &base_doc, specs)?
        } else {
            base_doc
        };

        if !data.text_edits.is_empty() {
            apply_text_edits_to_doc(&mut working, &data.text_edits)?;
        }
        if !data.images.is_empty() {
            apply_image_placements_to_doc(&mut working, &data.images)?;
        }
        working.save_to_file(tmp_path).map_err(|e| {
            CoreError::Pdf(format!(
                "Failed to write embedded PDF Document '{}': {e}",
                tmp_path.display()
            ))
        })?;
    } else {
        drop(base_doc);
        std::fs::copy(source_path, tmp_path)?;
    }

    if !data.form_fields.is_empty() {
        embed_form_fields_in_pdf(tmp_path, &data.form_fields)?;
    }
    embed_bookmarks_in_pdf(tmp_path, &data.bookmarks)?;
    embed_annotations_in_pdf(tmp_path, &data.annotations)?;

    Ok(())
}

fn save_embedded_copy(
    source_path: &Path,
    password: Option<&str>,
    pdfium: &Pdfium,
    output_path: &Path,
    data: &crate::overlay::PdfOverlayData,
) -> Result<(), CoreError> {
    let tmp_path = temp_atomic_pdf_path(output_path);
    if let Err(err) =
        write_embedded_overlay_to_temp_file(source_path, password, pdfium, data, &tmp_path)
    {
        let _ = std::fs::remove_file(&tmp_path);
        return Err(err);
    }
    if let Err(err) = std::fs::rename(&tmp_path, output_path) {
        let _ = std::fs::remove_file(&tmp_path);
        return Err(CoreError::Io(err));
    }
    Ok(())
}

fn read_document_info(
    doc_id: String,
    path: &Path,
    doc: &PdfDocument<'_>,
) -> Result<PdfDocumentInfo, CoreError> {
    let pages = read_page_dimensions(doc)?;
    let page_count = pages.len();
    let bookmarks = read_bookmarks(doc);
    let annotations = read_annotations(doc, path);
    let form_fields = read_form_fields(doc, path);
    let title = path
        .file_name()
        .and_then(|n| n.to_str())
        .map(|s| s.to_string())
        .unwrap_or_else(|| "Document.pdf".to_string());
    Ok(PdfDocumentInfo {
        doc_id,
        path: path.to_string_lossy().to_string(),
        title,
        page_count,
        pages,
        bookmarks,
        annotations,
        form_fields,
        overlay: None,
    })
}

fn embed_overlay_and_reload<'a>(
    open_docs: &mut HashMap<String, OpenPdfEntry<'a>>,
    pdfium: &'a Pdfium,
    doc_id: String,
    data: &crate::overlay::PdfOverlayData,
) -> Result<PdfDocumentInfo, CoreError> {
    if let Some(entry) = open_docs.get(&doc_id) {
        if entry.password.is_some() {
            return Err(CoreError::Pdf(
                "Embedding overlay edits into encrypted PDF Documents is not supported yet."
                    .to_string(),
            ));
        }
    }

    let entry = open_docs
        .remove(&doc_id)
        .ok_or_else(|| CoreError::Pdf(format!("PDF Document '{doc_id}' is not open")))?;
    let path = entry.path.clone();
    let password = entry.password.clone();
    let tmp_path = temp_atomic_pdf_path(&path);

    if let Err(err) =
        write_embedded_overlay_to_temp_file(&path, password.as_deref(), pdfium, data, &tmp_path)
    {
        let _ = std::fs::remove_file(&tmp_path);
        open_docs.insert(doc_id, entry);
        return Err(err);
    }

    // Release all PDFium handles before atomic rename so Windows does not hold a file lock
    drop(entry.doc);
    drop(entry.base_doc);
    drop(entry.external_docs);

    if let Err(err) = std::fs::rename(&tmp_path, &path) {
        let _ = std::fs::remove_file(&tmp_path);
        if let Ok(reopened) = pdfium.load_pdf_from_file(&path, password.as_deref()) {
            open_docs.insert(
                doc_id,
                OpenPdfEntry {
                    doc: reopened,
                    base_doc: None,
                    external_docs: HashMap::new(),
                    page_specs: None,
                    text_edits: Vec::new(),
                    path,
                    password,
                },
            );
        }
        return Err(CoreError::Io(err));
    }

    let reloaded = pdfium
        .load_pdf_from_file(&path, password.as_deref())
        .map_err(|e| {
            CoreError::Pdf(format!(
                "Embedded PDF Overlay, but failed to reload PDF Document '{}': {e}",
                path.display()
            ))
        })?;
    let info = read_document_info(doc_id.clone(), &path, &reloaded)?;
    open_docs.insert(
        doc_id,
        OpenPdfEntry {
            doc: reloaded,
            base_doc: None,
            external_docs: HashMap::new(),
            page_specs: None,
            text_edits: Vec::new(),
            path,
            password,
        },
    );
    Ok(info)
}

fn reload_open_pdf_from_disk<'a>(
    open_docs: &mut HashMap<String, OpenPdfEntry<'a>>,
    pdfium: &'a Pdfium,
    doc_id: String,
) -> Result<PdfDocumentInfo, CoreError> {
    let entry = open_docs
        .remove(&doc_id)
        .ok_or_else(|| CoreError::Pdf(format!("PDF Document '{doc_id}' is not open")))?;
    let path = entry.path.clone();
    let password = entry.password.clone();
    drop(entry.doc);
    drop(entry.base_doc);
    drop(entry.external_docs);

    let reloaded = pdfium
        .load_pdf_from_file(&path, password.as_deref())
        .map_err(|e| {
            CoreError::Pdf(format!(
                "Failed to reload PDF Document '{}': {e}",
                path.display()
            ))
        })?;
    let info = read_document_info(doc_id.clone(), &path, &reloaded)?;
    open_docs.insert(
        doc_id,
        OpenPdfEntry {
            doc: reloaded,
            base_doc: None,
            external_docs: HashMap::new(),
            page_specs: None,
            text_edits: Vec::new(),
            path,
            password,
        },
    );
    Ok(info)
}

fn embed_and_reload<'a, T>(
    open_docs: &mut HashMap<String, OpenPdfEntry<'a>>,
    pdfium: &'a Pdfium,
    doc_id: String,
    label: &str,
    embed_fn: impl FnOnce(&Path) -> Result<(), CoreError>,
    read_fn: impl FnOnce(&PdfDocument<'a>, &Path) -> T,
) -> Result<T, CoreError> {
    let entry = open_docs
        .remove(&doc_id)
        .ok_or_else(|| CoreError::Pdf(format!("PDF Document '{doc_id}' is not open")))?;
    let path = entry.path;
    let password = entry.password;
    // Drop PDFium document handles first so Windows does not hold a file lock
    drop(entry.doc);
    drop(entry.base_doc);
    drop(entry.external_docs);
    let embed_result = embed_fn(&path);
    match pdfium.load_pdf_from_file(&path, password.as_deref()) {
        Ok(reloaded) => {
            let refreshed = read_fn(&reloaded, &path);
            open_docs.insert(
                doc_id,
                OpenPdfEntry {
                    doc: reloaded,
                    base_doc: None,
                    external_docs: HashMap::new(),
                    page_specs: None,
                    text_edits: Vec::new(),
                    path,
                    password,
                },
            );
            embed_result.map(|()| refreshed)
        }
        Err(reload_err) => match embed_result {
            Err(embed_err) => Err(embed_err),
            Ok(()) => Err(CoreError::Pdf(format!(
                "Saved {label}, but failed to reload PDF Document '{}': {reload_err}",
                path.display()
            ))),
        },
    }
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
                                    let annotations = read_annotations(&doc, &path);
                                    let form_fields = read_form_fields(&doc, &path);
                                    open_docs.insert(
                                        doc_id.clone(),
                                        OpenPdfEntry {
                                            doc,
                                            base_doc: None,
                                            external_docs: HashMap::new(),
                                            page_specs: None,
                                            text_edits: Vec::new(),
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
                                            annotations,
                                            form_fields,
                                            overlay: None,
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
                        let res = embed_and_reload(
                            &mut open_docs,
                            &pdfium,
                            doc_id,
                            "Bookmarks",
                            |path| embed_bookmarks_in_pdf(path, &bookmarks),
                            |doc, _| read_bookmarks(doc),
                        );
                        let _ = reply.send(res);
                    }
                    PdfRequest::GetPageText {
                        doc_id,
                        page_index,
                        reply,
                    } => {
                        let res = match open_docs.get(&doc_id) {
                            Some(entry) => read_page_text_spans(&entry.doc, page_index),
                            None => Err(CoreError::Pdf(format!(
                                "PDF Document '{doc_id}' is not open"
                            ))),
                        };
                        let _ = reply.send(res);
                    }
                    PdfRequest::SaveAnnotations {
                        doc_id,
                        annotations,
                        reply,
                    } => {
                        let res = embed_and_reload(
                            &mut open_docs,
                            &pdfium,
                            doc_id,
                            "Annotations",
                            |path| embed_annotations_in_pdf(path, &annotations),
                            read_annotations,
                        );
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
                    PdfRequest::SavePages { doc_id, reply } => {
                        let res = save_pages_and_reload(&mut open_docs, &pdfium, doc_id);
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
                                // Read from base_doc when no page plan is active so object_index
                                // never shifts after subsetted-font replacements.
                                let source_doc = if entry.page_specs.is_none() {
                                    entry.base_doc.as_ref().unwrap_or(&entry.doc)
                                } else {
                                    &entry.doc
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
                    PdfRequest::SaveContentEdits {
                        doc_id,
                        text_edits,
                        images,
                        form_fields,
                        reply,
                    } => {
                        let res = save_content_edits_and_reload(
                            &mut open_docs,
                            &pdfium,
                            doc_id,
                            &text_edits,
                            &images,
                            &form_fields,
                        );
                        let _ = reply.send(res);
                    }
                    PdfRequest::EmbedOverlay {
                        doc_id,
                        data,
                        reply,
                    } => {
                        let res = embed_overlay_and_reload(&mut open_docs, &pdfium, doc_id, &data);
                        let _ = reply.send(res);
                    }
                    PdfRequest::SaveCopy {
                        doc_id,
                        output_path,
                        data,
                        reply,
                    } => {
                        let res = match open_docs.get(&doc_id) {
                            Some(entry) => save_embedded_copy(
                                &entry.path,
                                entry.password.as_deref(),
                                &pdfium,
                                &output_path,
                                &data,
                            ),
                            None => Err(CoreError::Pdf(format!(
                                "PDF Document '{doc_id}' is not open"
                            ))),
                        };
                        let _ = reply.send(res);
                    }
                    PdfRequest::ReloadFromDisk { doc_id, reply } => {
                        let res = reload_open_pdf_from_disk(&mut open_docs, &pdfium, doc_id);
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

pub fn get_pdf_page_text(
    doc_id: &str,
    page_index: usize,
) -> Result<Vec<PdfTextSpan>, CoreError> {
    let doc_id_owned = doc_id.to_string();
    request_worker(|reply| PdfRequest::GetPageText {
        doc_id: doc_id_owned,
        page_index,
        reply,
    })?
}

pub fn save_pdf_annotations(
    doc_id: &str,
    annotations: &[PdfAnnotation],
) -> Result<Vec<PdfAnnotation>, CoreError> {
    let doc_id_owned = doc_id.to_string();
    let annotations_owned = annotations.to_vec();
    request_worker(|reply| PdfRequest::SaveAnnotations {
        doc_id: doc_id_owned,
        annotations: annotations_owned,
        reply,
    })?
}

pub fn inspect_pdf_pages(path: &Path) -> Result<Vec<PdfPageDimension>, CoreError> {
    let path_buf = path.to_path_buf();
    request_worker(|reply| PdfRequest::InspectPages {
        path: path_buf,
        reply,
    })?
}

pub fn apply_pdf_page_plan(
    doc_id: &str,
    specs: &[PdfPageSpec],
) -> Result<Vec<PdfPageDimension>, CoreError> {
    let doc_id_owned = doc_id.to_string();
    let specs_owned = specs.to_vec();
    request_worker(|reply| PdfRequest::ApplyPagePlan {
        doc_id: doc_id_owned,
        specs: specs_owned,
        reply,
    })?
}

pub fn save_pdf_pages(doc_id: &str) -> Result<Vec<PdfPageDimension>, CoreError> {
    let doc_id_owned = doc_id.to_string();
    request_worker(|reply| PdfRequest::SavePages {
        doc_id: doc_id_owned,
        reply,
    })?
}

pub fn extract_pdf_pages(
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

pub fn get_pdf_page_text_blocks(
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

pub fn apply_pdf_text_edits(doc_id: &str, text_edits: &[PdfTextEdit]) -> Result<(), CoreError> {
    let doc_id_owned = doc_id.to_string();
    let edits_owned = text_edits.to_vec();
    request_worker(|reply| PdfRequest::ApplyTextEdits {
        doc_id: doc_id_owned,
        text_edits: edits_owned,
        reply,
    })?
}

pub fn save_pdf_content_edits(
    doc_id: &str,
    text_edits: &[PdfTextEdit],
    images: &[PdfImagePlacement],
    form_fields: &[PdfFormFieldInfo],
) -> Result<Vec<PdfFormFieldInfo>, CoreError> {
    let doc_id_owned = doc_id.to_string();
    let edits_owned = text_edits.to_vec();
    let images_owned = images.to_vec();
    let fields_owned = form_fields.to_vec();
    request_worker(|reply| PdfRequest::SaveContentEdits {
        doc_id: doc_id_owned,
        text_edits: edits_owned,
        images: images_owned,
        form_fields: fields_owned,
        reply,
    })?
}

pub fn embed_pdf_overlay(
    doc_id: &str,
    data: &crate::overlay::PdfOverlayData,
) -> Result<PdfDocumentInfo, CoreError> {
    let doc_id_owned = doc_id.to_string();
    let data_owned = data.clone();
    request_worker(|reply| PdfRequest::EmbedOverlay {
        doc_id: doc_id_owned,
        data: data_owned,
        reply,
    })?
}

pub fn save_pdf_copy(
    doc_id: &str,
    output_path: &Path,
    data: &crate::overlay::PdfOverlayData,
) -> Result<(), CoreError> {
    let doc_id_owned = doc_id.to_string();
    let output_owned = output_path.to_path_buf();
    let data_owned = data.clone();
    request_worker(|reply| PdfRequest::SaveCopy {
        doc_id: doc_id_owned,
        output_path: output_owned,
        data: data_owned,
        reply,
    })?
}

pub fn reload_pdf_from_disk(doc_id: &str) -> Result<PdfDocumentInfo, CoreError> {
    let doc_id_owned = doc_id.to_string();
    request_worker(|reply| PdfRequest::ReloadFromDisk {
        doc_id: doc_id_owned,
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
