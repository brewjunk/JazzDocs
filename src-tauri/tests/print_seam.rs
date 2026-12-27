//! What reaches the printer, compared with what the user sees.

mod common;
#[path = "common/printing.rs"]
mod printing;

use common::pdf_fixtures::{write_test_pdf, write_test_pdf_with_acroform, PageSpec};
use image::RgbaImage;
use jazzdocs_lib::core::{
    AppCore, OpenPdfResponse, PdfAnnotation, PdfAnnotationKind, PdfDocumentInfo, PdfImagePlacement,
    PdfNormalizedRect, PdfOverlayData, PdfPageSource, PdfPageSpec, PdfTextEdit,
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
        self.core.print_pdf_document(&doc.doc_id, data).expect("print");
        let mut printouts = self.printer.take();
        assert_eq!(printouts.len(), 1);
        printouts.remove(0)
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
