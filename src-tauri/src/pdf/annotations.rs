use super::bookmarks::{encode_pdf_string, save_lopdf_atomically};
use super::types::*;
use crate::core::CoreError;
use pdfium_render::prelude::*;
use std::collections::HashMap;
use std::path::Path;
pub(super) fn page_box_points(page: &PdfPage<'_>) -> PageBox {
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

pub(super) fn normalize_pdf_rect(rect: PdfRect, page_box: PageBox) -> Option<PdfNormalizedRect> {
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
    let page_box = page_box_points(&page);
    if page_box.width <= 0.0 || page_box.height <= 0.0 {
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
    opacity: Option<f32>,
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

pub(super) fn resolve_lopdf_dict<'a>(
    doc: &'a lopdf::Document,
    obj: &'a lopdf::Object,
) -> Option<&'a lopdf::Dictionary> {
    match obj {
        lopdf::Object::Dictionary(d) => Some(d),
        lopdf::Object::Reference(r) => doc.get_object(*r).ok()?.as_dict().ok(),
        _ => None,
    }
}

pub(super) fn resolve_lopdf_array<'a>(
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
                if let Some(ca) = dict.get(b"CA").ok().and_then(lopdf_object_to_f64) {
                    if ca.is_finite() && ca > 0.0 && ca < 0.99 {
                        extra.opacity = Some(ca as f32);
                    }
                }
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

pub(super) fn read_annotations(doc: &PdfDocument<'_>, path: &Path) -> Vec<PdfAnnotation> {
    let mut result = Vec::new();
    let page_count = doc.pages().len() as usize;
    let mut lopdf_extras: Option<HashMap<(usize, usize), LopdfAnnotationExtra>> = None;

    for page_index in 0..page_count {
        let Ok(page) = doc.pages().get(page_index as PdfPageIndex) else {
            continue;
        };
        if page.annotations().is_empty() {
            continue;
        }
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

            let extra = if matches!(kind, PdfAnnotationKind::TextBox | PdfAnnotationKind::Ink) {
                lopdf_extras
                    .get_or_insert_with(|| read_lopdf_annotation_extras(path))
                    .remove(&(page_index, annot_idx))
                    .unwrap_or_default()
            } else {
                LopdfAnnotationExtra::default()
            };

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
                opacity: if kind == PdfAnnotationKind::Ink {
                    extra.opacity
                } else {
                    None
                },
                font_size,
            });
        }
    }

    result
}

pub(super) fn lopdf_object_to_f64(obj: &lopdf::Object) -> Option<f64> {
    match obj {
        lopdf::Object::Real(v) => Some(f64::from(*v)),
        lopdf::Object::Integer(v) => Some(*v as f64),
        _ => None,
    }
}

pub(super) fn lopdf_rect_from_dict(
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

pub(super) fn resolve_lopdf_page_box(doc: &lopdf::Document, page_id: lopdf::ObjectId) -> PageBox {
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

pub(super) fn embed_annotations_in_pdf(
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
                } else if annot.kind == PdfAnnotationKind::Ink {
                    annot
                        .opacity
                        .filter(|v| v.is_finite() && *v > 0.0)
                        .map(|v| f64::from(v).clamp(0.05, 1.0))
                        .unwrap_or(1.0_f64)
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


