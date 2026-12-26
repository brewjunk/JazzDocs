//! Page operations carried out inside the **PDF Document**, so that its form, links, outline and
//! properties keep working. PDFium can only copy pages into a new document, which has none of them.

use super::objects::{
    acroform_mut, has_subtype, page_annotations, resolve_lopdf_inherited, MAX_TREE_DEPTH,
};
use super::types::{PdfPageSource, PdfPageSpec};
use crate::core::CoreError;
use lopdf::{dictionary, Dictionary, Document, Object, ObjectId};
use std::collections::HashSet;

/// Page entries that may be set on a parent instead of on the page itself.
const INHERITED_PAGE_KEYS: [&[u8]; 4] = [b"Resources", b"MediaBox", b"CropBox", b"Rotate"];

/// Arranges the pages of `doc` as `specs` says. `merged` holds the pages that come from other
/// **PDF Documents**, in the order in which `specs` uses them.
pub(super) fn apply_page_plan(
    doc: &mut Document,
    specs: &[PdfPageSpec],
    merged: Option<Document>,
) -> Result<(), CoreError> {
    let root_id = doc
        .catalog()
        .and_then(|catalog| catalog.get(b"Pages"))
        .and_then(Object::as_reference)
        .map_err(|e| CoreError::Pdf(format!("PDF Document is missing its page tree: {e}")))?;
    let originals = make_pages_self_contained(doc);
    let mut merged_pages = merged
        .map(|merged| absorb_pages(doc, merged))
        .unwrap_or_default()
        .into_iter();

    let mut used = HashSet::new();
    let mut arranged = Vec::with_capacity(specs.len());
    for spec in specs {
        let page_id = match &spec.source {
            PdfPageSource::Original { page_index } => {
                let page_id = *originals.get(*page_index).ok_or_else(|| {
                    CoreError::Pdf(format!(
                        "Source page index {page_index} out of bounds (base document has {} pages)",
                        originals.len()
                    ))
                })?;
                if used.insert(page_id) {
                    page_id
                } else {
                    duplicate_page(doc, page_id)?
                }
            }
            PdfPageSource::External { path, .. } => merged_pages.next().ok_or_else(|| {
                CoreError::Pdf(format!("Merged PDF Document '{path}' is not loaded"))
            })?,
            PdfPageSource::Blank {
                width_pt,
                height_pt,
            } => add_blank_page(doc, *width_pt, *height_pt),
        };
        let page = page_mut(doc, page_id)?;
        page.set("Parent", root_id);
        if spec.rotation_delta.rem_euclid(360) != 0 {
            let current = page.get(b"Rotate").and_then(Object::as_i64).unwrap_or(0);
            let rotation = (current + i64::from(spec.rotation_delta)).rem_euclid(360);
            page.set("Rotate", rotation);
        }
        arranged.push(Object::Reference(page_id));
    }

    for page_id in originals.iter().filter(|id| !used.contains(id)) {
        remove_form_fields_of_page(doc, *page_id);
        // Removed one by one, because the document's structure can point at them as well.
        let annotations: Vec<ObjectId> = page_annotations(doc, *page_id)
            .iter()
            .filter_map(|annot| annot.as_reference().ok())
            .collect();
        for id in annotations.iter().chain([page_id]) {
            doc.objects.remove(id);
        }
    }

    let root = page_mut(doc, root_id)?;
    for key in INHERITED_PAGE_KEYS {
        root.remove(key);
    }
    root.set("Count", arranged.len() as i64);
    root.set("Kids", arranged);
    // What only a deleted page used must not stay in the file, where others could still read it.
    doc.prune_objects();
    Ok(())
}

fn page_mut(doc: &mut Document, id: ObjectId) -> Result<&mut Dictionary, CoreError> {
    doc.get_dictionary_mut(id)
        .map_err(|e| CoreError::Pdf(format!("PDF Document has a damaged page tree: {e}")))
}

/// Copies inherited entries to the pages, so that a page can move to another parent.
fn make_pages_self_contained(doc: &mut Document) -> Vec<ObjectId> {
    let pages: Vec<ObjectId> = doc.page_iter().collect();
    for page_id in &pages {
        let inherited: Vec<(&[u8], Object)> = {
            let Ok(page) = doc.get_dictionary(*page_id) else {
                continue;
            };
            INHERITED_PAGE_KEYS
                .into_iter()
                .filter(|key| !page.has(key))
                .filter_map(|key| Some((key, resolve_lopdf_inherited(doc, page, key)?.clone())))
                .collect()
        };
        if let Ok(page) = doc.get_dictionary_mut(*page_id) {
            for (key, value) in inherited {
                page.set(key, value);
            }
        }
    }
    pages
}

fn absorb_pages(doc: &mut Document, mut merged: Document) -> Vec<ObjectId> {
    merged.renumber_objects_with(doc.max_id + 1);
    let pages = make_pages_self_contained(&mut merged);
    doc.max_id = doc.max_id.max(merged.max_id);
    doc.objects.extend(merged.objects);
    pages
}

/// The copy has no **Annotations** of its own, because an object may be listed on one page only.
fn duplicate_page(doc: &mut Document, page_id: ObjectId) -> Result<ObjectId, CoreError> {
    let mut copy = page_mut(doc, page_id)?.clone();
    copy.remove(b"Annots");
    Ok(doc.add_object(copy))
}

fn add_blank_page(doc: &mut Document, width_pt: f32, height_pt: f32) -> ObjectId {
    let size = |value: f32, fallback: f32| {
        Object::Real(f64::from(if value.is_finite() && value > 0.0 {
            value
        } else {
            fallback
        }))
    };
    doc.add_object(dictionary! {
        "Type" => "Page",
        "MediaBox" => vec![0.into(), 0.into(), size(width_pt, 612.0), size(height_pt, 792.0)],
        "Resources" => dictionary! {},
    })
}

/// Takes the boxes on a deleted page out of the form, and with them the fields and groups that
/// have no box left on another page.
fn remove_form_fields_of_page(doc: &mut Document, page_id: ObjectId) {
    let widgets: Vec<ObjectId> = page_annotations(doc, page_id)
        .iter()
        .filter_map(|annot| annot.as_reference().ok())
        .filter(|id| {
            doc.get_dictionary(*id)
                .is_ok_and(|dict| has_subtype(dict, b"Widget"))
        })
        .collect();
    for widget_id in widgets {
        let mut unused = widget_id;
        for _ in 0..MAX_TREE_DEPTH {
            for key in [b"Fields".as_slice(), b"CO"] {
                remove_from_form_list(doc, key, unused);
            }
            let parent = doc
                .get_dictionary(unused)
                .and_then(|dict| dict.get(b"Parent"))
                .and_then(Object::as_reference);
            let Ok(parent_id) = parent else {
                break;
            };
            if remove_kid(doc, parent_id, unused) != Some(0) {
                break;
            }
            unused = parent_id;
        }
    }
}

/// Returns how many kids `parent_id` has left.
fn remove_kid(doc: &mut Document, parent_id: ObjectId, kid: ObjectId) -> Option<usize> {
    let list_id = doc.get_dictionary(parent_id).ok()?.get(b"Kids").ok()?.as_reference();
    let kids = match list_id {
        Ok(list_id) => doc.get_object_mut(list_id).ok()?,
        Err(_) => doc.get_dictionary_mut(parent_id).ok()?.get_mut(b"Kids").ok()?,
    };
    remove_reference(kids, kid)
}

fn remove_from_form_list(doc: &mut Document, key: &[u8], field_id: ObjectId) -> Option<usize> {
    let list_id = acroform_mut(doc)?.get(key).ok()?.as_reference();
    let list = match list_id {
        Ok(list_id) => doc.get_object_mut(list_id).ok()?,
        Err(_) => acroform_mut(doc)?.get_mut(key).ok()?,
    };
    remove_reference(list, field_id)
}

fn remove_reference(list: &mut Object, id: ObjectId) -> Option<usize> {
    let list = list.as_array_mut().ok()?;
    list.retain(|item| item.as_reference().ok() != Some(id));
    Some(list.len())
}
