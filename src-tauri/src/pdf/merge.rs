//! Brings the user's edits together with a **PDF Document** that is not as it was when they were
//! made: its pages have moved, or another program has changed it.

use super::annotations::{is_same_entry, same_annotation, same_shape, unused_id};
use super::form_fields::{find_stored_field, form_field_id, parse_form_field_id};
use super::types::*;
use crate::overlay::{PdfOverlayData, PdfOverlayRecord, PdfSourceContent};
use std::collections::{HashMap, HashSet};

/// Where the pages on disk are after the user's page operations, and how far they were turned.
pub(super) struct PlannedPages(HashMap<usize, (usize, i32)>);

impl PlannedPages {
    pub(super) fn new(specs: &[PdfPageSpec]) -> Self {
        let mut pages = HashMap::new();
        for (planned, spec) in specs.iter().enumerate() {
            if let PdfPageSource::Original { page_index } = spec.source {
                pages.entry(page_index).or_insert((planned, spec.rotation_delta));
            }
        }
        Self(pages)
    }

    /// Returns whether the page still exists.
    pub(super) fn move_annotation(&self, annotation: &mut PdfAnnotation) -> bool {
        let Some((planned, turn)) = self.0.get(&annotation.page_index) else {
            return false;
        };
        annotation.page_index = *planned;
        annotation.turn(*turn);
        true
    }

    pub(super) fn move_form_fields(&self, fields: &mut Vec<PdfFormFieldInfo>) {
        fields.retain_mut(|field| {
            let Some((planned, turn)) = self.0.get(&field.page_index) else {
                return false;
            };
            if let Some((_, annot_index)) = parse_form_field_id(&field.id) {
                field.id = form_field_id(*planned, annot_index);
            }
            field.page_index = *planned;
            field.rect = field.rect.turned(*turn);
            true
        });
    }

    pub(super) fn move_bookmarks(&self, bookmarks: &mut [PdfBookmarkItem]) {
        for bookmark in bookmarks {
            bookmark.page_index = bookmark
                .page_index
                .and_then(|page_index| self.0.get(&page_index))
                .map(|(planned, _)| *planned);
            self.move_bookmarks(&mut bookmark.children);
        }
    }
}

/// Corrects a **PDF Overlay** from a version that ignored the rotation of pages when it read the
/// **PDF Document**. What the user drew was placed on the page as they saw it, so it stays.
pub(super) fn apply_page_rotation(record: &mut PdfOverlayRecord, document: &PdfDocumentInfo) {
    let rotation_of = |page_index: usize| {
        document.pages.get(page_index).map_or(0, |page| i32::from(page.rotation_degrees))
    };
    if let Some(base) = &mut record.base {
        for annotation in &mut base.annotations {
            annotation.turn(rotation_of(annotation.page_index));
        }
        for field in &mut base.form_fields {
            field.rect = field.rect.turned(rotation_of(field.page_index));
        }
    }
    let mut stored = match &record.base {
        Some(base) => base.clone(),
        None => PdfSourceContent::of_document(document),
    };
    let data = &mut record.data;
    let planned = data.page_specs.as_deref().map(PlannedPages::new);

    for stored in stored.annotations {
        let mut correct = stored.clone();
        if planned.as_ref().is_some_and(|planned| !planned.move_annotation(&mut correct)) {
            continue;
        }
        let mut uncorrected = stored;
        uncorrected.turn(-rotation_of(uncorrected.page_index));
        uncorrected.page_index = correct.page_index;
        let entry = data.annotations.iter_mut().find(|a| is_same_entry(a, &uncorrected));
        if let Some(entry) = entry.filter(|entry| same_shape(entry, &uncorrected)) {
            entry.rects = correct.rects;
            entry.ink_strokes = correct.ink_strokes;
            entry.text_rotation = correct.text_rotation;
        }
    }

    if let Some(planned) = &planned {
        planned.move_form_fields(&mut stored.form_fields);
    }
    for field in &mut data.form_fields {
        if let Some(stored) = stored.form_fields.iter().find(|stored| stored.id == field.id) {
            field.rect = stored.rect.clone();
        }
    }
}

/// Set when the **PDF Document** on disk is not the one the edits were made on.
#[derive(Debug, Clone)]
pub(super) struct MergeBase {
    /// The content the edits were made on, if it is known.
    pub(super) base: Option<PdfSourceContent>,
}

impl PdfSourceContent {
    pub(super) fn of_document(document: &PdfDocumentInfo) -> Self {
        Self {
            page_count: document.page_count,
            annotations: document.annotations.clone(),
            bookmarks: document.bookmarks.clone(),
            form_fields: document.form_fields.clone(),
        }
    }

    /// Follows the pages to where `specs` puts them, and forgets what was on deleted pages.
    pub(super) fn move_to_planned_pages(&mut self, specs: &[PdfPageSpec]) {
        let planned = PlannedPages::new(specs);
        self.annotations.retain_mut(|a| planned.move_annotation(a));
        planned.move_form_fields(&mut self.form_fields);
        planned.move_bookmarks(&mut self.bookmarks);
    }
}

/// Moves the user's edits (`mine`) from the content they were made on to what another program has
/// written since (`theirs`). What the user did not touch is taken from `theirs`.
pub(super) fn merge_edits(
    mut mine: PdfOverlayData,
    merge: &MergeBase,
    theirs: &PdfSourceContent,
) -> PdfOverlayData {
    let mut theirs = theirs.clone();
    let mut base = merge.base.clone();
    let made_on = base.as_ref().unwrap_or(&theirs);
    if !can_apply_page_plan(&mine, made_on.page_count, theirs.page_count) {
        let made_on = made_on.clone();
        undo_page_plan(&mut mine, &made_on);
    }
    if let Some(specs) = &mut mine.page_specs {
        theirs.move_to_planned_pages(specs);
        if let Some(base) = &mut base {
            base.move_to_planned_pages(specs);
        }
    }
    let base = base.as_ref();
    mine.annotations = merge_annotations(
        mine.annotations,
        base.map(|b| b.annotations.as_slice()),
        theirs.annotations,
    );
    mine.form_fields = merge_form_fields(
        &mine.form_fields,
        base.map(|b| b.form_fields.as_slice()),
        theirs.form_fields,
    );
    mine.bookmarks = merge_bookmarks(
        mine.bookmarks,
        base.map(|b| b.bookmarks.as_slice()),
        theirs.bookmarks,
    );
    mine
}

/// A page plan refers to pages by position. Once another program has added or removed pages, it
/// could delete or turn the wrong one.
pub(super) fn can_apply_page_plan(
    data: &PdfOverlayData,
    made_on_page_count: usize,
    page_count: usize,
) -> bool {
    let is_known = |spec: &PdfPageSpec| match spec.source {
        PdfPageSource::Original { page_index } => page_index < page_count,
        _ => true,
    };
    data.page_specs
        .as_ref()
        .is_none_or(|specs| made_on_page_count == page_count && specs.iter().all(is_known))
}

/// Takes the page operations out of `data` and moves the other edits back to the pages they were
/// made on. `made_on` provides what was on the pages that the plan had deleted.
pub(super) fn undo_page_plan(data: &mut PdfOverlayData, made_on: &PdfSourceContent) {
    let Some(specs) = data.page_specs.take() else {
        return;
    };
    let source_of = |planned: usize| match specs.get(planned)?.source {
        PdfPageSource::Original { page_index } => Some(page_index),
        _ => None,
    };
    let move_back = |page_index: &mut usize| {
        let source = source_of(*page_index);
        *page_index = source.unwrap_or(*page_index);
        source.is_some()
    };
    let is_deleted = |page_index: usize| {
        !specs.iter().any(|spec| {
            matches!(spec.source, PdfPageSource::Original { page_index: kept } if kept == page_index)
        })
    };

    let turn_back = |planned: usize| specs.get(planned).map_or(0, |spec| -spec.rotation_delta);

    data.text_edits.retain_mut(|edit| move_back(&mut edit.page_index));
    data.images.retain_mut(|image| {
        image.rect = image.rect.turned(turn_back(image.page_index));
        move_back(&mut image.page_index)
    });
    data.annotations.retain_mut(|a| {
        a.turn(turn_back(a.page_index));
        move_back(&mut a.page_index)
    });
    data.annotations.extend(
        made_on.annotations.iter().filter(|a| is_deleted(a.page_index)).cloned(),
    );
    data.form_fields.retain_mut(|field| {
        field.rect = field.rect.turned(turn_back(field.page_index));
        let is_kept = move_back(&mut field.page_index);
        if let Some((_, annot_index)) = parse_form_field_id(&field.id) {
            field.id = form_field_id(field.page_index, annot_index);
        }
        is_kept
    });
    data.form_fields.extend(
        made_on.form_fields.iter().filter(|f| is_deleted(f.page_index)).cloned(),
    );

    let mut stored = Vec::new();
    collect_bookmarks(&made_on.bookmarks, &mut stored);
    move_bookmarks_back(&mut data.bookmarks, &stored, &source_of);
}

fn move_bookmarks_back(
    items: &mut [PdfBookmarkItem],
    stored: &[&PdfBookmarkItem],
    source_of: &dyn Fn(usize) -> Option<usize>,
) {
    for item in items {
        if let Some(planned) = item.page_index {
            item.page_index = source_of(planned);
        } else if let Some(stored) = stored.iter().find(|s| s.id == item.id) {
            // Its page was deleted by the plan, and is there again now.
            item.page_index = stored.page_index;
            item.y_pt = stored.y_pt;
        }
        move_bookmarks_back(&mut item.children, stored, source_of);
    }
}

/// Finds the text that each edit was made on, by its content. `blocks_of` gives the text on a
/// page as it is now. An edit whose text is gone, or is there several times, is left out: it
/// would replace something else. Edits that do not tell their original text are kept as they are.
pub(super) fn locate_text_edits(
    edits: &[PdfTextEdit],
    mut blocks_of: impl FnMut(usize) -> Vec<PdfTextBlock>,
) -> Vec<PdfTextEdit> {
    let mut pages: HashMap<usize, Vec<PdfTextBlock>> = HashMap::new();
    edits
        .iter()
        .filter_map(|edit| {
            let Some(original) = &edit.original_text else {
                return Some(edit.clone());
            };
            let blocks = pages
                .entry(edit.page_index)
                .or_insert_with(|| blocks_of(edit.page_index));
            let mut same_text = blocks.iter().filter(|block| &block.text == original);
            let is_in_place = same_text.clone().any(|b| b.object_index == edit.object_index);
            let object_index = if is_in_place {
                edit.object_index
            } else {
                let only = same_text.next().filter(|_| same_text.next().is_none())?;
                only.object_index
            };
            Some(PdfTextEdit {
                object_index,
                ..edit.clone()
            })
        })
        .collect()
}

/// Finds for each of `items` its counterpart in `candidates`. Content is compared first, because
/// ids made from a position change when an **Annotation** is added or deleted before it.
fn pair_annotations(items: &[PdfAnnotation], candidates: &[PdfAnnotation]) -> Vec<Option<usize>> {
    let mut pairs = vec![None; items.len()];
    let mut taken = vec![false; candidates.len()];
    let passes: [&dyn Fn(&PdfAnnotation, &PdfAnnotation) -> bool; 3] = [
        &|a, b| is_same_entry(a, b) && same_annotation(a, b),
        &|a, b| same_annotation(a, b),
        &|a, b| is_same_entry(a, b),
    ];
    for is_match in passes {
        for (item, pair) in items.iter().zip(&mut pairs) {
            if pair.is_some() {
                continue;
            }
            *pair = (0..candidates.len()).find(|i| !taken[*i] && is_match(item, &candidates[*i]));
            if let Some(index) = *pair {
                taken[index] = true;
            }
        }
    }
    pairs
}

fn merge_annotations(
    mine: Vec<PdfAnnotation>,
    base: Option<&[PdfAnnotation]>,
    theirs: Vec<PdfAnnotation>,
) -> Vec<PdfAnnotation> {
    // The app keeps the ids of the content it edits, so the user's entries pair up by id.
    let find_mine = |stored: &PdfAnnotation| mine.iter().position(|m| is_same_entry(m, stored));
    let (base_of_theirs, mine_of_base): (Vec<Option<usize>>, Vec<Option<usize>>) = match base {
        Some(base) => (
            pair_annotations(&theirs, base),
            base.iter().map(find_mine).collect(),
        ),
        // Without the base, whatever the user has too counts as known to them.
        None => (
            pair_annotations(&theirs, &mine),
            (0..mine.len()).map(Some).collect(),
        ),
    };
    let is_edited = |base_index: usize, mine_index: usize| {
        base.is_none_or(|base| !same_annotation(&base[base_index], &mine[mine_index]))
    };

    let mut handled = vec![false; mine.len()];
    let mut merged = Vec::with_capacity(theirs.len());
    for (theirs, base_index) in theirs.into_iter().zip(&base_of_theirs) {
        let Some(base_index) = *base_index else {
            merged.push(theirs);
            continue;
        };
        // An entry of the base that the user no longer has was deleted by them.
        let Some(mine_index) = mine_of_base[base_index] else {
            continue;
        };
        handled[mine_index] = true;
        if is_edited(base_index, mine_index) {
            merged.push(PdfAnnotation {
                id: theirs.id,
                ..mine[mine_index].clone()
            });
        } else {
            merged.push(theirs);
        }
    }
    // What the other program deleted stays deleted, unless the user has edited it.
    for (base_index, mine_index) in mine_of_base.iter().enumerate() {
        if let Some(mine_index) = *mine_index {
            if !is_edited(base_index, mine_index) {
                handled[mine_index] = true;
            }
        }
    }

    let mut used_ids: HashSet<String> = merged.iter().map(|a| a.id.clone()).collect();
    for (mut added, _) in mine.into_iter().zip(handled).filter(|(_, handled)| !handled) {
        added.id = unused_id(added.id, &mut used_ids);
        merged.push(added);
    }
    merged
}

fn merge_form_fields(
    mine: &[PdfFormFieldInfo],
    base: Option<&[PdfFormFieldInfo]>,
    mut theirs: Vec<PdfFormFieldInfo>,
) -> Vec<PdfFormFieldInfo> {
    for field in mine {
        let is_untouched = base
            .and_then(|base| find_stored_field(base, field))
            .is_some_and(|b| b.value == field.value && b.checked == field.checked);
        if is_untouched {
            continue;
        }
        let target = find_stored_field(&theirs, field).map(|f| f.id.clone());
        if let Some(target) = theirs.iter_mut().find(|f| Some(&f.id) == target.as_ref()) {
            target.value = field.value.clone();
            target.checked = field.checked;
        }
    }
    theirs
}

fn merge_bookmarks(
    mine: Vec<PdfBookmarkItem>,
    base: Option<&[PdfBookmarkItem]>,
    theirs: Vec<PdfBookmarkItem>,
) -> Vec<PdfBookmarkItem> {
    if base == Some(mine.as_slice()) {
        return theirs;
    }
    let mut unmatched = Vec::new();
    collect_bookmarks(&theirs, &mut unmatched);
    let mut stored = Vec::new();
    collect_bookmarks(base.unwrap_or(&[]), &mut stored);
    let mut merged = mine;
    let mut mine_items = Vec::new();
    collect_bookmarks(&merged, &mut mine_items);
    let added: Vec<PdfBookmarkItem> = theirs
        .iter()
        .filter(|item| !mine_items.iter().chain(&stored).any(|other| same_target(item, other)))
        .cloned()
        .collect();

    let mut new_ids = 0;
    take_over_bookmark_ids(&mut merged, &stored, &mut unmatched, &mut new_ids);
    merged.extend(added);
    merged
}

fn same_target(a: &PdfBookmarkItem, b: &PdfBookmarkItem) -> bool {
    a.title == b.title && a.page_index == b.page_index && a.y_pt == b.y_pt
}

fn collect_bookmarks<'a>(items: &'a [PdfBookmarkItem], all: &mut Vec<&'a PdfBookmarkItem>) {
    for item in items {
        all.push(item);
        collect_bookmarks(&item.children, all);
    }
}

/// Ids are positions in the outline, so each **Bookmark** needs the id of the entry it has now.
/// One without an entry gets an id that no entry has.
fn take_over_bookmark_ids(
    items: &mut [PdfBookmarkItem],
    stored: &[&PdfBookmarkItem],
    theirs: &mut Vec<&PdfBookmarkItem>,
    new_ids: &mut usize,
) {
    for item in items {
        let before_edit = stored.iter().find(|s| s.id == item.id).copied();
        let current = theirs
            .iter()
            .position(|t| same_target(t, before_edit.unwrap_or(item)));
        item.id = match current {
            Some(index) => theirs.remove(index).id.clone(),
            None => {
                *new_ids += 1;
                format!("bm-new-{new_ids}")
            }
        };
        take_over_bookmark_ids(&mut item.children, stored, theirs, new_ids);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn block(object_index: usize, text: &str) -> PdfTextBlock {
        PdfTextBlock {
            object_index,
            page_index: 0,
            text: text.to_string(),
            rect: PdfNormalizedRect { left: 0.0, top: 0.0, width: 1.0, height: 1.0 },
            font_name: String::new(),
            font_size_pt: 12.0,
            is_subset_font: false,
            fallback_font: String::new(),
            color: String::new(),
        }
    }

    fn located(original: Option<&str>, blocks: &[PdfTextBlock]) -> Option<usize> {
        let edit = PdfTextEdit {
            page_index: 0,
            object_index: 1,
            text: "New".to_string(),
            original_text: original.map(str::to_string),
        };
        locate_text_edits(&[edit], |_| blocks.to_vec())
            .first()
            .map(|edit| edit.object_index)
    }

    #[test]
    fn a_text_edit_follows_its_text_and_never_lands_on_another() {
        let moved = [block(0, "Inserted"), block(1, "Title"), block(2, "Total")];
        assert_eq!(located(Some("Title"), &moved), Some(1));
        assert_eq!(located(Some("Total"), &moved), Some(2));
        assert_eq!(located(Some("Gone"), &moved), None);
        let repeated = [block(0, "Total"), block(1, "Title"), block(2, "Total")];
        assert_eq!(located(Some("Total"), &repeated), None);
        assert_eq!(located(None, &moved), Some(1));
    }
}
