//! Reads the form fields of a **PDF Document** and writes the ones the user filled in.

use super::annotations::{normalize_pdf_rect, page_box_points};
use super::bookmarks::encode_pdf_string;
use super::objects::{
    acroform_mut, has_subtype, page_annotations, resolve_lopdf_array, resolve_lopdf_dict,
    resolve_lopdf_inherited, SourceObjects, MAX_TREE_DEPTH,
};
use super::types::*;
use lopdf::{Dictionary, Document, Object, ObjectId};
use pdfium_render::prelude::*;
use std::collections::BTreeMap;

/// Set in `/Ff` when radio buttons that share a state are switched on together.
const FLAG_RADIOS_IN_UNISON: i64 = 1 << 25;

pub(super) fn form_field_id(page_index: usize, annot_index: usize) -> String {
    format!("form-p{page_index}-{annot_index}")
}

/// The position that [`form_field_id`] was made from.
pub(super) fn parse_form_field_id(id: &str) -> Option<(usize, usize)> {
    let (page_index, annot_index) = id.strip_prefix("form-p")?.split_once('-')?;
    Some((page_index.parse().ok()?, annot_index.parse().ok()?))
}

/// What PDFium does not report, or reports without the details needed to save it again.
#[derive(Default)]
struct WidgetExtra {
    on_state: Option<String>,
    checked: Option<bool>,
    value: Option<String>,
    options: Vec<ChoiceOption>,
}

struct ChoiceOption {
    /// What `/V` holds when the option is selected.
    export: Object,
    label: String,
}

fn decode_text(obj: &Object) -> Option<String> {
    match obj {
        Object::Name(bytes) => Some(String::from_utf8_lossy(bytes).to_string()),
        Object::String(bytes, _) => Some(
            lopdf::decode_text_string(obj)
                .unwrap_or_else(|_| String::from_utf8_lossy(bytes).to_string()),
        ),
        _ => None,
    }
}

fn read_widget_extra(doc: &Document, dict: &Dictionary) -> WidgetExtra {
    let value = resolve_lopdf_inherited(doc, dict, b"V").and_then(|v| {
        // A list box with several selected options holds a list. The first one is shown.
        let first = resolve_lopdf_array(doc, v).and_then(|values| values.first());
        decode_text(first.unwrap_or(v))
    });
    WidgetExtra {
        on_state: on_state(doc, dict).map(|name| String::from_utf8_lossy(name).to_string()),
        checked: dict
            .get(b"AS")
            .and_then(Object::as_name)
            .ok()
            .map(|state| state != b"Off"),
        value,
        options: choice_options(doc, dict),
    }
}

/// The name of the state in which a checkbox or radio button is on.
fn on_state<'a>(doc: &'a Document, widget: &'a Dictionary) -> Option<&'a [u8]> {
    let appearances = resolve_lopdf_dict(doc, widget.get(b"AP").ok()?)?;
    let normal = resolve_lopdf_dict(doc, appearances.get(b"N").ok()?)?;
    normal
        .iter()
        .map(|(state, _)| state.as_slice())
        .find(|state| *state != b"Off")
}

fn choice_options(doc: &Document, widget: &Dictionary) -> Vec<ChoiceOption> {
    let options = resolve_lopdf_inherited(doc, widget, b"Opt")
        .and_then(|opt| resolve_lopdf_array(doc, opt));
    options
        .into_iter()
        .flatten()
        .filter_map(|option| {
            let pair = resolve_lopdf_array(doc, option);
            let export = pair.map_or(Some(option), |pair| pair.first())?;
            let label = pair.map_or(Some(option), |pair| pair.get(1).or(pair.first()))?;
            Some(ChoiceOption {
                export: export.clone(),
                label: decode_text(label)?,
            })
        })
        .collect()
}

pub(super) fn read_form_fields(
    doc: &PdfDocument<'_>,
    objects: &SourceObjects<'_>,
) -> Vec<PdfFormFieldInfo> {
    let mut fields = Vec::new();
    for page_index in 0..doc.pages().len() as usize {
        let Ok(page) = doc.pages().get(page_index as PdfPageIndex) else {
            continue;
        };
        if page.annotations().is_empty() {
            continue;
        }
        let page_box = page_box_points(&page);
        for (annot_index, annot) in page.annotations().iter().enumerate() {
            let Some(form_field) = annot.as_widget_annotation().and_then(|w| w.form_field()) else {
                continue;
            };
            let Some(rect) = annot
                .bounds()
                .ok()
                .and_then(|bounds| normalize_pdf_rect(bounds, page_box))
            else {
                continue;
            };
            let extra = objects
                .annotation(page_index, annot_index)
                .map(|object| read_widget_extra(object.doc, object.dict))
                .unwrap_or_default();
            let id = form_field_id(page_index, annot_index);
            let mut info = PdfFormFieldInfo {
                name: form_field.name().unwrap_or_else(|| id.clone()),
                id,
                page_index,
                kind: PdfFormFieldKind::Text,
                rect,
                value: String::new(),
                checked: false,
                options: Vec::new(),
                export_value: String::new(),
                multiline: false,
                read_only: form_field.is_read_only(),
            };
            match form_field {
                PdfFormField::Text(field) => {
                    info.value = field.value().or(extra.value).unwrap_or_default();
                    info.multiline = field.is_multiline();
                }
                PdfFormField::Checkbox(field) => {
                    info.kind = PdfFormFieldKind::Checkbox;
                    info.checked = extra
                        .checked
                        .unwrap_or_else(|| field.is_checked().unwrap_or(false));
                    info.export_value = extra.on_state.unwrap_or_else(|| "Yes".to_string());
                }
                PdfFormField::RadioButton(field) => {
                    info.kind = PdfFormFieldKind::Radio;
                    info.export_value = extra
                        .on_state
                        .unwrap_or_else(|| format!("Option{}", field.index_in_group() + 1));
                    info.checked = extra.checked.unwrap_or_else(|| {
                        field.is_checked().unwrap_or(false)
                            || extra.value.as_deref() == Some(info.export_value.as_str())
                    });
                }
                PdfFormField::ComboBox(field) => {
                    let labels = field.options().iter().filter_map(|o| o.label().cloned());
                    fill_choice(&mut info, extra, labels.collect(), field.value());
                }
                PdfFormField::ListBox(field) => {
                    let labels = field.options().iter().filter_map(|o| o.label().cloned());
                    fill_choice(&mut info, extra, labels.collect(), field.value());
                }
                _ => continue,
            }
            fields.push(info);
        }
    }
    fields
}

fn fill_choice(
    info: &mut PdfFormFieldInfo,
    extra: WidgetExtra,
    pdfium_labels: Vec<String>,
    pdfium_value: Option<String>,
) {
    info.kind = PdfFormFieldKind::Select;
    let value = extra.value.or(pdfium_value).unwrap_or_default();
    // The field stores the export value, while the user chooses from the labels.
    info.value = extra
        .options
        .iter()
        .find(|option| decode_text(&option.export).as_deref() == Some(value.as_str()))
        .map_or(value, |option| option.label.clone());
    info.options = if extra.options.is_empty() {
        pdfium_labels
    } else {
        extra.options.into_iter().map(|option| option.label).collect()
    };
}

/// The field on disk that `edited` belongs to. Positions shift when another program changes the
/// document, so a position only counts together with the name.
pub(super) fn find_stored_field<'a>(
    stored: &'a [PdfFormFieldInfo],
    edited: &PdfFormFieldInfo,
) -> Option<&'a PdfFormFieldInfo> {
    let same_field = |f: &&PdfFormFieldInfo| f.name == edited.name && f.kind == edited.kind;
    stored
        .iter()
        .filter(same_field)
        .find(|f| f.id == edited.id)
        .or_else(|| {
            stored.iter().filter(same_field).find(|f| {
                f.page_index == edited.page_index && f.export_value == edited.export_value
            })
        })
}

/// Writes the fields whose value differs from what is `stored`. Everything else in the form,
/// down to the look of the other fields, stays as it is. Returns whether anything was written.
pub(super) fn write_form_fields(
    doc: &mut Document,
    stored: &[PdfFormFieldInfo],
    edited: &[PdfFormFieldInfo],
) -> bool {
    let pages: Vec<ObjectId> = doc.page_iter().collect();
    let mut buttons: BTreeMap<ObjectId, Vec<(ObjectId, &PdfFormFieldInfo)>> = BTreeMap::new();
    let mut needs_appearances = false;
    let mut has_edits = false;

    for field in edited {
        let Some(current) = find_stored_field(stored, field) else {
            continue;
        };
        if current.value == field.value && current.checked == field.checked {
            continue;
        }
        let Some(widget_id) = widget_object_id(doc, &pages, &current.id) else {
            continue;
        };
        let field_id = field_of_widget(doc, widget_id);
        has_edits = true;
        match field.kind {
            PdfFormFieldKind::Checkbox | PdfFormFieldKind::Radio => {
                buttons.entry(field_id).or_default().push((widget_id, field));
            }
            PdfFormFieldKind::Text => {
                if let Ok(dict) = doc.get_dictionary_mut(field_id) {
                    dict.set("V", encode_pdf_string(&field.value));
                    // The formatted version of the old value.
                    dict.remove(b"RV");
                }
                remove_appearances(doc, field_id);
                needs_appearances = true;
            }
            PdfFormFieldKind::Select => {
                write_choice(doc, widget_id, field_id, &field.value);
                remove_appearances(doc, field_id);
                needs_appearances = true;
            }
        }
    }

    for (field_id, edits) in buttons {
        write_button_states(doc, field_id, &edits);
    }
    if needs_appearances {
        // Asks viewers to draw the fields whose old appearance was removed.
        if let Some(form) = acroform_mut(doc) {
            form.set("NeedAppearances", true);
        }
    }
    has_edits
}

fn widget_object_id(doc: &Document, pages: &[ObjectId], id: &str) -> Option<ObjectId> {
    let (page_index, annot_index) = parse_form_field_id(id)?;
    page_annotations(doc, *pages.get(page_index)?)
        .get(annot_index)?
        .as_reference()
        .ok()
}

/// The field a widget belongs to: the nearest object with a name of its own. Its parents only
/// group fields, and a widget without a name is one of several boxes of the same field.
fn field_of_widget(doc: &Document, widget_id: ObjectId) -> ObjectId {
    let mut current = widget_id;
    for _ in 0..MAX_TREE_DEPTH {
        let Ok(dict) = doc.get_dictionary(current) else {
            break;
        };
        if dict.has(b"T") {
            return current;
        }
        let Ok(parent) = dict.get(b"Parent").and_then(Object::as_reference) else {
            return current;
        };
        current = parent;
    }
    widget_id
}

fn widgets_of_field(doc: &Document, field_id: ObjectId) -> Vec<ObjectId> {
    let kids = doc
        .get_dictionary(field_id)
        .ok()
        .and_then(|field| field.get(b"Kids").ok())
        .and_then(|kids| resolve_lopdf_array(doc, kids));
    let widgets: Vec<ObjectId> = kids
        .into_iter()
        .flatten()
        .filter_map(|kid| kid.as_reference().ok())
        .filter(|kid| {
            doc.get_dictionary(*kid)
                .is_ok_and(|dict| has_subtype(dict, b"Widget") && !dict.has(b"T"))
        })
        .collect();
    if widgets.is_empty() {
        vec![field_id]
    } else {
        widgets
    }
}

fn remove_appearances(doc: &mut Document, field_id: ObjectId) {
    for widget_id in widgets_of_field(doc, field_id) {
        if let Ok(widget) = doc.get_dictionary_mut(widget_id) {
            widget.remove(b"AP");
        }
    }
}

fn write_choice(doc: &mut Document, widget_id: ObjectId, field_id: ObjectId, label: &str) {
    let options = doc
        .get_dictionary(widget_id)
        .map(|widget| choice_options(doc, widget))
        .unwrap_or_default();
    let selected = options.iter().position(|option| option.label == label);
    let Ok(field) = doc.get_dictionary_mut(field_id) else {
        return;
    };
    match selected {
        Some(index) => {
            field.set("V", options[index].export.clone());
            field.set("I", vec![Object::Integer(index as i64)]);
        }
        None => {
            field.set("V", encode_pdf_string(label));
            field.remove(b"I");
        }
    }
}

/// Switches a checkbox or a group of radio buttons to the state the user chose.
fn write_button_states(
    doc: &mut Document,
    field_id: ObjectId,
    edits: &[(ObjectId, &PdfFormFieldInfo)],
) {
    let widget_state = |doc: &Document, widget_id: ObjectId| {
        doc.get_dictionary(widget_id)
            .ok()
            .and_then(|widget| on_state(doc, widget))
            .map(<[u8]>::to_vec)
    };
    let selected = edits.iter().rev().find(|(_, field)| field.checked);
    let value = selected.map_or_else(
        || b"Off".to_vec(),
        |(widget_id, field)| {
            widget_state(doc, *widget_id).unwrap_or_else(|| {
                let name = field.export_value.as_str();
                if name.is_empty() { "Yes" } else { name }.as_bytes().to_vec()
            })
        },
    );
    let flags = doc
        .get_dictionary(field_id)
        .ok()
        .and_then(|field| resolve_lopdf_inherited(doc, field, b"Ff"))
        .and_then(|flags| flags.as_i64().ok())
        .unwrap_or(0);
    let in_unison = edits
        .iter()
        .all(|(_, field)| field.kind == PdfFormFieldKind::Checkbox)
        || flags & FLAG_RADIOS_IN_UNISON != 0;

    for widget_id in widgets_of_field(doc, field_id) {
        let is_on = selected.is_some_and(|(selected_id, _)| {
            widget_id == *selected_id
                || (in_unison && widget_state(doc, widget_id).as_ref() == Some(&value))
        });
        if let Ok(widget) = doc.get_dictionary_mut(widget_id) {
            let state = if is_on { value.clone() } else { b"Off".to_vec() };
            widget.set("AS", Object::Name(state));
        }
    }
    if let Ok(field) = doc.get_dictionary_mut(field_id) {
        field.set("V", Object::Name(value));
    }
}
