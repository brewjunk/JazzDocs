use serde::{Deserialize, Serialize};
pub(super) const MIN_RENDER_WIDTH_PX: u32 = 64;
pub(super) const MAX_RENDER_WIDTH_PX: u32 = 4096;
pub(super) const MAX_RENDER_HEIGHT_PX: u32 = 4096;
pub(super) const DEFAULT_ANNOTATION_COLOR: &str = "#F4D06F";
pub(super) const DEFAULT_TEXT_BOX_COLOR: &str = "#18181B";
pub(super) const DEFAULT_TEXT_BOX_FONT_SIZE: f32 = 12.0;
pub(super) const DEFAULT_INK_STROKE_WIDTH: f32 = 2.5;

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
    /// How far the text is turned clockwise on the displayed page: 0, 90, 180 or 270 degrees.
    #[serde(default)]
    pub rotation: u16,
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
    /// What the text was before the edit. It finds the text again after another program has
    /// changed the page. Edits saved by older versions do not have it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub original_text: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfImagePlacement {
    pub id: String,
    pub page_index: usize,
    pub rect: PdfNormalizedRect,
    /// How far the image is turned clockwise inside `rect` on the displayed page.
    #[serde(default, skip_serializing_if = "is_zero")]
    pub rotation: u16,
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
    pub(super) fn is_text_markup(self) -> bool {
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
    pub opacity: Option<f32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub font_size: Option<f32>,
    /// How far marked text is turned clockwise on the displayed page: 0, 90, 180 or 270 degrees.
    #[serde(default, skip_serializing_if = "is_zero")]
    pub text_rotation: u16,
}

fn is_zero(value: &u16) -> bool {
    *value == 0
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
    /// There is a **PDF Overlay**, but it cannot be read, so its edits are missing here.
    #[serde(default)]
    pub overlay_damaged: bool,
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

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum EmbedPdfResult {
    Embedded {
        document: PdfDocumentInfo,
    },
    /// The **PDF Document** on disk is not the one the user was editing. Nothing was written.
    Conflict,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "status", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum PrintPdfResult {
    Printed {
        /// The characters in text boxes that were replaced with a question mark.
        unsupported_characters: Vec<String>,
    },
    Cancelled,
    /// The **PDF Document** on disk is not the one the user sees. Nothing was printed.
    Conflict,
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


