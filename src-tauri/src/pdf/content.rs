use super::annotations::format_hex_color;
use super::geometry::PageBox;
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

struct CollectedTextBlock {
    object_index: usize,
    is_nested_form: bool,
    text: String,
    page_bounds: PdfRect,
    baseline_x: PdfPoints,
    baseline_y: PdfPoints,
    font_name: String,
    font_size_pt: f32,
    is_subset_font: bool,
    fallback_builtin: PdfFontBuiltin,
    fallback_name: &'static str,
    fill_color: PdfColor,
}

fn transform_rect_by_matrix(rect: PdfRect, matrix: PdfMatrix) -> PdfRect {
    let corners = [
        matrix.apply_to_points(rect.left(), rect.bottom()),
        matrix.apply_to_points(rect.right(), rect.bottom()),
        matrix.apply_to_points(rect.left(), rect.top()),
        matrix.apply_to_points(rect.right(), rect.top()),
    ];
    let mut min_x = f32::INFINITY;
    let mut max_x = f32::NEG_INFINITY;
    let mut min_y = f32::INFINITY;
    let mut max_y = f32::NEG_INFINITY;
    for (x, y) in corners {
        if x.value < min_x {
            min_x = x.value;
        }
        if x.value > max_x {
            max_x = x.value;
        }
        if y.value < min_y {
            min_y = y.value;
        }
        if y.value > max_y {
            max_y = y.value;
        }
    }
    PdfRect::new(
        PdfPoints::new(min_y),
        PdfPoints::new(min_x),
        PdfPoints::new(max_y),
        PdfPoints::new(max_x),
    )
}

fn extract_text_block_entry(
    text_obj: &PdfPageTextObject<'_>,
    page_text: Option<&PdfPageText<'_>>,
    object_index: usize,
    is_nested_form: bool,
    form_matrix: Option<PdfMatrix>,
) -> Option<CollectedTextBlock> {
    if !text_obj.is_visible() {
        return None;
    }
    let orig_text = page_text
        .map(|pt| pt.for_object(text_obj))
        .unwrap_or_else(|| text_obj.text());
    if orig_text.trim().is_empty() {
        return None;
    }
    let local_bounds = text_obj.bounds().ok()?.to_rect();
    let local_font_size = resolved_text_font_size(text_obj);

    let tx = text_obj.get_horizontal_translation();
    let ty = text_obj.get_vertical_translation();
    let use_translation = tx.value.is_finite()
        && ty.value.is_finite()
        && tx.value >= local_bounds.left().value - local_font_size
        && tx.value <= local_bounds.right().value + local_font_size
        && ty.value >= local_bounds.bottom().value - local_font_size
        && ty.value <= local_bounds.top().value + local_font_size;
    let (local_bx, local_by) = if use_translation {
        (tx, ty)
    } else {
        (local_bounds.left(), local_bounds.bottom())
    };

    let (page_bounds, baseline_x, baseline_y, font_size_pt) = match form_matrix {
        Some(m) => {
            let pb = transform_rect_by_matrix(local_bounds, m);
            let (bx, by) = m.apply_to_points(local_bx, local_by);
            let v_scale = m.c().hypot(m.d());
            let scaled_sz = if v_scale.is_finite() && v_scale > 0.01 {
                (local_font_size * v_scale).max(4.0)
            } else {
                local_font_size
            };
            (pb, bx, by, scaled_sz)
        }
        None => (local_bounds, local_bx, local_by, local_font_size),
    };

    let font = text_obj.font();
    let font_name = font.name();
    let is_subset_font = is_subset_or_non_builtin(&font);
    let (fallback_builtin, fallback_name) = matching_builtin_font(&font);
    let fill_color = text_obj.fill_color().unwrap_or(PdfColor::BLACK);

    Some(CollectedTextBlock {
        object_index,
        is_nested_form,
        text: orig_text,
        page_bounds,
        baseline_x,
        baseline_y,
        font_name,
        font_size_pt,
        is_subset_font,
        fallback_builtin,
        fallback_name,
        fill_color,
    })
}

fn collect_form_text_blocks(
    form_obj: &PdfPageXObjectFormObject<'_>,
    parent_matrix: PdfMatrix,
    page_text: Option<&PdfPageText<'_>>,
    next_index: &mut usize,
    out: &mut Vec<CollectedTextBlock>,
    depth: usize,
) {
    if depth >= 8 {
        return;
    }
    let combined = form_obj
        .matrix()
        .map(|m| m.multiply(parent_matrix))
        .unwrap_or(parent_matrix);

    for child in form_obj.iter() {
        if let Some(nested_form) = child.as_x_object_form_object() {
            collect_form_text_blocks(
                nested_form,
                combined,
                page_text,
                next_index,
                out,
                depth + 1,
            );
        } else if let Some(text_obj) = child.as_text_object() {
            let idx = *next_index;
            *next_index += 1;
            if let Some(entry) =
                extract_text_block_entry(text_obj, page_text, idx, true, Some(combined))
            {
                out.push(entry);
            }
        }
    }
}

fn collect_page_text_blocks(page: &PdfPage<'_>) -> Vec<CollectedTextBlock> {
    let page_text = page.text().ok();
    let mut blocks = Vec::new();
    let top_len = page.objects().len() as usize;

    for (object_index, obj) in page.objects().iter().enumerate() {
        if let Some(text_obj) = obj.as_text_object() {
            if let Some(entry) =
                extract_text_block_entry(text_obj, page_text.as_ref(), object_index, false, None)
            {
                blocks.push(entry);
            }
        }
    }

    let mut next_nested_index = top_len;
    for obj in page.objects().iter() {
        if let Some(form_obj) = obj.as_x_object_form_object() {
            collect_form_text_blocks(
                form_obj,
                PdfMatrix::IDENTITY,
                page_text.as_ref(),
                &mut next_nested_index,
                &mut blocks,
                0,
            );
        }
    }

    blocks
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
    let page_box = PageBox::of_page(&page);
    if page_box.is_empty() {
        return Ok(Vec::new());
    }

    let edit_map: HashMap<usize, &str> = active_edits
        .iter()
        .filter(|e| e.page_index == page_index)
        .map(|e| (e.object_index, e.text.as_str()))
        .collect();

    let mut blocks = Vec::new();
    for entry in collect_page_text_blocks(&page) {
        let Some(rect) = page_box.normalized_rect(entry.page_bounds) else {
            continue;
        };
        let text = edit_map
            .get(&entry.object_index)
            .map(|s| (*s).to_string())
            .unwrap_or(entry.text);

        blocks.push(PdfTextBlock {
            object_index: entry.object_index,
            page_index,
            text,
            rect,
            font_name: entry.font_name,
            font_size_pt: entry.font_size_pt,
            is_subset_font: entry.is_subset_font,
            fallback_font: entry.fallback_name.to_string(),
            color: format_hex_color(entry.fill_color),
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
        is_nested_form: bool,
        cover_rect: PdfRect,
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

            let collected = collect_page_text_blocks(&page);
            let mut by_object_index: HashMap<usize, CollectedTextBlock> = collected
                .into_iter()
                .map(|item| (item.object_index, item))
                .collect();

            for (&object_index, new_text) in edits_map {
                let item = by_object_index.remove(&object_index).ok_or_else(|| {
                    CoreError::Pdf(format!(
                        "Text object {object_index} not found on page {page_index}"
                    ))
                })?;

                let pad = PdfPoints::new(1.0);
                let cover_rect = PdfRect::new(
                    item.page_bounds.bottom() - pad,
                    item.page_bounds.left() - pad,
                    item.page_bounds.top() + pad,
                    item.page_bounds.right() + pad,
                );

                replacements.push(ResolvedTextReplacement {
                    object_index,
                    is_nested_form: item.is_nested_form,
                    cover_rect,
                    x: item.baseline_x,
                    y: item.baseline_y,
                    font_size: PdfPoints::new(item.font_size_pt),
                    fill_color: item.fill_color,
                    fallback_builtin: item.fallback_builtin,
                    needs_fallback: item.is_subset_font || item.is_nested_form,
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
            if rep.is_nested_form {
                // Nested Form XObject content streams are immutable in PDFium; cover the original
                // glyph bounds with paper fill and place the edited text object cleanly on top.
                page.objects_mut()
                    .create_path_object_rect(rep.cover_rect, None, None, Some(PdfColor::WHITE))
                    .map_err(|e| {
                        CoreError::Pdf(format!(
                            "Failed to mask original Form XObject text {}: {e}",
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
                continue;
            }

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
        let page_box = PageBox::of_page(&page);

        for placement in placements {
            let dyn_img = decode_image_data_url(&placement.image_data_url)?;
            let rect = PdfNormalizedRect {
                width: placement.rect.width.max(0.005),
                height: placement.rect.height.max(0.005),
                ..placement.rect.clone()
            };
            let [upper_left, _, lower_left, lower_right] = page_box.page_corners(&rect, i32::from(placement.rotation));
            let across = (lower_right.0 - lower_left.0, lower_right.1 - lower_left.1);
            let up = (upper_left.0 - lower_left.0, upper_left.1 - lower_left.1);

            // An image is drawn as a unit square, which this turns and stretches into place.
            page.objects_mut()
                .create_image_object(
                    PdfPoints::ZERO,
                    PdfPoints::ZERO,
                    &dyn_img,
                    Some(PdfPoints::new(1.0)),
                    Some(PdfPoints::new(1.0)),
                )
                .and_then(|mut image| {
                    image.transform(
                        across.0 as f32,
                        across.1 as f32,
                        up.0 as f32,
                        up.1 as f32,
                        lower_left.0 as f32,
                        lower_left.1 as f32,
                    )
                })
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

pub(super) fn apply_text_edits_to_entry<'a>(
    entry: &mut OpenPdfEntry<'a>,
    pdfium: &'a Pdfium,
    text_edits: &[PdfTextEdit],
) -> Result<(), CoreError> {
    if let Some(specs) = entry.page_specs.clone() {
        apply_page_plan_to_entry(entry, pdfium, &specs)?;
        if !text_edits.is_empty() {
            // Keep an un-edited copy of the assembled page-plan doc so subsequent
            // GetPageTextBlocks calls never see shifted object_index values.
            if let Some(base_doc) = entry.base_doc.as_ref() {
                if let Ok(clean_plan_doc) = super::pages::assemble_pdf_from_page_specs(
                    pdfium,
                    base_doc,
                    &entry.external_docs,
                    &specs,
                ) {
                    entry.page_plan_base_doc = Some(clean_plan_doc);
                }
            }
            apply_text_edits_to_doc(&mut entry.doc, text_edits)?;
        }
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
