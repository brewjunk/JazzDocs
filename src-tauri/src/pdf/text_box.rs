//! Draws text boxes the way the app shows them. Without a drawing in the **PDF Document**, viewers
//! make their own, and many of them leave out line breaks or every letter that is not Western.

use super::annotations::parse_hex_color_rgb;
use super::objects::{lopdf_object_to_f64, resolve_lopdf_array, resolve_lopdf_dict};
use super::save::EditPurpose;
use super::types::{PdfAnnotation, DEFAULT_TEXT_BOX_FONT_SIZE};
use crate::core::CoreError;
use crate::pdf_fonts::{FontKey, TextFonts};
use lopdf::{dictionary, Dictionary, Document, Object, ObjectId, Stream};
use std::collections::HashSet;
use std::fmt::Write as _;

/// Between the edge of the box and its text, in points, across and down.
const PADDING: (f64, f64) = (5.0, 4.0);
const LINE_HEIGHT_EM: f64 = 1.375;
/// From the top of a line to its baseline.
const BASELINE_EM: f64 = 1.02;
const FRAME_COLOR: &str = "#A1A1AA";

/// A text box in the document that needs a new drawing.
pub(super) struct TextBoxToDraw<'a> {
    pub(super) id: ObjectId,
    pub(super) annotation: &'a PdfAnnotation,
    pub(super) page_rotation: i32,
}

/// Returns the characters that were replaced with a question mark. A document that is saved does
/// not get such a drawing, because other viewers may be able to show the text.
pub(super) fn draw_text_boxes(
    doc: &mut Document,
    boxes: &[TextBoxToDraw<'_>],
    purpose: EditPurpose,
) -> Result<Vec<String>, CoreError> {
    let fonts = TextFonts::new();
    let mut drawings = Vec::new();
    for text_box in boxes {
        if purpose == EditPurpose::Save && !fonts.supports(&text_box.annotation.note) {
            continue;
        }
        let Some(look) = doc
            .get_dictionary(text_box.id)
            .ok()
            .and_then(|dict| Look::read(doc, dict, text_box.page_rotation))
        else {
            continue;
        };
        drawings.push((text_box, look.size, look.draw(text_box.annotation, &fonts)));
    }
    if drawings.is_empty() {
        return Ok(Vec::new());
    }

    let fonts_id = doc.max_id + 1;
    for object in fonts.font_objects(fonts_id).map_err(CoreError::Pdf)? {
        doc.add_object(object);
    }
    for (text_box, (width, height), content) in drawings {
        // Viewers turn the drawing along with the page, so it is turned back beforehand.
        let matrix: [i64; 6] = match text_box.page_rotation.rem_euclid(360) {
            90 => [0, 1, -1, 0, 0, 0],
            180 => [-1, 0, 0, -1, 0, 0],
            270 => [0, -1, 1, 0, 0, 0],
            _ => [1, 0, 0, 1, 0, 0],
        };
        let drawing = doc.add_object(Stream::new(
            dictionary! {
                "Type" => "XObject",
                "Subtype" => "Form",
                "BBox" => [0.0, 0.0, width, height].map(Object::Real).to_vec(),
                "Matrix" => matrix.map(Object::Integer).to_vec(),
                "Resources" => dictionary! { "Font" => (fonts_id, 0) },
            },
            content.into_bytes(),
        ));
        if let Ok(dict) = doc.get_dictionary_mut(text_box.id) {
            dict.set("AP", dictionary! { "N" => drawing });
        }
    }
    Ok(fonts.unsupported_characters())
}

/// What the entries of a text box say about its frame.
struct Look {
    /// Width and height as the user sees them.
    size: (f64, f64),
    background: (f64, f64, f64),
    frame_width: f64,
}

impl Look {
    fn read(doc: &Document, dict: &Dictionary, page_rotation: i32) -> Option<Self> {
        let numbers = |key: &[u8]| -> Vec<f64> {
            dict.get(key)
                .ok()
                .and_then(|value| resolve_lopdf_array(doc, value))
                .map(|values| values.iter().filter_map(lopdf_object_to_f64).collect())
                .unwrap_or_default()
        };
        let [x1, y1, x2, y2] = numbers(b"Rect")[..] else {
            return None;
        };
        let (width, height) = ((x2 - x1).abs(), (y2 - y1).abs());
        let background = match numbers(b"C")[..] {
            [gray] => (gray, gray, gray),
            [r, g, b] => (r, g, b),
            _ => (1.0, 1.0, 1.0),
        };
        let frame_width = dict
            .get(b"BS")
            .ok()
            .and_then(|style| resolve_lopdf_dict(doc, style))
            .and_then(|style| lopdf_object_to_f64(style.get(b"W").ok()?))
            .filter(|width| width.is_finite() && *width >= 0.0)
            .unwrap_or(1.0);
        Some(Self {
            size: if page_rotation.rem_euclid(180) == 0 { (width, height) } else { (height, width) },
            background,
            frame_width,
        })
    }

    fn draw(&self, annotation: &PdfAnnotation, fonts: &TextFonts) -> String {
        let (width, height) = self.size;
        let mut out = String::new();
        let (r, g, b) = self.background;
        let _ = writeln!(out, "{r:.4} {g:.4} {b:.4} rg 0 0 {width:.2} {height:.2} re f");
        let frame = self.frame_width;
        if frame > 0.0 {
            let (r, g, b) = parse_hex_color_rgb(FRAME_COLOR);
            let _ = writeln!(
                out,
                "{r:.4} {g:.4} {b:.4} RG {frame:.2} w {:.2} {:.2} {:.2} {:.2} re S",
                frame / 2.0,
                frame / 2.0,
                (width - frame).max(0.0),
                (height - frame).max(0.0),
            );
        }

        let font_size = annotation
            .font_size
            .filter(|size| size.is_finite() && *size > 0.0)
            .unwrap_or(DEFAULT_TEXT_BOX_FONT_SIZE);
        let size = f64::from(font_size);
        let text_width = (width - 2.0 * PADDING.0).max(1.0) as f32;
        let (r, g, b) = parse_hex_color_rgb(&annotation.color);
        let _ = writeln!(out, "BT {r:.4} {g:.4} {b:.4} rg");
        let lines = fonts.wrap_text(&annotation.note, FontKey::Regular, font_size, text_width);
        for (index, line) in lines.iter().enumerate() {
            let top = PADDING.1 + index as f64 * LINE_HEIGHT_EM * size;
            // What does not fit into the box is hidden on screen, too.
            if top >= height {
                break;
            }
            let _ = writeln!(
                out,
                "1 0 0 1 {:.2} {:.2} Tm {}",
                PADDING.0,
                height - top - BASELINE_EM * size,
                fonts.show_text(line, FontKey::Regular, font_size),
            );
        }
        out.push_str("ET\n");
        out
    }
}

/// Everything that `object` refers to, directly or not.
pub(super) fn objects_below(doc: &Document, object: &Object) -> HashSet<ObjectId> {
    let mut found = HashSet::new();
    let mut open = vec![object];
    while let Some(object) = open.pop() {
        match object {
            Object::Reference(id) => {
                if found.insert(*id) {
                    open.extend(doc.get_object(*id).ok());
                }
            }
            Object::Array(items) => open.extend(items),
            Object::Dictionary(dict) => open.extend(dict.iter().map(|(_, value)| value)),
            Object::Stream(stream) => open.extend(stream.dict.iter().map(|(_, value)| value)),
            _ => {}
        }
    }
    found
}
