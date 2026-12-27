//! What reaches the printer, compared with what the user sees.

mod common;
#[path = "common/printing.rs"]
mod printing;

use common::pdf_fixtures::{write_test_pdf, write_test_pdf_with_acroform, PageSpec};
use image::RgbaImage;
use jazzdocs_lib::core::{
    AppCore, EmbedPdfResult, OpenPdfResponse, PdfAnnotation, PdfAnnotationKind, PdfDocumentInfo, PdfImagePlacement,
    PdfNormalizedPoint, PdfNormalizedRect, PdfOverlayData, PdfPageSource, PdfPageSpec, PdfTextEdit, PrintPdfResult,
};
use printing::{Printout, RecordingPrinter};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tempfile::TempDir;

const PASSWORD: &str = "blue-note-42";
const RED_PIXEL: &str = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==";

struct Fixture {
    dir: TempDir,
    printer: Arc<RecordingPrinter>,
    core: Arc<AppCore>,
}

impl Fixture {
    fn new() -> Self {
        let dir = TempDir::new().expect("temp dir");
        let printer = Arc::new(RecordingPrinter::default());
        let core = AppCore::with_desktop_adapter(dir.path().join("data"), printer.clone())
            .expect("init core");
        Self { dir, printer, core: Arc::new(core) }
    }

    fn write(&self, page_lines: &[&str], password: Option<&str>) -> PathBuf {
        let path = self.dir.path().join("report.pdf");
        let pages: Vec<_> =
            page_lines.iter().map(|line| PageSpec::letter(vec![line.to_string()])).collect();
        write_test_pdf(&path, &pages, password);
        path
    }

    fn open(&self, path: &Path, password: Option<&str>) -> PdfDocumentInfo {
        match self.core.open_pdf_document(path, password).expect("open pdf") {
            OpenPdfResponse::Opened { document } => document,
            other => panic!("expected Opened, got {other:?}"),
        }
    }

    fn print(&self, doc: &PdfDocumentInfo, data: PdfOverlayData) -> Printout {
        self.print_result(doc, data);
        let mut printouts = self.printer.take();
        assert_eq!(printouts.len(), 1);
        printouts.remove(0)
    }

    fn print_result(&self, doc: &PdfDocumentInfo, data: PdfOverlayData) -> PrintPdfResult {
        self.core.print_pdf_document(&doc.doc_id, data).expect("print")
    }

    /// Everything below the fixture's folder, to notice copies that printing leaves behind.
    fn files(&self) -> Vec<PathBuf> {
        fn collect(dir: &Path, files: &mut Vec<PathBuf>) {
            for entry in fs::read_dir(dir).expect("read dir") {
                let path = entry.expect("entry").path();
                if path.is_dir() { collect(&path, files) } else { files.push(path) }
            }
        }
        let mut files = Vec::new();
        collect(self.dir.path(), &mut files);
        files.sort();
        files
    }
}

fn unedited(doc: &PdfDocumentInfo) -> PdfOverlayData {
    PdfOverlayData {
        bookmarks: doc.bookmarks.clone(),
        annotations: doc.annotations.clone(),
        form_fields: doc.form_fields.clone(),
        ..Default::default()
    }
}

fn area(left: f32, top: f32, width: f32, height: f32) -> PdfNormalizedRect {
    PdfNormalizedRect { left, top, width, height }
}

fn highlight(page_index: usize, rect: PdfNormalizedRect) -> PdfAnnotation {
    PdfAnnotation {
        id: "new-highlight".to_string(),
        kind: PdfAnnotationKind::Highlight,
        page_index,
        rects: vec![rect],
        color: "#00FF00".to_string(),
        quoted_text: String::new(),
        note: String::new(),
        ink_strokes: Vec::new(),
        stroke_width: None,
        opacity: None,
        font_size: None,
        text_rotation: 0,
    }
}

fn count(page: &RgbaImage, rect: &PdfNormalizedRect, matches: fn([u8; 4]) -> bool) -> usize {
    let (width, height) = (page.width() as f32, page.height() as f32);
    page.enumerate_pixels()
        .filter(|(x, y, pixel)| {
            let (x, y) = (*x as f32 / width, *y as f32 / height);
            x >= rect.left
                && x < rect.left + rect.width
                && y >= rect.top
                && y < rect.top + rect.height
                && matches(pixel.0)
        })
        .count()
}

fn is_dark([r, g, b, _]: [u8; 4]) -> bool {
    r < 110 && g < 110 && b < 110
}

fn is_green([r, g, b, _]: [u8; 4]) -> bool {
    g > 200 && r < 200 && b < 200
}

fn is_red([r, g, b, _]: [u8; 4]) -> bool {
    r > 200 && g < 60 && b < 60
}

const WHOLE_PAGE: PdfNormalizedRect =
    PdfNormalizedRect { left: 0.0, top: 0.0, width: 1.0, height: 1.0 };

/// Every kind of edit that shows on a page: rotated and deleted pages, new text, an image and a
/// highlight.
fn edits(core: &AppCore, doc: &PdfDocumentInfo) -> PdfOverlayData {
    let block = core.pdf().get_pdf_page_text_blocks(&doc.doc_id, 1).expect("blocks").remove(0);
    PdfOverlayData {
        page_specs: Some(vec![PdfPageSpec {
            source: PdfPageSource::Original { page_index: 1 },
            rotation_delta: 90,
        }]),
        text_edits: vec![PdfTextEdit {
            page_index: 0,
            object_index: block.object_index,
            text: String::new(),
            original_text: Some(block.text),
        }],
        images: vec![PdfImagePlacement {
            id: "image".to_string(),
            page_index: 0,
            rect: area(0.1, 0.7, 0.2, 0.2),
            rotation: 0,
            image_data_url: RED_PIXEL.to_string(),
        }],
        annotations: vec![highlight(0, area(0.6, 0.6, 0.2, 0.2))],
        ..Default::default()
    }
}

fn assert_shows_edits(printout: &Printout) {
    assert_eq!(printout.pages.len(), 1, "the deleted page must not be printed");
    let page = &printout.pages[0];
    assert!(page.width() > page.height(), "the page must be printed rotated");
    assert_eq!(count(page, &WHOLE_PAGE, is_dark), 0, "the removed text must not be printed");
    assert!(count(page, &area(0.1, 0.7, 0.2, 0.2), is_red) > 1000, "the image is missing");
    assert!(count(page, &area(0.6, 0.6, 0.2, 0.2), is_green) > 1000, "the highlight is missing");
}

#[test]
fn prints_unsaved_edits_and_leaves_the_pdf_document_unchanged() {
    let fx = Fixture::new();
    let path = fx.write(&["First page", "Second page"], None);
    let doc = fx.open(&path, None);
    let before = (fs::read(&path).unwrap(), fx.files());

    let printout = fx.print(&doc, edits(&fx.core, &doc));

    assert_eq!(printout.title, "report.pdf");
    assert_shows_edits(&printout);
    assert_eq!((fs::read(&path).unwrap(), fx.files()), before);
}

#[test]
fn prints_filled_form_fields() {
    let fx = Fixture::new();
    let path = fx.dir.path().join("form.pdf");
    write_test_pdf_with_acroform(&path);
    let doc = fx.open(&path, None);
    let mut data = unedited(&doc);
    let field = data.form_fields.iter_mut().find(|f| f.name == "full_name").unwrap();
    let rect = field.rect.clone();

    field.value = String::new();
    let empty = fx.print(&doc, data.clone());
    data.form_fields.iter_mut().find(|f| f.name == "full_name").unwrap().value =
        "Miles Davis".to_string();
    let filled = fx.print(&doc, data);

    let ink = |printout: &Printout| count(&printout.pages[0], &rect, is_dark);
    assert!(ink(&filled) > ink(&empty) + 50, "{} vs {}", ink(&filled), ink(&empty));
}

#[test]
fn prints_an_unlocked_password_protected_pdf_document_with_and_without_edits() {
    let fx = Fixture::new();
    let path = fx.write(&["First secret", "Second secret"], Some(PASSWORD));
    let doc = fx.open(&path, Some(PASSWORD));
    let before = (fs::read(&path).unwrap(), fx.files());

    let printout = fx.print(&doc, unedited(&doc));
    assert_eq!(printout.pages.len(), 2);
    assert!(printout.pages.iter().all(|page| count(page, &WHOLE_PAGE, is_dark) > 50));

    assert_shows_edits(&fx.print(&doc, edits(&fx.core, &doc)));
    assert_eq!((fs::read(&path).unwrap(), fx.files()), before);
}

#[test]
fn writes_no_copy_even_while_printing_and_does_not_lock_the_pdf_document() {
    let fx = Fixture::new();
    let path = fx.write(&["Page"], None);
    let doc = fx.open(&path, None);
    let data = PdfOverlayData {
        annotations: vec![highlight(0, area(0.2, 0.2, 0.2, 0.2))],
        ..Default::default()
    };
    let before = fs::read_dir(fx.dir.path().join("data")).unwrap().count();
    let (core, dir) = (fx.core.clone(), fx.dir.path().to_path_buf());
    let (doc_id, embedded) = (doc.doc_id.clone(), data.clone());
    *fx.printer.while_printing.lock().unwrap() = Some(Box::new(move || {
        assert_eq!(fs::read_dir(dir.join("data")).unwrap().count(), before);
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 2, "only the Document and the app data");
        core.pdf().embed_pdf_document(&doc_id, embedded).expect("save while printing");
        core.pdf().close_pdf_document(&doc_id);
    }));

    let printout = fx.print(&doc, data);
    assert!(count(&printout.pages[0], &area(0.2, 0.2, 0.2, 0.2), is_green) > 1000);
}

#[test]
fn removes_the_copies_that_earlier_versions_left_behind() {
    let dir = TempDir::new().expect("temp dir");
    let left_behind = dir.path().join("print").join("notes-1.pdf");
    fs::create_dir_all(left_behind.parent().unwrap()).unwrap();
    fs::write(&left_behind, "%PDF").unwrap();

    AppCore::new(dir.path().to_path_buf()).expect("init core");
    assert!(!left_behind.exists());
}

#[test]
fn prints_a_markdown_document_without_leaving_a_copy() {
    let fx = Fixture::new();
    let before = fx.files();
    fx.core.print_markdown_document("# Print me\n\nSome text", None, "notes.md").expect("print");

    let printouts = fx.printer.take();
    assert_eq!(printouts.len(), 1);
    assert_eq!(printouts[0].title, "notes.md");
    let page = &printouts[0].pages[0];
    assert_eq!(page.get_pixel(4, 4).0, [255, 255, 255, 255]);
    assert!(count(page, &WHOLE_PAGE, is_dark) > 100);
    assert_eq!(fx.files(), before);
}

#[test]
fn a_closed_pdf_document_cannot_be_printed() {
    let fx = Fixture::new();
    let path = fx.write(&["Page"], None);
    let doc = fx.open(&path, None);
    fx.core.pdf().close_pdf_document(&doc.doc_id);
    assert!(fx.core.print_pdf_document(&doc.doc_id, unedited(&doc)).is_err());
    assert!(fx.printer.take().is_empty());
}

fn text_box(note: &str, rect: PdfNormalizedRect) -> PdfAnnotation {
    PdfAnnotation {
        id: "text-box".to_string(),
        kind: PdfAnnotationKind::TextBox,
        color: "#000000".to_string(),
        note: note.to_string(),
        font_size: Some(14.0),
        ..highlight(0, rect)
    }
}

fn with_annotations(annotations: Vec<PdfAnnotation>) -> PdfOverlayData {
    PdfOverlayData { annotations, ..Default::default() }
}

/// The dark pixels of the text in a text box, without its frame.
fn text_ink(page: &RgbaImage, rect: &PdfNormalizedRect) -> usize {
    let inner = area(rect.left + 0.01, rect.top + 0.01, rect.width - 0.02, rect.height - 0.02);
    count(page, &inner, is_dark)
}

#[test]
fn prints_text_boxes_in_every_supported_script() {
    let fx = Fixture::new();
    let doc = fx.open(&fx.write(&[""], None), None);
    let rect = area(0.2, 0.2, 0.4, 0.1);
    for note in ["Miles Davis", "Caf\u{e9}", "Привет мир", "Łódź jaźń", "Καλημέρα", "你好世界"] {
        let printout = fx.print(&doc, with_annotations(vec![text_box(note, rect.clone())]));
        let ink = text_ink(&printout.pages[0], &rect);
        assert!(ink > 60, "{note}: {ink}");
    }
}

#[test]
fn prints_text_boxes_with_their_line_breaks_and_wrapped_long_text() {
    let fx = Fixture::new();
    let doc = fx.open(&fx.write(&[""], None), None);
    let rect = area(0.2, 0.2, 0.3, 0.2);
    let long = "A long remark that has to continue on the next line of the text box";
    for note in ["First line\nSecond line", long] {
        let printout = fx.print(&doc, with_annotations(vec![text_box(note, rect.clone())]));
        let page = &printout.pages[0];
        let rows: Vec<bool> = (0..page.height())
            .map(|y| {
                let y = y as f32 / page.height() as f32;
                y > 0.21
                    && y < 0.39
                    && count(page, &area(0.22, y, 0.26, 1.0 / page.height() as f32), is_dark) > 0
            })
            .collect();
        let lines = rows.windows(2).filter(|pair| !pair[0] && pair[1]).count();
        assert!(lines >= 2, "{note}: {lines} lines");
    }
}

#[test]
fn prints_text_boxes_upright_on_a_rotated_page() {
    let fx = Fixture::new();
    let doc = fx.open(&fx.write(&[""], None), None);
    for rotation_delta in [90, 180, 270] {
        let rect = area(0.2, 0.2, 0.5, 0.2);
        let data = PdfOverlayData {
            page_specs: Some(vec![PdfPageSpec {
                source: PdfPageSource::Original { page_index: 0 },
                rotation_delta,
            }]),
            ..with_annotations(vec![text_box("lllllllllllllllll", rect.clone())])
        };
        let printout = fx.print(&doc, data);
        let page = &printout.pages[0];
        // One line of upright text fills the top of the box and leaves the bottom empty.
        assert!(text_ink(page, &area(0.2, 0.2, 0.5, 0.06)) > 60, "{rotation_delta}");
        assert_eq!(text_ink(page, &area(0.2, 0.3, 0.5, 0.1)), 0, "{rotation_delta}");
    }
}

/// A protected document whose key length differs from what the standard names for its version.
/// PDFium opens it, and stricter programs do not.
fn write_unusually_protected(fx: &Fixture, password: &str) -> PathBuf {
    let path = fx.write(&["First secret", "Second secret"], Some(password));
    let text: String = fs::read(&path).unwrap().iter().map(|b| *b as char).collect();
    // The entry moves to the end of the file, where it can grow without shifting any object.
    let (_, dict) = text.split_once("<< /Filter /Standard").expect("encryption");
    let (dict, _) = dict.split_once(">>\nendobj").expect("encryption");
    let (before, after) = text.split_once("/Encrypt ").expect("trailer");
    let (_, after) = after.split_once(" 0 R").expect("trailer");
    let changed =
        format!("{before}/Encrypt << /Filter /Standard /Length 128 {dict}>>{after}");
    fs::write(&path, changed.chars().map(|c| c as u8).collect::<Vec<u8>>()).unwrap();
    path
}

#[test]
fn prints_protected_pdf_documents_that_only_pdfium_can_read() {
    for password in [PASSWORD, ""] {
        let fx = Fixture::new();
        let path = write_unusually_protected(&fx, password);
        let doc = fx.open(&path, Some(password).filter(|p| !p.is_empty()));

        let printout = fx.print(&doc, unedited(&doc));
        assert_eq!(printout.pages.len(), 2);
        assert!(printout.pages.iter().all(|page| count(page, &WHOLE_PAGE, is_dark) > 50));

        assert_shows_edits(&fx.print(&doc, edits(&fx.core, &doc)));
    }
}

#[test]
fn names_the_characters_of_text_boxes_that_cannot_be_printed() {
    let fx = Fixture::new();
    let doc = fx.open(&fx.write(&[""], None), None);
    let rect = area(0.2, 0.2, 0.4, 0.1);
    let result = fx.print_result(&doc, with_annotations(vec![text_box("Jazz שלום", rect)]));
    let PrintPdfResult::Printed { unsupported_characters } = result else {
        panic!("expected Printed, got {result:?}");
    };
    assert_eq!(unsupported_characters, ["ו", "ל", "ם", "ש"]);
}

#[test]
fn prints_saved_text_boxes_that_have_no_drawing() {
    let fx = Fixture::new();
    let path = fx.write(&[""], None);
    let doc = fx.open(&path, None);
    let rect = area(0.2, 0.2, 0.4, 0.1);
    let data = with_annotations(vec![text_box("Привет", rect.clone())]);
    fx.core.pdf().embed_pdf_document(&doc.doc_id, data).expect("embed");
    fx.core.pdf().close_pdf_document(&doc.doc_id);
    let mut saved = lopdf::Document::load(&path).unwrap();
    for object in saved.objects.values_mut() {
        if let Ok(dict) = object.as_dict_mut() {
            dict.remove(b"AP");
        }
    }
    saved.save(&path).unwrap();

    let doc = fx.open(&path, None);
    let printout = fx.print(&doc, unedited(&doc));
    assert!(text_ink(&printout.pages[0], &rect) > 60);
}

#[test]
fn refuses_to_print_a_pdf_document_that_changed_outside_the_app() {
    let fx = Fixture::new();
    let path = fx.write(&["Shown page"], None);
    let doc = fx.open(&path, None);
    fx.write(&["Other page", "One more page"], None);

    assert_eq!(fx.print_result(&doc, unedited(&doc)), PrintPdfResult::Conflict);
    assert!(fx.printer.take().is_empty());
}

#[test]
fn saved_text_boxes_carry_a_drawing_and_leave_no_old_text_behind() {
    let fx = Fixture::new();
    let path = fx.write(&[""], None);
    let doc = fx.open(&path, None);
    let rect = area(0.2, 0.2, 0.4, 0.1);
    let embed = |doc_id: &str, annotations: Vec<PdfAnnotation>| {
        match fx.core.pdf().embed_pdf_document(doc_id, with_annotations(annotations)) {
            Ok(EmbedPdfResult::Embedded { document }) => document,
            other => panic!("expected Embedded, got {other:?}"),
        }
    };
    let drawings = || -> Vec<String> {
        lopdf::Document::load(&path)
            .unwrap()
            .objects
            .values()
            .filter_map(|object| object.as_stream().ok())
            .map(|stream| String::from_utf8_lossy(&stream.content).to_string())
            .filter(|content| content.contains(" re S"))
            .collect()
    };

    let mut saved = embed(&doc.doc_id, vec![text_box("Secret", rect.clone())]);
    assert!(drawings().iter().any(|content| content.contains("(Secret)")));

    saved.annotations[0].note = "Public".to_string();
    let saved = embed(&saved.doc_id, saved.annotations);
    assert_eq!(drawings().len(), 1, "{:#?}", drawings());
    assert!(drawings()[0].contains("(Public)"));

    // Other viewers may know how to show this, so it is not replaced with question marks.
    embed(&saved.doc_id, vec![text_box("שלום", rect.clone())]);
    assert_eq!(drawings(), Vec::<String>::new());
}

#[test]
fn brush_strokes_color_the_paper_and_leave_the_text_readable() {
    let fixture = Fixture::new();
    let path = fixture.write(&["Brush over this line of text"], None);
    let doc = fixture.open(&path, None);
    let plain = fixture.print(&doc, unedited(&doc));
    let dark = count(&plain.pages[0], &WHOLE_PAGE, is_dark);
    assert!(dark > 0);

    let mut data = unedited(&doc);
    // Wide enough to cover every line on the page.
    data.annotations.push(PdfAnnotation {
        kind: PdfAnnotationKind::Ink,
        color: "#F5FF00".to_string(),
        ink_strokes: vec![vec![
            PdfNormalizedPoint { x: 0.0, y: 0.5 },
            PdfNormalizedPoint { x: 0.5, y: 0.5 },
            PdfNormalizedPoint { x: 1.0, y: 0.5 },
        ]],
        stroke_width: Some(1000.0),
        opacity: Some(0.75),
        ..highlight(0, WHOLE_PAGE)
    });
    let brushed = fixture.print(&doc, data.clone());
    let is_yellow = |[r, g, b, _]: [u8; 4]| r > 230 && g > 230 && b < 90;
    assert!(count(&brushed.pages[0], &WHOLE_PAGE, is_yellow) > 100_000);
    assert!(count(&brushed.pages[0], &WHOLE_PAGE, is_dark) >= dark);

    // The stroke is still the same one when the saved document is opened again.
    fixture.core.pdf().embed_pdf_document(&doc.doc_id, data).expect("embed");
    let reopened = fixture.open(&path, None);
    assert_eq!(reopened.annotations.len(), 1);
    assert_eq!(reopened.annotations[0].kind, PdfAnnotationKind::Ink);
    assert_eq!(reopened.annotations[0].color, "#F5FF00");
    assert_eq!(reopened.annotations[0].opacity, Some(0.75));
}
