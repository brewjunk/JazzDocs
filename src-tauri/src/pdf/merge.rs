//! Brings the user's edits together with a **PDF Document** that is not as it was when they were
//! made: its pages have moved, or another program has changed it.

use super::annotations::same_annotation;
use super::form_fields::{find_stored_field, form_field_id, parse_form_field_id};
use super::types::*;
use crate::overlay::{PdfOverlayData, PdfSourceContent};
use std::collections::{HashMap, HashSet};

/// Where the pages on disk are after the user's page operations.
pub(super) struct PlannedPages(HashMap<usize, usize>);

impl PlannedPages {
    pub(super) fn new(specs: &[PdfPageSpec]) -> Self {
        let mut pages = HashMap::new();
        for (planned, spec) in specs.iter().enumerate() {
            if let PdfPageSource::Original { page_index } = spec.source {
                pages.entry(page_index).or_insert(planned);
            }
        }
        Self(pages)
    }

    /// Returns whether the page still exists.
    pub(super) fn move_annotation(&self, annotation: &mut PdfAnnotation) -> bool {
        let planned = self.0.get(&annotation.page_index);
        annotation.page_index = planned.copied().unwrap_or(annotation.page_index);
        planned.is_some()
    }

    pub(super) fn move_form_fields(&self, fields: &mut Vec<PdfFormFieldInfo>) {
        fields.retain_mut(|field| {
            let Some(planned) = self.0.get(&field.page_index) else {
                return false;
            };
            if let Some((_, annot_index)) = parse_form_field_id(&field.id) {
                field.id = form_field_id(*planned, annot_index);
            }
            field.page_index = *planned;
            true
        });
    }

    pub(super) fn move_bookmarks(&self, bookmarks: &mut [PdfBookmarkItem]) {
        for bookmark in bookmarks {
            bookmark.page_index = bookmark
                .page_index
                .and_then(|page_index| self.0.get(&page_index).copied());
            self.move_bookmarks(&mut bookmark.children);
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
    if let Some(specs) = &mut mine.page_specs {
        let known_pages = base.as_ref().map_or(theirs.page_count, |b| b.page_count);
        specs.extend((known_pages..theirs.page_count).map(|page_index| PdfPageSpec {
            source: PdfPageSource::Original { page_index },
            rotation_delta: 0,
        }));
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

/// Finds for each of `items` its counterpart in `candidates`. Content is compared first, because
/// ids made from a position change when an **Annotation** is added or deleted before it.
fn pair_annotations(items: &[PdfAnnotation], candidates: &[PdfAnnotation]) -> Vec<Option<usize>> {
    let mut pairs = vec![None; items.len()];
    let mut taken = vec![false; candidates.len()];
    let same_entry = |a: &PdfAnnotation, b: &PdfAnnotation| {
        a.id == b.id && a.kind == b.kind && a.page_index == b.page_index
    };
    let passes: [&dyn Fn(&PdfAnnotation, &PdfAnnotation) -> bool; 3] = [
        &|a, b| same_entry(a, b) && same_annotation(a, b),
        &|a, b| same_annotation(a, b),
        &|a, b| same_entry(a, b),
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
    let find_mine = |stored: &PdfAnnotation| {
        mine.iter().position(|m| {
            m.id == stored.id && m.kind == stored.kind && m.page_index == stored.page_index
        })
    };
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
        let id = added.id.clone();
        let mut copy = 2;
        while !used_ids.insert(added.id.clone()) {
            added.id = format!("{id}-{copy}");
            copy += 1;
        }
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
