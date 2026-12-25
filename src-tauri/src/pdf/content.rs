use super::annotations::{
    format_hex_color, normalize_pdf_rect, page_box_points, resolve_lopdf_array, resolve_lopdf_dict,
};
use super::bookmarks::{encode_pdf_string, save_lopdf_atomically};
use super::pages::apply_page_plan_to_entry;
use super::types::*;
use super::worker::OpenPdfEntry;
use crate::core::CoreError;
use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
use base64::Engine;
use image::codecs::png::{CompressionType, FilterType, PngEncoder};
use image::ImageEncoder;
use pdfium_render::prelude::*;
use std::collections::HashMap;
use std::path::Path;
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

pub(super) fn read_page_text_blocks(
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

pub(super) fn apply_text_edits_to_doc(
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

pub(super) fn read_image_as_data_url(path: &Path) -> Result<String, CoreError> {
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

pub(super) fn apply_image_placements_to_doc(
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

pub(super) fn read_form_fields(doc: &PdfDocument<'_>, path: &Path) -> Vec<PdfFormFieldInfo> {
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

pub(super) fn embed_form_fields_in_pdf(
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

pub(super) fn apply_text_edits_to_entry<'a>(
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


