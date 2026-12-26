use super::types::*;
use crate::core::CoreError;
use lopdf::{dictionary, Dictionary, Document, Object, ObjectId};
use pdfium_render::prelude::*;
use std::collections::{HashMap, HashSet};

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

/// Updates the outline of `doc` from what is `stored` to what the user `edited`. Entries keep
/// their object, so links, styles and closed chapters survive. Returns whether anything changed.
pub(super) fn write_bookmarks(
    doc: &mut Document,
    stored: &[PdfBookmarkItem],
    edited: &[PdfBookmarkItem],
) -> Result<bool, CoreError> {
    if stored == edited {
        return Ok(false);
    }
    let root_id = doc
        .catalog()
        .map_err(|e| CoreError::Pdf(format!("PDF Document is missing a valid Catalog: {e}")))?
        .get(b"Outlines")
        .and_then(Object::as_reference)
        .ok()
        .filter(|id| doc.get_dictionary(*id).is_ok());

    let mut writer = OutlineWriter {
        pages: doc.page_iter().collect(),
        entries: HashMap::new(),
    };
    if let Some(root_id) = root_id {
        writer.collect_entries(doc, root_id, stored);
    }

    if edited.is_empty() {
        if let Ok(catalog) = doc.catalog_mut() {
            catalog.remove(b"Outlines");
        }
        if let Some(root_id) = root_id {
            doc.objects.remove(&root_id);
        }
    } else {
        let root_id = root_id.unwrap_or_else(|| {
            let root_id = doc.add_object(dictionary! { "Type" => "Outlines" });
            if let Ok(catalog) = doc.catalog_mut() {
                catalog.set("Outlines", root_id);
            }
            root_id
        });
        let level = writer.write_level(doc, root_id, edited);
        if let Ok(root) = doc.get_dictionary_mut(root_id) {
            level.link_from(root, false);
        }
    }
    for (deleted, _) in writer.entries.values() {
        doc.objects.remove(deleted);
    }
    Ok(true)
}

struct OutlineWriter<'a> {
    pages: Vec<ObjectId>,
    /// The entries in the document that are not written yet, by **Bookmark** id.
    entries: HashMap<&'a str, (ObjectId, &'a PdfBookmarkItem)>,
}

struct OutlineLevel {
    ends: Option<(ObjectId, ObjectId)>,
    /// Entries shown when the parent is open.
    visible: i64,
}

impl OutlineLevel {
    fn link_from(&self, parent: &mut Dictionary, is_closed: bool) {
        match self.ends {
            Some((first, last)) => {
                parent.set("First", first);
                parent.set("Last", last);
                parent.set("Count", if is_closed { -self.visible } else { self.visible });
            }
            None => {
                for key in [b"First".as_slice(), b"Last", b"Count"] {
                    parent.remove(key);
                }
            }
        }
    }
}

impl<'a> OutlineWriter<'a> {
    /// Finds the objects behind `items` by walking the outline in the order it was read in.
    fn collect_entries(&mut self, doc: &Document, parent_id: ObjectId, items: &'a [PdfBookmarkItem]) {
        let link = |id: ObjectId, key: &[u8]| {
            let target = doc.get_dictionary(id).ok()?.get(key).ok()?;
            target.as_reference().ok()
        };
        let mut next = link(parent_id, b"First");
        for item in items {
            let Some(entry_id) = next else {
                return;
            };
            self.entries.insert(&item.id, (entry_id, item));
            self.collect_entries(doc, entry_id, &item.children);
            next = link(entry_id, b"Next");
        }
    }

    fn write_level(
        &mut self,
        doc: &mut Document,
        parent_id: ObjectId,
        items: &[PdfBookmarkItem],
    ) -> OutlineLevel {
        let entries: Vec<(ObjectId, Option<&PdfBookmarkItem>)> = items
            .iter()
            .map(|item| match self.entries.remove(item.id.as_str()) {
                Some((entry_id, stored)) => (entry_id, Some(stored)),
                None => (doc.add_object(Dictionary::new()), None),
            })
            .collect();
        let mut visible = 0;

        for (index, (item, (entry_id, stored))) in items.iter().zip(&entries).enumerate() {
            let children = self.write_level(doc, *entry_id, &item.children);
            let destination = item
                .page_index
                .and_then(|page_index| self.pages.get(page_index))
                .map(|page_id| bookmark_destination(*page_id, item.y_pt));
            let Ok(entry) = doc.get_dictionary_mut(*entry_id) else {
                continue;
            };
            if stored.is_none_or(|stored| stored.title != item.title) {
                entry.set("Title", encode_pdf_string(&item.title));
            }
            let is_moved = stored.is_none_or(|stored| {
                stored.page_index != item.page_index || stored.y_pt != item.y_pt
            });
            if is_moved {
                for key in [b"A".as_slice(), b"Dest", b"SE"] {
                    entry.remove(key);
                }
                if let Some(destination) = destination {
                    entry.set("Dest", destination);
                }
            }
            entry.set("Parent", parent_id);
            let siblings = [
                ("Prev", index.checked_sub(1).and_then(|i| entries.get(i))),
                ("Next", entries.get(index + 1)),
            ];
            for (key, sibling) in siblings {
                match sibling {
                    Some((sibling_id, _)) => entry.set(key, *sibling_id),
                    None => {
                        entry.remove(key.as_bytes());
                    }
                }
            }
            let is_closed = entry
                .get(b"Count")
                .and_then(Object::as_i64)
                .is_ok_and(|count| count < 0);
            children.link_from(entry, is_closed);
            visible += 1 + if is_closed { 0 } else { children.visible };
        }

        OutlineLevel {
            ends: entries
                .first()
                .zip(entries.last())
                .map(|((first, _), (last, _))| (*first, *last)),
            visible,
        }
    }
}

fn bookmark_destination(page_id: ObjectId, y_pt: Option<f32>) -> Vec<Object> {
    let y = match y_pt {
        Some(y) if y.is_finite() => Object::Real(f64::from(y)),
        _ => Object::Null,
    };
    vec![
        Object::Reference(page_id),
        Object::Name(b"XYZ".to_vec()),
        Object::Null,
        y,
        Object::Null,
    ]
}
