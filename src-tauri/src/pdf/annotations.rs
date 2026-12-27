use super::bookmarks::encode_pdf_string;
use super::brush::{draw_brush_stroke, is_brush_stroke};
use super::geometry::{quarter_turn, PageBox};
use super::objects::{
    has_subtype, lopdf_object_to_f64, page_annotations, resolve_lopdf_array, resolve_lopdf_dict,
    resolve_lopdf_page_box, AnnotationObject, SourceObjects,
};
use super::save::EditPurpose;
use super::text_box::{draw_text_boxes, objects_below, TextBoxToDraw};
use super::types::*;
use crate::core::CoreError;
use lopdf::dictionary;
use pdfium_render::prelude::*;
use std::collections::HashSet;

pub(super) fn format_hex_color(color: PdfColor) -> String {
    format!("#{:02X}{:02X}{:02X}", color.red(), color.green(), color.blue())
}

pub(super) fn parse_hex_color_rgb(hex: &str) -> (f64, f64, f64) {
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

pub(super) fn read_page_text_spans(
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
    let page_box = PageBox::of_page(&page);
    if page_box.is_empty() {
        return Ok(Vec::new());
    }

    let page_text = page.text().map_err(|e| {
        CoreError::Pdf(format!("Failed to extract text on page {page_index}: {e}"))
    })?;

    let mut spans = Vec::new();
    for segment in page_text.segments().iter() {
        let text = segment.text().replace(['\r', '\n'], "");
        if text.trim().is_empty() {
            continue;
        }
        if let Some(rect) = page_box.normalized_rect(segment.bounds()) {
            let rotation = text_rotation(&segment, page_box);
            spans.push(PdfTextSpan { text, rect, rotation });
        }
    }
    Ok(spans)
}

/// How far the text is turned clockwise on the displayed page.
fn text_rotation(segment: &PdfPageTextSegment<'_>, page_box: PageBox) -> u16 {
    let on_page = segment
        .chars()
        .and_then(|chars| chars.first()?.angle_degrees())
        .unwrap_or(0.0);
    quarter_turn(f64::from(on_page) + f64::from(page_box.rotation))
}

/// The direction in which marked text reads, which the first two corners of its box give.
fn marked_text_rotation(quad: &PdfQuadPoints, page_box: PageBox) -> u16 {
    let (dx, dy) = (quad.x2().value - quad.x1().value, quad.y2().value - quad.y1().value);
    if dx == 0.0 && dy == 0.0 {
        return 0;
    }
    // Page space points up, so a clockwise turn has a negative angle in it.
    quarter_turn(f64::from(page_box.rotation) - f64::from(dy.atan2(dx).to_degrees()))
}

#[derive(Debug, Default)]
struct LopdfAnnotationExtra {
    ink_strokes: Vec<Vec<PdfNormalizedPoint>>,
    stroke_width: Option<f32>,
    opacity: Option<f32>,
    font_size: Option<f32>,
    color: Option<String>,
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
                color = Some(hex_from_rgb(r, g, b));
            }
        }
    }
    (font_size, color)
}

/// Reads what PDFium does not report. PDFium's own color lookup must not be used: for an
/// **Annotation** with an appearance stream, pdfium-render passes PDFium the wrong kind of
/// handle, which crashes the process.
fn read_annotation_extra(object: &AnnotationObject<'_>, kind: PdfAnnotationKind) -> LopdfAnnotationExtra {
    let AnnotationObject { doc, page_id, dict } = *object;
    let mut extra = LopdfAnnotationExtra {
        color: dict
            .get(b"C")
            .ok()
            .and_then(|c| resolve_lopdf_array(doc, c))
            .and_then(|components| hex_from_color_components(components)),
        ..Default::default()
    };

    if let Some(bs) = dict.get(b"BS").ok().and_then(|bs| resolve_lopdf_dict(doc, bs)) {
        extra.stroke_width = bs
            .get(b"W")
            .ok()
            .and_then(lopdf_object_to_f64)
            .filter(|w| w.is_finite() && *w > 0.0)
            .map(|w| w as f32);
    }

    if kind == PdfAnnotationKind::TextBox {
        if let Ok(lopdf::Object::String(bytes, _)) = dict.get(b"DA") {
            let (font_size, da_color) = parse_da_appearance(&String::from_utf8_lossy(bytes));
            extra.font_size = font_size;
            // Per ISO 32000-1 Table 174, /FreeText text color lives in /DA (rg),
            // whereas /C is the background fill color.
            extra.color = da_color;
        } else {
            extra.color = None;
        }
    }

    if kind == PdfAnnotationKind::Ink {
        extra.opacity = dict
            .get(b"CA")
            .ok()
            .and_then(lopdf_object_to_f64)
            .filter(|ca| ca.is_finite() && *ca > 0.0 && *ca < 0.99)
            .map(|ca| ca as f32);
        let page_box = resolve_lopdf_page_box(doc, page_id);
        let paths = dict.get(b"InkList").ok().and_then(|l| resolve_lopdf_array(doc, l));
        for path in paths.into_iter().flatten() {
            let Some(coords) = resolve_lopdf_array(doc, path) else {
                continue;
            };
            let stroke: Vec<PdfNormalizedPoint> = coords
                .chunks_exact(2)
                .filter_map(|pair| {
                    let px = lopdf_object_to_f64(&pair[0])?;
                    let py = lopdf_object_to_f64(&pair[1])?;
                    Some(page_box.normalized_point(px, py))
                })
                .collect();
            if !stroke.is_empty() {
                extra.ink_strokes.push(stroke);
            }
        }
    }

    extra
}

/// Converts the gray, RGB or CMYK components of a `/C` entry (ISO 32000-1 Table 164).
fn hex_from_color_components(components: &[lopdf::Object]) -> Option<String> {
    let values: Vec<f64> = components.iter().filter_map(lopdf_object_to_f64).collect();
    let (r, g, b) = match values[..] {
        [gray] => (gray, gray, gray),
        [r, g, b] => (r, g, b),
        [c, m, y, k] => (
            (1.0 - c) * (1.0 - k),
            (1.0 - m) * (1.0 - k),
            (1.0 - y) * (1.0 - k),
        ),
        _ => return None,
    };
    Some(hex_from_rgb(r, g, b))
}

fn hex_from_rgb(r: f64, g: f64, b: f64) -> String {
    let byte = |v: f64| (v.clamp(0.0, 1.0) * 255.0).round() as u8;
    format!("#{:02X}{:02X}{:02X}", byte(r), byte(g), byte(b))
}

/// An **Annotation** as it is on disk, and its position in the page's list of annotations.
#[derive(Clone)]
pub(super) struct StoredAnnotation {
    pub(super) annot_index: usize,
    pub(super) annotation: PdfAnnotation,
}

pub(super) fn read_annotations(
    doc: &PdfDocument<'_>,
    objects: &SourceObjects<'_>,
) -> Vec<StoredAnnotation> {
    let mut result = Vec::new();
    let mut used_ids: HashSet<String> = HashSet::new();
    let page_count = doc.pages().len() as usize;

    for page_index in 0..page_count {
        let Ok(page) = doc.pages().get(page_index as PdfPageIndex) else {
            continue;
        };
        if page.annotations().is_empty() {
            continue;
        }
        let page_box = PageBox::of_page(&page);
        if page_box.is_empty() {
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

            let extra = objects
                .annotation(page_index, annot_idx)
                .map(|object| read_annotation_extra(&object, kind))
                .unwrap_or_default();

            let mut rects = Vec::new();
            let mut text_rotation = 0;
            if kind.is_text_markup() {
                for qp in annot.attachment_points().iter() {
                    if let Some(r) = page_box.normalized_rect(qp.to_rect()) {
                        if rects.is_empty() {
                            text_rotation = marked_text_rotation(&qp, page_box);
                        }
                        rects.push(r);
                    }
                }
            }
            if rects.is_empty() {
                if let Ok(bounds) = annot.bounds() {
                    if let Some(r) = page_box.normalized_rect(bounds) {
                        rects.push(r);
                    }
                }
            }
            if rects.is_empty() && extra.ink_strokes.is_empty() {
                continue;
            }

            let color = extra.color.unwrap_or_else(|| {
                if kind == PdfAnnotationKind::TextBox {
                    DEFAULT_TEXT_BOX_COLOR.to_string()
                } else {
                    DEFAULT_ANNOTATION_COLOR.to_string()
                }
            });

            let note = annot.contents().unwrap_or_default();
            // Names only have to be unique within a page, and some programs repeat them.
            let name = annot
                .name()
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| format!("annot-p{page_index}-{annot_idx}"));
            let id = unused_id(name, &mut used_ids);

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

            result.push(StoredAnnotation {
                annot_index: annot_idx,
                annotation: PdfAnnotation {
                    id,
                    kind,
                    page_index,
                    rects,
                    color,
                    quoted_text,
                    note,
                    ink_strokes: extra.ink_strokes,
                    stroke_width,
                    opacity: extra.opacity,
                    font_size,
                    text_rotation,
                },
            });
        }
    }

    result
}

pub(super) fn resolved_stroke_width(annot: &PdfAnnotation) -> f64 {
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

/// Differences below this are rounding, not edits.
const POSITION_TOLERANCE: f32 = 1e-4;

pub(super) fn same_shape(a: &PdfAnnotation, b: &PdfAnnotation) -> bool {
    let near = |a: f32, b: f32| (a - b).abs() <= POSITION_TOLERANCE;
    let same_rect = |(a, b): (&PdfNormalizedRect, &PdfNormalizedRect)| {
        near(a.left, b.left)
            && near(a.top, b.top)
            && near(a.width, b.width)
            && near(a.height, b.height)
    };
    let same_stroke = |(a, b): (&Vec<PdfNormalizedPoint>, &Vec<PdfNormalizedPoint>)| {
        a.len() == b.len() && a.iter().zip(b).all(|(a, b)| near(a.x, b.x) && near(a.y, b.y))
    };
    a.rects.len() == b.rects.len()
        && a.rects.iter().zip(&b.rects).all(same_rect)
        && a.ink_strokes.len() == b.ink_strokes.len()
        && a.ink_strokes.iter().zip(&b.ink_strokes).all(same_stroke)
}

fn same_amount(a: Option<f32>, b: Option<f32>, default: f32) -> bool {
    (a.unwrap_or(default) - b.unwrap_or(default)).abs() <= POSITION_TOLERANCE
}

fn same_note(a: &str, b: &str) -> bool {
    // Text boxes in the app turn every line ending into a single newline.
    let normalize = |note: &str| note.replace("\r\n", "\n").replace('\r', "\n");
    a == b || normalize(a) == normalize(b)
}

fn same_style(a: &PdfAnnotation, b: &PdfAnnotation) -> bool {
    a.color.eq_ignore_ascii_case(&b.color)
        && same_amount(a.stroke_width, b.stroke_width, DEFAULT_INK_STROKE_WIDTH)
        && same_amount(a.opacity, b.opacity, 1.0)
        && same_amount(a.font_size, b.font_size, DEFAULT_TEXT_BOX_FONT_SIZE)
}

/// Returns `id`, with a number added if it is taken, and marks the result as taken.
pub(super) fn unused_id(id: String, used_ids: &mut HashSet<String>) -> String {
    let mut candidate = id.clone();
    let mut copy = 2;
    while !used_ids.insert(candidate.clone()) {
        candidate = format!("{id}-{copy}");
        copy += 1;
    }
    candidate
}

/// Whether two **Annotations** stand for the same entry, whatever was edited in it.
pub(super) fn is_same_entry(a: &PdfAnnotation, b: &PdfAnnotation) -> bool {
    a.id == b.id && a.kind == b.kind && a.page_index == b.page_index
}

/// Whether two **Annotations** have the same content, whatever their ids are.
pub(super) fn same_annotation(a: &PdfAnnotation, b: &PdfAnnotation) -> bool {
    a.kind == b.kind
        && a.page_index == b.page_index
        && same_note(&a.note, &b.note)
        && same_style(a, b)
        && same_shape(a, b)
}

/// The entries that place an **Annotation** on its page.
fn shape_entries(
    annot: &PdfAnnotation,
    page_box: PageBox,
) -> Option<Vec<(&'static str, lopdf::Object)>> {
    let mut min = (f64::INFINITY, f64::INFINITY);
    let mut max = (f64::NEG_INFINITY, f64::NEG_INFINITY);
    let mut include = |x: f64, y: f64| {
        min = (min.0.min(x), min.1.min(y));
        max = (max.0.max(x), max.1.max(y));
    };
    let mut entries = Vec::new();

    if annot.kind == PdfAnnotationKind::Ink {
        let stroke_w = resolved_stroke_width(annot);
        let mut ink_list = Vec::new();
        for stroke in annot.ink_strokes.iter().filter(|stroke| !stroke.is_empty()) {
            let mut coords = Vec::with_capacity(stroke.len() * 2);
            for pt in stroke {
                let (px, py) = page_box.to_page(f64::from(pt.x), f64::from(pt.y));
                include(px - stroke_w, py - stroke_w);
                include(px + stroke_w, py + stroke_w);
                coords.push(lopdf::Object::Real(px));
                coords.push(lopdf::Object::Real(py));
            }
            ink_list.push(lopdf::Object::Array(coords));
        }
        min.0 = min.0.max(page_box.origin_x);
        min.1 = min.1.max(page_box.origin_y);
        max.0 = max.0.min(page_box.origin_x + page_box.width);
        max.1 = max.1.min(page_box.origin_y + page_box.height);
        if ink_list.is_empty() {
            return None;
        }
        entries.push(("InkList", lopdf::Object::Array(ink_list)));
    } else {
        let mut quad_points = Vec::new();
        for r in &annot.rects {
            // The order in which viewers expect the QuadPoints (ISO 32000-1 Table 179).
            for (x, y) in page_box.page_corners(r, i32::from(annot.text_rotation)) {
                include(x, y);
                quad_points.extend([x, y].map(lopdf::Object::Real));
            }
        }
        if annot.kind.is_text_markup() {
            entries.push(("QuadPoints", lopdf::Object::Array(quad_points)));
        }
        if annot.kind == PdfAnnotationKind::TextBox && page_box.rotation != 0 {
            // Not in the standard, but how viewers know which way up the text goes.
            entries.push(("Rotate", page_box.rotation.into()));
        }
    }

    if !min.0.is_finite() || !max.0.is_finite() {
        return None;
    }
    let rect = [min.0, min.1, max.0, max.1].map(lopdf::Object::Real);
    entries.push(("Rect", lopdf::Object::Array(rect.to_vec())));
    Some(entries)
}

/// Sets the entries for color, thickness, opacity and font size.
fn write_style(dict: &mut lopdf::Dictionary, annot: &PdfAnnotation) {
    let (r, g, b) = parse_hex_color_rgb(&annot.color);
    if annot.kind == PdfAnnotationKind::TextBox {
        // For /FreeText, /C specifies background fill color (ISO 32000-1 Table 174),
        // while text color lives in /DA.
        let font_size = annot
            .font_size
            .filter(|s| s.is_finite() && *s > 0.0)
            .unwrap_or(DEFAULT_TEXT_BOX_FONT_SIZE);
        let font = dict
            .get(b"DA")
            .and_then(lopdf::Object::as_str)
            .ok()
            .and_then(|da| {
                let da = String::from_utf8_lossy(da).to_string();
                let tokens: Vec<&str> = da.split_whitespace().collect();
                let tf = tokens.iter().position(|token| *token == "Tf")?;
                Some(tokens.get(tf.checked_sub(2)?)?.to_string())
            })
            .unwrap_or_else(|| "/Helv".to_string());
        let da = format!("{font} {font_size:.1} Tf {r:.4} {g:.4} {b:.4} rg");
        dict.set("DA", encode_pdf_string(&da));
    } else {
        dict.set("C", [r, g, b].map(lopdf::Object::Real).to_vec());
    }
    if annot.kind == PdfAnnotationKind::Ink {
        dict.set("BS", solid_border_style(resolved_stroke_width(annot)));
        let opacity = annot.opacity.filter(|v| v.is_finite() && *v > 0.0);
        dict.set("CA", opacity.map_or(1.0, |v| f64::from(v).clamp(0.05, 1.0)));
    }
}

fn write_note(dict: &mut lopdf::Dictionary, note: &str) {
    if note.is_empty() {
        dict.remove(b"Contents");
    } else {
        dict.set("Contents", encode_pdf_string(note));
    }
    // The formatted version of the old text.
    dict.remove(b"RC");
}

fn new_annotation_dict(
    annot: &PdfAnnotation,
    page_box: PageBox,
) -> Option<lopdf::Dictionary> {
    let subtype = match annot.kind {
        PdfAnnotationKind::Highlight => "Highlight",
        PdfAnnotationKind::Underline => "Underline",
        PdfAnnotationKind::Strikethrough => "StrikeOut",
        PdfAnnotationKind::Note => "Text",
        PdfAnnotationKind::TextBox => "FreeText",
        PdfAnnotationKind::Ink => "Ink",
    };
    let mut dict = dictionary! { "Type" => "Annot", "Subtype" => subtype, "F" => 4 };
    for (key, value) in shape_entries(annot, page_box)? {
        dict.set(key, value);
    }
    dict.set("CA", if annot.kind == PdfAnnotationKind::Highlight { 0.4 } else { 1.0 });
    write_style(&mut dict, annot);
    write_note(&mut dict, &annot.note);
    if !annot.id.is_empty() {
        dict.set("NM", encode_pdf_string(&annot.id));
    }
    match annot.kind {
        PdfAnnotationKind::Note => dict.set("Name", "Comment"),
        PdfAnnotationKind::TextBox => dict.set("BS", solid_border_style(1.0)),
        _ => {}
    }
    Some(dict)
}

/// Applies the user's edit and keeps every entry that it does not affect, such as the author.
fn update_annotation_dict(
    dict: &mut lopdf::Dictionary,
    stored: &PdfAnnotation,
    edited: &PdfAnnotation,
    page_box: PageBox,
) {
    let is_text_box = edited.kind == PdfAnnotationKind::TextBox;
    let has_new_shape = !same_shape(stored, edited);
    let has_new_style = !same_style(stored, edited);
    let has_new_note = !same_note(&stored.note, &edited.note);
    if has_new_shape {
        dict.remove(b"Rotate");
        for (key, value) in shape_entries(edited, page_box).into_iter().flatten() {
            dict.set(key, value);
        }
    }
    if has_new_style {
        write_style(dict, edited);
    }
    if has_new_note {
        write_note(dict, &edited.note);
    }
    if has_new_shape || has_new_style || (is_text_box && has_new_note) {
        // Text boxes get a new one. Viewers draw the others again from the entries above.
        dict.remove(b"AP");
    }
    if is_text_box && has_new_style {
        // Formatted text and its style would override the new color and size.
        dict.remove(b"RC");
        dict.remove(b"DS");
    }
    let today = crate::templates::current_utc_date_iso().replace('-', "");
    dict.set("M", encode_pdf_string(&format!("D:{today}")));
}

pub(super) struct WrittenAnnotations {
    pub(super) has_changes: bool,
    /// The characters in text boxes that were replaced with a question mark.
    pub(super) unsupported_characters: Vec<String>,
}

/// Updates the **Annotations** of `doc` from what is `stored` to what the user `edited`.
/// Those the user did not touch are not written at all, except that printing needs a drawing of
/// every text box.
pub(super) fn write_annotations(
    doc: &mut lopdf::Document,
    stored: &[StoredAnnotation],
    edited: &[PdfAnnotation],
    purpose: EditPurpose,
) -> Result<WrittenAnnotations, CoreError> {
    let mut has_changes = false;
    let mut text_boxes = Vec::new();
    let mut old_drawings: HashSet<lopdf::ObjectId> = HashSet::new();
    let pages: Vec<lopdf::ObjectId> = doc.page_iter().collect();
    for (page_index, page_id) in pages.into_iter().enumerate() {
        let page_box = resolve_lopdf_page_box(doc, page_id);
        let mut entries: Vec<Option<lopdf::Object>> = page_annotations(doc, page_id)
            .iter()
            .cloned()
            .map(Some)
            .collect();
        let mut has_new_entries = false;
        let mut deleted: HashSet<lopdf::ObjectId> = HashSet::new();

        let stored_here = || stored.iter().filter(|s| s.annotation.page_index == page_index);
        for StoredAnnotation { annot_index, annotation } in stored_here() {
            let Some(entry) = entries.get_mut(*annot_index) else {
                continue;
            };
            let edited = edited.iter().find(|edited| is_same_entry(annotation, edited));
            let is_unchanged = edited.is_some_and(|edited| same_annotation(annotation, edited));
            let drawing = entry
                .as_ref()
                .and_then(|entry| resolve_lopdf_dict(doc, entry))
                .and_then(|dict| dict.get(b"AP").ok());
            let needs_drawing = match annotation.kind {
                PdfAnnotationKind::TextBox => {
                    !is_unchanged || (purpose == EditPurpose::Print && drawing.is_none())
                }
                _ => !is_unchanged && edited.is_some_and(is_brush_stroke),
            };
            if !is_unchanged {
                old_drawings.extend(drawing.into_iter().flat_map(|d| objects_below(doc, d)));
            }
            match edited {
                Some(_) if is_unchanged => {}
                Some(edited) => {
                    has_changes = true;
                    let object = match entry {
                        Some(lopdf::Object::Reference(id)) => doc.get_object_mut(*id).ok(),
                        direct => {
                            has_new_entries = true;
                            direct.as_mut()
                        }
                    };
                    if let Some(dict) = object.and_then(|object| object.as_dict_mut().ok()) {
                        update_annotation_dict(dict, annotation, edited, page_box);
                    }
                }
                None => {
                    has_new_entries = true;
                    if let Some(lopdf::Object::Reference(id)) = entry.take() {
                        deleted.insert(id);
                    }
                }
            }
            let entry = entries.get_mut(*annot_index).and_then(Option::as_mut);
            if let (Some(edited), Some(entry), true) = (edited, entry, needs_drawing) {
                let id = match entry {
                    lopdf::Object::Reference(id) => *id,
                    direct => {
                        has_new_entries = true;
                        let id = doc.add_object(direct.clone());
                        *direct = id.into();
                        id
                    }
                };
                if edited.kind == PdfAnnotationKind::TextBox {
                    text_boxes.push(TextBoxToDraw {
                        id,
                        annotation: edited,
                        page_rotation: page_box.rotation,
                    });
                } else {
                    draw_brush_stroke(doc, id, edited, page_box);
                }
            }
        }

        let added = edited
            .iter()
            .filter(|edited| edited.page_index == page_index)
            .filter(|edited| !stored_here().any(|s| is_same_entry(&s.annotation, edited)));
        for annot in added {
            if let Some(dict) = new_annotation_dict(annot, page_box) {
                let id = doc.add_object(dict);
                entries.push(Some(id.into()));
                if annot.kind == PdfAnnotationKind::TextBox {
                    text_boxes.push(TextBoxToDraw {
                        id,
                        annotation: annot,
                        page_rotation: page_box.rotation,
                    });
                } else if is_brush_stroke(annot) {
                    draw_brush_stroke(doc, id, annot, page_box);
                }
                has_new_entries = true;
            }
        }

        if !has_new_entries {
            continue;
        }
        has_changes = true;
        detach_from_deleted(doc, &mut entries, &mut deleted);
        for id in deleted {
            doc.objects.remove(&id);
        }
        write_annotation_list(doc, page_id, entries.into_iter().flatten().collect());
    }

    let has_drawings = !text_boxes.is_empty();
    let unsupported_characters = draw_text_boxes(doc, &text_boxes, purpose)?;
    if !old_drawings.is_empty() {
        // Old text must not stay in the file, where others could still read it.
        let used: HashSet<lopdf::ObjectId> = doc.traverse_objects(|_| {}).into_iter().collect();
        for id in old_drawings.difference(&used) {
            doc.objects.remove(id);
        }
    }
    Ok(WrittenAnnotations {
        has_changes: has_changes || has_drawings,
        unsupported_characters,
    })
}

/// Removes the pop-up windows of deleted **Annotations**, and lets replies to them stand alone.
fn detach_from_deleted(
    doc: &mut lopdf::Document,
    entries: &mut [Option<lopdf::Object>],
    deleted: &mut HashSet<lopdf::ObjectId>,
) {
    let mut popups = Vec::new();
    for entry in entries {
        let Some(lopdf::Object::Reference(id)) = entry else {
            continue;
        };
        let id = *id;
        let Ok(dict) = doc.get_dictionary_mut(id) else {
            continue;
        };
        let points_to_deleted = |key: &[u8]| {
            dict.get(key)
                .and_then(lopdf::Object::as_reference)
                .is_ok_and(|target| deleted.contains(&target))
        };
        if has_subtype(dict, b"Popup") && points_to_deleted(b"Parent") {
            popups.push(id);
            *entry = None;
        } else if points_to_deleted(b"IRT") {
            dict.remove(b"IRT");
            dict.remove(b"RT");
        }
    }
    deleted.extend(popups);
}

fn write_annotation_list(
    doc: &mut lopdf::Document,
    page_id: lopdf::ObjectId,
    entries: Vec<lopdf::Object>,
) {
    let list_id = doc
        .get_dictionary(page_id)
        .and_then(|page| page.get(b"Annots"))
        .and_then(lopdf::Object::as_reference);
    if let Ok(list_id) = list_id {
        doc.objects.insert(list_id, lopdf::Object::Array(entries));
    } else if let Ok(page) = doc.get_dictionary_mut(page_id) {
        if entries.is_empty() {
            page.remove(b"Annots");
        } else {
            page.set("Annots", entries);
        }
    }
}
