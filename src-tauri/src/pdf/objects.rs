//! Helpers for reading PDF objects with lopdf, which sees entries that PDFium does not expose.

use super::geometry::{quarter_turn, PageBox};
use lopdf::ObjectId;
use std::cell::OnceCell;
use std::path::Path;

/// Bounds a walk through `Parent` entries, which a damaged document can link in a circle.
pub(super) const MAX_TREE_DEPTH: usize = 32;

/// The objects of a **PDF Document** on disk, loaded when they are first needed.
pub(super) struct SourceObjects<'p> {
    path: &'p Path,
    password: Option<&'p str>,
    loaded: OnceCell<Option<(lopdf::Document, Vec<ObjectId>)>>,
}

impl<'p> SourceObjects<'p> {
    pub(super) fn new(path: &'p Path, password: Option<&'p str>) -> Self {
        Self {
            path,
            password,
            loaded: OnceCell::new(),
        }
    }

    /// The entry at `annot_index` in the page's list of annotations, or `None` if lopdf cannot
    /// read the document.
    pub(super) fn annotation(
        &self,
        page_index: usize,
        annot_index: usize,
    ) -> Option<AnnotationObject<'_>> {
        let (doc, pages) = self.loaded.get_or_init(|| self.load()).as_ref()?;
        let page_id = *pages.get(page_index)?;
        let dict = resolve_lopdf_dict(doc, page_annotations(doc, page_id).get(annot_index)?)?;
        Some(AnnotationObject { doc, page_id, dict })
    }

    fn load(&self) -> Option<(lopdf::Document, Vec<ObjectId>)> {
        let options = lopdf::LoadOptions {
            password: self.password.map(str::to_string),
            ..Default::default()
        };
        let doc = lopdf::Document::load_with_options(self.path, options).ok()?;
        if doc.is_encrypted() {
            return None;
        }
        let pages = doc.page_iter().collect();
        Some((doc, pages))
    }
}

pub(super) struct AnnotationObject<'a> {
    pub(super) doc: &'a lopdf::Document,
    pub(super) page_id: ObjectId,
    pub(super) dict: &'a lopdf::Dictionary,
}

/// The page's list of annotations as stored, so that positions match those PDFium reports.
pub(super) fn page_annotations(doc: &lopdf::Document, page_id: ObjectId) -> &[lopdf::Object] {
    doc.get_dictionary(page_id)
        .ok()
        .and_then(|page| page.get(b"Annots").ok())
        .and_then(|annots| resolve_lopdf_array(doc, annots))
        .map_or(&[], Vec::as_slice)
}

pub(super) fn has_subtype(dict: &lopdf::Dictionary, subtype: &[u8]) -> bool {
    dict.get(b"Subtype")
        .and_then(lopdf::Object::as_name)
        .is_ok_and(|name| name == subtype)
}

/// The document's interactive form, which the catalog holds directly or by reference.
pub(super) fn acroform_mut(doc: &mut lopdf::Document) -> Option<&mut lopdf::Dictionary> {
    let form_id = doc.catalog().ok()?.get(b"AcroForm").ok()?.as_reference();
    match form_id {
        Ok(id) => doc.get_dictionary_mut(id).ok(),
        Err(_) => doc
            .catalog_mut()
            .ok()?
            .get_mut(b"AcroForm")
            .ok()?
            .as_dict_mut()
            .ok(),
    }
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

/// Looks `key` up in `dict` and then in its ancestors, as form fields and pages inherit values.
pub(super) fn resolve_lopdf_inherited<'a>(
    doc: &'a lopdf::Document,
    dict: &'a lopdf::Dictionary,
    key: &[u8],
) -> Option<&'a lopdf::Object> {
    let mut current = dict;
    for _ in 0..MAX_TREE_DEPTH {
        if let Ok(value) = current.get(key) {
            return Some(value);
        }
        current = doc
            .get_dictionary(current.get(b"Parent").ok()?.as_reference().ok()?)
            .ok()?;
    }
    None
}

pub(super) fn lopdf_object_to_f64(obj: &lopdf::Object) -> Option<f64> {
    match obj {
        lopdf::Object::Real(v) => Some(f64::from(*v)),
        lopdf::Object::Integer(v) => Some(*v as f64),
        _ => None,
    }
}

fn inherited_page_box(
    doc: &lopdf::Document,
    page: &lopdf::Dictionary,
    key: &[u8],
) -> Option<PageBox> {
    let obj = resolve_lopdf_inherited(doc, page, key)?;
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
            rotation: 0,
        })
    } else {
        None
    }
}

/// The same page box that [`PageBox::of_page`] gets from PDFium.
pub(super) fn resolve_lopdf_page_box(doc: &lopdf::Document, page_id: ObjectId) -> PageBox {
    let mut page_box = PageBox {
        origin_x: 0.0,
        origin_y: 0.0,
        width: 612.0,
        height: 792.0,
        rotation: 0,
    };
    let Ok(page) = doc.get_dictionary(page_id) else {
        return page_box;
    };
    if let Some(media) = inherited_page_box(doc, page, b"MediaBox") {
        page_box = media;
    }
    if let Some(crop) = inherited_page_box(doc, page, b"CropBox") {
        page_box = page_box.intersection(&crop).unwrap_or(page_box);
    }
    let rotation = resolve_lopdf_inherited(doc, page, b"Rotate").and_then(|rotate| match rotate {
        lopdf::Object::Reference(id) => lopdf_object_to_f64(doc.get_object(*id).ok()?),
        direct => lopdf_object_to_f64(direct),
    });
    page_box.rotation = i32::from(quarter_turn(rotation.unwrap_or(0.0)));
    page_box
}
