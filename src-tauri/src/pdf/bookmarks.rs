use super::types::*;
use super::worker::temp_atomic_pdf_path;
use crate::core::CoreError;
use pdfium_render::prelude::*;
use std::collections::HashSet;
use std::path::Path;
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

pub(super) fn read_bookmarks(doc: &PdfDocument<'_>) -> Vec<PdfBookmarkItem> {
    let mut visited = HashSet::new();
    let mut next_id = 1;
    read_bookmark_siblings(doc.bookmarks().root(), &mut visited, &mut next_id)
}

pub(super) fn encode_pdf_string(value: &str) -> lopdf::Object {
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

pub(super) fn save_lopdf_atomically(doc: &mut lopdf::Document, path: &Path) -> Result<(), CoreError> {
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

pub(super) fn embed_bookmarks_in_pdf(path: &Path, bookmarks: &[PdfBookmarkItem]) -> Result<(), CoreError> {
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


