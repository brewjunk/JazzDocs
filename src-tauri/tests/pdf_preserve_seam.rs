//! What a save of a **PDF Document** keeps. Every test reopens the saved file.

mod common;

use common::pdf_fixtures::{write_test_reviewed_form_pdf, ExpectEmbedded};
use jazzdocs_lib::core::{
    AppCore, EmbedPdfResult, OpenPdfResponse, PdfAnnotation, PdfAnnotationKind, PdfDocumentInfo, PdfFormFieldInfo,
    PdfNormalizedRect, PdfOverlayData, PdfPageSource, PdfPageSpec, PdfTextEdit,
};
use lopdf::{dictionary, Dictionary, Document, Object, ObjectId};
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use tempfile::TempDir;

struct Fixture {
    core: AppCore,
    path: PathBuf,
    _dir: TempDir,
}

impl Fixture {
    fn new() -> Self {
        let dir = TempDir::new().expect("temp dir");
        let path = dir.path().join("form.pdf");
        write_test_reviewed_form_pdf(&path);
        let core = AppCore::new(dir.path().join("data")).expect("init core");
        Self { core, path, _dir: dir }
    }

    fn open(&self) -> PdfDocumentInfo {
        self.open_path(&self.path)
    }

    fn open_path(&self, path: &Path) -> PdfDocumentInfo {
        match self.core.open_pdf_document(path, None).expect("open pdf") {
            OpenPdfResponse::Opened { document } => document,
            other => panic!("expected Opened, got {other:?}"),
        }
    }

    fn embed(&self, doc: &PdfDocumentInfo, data: PdfOverlayData) -> PdfDocumentInfo {
        self.core
            .pdf()
            .embed_pdf_document(&doc.doc_id, data)
            .expect_embedded("embed")
    }
}

/// The state of an opened **PDF Document** that the user has not edited.
fn unedited(doc: &PdfDocumentInfo) -> PdfOverlayData {
    PdfOverlayData {
        bookmarks: doc.bookmarks.clone(),
        annotations: doc.annotations.clone(),
        form_fields: doc.form_fields.clone(),
        ..Default::default()
    }
}

fn field<'a>(doc: &'a PdfDocumentInfo, name: &str) -> &'a PdfFormFieldInfo {
    doc.form_fields
        .iter()
        .find(|f| f.name == name)
        .unwrap_or_else(|| panic!("field {name}"))
}

fn edit_field(data: &mut PdfOverlayData, name: &str, edit: impl FnOnce(&mut PdfFormFieldInfo)) {
    let field = data.form_fields.iter_mut().find(|f| f.name == name);
    edit(field.unwrap_or_else(|| panic!("field {name}")));
}

#[test]
fn opens_annotations_with_their_own_appearance_in_their_own_color() {
    let fx = Fixture::new();
    let doc = fx.open();

    let read: Vec<_> = doc
        .annotations
        .iter()
        .map(|a| (a.kind, a.color.as_str(), a.note.as_str()))
        .collect();
    assert_eq!(
        read,
        [
            (PdfAnnotationKind::Highlight, "#FFE600", "Please check this figure"),
            (PdfAnnotationKind::Note, "#F4D06F", "Fixed in the next draft"),
            (PdfAnnotationKind::Note, "#F4D06F", "Cite the source"),
        ]
    );
}

#[test]
fn saves_grouped_form_fields_to_the_field_that_was_edited() {
    let fx = Fixture::new();
    let doc = fx.open();
    assert_eq!(field(&doc, "applicant.country").value, "United States");
    assert!(!field(&doc, "applicant.consent").checked);

    let mut data = unedited(&doc);
    edit_field(&mut data, "applicant.name", |f| f.value = "Zoë".to_string());
    edit_field(&mut data, "applicant.consent", |f| f.checked = true);
    edit_field(&mut data, "applicant.country", |f| f.value = "Japan".to_string());
    fx.embed(&doc, data);

    let saved = fx.open();
    assert_eq!(field(&saved, "applicant.name").value, "Zoë");
    assert_eq!(field(&saved, "applicant.city").value, "Paris");
    assert!(field(&saved, "applicant.consent").checked);
    assert_eq!(field(&saved, "applicant.country").value, "Japan");
    assert_eq!(field(&saved, "initials").value, "AL");
    assert_eq!(field(&saved, "remarks").value, "None yet");
}

fn original(page_index: usize, rotation_delta: i32) -> PdfPageSpec {
    PdfPageSpec {
        source: PdfPageSource::Original { page_index },
        rotation_delta,
    }
}

/// Moves the edits along with their pages, as the app does when the user organizes pages.
fn with_page_plan(mut data: PdfOverlayData, specs: Vec<PdfPageSpec>) -> PdfOverlayData {
    let new_index = |old: usize| {
        specs.iter().position(
            |s| matches!(s.source, PdfPageSource::Original { page_index } if page_index == old),
        )
    };
    data.annotations.retain_mut(|a| {
        let Some(page) = new_index(a.page_index) else {
            return false;
        };
        a.page_index = page;
        for rect in &mut a.rects {
            for _ in 0..specs[page].rotation_delta / 90 {
                *rect = PdfNormalizedRect {
                    left: 1.0 - rect.top - rect.height,
                    top: rect.left,
                    width: rect.height,
                    height: rect.width,
                };
            }
        }
        true
    });
    data.form_fields.retain_mut(|f| {
        let Some(page) = new_index(f.page_index) else {
            return false;
        };
        f.id = f.id.replacen(&format!("form-p{}-", f.page_index), &format!("form-p{page}-"), 1);
        f.page_index = page;
        true
    });
    for bookmark in &mut data.bookmarks {
        bookmark.page_index = bookmark.page_index.and_then(new_index);
        for child in &mut bookmark.children {
            child.page_index = child.page_index.and_then(new_index);
        }
    }
    data.page_specs = Some(specs);
    data
}

fn load(path: &Path) -> Document {
    Document::load(path).expect("load pdf objects")
}

/// The objects of `before` that are different or gone in `after`. The cross-reference table is
/// left out, because it lists where the objects are and is new in every file.
fn changed_objects(before: &Document, after: &Document) -> BTreeSet<ObjectId> {
    let mut changed = BTreeSet::new();
    for (id, object) in &before.objects {
        let same = match (object, after.objects.get(id)) {
            (Object::Stream(a), Some(Object::Stream(b))) => a.dict == b.dict && a.content == b.content,
            (a, Some(b)) => a == b,
            (_, None) => false,
        };
        if !same && !object.type_name().is_ok_and(|name| name == b"XRef") {
            changed.insert(*id);
        }
    }
    changed
}

/// The object whose text entry `key` is `value`.
fn find_object(doc: &Document, key: &str, value: &str) -> ObjectId {
    doc.objects
        .iter()
        .find(|(_, object)| {
            object
                .as_dict()
                .is_ok_and(|dict| text(dict, key).as_deref() == Some(value))
        })
        .map(|(id, _)| *id)
        .unwrap_or_else(|| panic!("object with {key} = {value}"))
}

fn text(dict: &Dictionary, key: &str) -> Option<String> {
    lopdf::decode_text_string(dict.get(key.as_bytes()).ok()?).ok()
}

fn page_id(doc: &Document, page_index: usize) -> ObjectId {
    doc.page_iter().nth(page_index).expect("page")
}

fn annotation<'a>(data: &'a mut PdfOverlayData, note: &str) -> &'a mut PdfAnnotation {
    data.annotations
        .iter_mut()
        .find(|a| a.note == note)
        .expect("annotation")
}

fn new_note(page_index: usize, note: &str) -> PdfAnnotation {
    PdfAnnotation {
        id: "ann-new".to_string(),
        kind: PdfAnnotationKind::Note,
        page_index,
        rects: vec![PdfNormalizedRect { left: 0.8, top: 0.8, width: 0.04, height: 0.04 }],
        color: "#A8D5BA".to_string(),
        quoted_text: String::new(),
        note: note.to_string(),
        ink_strokes: vec![],
        stroke_width: None,
        opacity: None,
        font_size: None,
        text_rotation: 0,
    }
}

#[test]
fn a_form_stays_fillable_after_rotating_reordering_and_deleting_pages() {
    let fx = Fixture::new();
    let doc = fx.open();
    let plan = vec![original(2, 90), original(0, 0)];
    fx.embed(&doc, with_page_plan(unedited(&doc), plan));

    let organized = fx.open();
    assert_eq!(organized.page_count, 2);
    assert_eq!(organized.pages[0].rotation_degrees, 90);
    let names: Vec<_> = organized.form_fields.iter().map(|f| f.name.as_str()).collect();
    assert_eq!(
        names,
        ["initials", "applicant.name", "applicant.city", "applicant.consent", "applicant.country", "initials"]
    );
    assert_eq!(field(&organized, "applicant.city").value, "Paris");

    let mut data = unedited(&organized);
    edit_field(&mut data, "applicant.city", |f| f.value = "Oslo".to_string());
    edit_field(&mut data, "initials", |f| f.value = "GH".to_string());
    fx.embed(&organized, data);
    let filled = fx.open();
    assert_eq!(field(&filled, "applicant.city").value, "Oslo");
    let initials = filled.form_fields.iter().filter(|f| f.name == "initials");
    assert_eq!(initials.map(|f| f.value.as_str()).collect::<Vec<_>>(), ["GH", "GH"]);
}

#[test]
fn page_operations_keep_the_rest_of_the_document_and_leave_nothing_of_a_deleted_page() {
    let fx = Fixture::new();
    let before = load(&fx.path);
    let doc = fx.open();
    fx.embed(&doc, with_page_plan(unedited(&doc), vec![original(1, 180), original(2, 0)]));

    let after = load(&fx.path);
    let catalog = after.catalog().expect("catalog");
    assert_eq!(text(catalog, "Lang").as_deref(), Some("en-GB"));
    find_object(&after, "Title", "Application form");
    let link = after.objects.values().filter_map(|o| o.as_dict().ok()).find(|d| {
        d.get(b"Subtype").and_then(Object::as_name).is_ok_and(|s| s == b"Link")
    });
    let target = link.expect("link").get(b"Dest").and_then(Object::as_array).expect("dest");
    assert_eq!(target[0].as_reference().expect("page"), page_id(&after, 1));

    for (note, author) in [("Please check this figure", "Grace Reviewer"), ("Fixed in the next draft", "Alan Author")] {
        let id = find_object(&after, "Contents", note);
        assert_eq!(after.objects[&id], before.objects[&id]);
        assert_eq!(text(after.get_dictionary(id).unwrap(), "T").as_deref(), Some(author));
    }

    let bytes = std::fs::read(&fx.path).expect("read saved pdf");
    for gone in ["First page of the form", "(Ada)", "(applicant)"] {
        let found = bytes.windows(gone.len()).any(|w| w == gone.as_bytes());
        assert!(!found, "{gone} is still in the file");
    }
}

#[test]
fn adding_an_annotation_changes_nothing_else() {
    let fx = Fixture::new();
    let before = load(&fx.path);
    let doc = fx.open();
    let mut data = unedited(&doc);
    data.annotations.push(new_note(1, "Mine"));
    fx.embed(&doc, data);

    let after = load(&fx.path);
    assert_eq!(changed_objects(&before, &after), BTreeSet::from([page_id(&before, 1)]));
    let saved = fx.open();
    let notes: Vec<_> = saved.annotations.iter().map(|a| a.note.as_str()).collect();
    assert_eq!(
        notes,
        ["Please check this figure", "Fixed in the next draft", "Cite the source", "Mine"]
    );
}

#[test]
fn editing_an_annotation_keeps_its_author_history_and_replies() {
    let fx = Fixture::new();
    let before = load(&fx.path);
    let highlight = find_object(&before, "NM", "grace-1");
    let doc = fx.open();
    let mut data = unedited(&doc);
    annotation(&mut data, "Please check this figure").note = "Checked".to_string();
    fx.embed(&doc, data);

    let after = load(&fx.path);
    assert_eq!(changed_objects(&before, &after), BTreeSet::from([highlight]));
    let dict = after.get_dictionary(highlight).expect("highlight");
    assert_eq!(text(dict, "Contents").as_deref(), Some("Checked"));
    assert_ne!(text(dict, "M").as_deref(), Some("D:20240203040506Z"));
    let original_dict = before.get_dictionary(highlight).expect("original");
    for key in ["T", "CreationDate", "AP", "Popup", "Subj", "CA", "C", "QuadPoints", "NM"] {
        assert_eq!(dict.get(key.as_bytes()).ok(), original_dict.get(key.as_bytes()).ok(), "{key}");
    }

    let reopened = fx.open();
    let mut data = unedited(&reopened);
    annotation(&mut data, "Checked").color = "#A8D5BA".to_string();
    let saved = fx.embed(&reopened, data);
    assert_eq!(saved.annotations[0].color, "#A8D5BA");
    let recolored = load(&fx.path);
    let dict = recolored.get_dictionary(highlight).expect("highlight");
    assert!(!dict.has(b"AP"), "the old appearance has the old color");
    assert_eq!(text(dict, "T").as_deref(), Some("Grace Reviewer"));
}

#[test]
fn deleting_an_annotation_keeps_the_replies_of_other_people() {
    let fx = Fixture::new();
    let before = load(&fx.path);
    let highlight = find_object(&before, "NM", "grace-1");
    let popup = before.get_dictionary(highlight).unwrap().get(b"Popup").unwrap().as_reference().unwrap();
    let doc = fx.open();
    let mut data = unedited(&doc);
    data.annotations.retain(|a| a.note != "Please check this figure");
    let saved = fx.embed(&doc, data);
    assert_eq!(saved.annotations.len(), 2);

    let after = load(&fx.path);
    assert!(!after.objects.contains_key(&highlight));
    assert!(!after.objects.contains_key(&popup));
    let reply = after.get_dictionary(find_object(&after, "NM", "alan-1")).expect("reply");
    assert_eq!(text(reply, "T").as_deref(), Some("Alan Author"));
    assert!(!reply.has(b"IRT"), "the reply must not point at a deleted Annotation");
}

#[test]
fn editing_page_text_keeps_annotations_and_the_form() {
    let fx = Fixture::new();
    let before = load(&fx.path);
    let doc = fx.open();
    let mut data = unedited(&doc);
    data.text_edits = vec![PdfTextEdit { page_index: 1, object_index: 0, text: "Rewritten".to_string(), original_text: None }];
    fx.embed(&doc, data);

    let after = load(&fx.path);
    let listed = |doc: &Document| {
        let page = doc.get_dictionary(page_id(doc, 1)).expect("page");
        let annots = page.get(b"Annots").and_then(Object::as_array).expect("annotations");
        annots.iter().map(|a| a.as_reference().expect("reference")).collect::<Vec<_>>()
    };
    assert_eq!(listed(&after), listed(&before));
    for id in listed(&before) {
        let after = after.get_dictionary(id).expect("annotation");
        for (key, value) in before.get_dictionary(id).expect("annotation") {
            // PDFium rounds decimal numbers when it writes them.
            if !matches!(key.as_slice(), b"C" | b"CA") {
                assert_eq!(after.get(key).ok(), Some(value), "{}", String::from_utf8_lossy(key));
            }
        }
    }
    let saved = fx.open();
    assert_eq!(field(&saved, "applicant.city").value, "Paris");
    assert_eq!(saved.bookmarks, doc.bookmarks);
}

#[test]
fn renaming_a_bookmark_keeps_links_styles_and_closed_chapters() {
    let fx = Fixture::new();
    let before = load(&fx.path);
    let chapter = find_object(&before, "Title", "Chapter");
    let doc = fx.open();
    let mut data = unedited(&doc);
    data.bookmarks[1].title = "Part One".to_string();
    fx.embed(&doc, data);

    let after = load(&fx.path);
    assert_eq!(changed_objects(&before, &after), BTreeSet::from([chapter]));
    let dict = after.get_dictionary(chapter).expect("chapter");
    assert_eq!(text(dict, "Title").as_deref(), Some("Part One"));
    assert_eq!(dict.get(b"Count").and_then(Object::as_i64).ok(), Some(-1));
    let target = dict.get(b"Dest").and_then(Object::as_array).expect("dest");
    assert_eq!(target[4].as_i64().expect("zoom"), 2);

    let reopened = fx.open();
    let mut data = unedited(&reopened);
    data.bookmarks.swap(0, 1);
    let saved = fx.embed(&reopened, data);
    let titles: Vec<_> = saved.bookmarks.iter().map(|b| b.title.as_str()).collect();
    assert_eq!(titles, ["Part One", "Publisher"]);
    assert_eq!(saved.bookmarks[0].children[0].title, "Section");
    let swapped = load(&fx.path);
    let web = swapped.get_dictionary(find_object(&swapped, "Title", "Publisher")).expect("web link");
    assert!(web.has(b"A") && web.has(b"C"));
}

/// Another person's program edits the **PDF Document** on disk: it adds a note in front of the
/// others on page 2, rewrites the reply, and fills in the city.
fn change_externally(path: &Path) {
    let mut doc = load(path);
    let page = page_id(&doc, 1);
    let note = doc.add_object(dictionary! {
        "Type" => "Annot",
        "Subtype" => "Text",
        "Rect" => vec![40.into(), 40.into(), 60.into(), 60.into()],
        "Contents" => Object::string_literal("Added elsewhere"),
        "T" => Object::string_literal("Mary"),
    });
    let annots = doc.get_dictionary_mut(page).unwrap().get_mut(b"Annots").unwrap();
    annots.as_array_mut().unwrap().insert(0, note.into());
    let reply = find_object(&doc, "NM", "alan-1");
    doc.get_dictionary_mut(reply)
        .unwrap()
        .set("Contents", Object::string_literal("Rewritten elsewhere"));
    let city = find_object(&doc, "T", "city");
    doc.get_dictionary_mut(city).unwrap().set("V", Object::string_literal("Rome"));
    doc.save(path).expect("save external change");
}

fn notes(doc: &PdfDocumentInfo) -> Vec<&str> {
    doc.annotations.iter().map(|a| a.note.as_str()).collect()
}

#[test]
fn embedding_is_refused_when_the_document_changed_on_disk_without_an_overlay() {
    let fx = Fixture::new();
    let doc = fx.open();
    assert!(fx.core.pdf().poll_external_pdf_changes().is_empty());
    change_externally(&fx.path);
    let external = std::fs::read(&fx.path).expect("read");

    let mut data = unedited(&doc);
    data.annotations.push(new_note(1, "Mine"));
    let refused = || {
        fx.core.pdf().embed_pdf_document(&doc.doc_id, data.clone()).expect("embed")
    };
    assert_eq!(refused(), EmbedPdfResult::Conflict);
    assert_eq!(refused(), EmbedPdfResult::Conflict, "asking twice is not a choice");
    assert_eq!(std::fs::read(&fx.path).expect("read"), external);

    // The user chooses to load the version on disk.
    let reloaded = fx.core.pdf().clear_pdf_overlay(&doc.doc_id).expect("reload");
    assert_eq!(field(&reloaded, "applicant.city").value, "Rome");
    let mut data = unedited(&reloaded);
    data.annotations.push(new_note(1, "Mine"));
    let saved = fx.embed(&reloaded, data);
    assert_eq!(
        notes(&saved),
        ["Added elsewhere", "Please check this figure", "Rewritten elsewhere", "Cite the source", "Mine"]
    );
}

#[test]
fn an_external_change_is_reported_once_for_each_open_document_but_not_for_own_saves() {
    let fx = Fixture::new();
    let doc = fx.open();
    let saved = fx.embed(&doc, {
        let mut data = unedited(&doc);
        data.annotations.push(new_note(1, "Mine"));
        data
    });
    assert!(fx.core.pdf().poll_external_pdf_changes().is_empty());
    fx.embed(&doc, unedited(&saved));
    assert!(fx.core.pdf().poll_external_pdf_changes().is_empty());

    change_externally(&fx.path);
    let changes = fx.core.pdf().poll_external_pdf_changes();
    let ids: Vec<_> = changes.iter().map(|c| c.doc_id.as_str()).collect();
    assert_eq!(ids, [doc.doc_id.as_str()]);
    assert!(fx.core.pdf().poll_external_pdf_changes().is_empty());
}

#[test]
fn a_failed_reload_keeps_the_document_and_its_overlay_until_it_works() {
    let fx = Fixture::new();
    let doc = fx.open();
    let mut data = unedited(&doc);
    data.annotations.push(new_note(1, "Mine"));
    fx.core.pdf().save_pdf_overlay(&doc.doc_id, data.clone()).expect("save overlay");

    let good = std::fs::read(&fx.path).expect("read");
    std::fs::write(&fx.path, b"%PDF-1.7 half written").expect("damage");
    fx.core.pdf().clear_pdf_overlay(&doc.doc_id).expect_err("cannot reload");
    fx.core.pdf().keep_pdf_overlay(&doc.doc_id, data.clone()).expect_err("cannot reload");
    assert!(fx.core.pdf().has_overlay(&fx.path).expect("overlay"));
    let shown = fx.core.pdf().search_pdf_document(&doc.doc_id, "Second", false);
    shown.expect("the open document still works");

    std::fs::write(&fx.path, good).expect("repair");
    let kept = fx.core.pdf().keep_pdf_overlay(&doc.doc_id, data).expect("retry");
    assert_eq!(notes(&kept).last(), Some(&"Mine"));
    fx.core.pdf().clear_pdf_overlay(&doc.doc_id).expect("clear");
    assert!(!fx.core.pdf().has_overlay(&fx.path).expect("overlay"));
}

fn file_names(dir: &Path) -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(dir)
        .expect("read dir")
        .map(|entry| entry.expect("entry").file_name().to_string_lossy().to_string())
        .collect();
    names.sort();
    names
}

#[test]
fn a_damaged_overlay_is_reported_once_and_kept_while_the_document_still_opens() {
    let fx = Fixture::new();
    let overlays = fx.path.with_file_name("data").join("overlays");
    let doc = fx.open();
    let mut data = unedited(&doc);
    data.annotations.push(new_note(1, "Mine"));
    fx.core.pdf().save_pdf_overlay(&doc.doc_id, data.clone()).expect("save overlay");
    let overlay_path = overlays.join(&file_names(&overlays)[0]);
    let good = std::fs::read(&overlay_path).expect("read overlay");

    for damaged in [&good[..good.len() / 2], b"", b"\0\0\0\0"] {
        std::fs::write(&overlay_path, damaged).expect("damage overlay");
        // Whatever was in there has not been embedded, so Share stays blocked until then.
        assert!(fx.core.pdf().has_overlay(&fx.path).expect("overlay"));

        let opened = fx.open();
        assert!(opened.overlay_damaged);
        assert_eq!(opened.overlay, None);
        assert_eq!(notes(&opened), notes(&doc));
        let kept = overlay_path.with_extension("damaged.json");
        assert_eq!(std::fs::read(kept).expect("read kept overlay"), damaged);

        assert!(!fx.core.pdf().has_overlay(&fx.path).expect("overlay"));
        assert!(!fx.open().overlay_damaged);
    }

    let doc = fx.open();
    fx.core.pdf().save_pdf_overlay(&doc.doc_id, data).expect("save a new overlay");
    let reopened = fx.open();
    assert!(!reopened.overlay_damaged);
    assert_eq!(notes(&reopened).last(), Some(&"Mine"));
}

#[test]
fn embedding_and_saving_a_copy_leave_no_other_files_behind() {
    let fx = Fixture::new();
    let folder = fx.path.parent().expect("folder");
    let doc = fx.open();
    let mut data = unedited(&doc);
    let unchanged_copy = folder.join("unchanged.pdf");
    fx.core.pdf().save_pdf_copy(&doc.doc_id, &unchanged_copy, data.clone()).expect("copy");
    assert_eq!(
        std::fs::read(&unchanged_copy).expect("read copy"),
        std::fs::read(&fx.path).expect("read original")
    );

    data.annotations.push(new_note(1, "Mine"));
    let copy = folder.join("copy.pdf");
    fx.core.pdf().save_pdf_copy(&doc.doc_id, &copy, data.clone()).expect("copy");
    let embedded = fx.embed(&doc, data);
    assert_eq!(notes(&embedded).last(), Some(&"Mine"));
    assert_eq!(notes(&fx.open_path(&copy)).last(), Some(&"Mine"));
    assert_eq!(file_names(folder), ["copy.pdf", "data", "form.pdf", "unchanged.pdf"]);
}

/// The user renames a field value, answers a note, deletes another and turns the first page.
fn my_edits(doc: &PdfDocumentInfo) -> PdfOverlayData {
    let mut data = unedited(doc);
    edit_field(&mut data, "applicant.name", |f| f.value = "Zoe".to_string());
    annotation(&mut data, "Please check this figure").note = "Checked".to_string();
    data.annotations.retain(|a| a.note != "Cite the source");
    data.annotations.push(new_note(1, "Mine"));
    data.bookmarks[1].title = "Part One".to_string();
    with_page_plan(data, vec![original(1, 0), original(0, 90), original(2, 0)])
}

fn assert_has_both_edits(doc: &PdfDocumentInfo) {
    assert_eq!(notes(doc), ["Added elsewhere", "Checked", "Rewritten elsewhere", "Mine"]);
    assert_eq!(field(doc, "applicant.name").value, "Zoe");
    assert_eq!(field(doc, "applicant.city").value, "Rome");
    assert_eq!(doc.bookmarks[1].title, "Part One");
    assert_eq!(doc.pages[1].rotation_degrees, 90);
}

#[test]
fn keeping_edits_on_a_changed_document_keeps_the_other_changes_too() {
    let fx = Fixture::new();
    let doc = fx.open();
    change_externally(&fx.path);

    let copy = fx.path.with_file_name("copy.pdf");
    fx.core.pdf().save_pdf_copy(&doc.doc_id, &copy, my_edits(&doc)).expect("copy");
    assert_has_both_edits(&fx.open_path(&copy));

    let kept = fx.core.pdf().keep_pdf_overlay(&doc.doc_id, my_edits(&doc)).expect("keep");
    assert_has_both_edits(&kept);
    let overlay = kept.overlay.clone().expect("overlay");
    assert!(!overlay.hash_mismatch);
    assert_has_both_edits(&fx.embed(&kept, overlay.data));
    let saved = load(&fx.path);
    let highlight = saved.get_dictionary(find_object(&saved, "NM", "grace-1")).unwrap();
    assert_eq!(text(highlight, "T").as_deref(), Some("Grace Reviewer"));
}

#[test]
fn an_overlay_from_before_the_change_is_merged_after_a_restart() {
    let fx = Fixture::new();
    let doc = fx.open();
    fx.core.pdf().save_pdf_overlay(&doc.doc_id, my_edits(&doc)).expect("save overlay");
    fx.core.pdf().close_pdf_document(&doc.doc_id);
    change_externally(&fx.path);

    let reopened = fx.open();
    let overlay = reopened.overlay.clone().expect("overlay");
    assert!(overlay.hash_mismatch);
    assert_eq!(
        fx.core.pdf().embed_pdf_document(&reopened.doc_id, overlay.data.clone()).expect("embed"),
        EmbedPdfResult::Conflict
    );
    let kept = fx.core.pdf().keep_pdf_overlay(&reopened.doc_id, overlay.data).expect("keep");
    assert_has_both_edits(&kept);
}

#[test]
fn saving_an_overlay_for_a_document_that_just_changed_reports_the_mismatch() {
    let fx = Fixture::new();
    let doc = fx.open();
    change_externally(&fx.path);
    let saved = fx.core.pdf().save_pdf_overlay(&doc.doc_id, my_edits(&doc)).expect("save overlay");
    assert!(saved.hash_mismatch);
}

/// Another program puts a cover page in front.
fn insert_cover_page(path: &Path) {
    let mut doc = load(path);
    let first = doc.get_dictionary(page_id(&doc, 0)).unwrap().clone();
    let root = first.get(b"Parent").unwrap().as_reference().unwrap();
    let cover = doc.add_object(dictionary! { "Type" => "Page", "Parent" => root });
    let pages = doc.get_dictionary_mut(root).unwrap();
    pages.get_mut(b"Kids").unwrap().as_array_mut().unwrap().insert(0, cover.into());
    pages.set("Count", 4);
    doc.save(path).expect("save external change");
}

#[test]
fn page_operations_are_not_carried_over_to_other_pages() {
    let fx = Fixture::new();
    let doc = fx.open();
    insert_cover_page(&fx.path);
    let plan = vec![original(2, 0), original(1, 0)];
    let mut data = with_page_plan(unedited(&doc), plan);
    data.annotations.push(new_note(1, "Mine"));

    let copy = fx.path.with_file_name("copy.pdf");
    fx.core.pdf().save_pdf_copy(&doc.doc_id, &copy, data.clone()).expect_err("cannot fit");
    assert!(!copy.exists());

    let kept = fx.core.pdf().keep_pdf_overlay(&doc.doc_id, data).expect("keep");
    assert_eq!(kept.page_count, 4);
    let overlay = kept.overlay.clone().expect("overlay");
    assert_eq!(overlay.data.page_specs, None);
    let before = load(&fx.path);
    fx.embed(&kept, overlay.data);
    let after = load(&fx.path);
    for name in ["grace-1", "alan-1"] {
        let id = find_object(&before, "NM", name);
        assert_eq!(after.objects.get(&id), before.objects.get(&id), "{name}");
    }
    let saved = fx.open();
    assert_eq!(saved.page_count, 4);
    assert!(notes(&saved).contains(&"Mine"));
    assert_eq!(field(&saved, "applicant.city").value, "Paris");
}

#[test]
fn an_overlay_whose_merged_document_has_moved_keeps_the_other_annotations() {
    let fx = Fixture::new();
    let other = fx.path.with_file_name("other.pdf");
    std::fs::copy(&fx.path, &other).expect("copy");
    let doc = fx.open();
    let mut plan: Vec<_> = (0..3).map(|page| original(page, 0)).collect();
    plan.insert(0, PdfPageSpec {
        source: PdfPageSource::External { path: other.to_string_lossy().to_string(), page_index: 0 },
        rotation_delta: 0,
    });
    fx.core.pdf().save_pdf_overlay(&doc.doc_id, with_page_plan(unedited(&doc), plan)).expect("save");
    fx.core.pdf().close_pdf_document(&doc.doc_id);
    std::fs::remove_file(&other).expect("move away");

    let before = load(&fx.path);
    let reopened = fx.open();
    let overlay = reopened.overlay.clone().expect("overlay");
    fx.embed(&reopened, overlay.data);
    assert!(changed_objects(&before, &load(&fx.path)).is_empty());
}

#[test]
fn edits_recovered_after_a_crash_are_not_put_on_a_newer_document_unasked() {
    let fx = Fixture::new();
    let doc = fx.open();
    fx.core.pdf().poll_external_pdf_changes();
    let version = fx.core.pdf().edited_version(&doc.doc_id).expect("version");
    fx.core.pdf().close_pdf_document(&doc.doc_id);

    let unchanged = fx.open();
    assert!(!fx.core.pdf().resume_pdf_edits(&unchanged.doc_id, version.clone()).expect("resume"));
    fx.core.pdf().close_pdf_document(&unchanged.doc_id);

    change_externally(&fx.path);
    let reopened = fx.open();
    assert!(fx.core.pdf().resume_pdf_edits(&reopened.doc_id, version).expect("resume"));
    let refused = fx.core.pdf().embed_pdf_document(&reopened.doc_id, my_edits(&doc)).expect("embed");
    assert_eq!(refused, EmbedPdfResult::Conflict);
    let kept = fx.core.pdf().keep_pdf_overlay(&reopened.doc_id, my_edits(&doc)).expect("keep");
    assert_has_both_edits(&kept);
}

#[test]
fn a_change_that_saving_a_copy_finds_first_is_still_reported() {
    let fx = Fixture::new();
    let doc = fx.open();
    change_externally(&fx.path);
    let copy = fx.path.with_file_name("copy.pdf");
    fx.core.pdf().save_pdf_copy(&doc.doc_id, &copy, unedited(&doc)).expect("copy");
    assert_eq!(fx.core.pdf().poll_external_pdf_changes().len(), 1);
    assert!(fx.core.pdf().poll_external_pdf_changes().is_empty());
}
