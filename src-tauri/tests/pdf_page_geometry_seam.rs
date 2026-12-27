//! Whether what JazzDocs lays over a page lines up with it. Rendered pixels tell where things
//! really are on the page, so these tests do not repeat the calculation that they check.

mod common;

use common::pdf_fixtures::{write_test_pdf, ExpectEmbedded, PageSpec};
use image::{DynamicImage, RgbaImage};
use jazzdocs_lib::core::{
    AppCore, OpenPdfResponse, PdfAnnotation, PdfAnnotationKind, PdfDocumentInfo, PdfImagePlacement,
    PdfNormalizedPoint, PdfNormalizedRect, PdfOverlayData, PdfPageSource, PdfPageSpec,
};
use jazzdocs_lib::pdf::render_pdf_file_for_print;
use lopdf::{dictionary, Dictionary, Document, Object};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Barrier};
use std::time::Duration;
use tempfile::TempDir;

/// Where the fixture paints its green marker, in page space.
const MARKER: [i64; 4] = [150, 500, 330, 540];

struct Fixture {
    core: AppCore,
    path: PathBuf,
    _dir: TempDir,
}

impl Fixture {
    /// A page with a line of text and a green marker. A highlight, an underline, an ink stroke
    /// and a form field sit exactly on the marker. The visible part of the page does not start
    /// at the origin, and the page inherits it.
    fn new(rotation: i64) -> Self {
        let dir = TempDir::new().expect("temp dir");
        let path = dir.path().join("rotated.pdf");
        write_test_pdf(&path, &[PageSpec::letter(vec!["Findable words".to_string()])], None);
        add_marks(&path, rotation);
        let core = AppCore::new(dir.path().join("data")).expect("init core");
        Self { core, path, _dir: dir }
    }

    fn open(&self) -> PdfDocumentInfo {
        match self.core.open_pdf_document(&self.path, None).expect("open pdf") {
            OpenPdfResponse::Opened { document } => document,
            other => panic!("expected Opened, got {other:?}"),
        }
    }

    fn render(&self, doc: &PdfDocumentInfo) -> RgbaImage {
        let page = self.core.pdf().render_pdf_page(&doc.doc_id, 0, 1000).expect("render");
        image::load_from_memory(&page.png_bytes).expect("decode").to_rgba8()
    }

    /// The saved page with its **Annotations** drawn by PDFium, like in another viewer.
    fn print(&self) -> RgbaImage {
        let page = render_pdf_file_for_print(&self.path, 0, 0, 1000, 1000).expect("print").remove(0);
        let mut pixels = page.bgra_bytes;
        for pixel in pixels.chunks_exact_mut(4) {
            pixel.swap(0, 2);
        }
        RgbaImage::from_raw(page.width, page.height, pixels).expect("bitmap")
    }
}

fn numbers(values: &[i64]) -> Vec<Object> {
    values.iter().map(|v| (*v).into()).collect()
}

fn add_marks(path: &Path, rotation: i64) {
    let mut doc = Document::load(path).expect("load");
    let page_id = doc.page_iter().next().expect("page");
    let [left, bottom, right, top] = MARKER;
    let quad = numbers(&[left, top, right, top, left, bottom, right, bottom]);
    let mut annot = |subtype: &str, name: &str, extra: Dictionary| -> Object {
        let mut dict = dictionary! {
            "Type" => "Annot", "Subtype" => subtype, "F" => 4,
            "NM" => Object::string_literal(name), "Rect" => numbers(&MARKER),
        };
        dict.extend(&extra);
        doc.add_object(dict).into()
    };
    let annots = vec![
        annot("Highlight", "highlight", dictionary! { "QuadPoints" => quad.clone() }),
        annot("Underline", "underline", dictionary! { "QuadPoints" => quad }),
        annot("Ink", "ink", dictionary! {
            "InkList" => vec![Object::Array(numbers(&[left, bottom, right, top]))],
        }),
        annot("Widget", "field", dictionary! {
            "FT" => "Tx", "T" => Object::string_literal("field"),
            "DA" => Object::string_literal("/F1 12 Tf 0 g"),
        }),
    ];
    let form = dictionary! { "Fields" => vec![annots[3].clone()] };
    doc.catalog_mut().unwrap().set("AcroForm", form);
    let content = doc.get_page_contents(page_id)[0];
    let content = doc.get_object_mut(content).unwrap().as_stream_mut().unwrap();
    let marker = format!("\nq 0 1 0 rg {left} {bottom} {} {} re f Q\n", right - left, top - bottom);
    content.content.extend_from_slice(marker.as_bytes());
    let parent = {
        let page = doc.get_dictionary_mut(page_id).unwrap();
        page.set("Annots", annots);
        page.get(b"Parent").unwrap().as_reference().unwrap()
    };
    let pages = doc.get_dictionary_mut(parent).unwrap();
    pages.set("Rotate", rotation);
    // Reaches beyond the paper at the top, where viewers cut it off.
    pages.set("CropBox", numbers(&[40, 100, 600, 900]));
    doc.save(path).expect("save");
}

/// The part of the image covered by pixels that `matches` accepts.
fn covered(image: &RgbaImage, matches: impl Fn([u8; 4]) -> bool) -> PdfNormalizedRect {
    let (mut left, mut top, mut right, mut bottom) = (u32::MAX, u32::MAX, 0, 0);
    for (x, y, pixel) in image.enumerate_pixels() {
        if matches(pixel.0) {
            (left, top) = (left.min(x), top.min(y));
            (right, bottom) = (right.max(x + 1), bottom.max(y + 1));
        }
    }
    assert!(right > 0, "nothing of that color on the page");
    let (width, height) = (image.width() as f32, image.height() as f32);
    PdfNormalizedRect {
        left: left as f32 / width,
        top: top as f32 / height,
        width: (right - left) as f32 / width,
        height: (bottom - top) as f32 / height,
    }
}

fn is_green([r, g, b, _]: [u8; 4]) -> bool {
    g > 200 && r < 60 && b < 60
}

fn is_black([r, g, b, _]: [u8; 4]) -> bool {
    r < 60 && g < 60 && b < 60
}

fn edges(rect: &PdfNormalizedRect) -> [f32; 4] {
    [rect.left, rect.top, rect.left + rect.width, rect.top + rect.height]
}

fn assert_same_place(what: &str, actual: &PdfNormalizedRect, expected: &PdfNormalizedRect) {
    let is_near = edges(actual).iter().zip(edges(expected)).all(|(a, b)| (a - b).abs() < 0.006);
    assert!(is_near, "{what}: {actual:?} is not at {expected:?}");
}

#[test]
fn text_and_search_results_line_up_with_the_words_on_rotated_pages() {
    for rotation in [0, 90, 180, 270] {
        let fx = Fixture::new(rotation);
        let doc = fx.open();
        let words = covered(&fx.render(&doc), is_black);

        let spans = fx.core.pdf().get_pdf_page_text(&doc.doc_id, 0).expect("text");
        assert_eq!(spans.len(), 1, "{rotation}");
        let found = fx.core.pdf().search_pdf_document(&doc.doc_id, "Findable words", false).unwrap();
        for (what, rect) in [("text", &spans[0].rect), ("search result", &found[0].rects[0])] {
            let ([l, t, r, b], ink) = (edges(rect), edges(&words));
            let is_around = l < ink[0] + 0.01 && t < ink[1] + 0.01 && r > ink[2] - 0.01 && b > ink[3] - 0.01;
            let slack = (r - l - words.width).max(b - t - words.height);
            assert!(is_around && slack < 0.03, "{what} at {rotation}: {rect:?}, words {words:?}");
        }
        assert_eq!(i64::from(spans[0].rotation), rotation, "the text reads in this direction");
    }
}

#[test]
fn annotations_and_form_fields_line_up_with_the_page_on_rotated_pages() {
    for rotation in [0, 90, 180, 270] {
        let fx = Fixture::new(rotation);
        let doc = fx.open();
        let marker = covered(&fx.render(&doc), is_green);

        assert_same_place(&format!("field at {rotation}"), &doc.form_fields[0].rect, &marker);
        assert_eq!(doc.annotations.len(), 3);
        for annotation in &doc.annotations {
            let what = format!("{} at {rotation}", annotation.id);
            assert_same_place(&what, &annotation.rects[0], &marker);
        }
        assert_eq!(i64::from(doc.annotations[1].text_rotation), rotation);
        // From the lower left to the upper right corner of the unrotated page.
        let [l, t, r, b] = edges(&marker);
        let (start, end) = match rotation {
            0 => ((l, b), (r, t)),
            90 => ((l, t), (r, b)),
            180 => ((r, t), (l, b)),
            _ => ((r, b), (l, t)),
        };
        let stroke = &doc.annotations[2].ink_strokes[0];
        for (point, (x, y)) in stroke.iter().zip([start, end]) {
            assert!((point.x - x).abs() < 0.006 && (point.y - y).abs() < 0.006, "{rotation}: {stroke:?}");
        }
    }
}

fn new_annotation(id: &str, kind: PdfAnnotationKind, color: &str, rect: &PdfNormalizedRect) -> PdfAnnotation {
    PdfAnnotation {
        id: id.to_string(),
        kind,
        page_index: 0,
        rects: vec![rect.clone()],
        color: color.to_string(),
        quoted_text: String::new(),
        note: String::new(),
        ink_strokes: vec![],
        stroke_width: None,
        opacity: None,
        font_size: None,
        text_rotation: 0,
    }
}

#[test]
fn new_annotations_and_images_are_saved_where_they_were_put_on_rotated_pages() {
    // None of these touches the marker at any rotation, because highlights blend with it.
    let highlight_at = PdfNormalizedRect { left: 0.05, top: 0.7, width: 0.3, height: 0.05 };
    let ink_at = PdfNormalizedRect { left: 0.55, top: 0.7, width: 0.3, height: 0.1 };
    let image_at = PdfNormalizedRect { left: 0.6, top: 0.85, width: 0.2, height: 0.1 };
    let mut picture = RgbaImage::from_pixel(40, 40, image::Rgba([0, 0, 255, 255]));
    for (x, y) in (0..20).flat_map(|x| (0..20).map(move |y| (x, y))) {
        picture.put_pixel(x, y, image::Rgba([255, 0, 0, 255]));
    }

    for rotation in [0, 90, 180, 270] {
        let fx = Fixture::new(rotation);
        let picture_path = fx.path.with_file_name("picture.png");
        DynamicImage::ImageRgba8(picture.clone()).save(&picture_path).expect("save picture");
        let doc = fx.open();
        let mut data = PdfOverlayData {
            annotations: vec![
                new_annotation("new-highlight", PdfAnnotationKind::Highlight, "#FF00FF", &highlight_at),
                PdfAnnotation {
                    ink_strokes: vec![vec![
                        PdfNormalizedPoint { x: 0.55, y: 0.7 },
                        PdfNormalizedPoint { x: 0.85, y: 0.8 },
                    ]],
                    ..new_annotation("new-ink", PdfAnnotationKind::Ink, "#00FFFF", &ink_at)
                },
            ],
            form_fields: doc.form_fields.clone(),
            ..Default::default()
        };
        data.images.push(PdfImagePlacement {
            id: "img".to_string(),
            rotation: 0,
            page_index: 0,
            rect: image_at.clone(),
            image_data_url: fx.core.pdf().read_image_as_data_url(&picture_path).expect("read"),
        });
        let saved = fx.core.pdf().embed_pdf_document(&doc.doc_id, data).expect_embedded("embed");

        let printed = fx.print();
        let magenta = covered(&printed, |[r, g, b, _]| r > 240 && b > 240 && g < 200);
        assert_same_place(&format!("highlight at {rotation}"), &magenta, &highlight_at);
        let cyan = covered(&printed, |[r, g, b, _]| r < 60 && g > 200 && b > 200);
        assert_same_place(&format!("ink at {rotation}"), &cyan, &ink_at);
        let blue = covered(&printed, |[r, g, b, _]| b > 200 && r < 60 && g < 60);
        assert_same_place(&format!("image at {rotation}"), &blue, &image_at);
        let red = covered(&printed, |[r, g, b, _]| r > 200 && g < 60 && b < 60);
        let upper_left = PdfNormalizedRect { width: 0.1, height: 0.05, ..image_at.clone() };
        assert_same_place(&format!("upright image at {rotation}"), &red, &upper_left);

        let highlight = saved.annotations.iter().find(|a| a.id == "new-highlight").expect("saved");
        assert_same_place("reopened highlight", &highlight.rects[0], &highlight_at);
        assert_eq!(highlight.text_rotation, 0);
    }
}

#[test]
fn an_image_turned_with_its_page_is_saved_turned() {
    let fx = Fixture::new(0);
    let mut picture = RgbaImage::from_pixel(80, 20, image::Rgba([0, 0, 255, 255]));
    for (x, y) in (0..40).flat_map(|x| (0..20).map(move |y| (x, y))) {
        picture.put_pixel(x, y, image::Rgba([255, 0, 0, 255]));
    }
    let picture_path = fx.path.with_file_name("picture.png");
    DynamicImage::ImageRgba8(picture).save(&picture_path).expect("save picture");
    let doc = fx.open();
    // The page was turned to the right after the image had been put on it.
    let rect = PdfNormalizedRect { left: 0.8, top: 0.6, width: 0.05, height: 0.3 };
    let data = PdfOverlayData {
        form_fields: doc.form_fields.clone(),
        images: vec![PdfImagePlacement {
            id: "img".to_string(),
            rotation: 90,
            page_index: 0,
            rect: rect.clone(),
            image_data_url: fx.core.pdf().read_image_as_data_url(&picture_path).expect("read"),
        }],
        ..Default::default()
    };
    fx.core.pdf().embed_pdf_document(&doc.doc_id, data).expect_embedded("embed");

    // The left half of the picture is now the upper half.
    let red = covered(&fx.print(), |[r, g, b, _]| r > 200 && g < 60 && b < 60);
    assert_same_place("left half", &red, &PdfNormalizedRect { height: 0.15, ..rect });
}

fn turned_90(rect: &PdfNormalizedRect) -> PdfNormalizedRect {
    PdfNormalizedRect {
        left: 1.0 - rect.top - rect.height,
        top: rect.left,
        width: rect.height,
        height: rect.width,
    }
}

fn objects_named(path: &Path, names: &[&str]) -> Vec<Dictionary> {
    let doc = Document::load(path).expect("load");
    let named = |name: &&str| {
        let is_named = |object: &&Object| {
            let name_of = object.as_dict().and_then(|dict| dict.get(b"NM")).and_then(Object::as_str);
            name_of.is_ok_and(|n| n == name.as_bytes())
        };
        doc.objects.values().find(is_named).unwrap().as_dict().unwrap().clone()
    };
    names.iter().map(named).collect()
}

#[test]
fn turning_a_page_takes_its_annotations_along_without_rewriting_them() {
    let fx = Fixture::new(90);
    let doc = fx.open();
    let mut data = PdfOverlayData {
        annotations: doc.annotations.clone(),
        form_fields: doc.form_fields.clone(),
        page_specs: Some(vec![PdfPageSpec {
            source: PdfPageSource::Original { page_index: 0 },
            rotation_delta: 90,
        }]),
        ..Default::default()
    };
    for annotation in &mut data.annotations {
        annotation.rects = annotation.rects.iter().map(turned_90).collect();
        for point in annotation.ink_strokes.iter_mut().flatten() {
            (point.x, point.y) = (1.0 - point.y, point.x);
        }
    }
    let names = ["highlight", "underline", "ink"];
    let before = objects_named(&fx.path, &names);
    let saved = fx.core.pdf().embed_pdf_document(&doc.doc_id, data).expect_embedded("embed");

    assert_eq!(objects_named(&fx.path, &names), before);
    assert_eq!(saved.pages[0].rotation_degrees, 180);
    let marker = covered(&fx.render(&saved), is_green);
    assert_same_place("highlight", &saved.annotations[0].rects[0], &marker);
}

#[test]
fn an_overlay_from_an_older_version_does_not_move_annotations_on_rotated_pages() {
    let fx = Fixture::new(90);
    let doc = fx.open();
    let marker = doc.annotations[0].rects[0].clone();
    let drawn_at = PdfNormalizedRect { left: 0.1, top: 0.7, width: 0.3, height: 0.05 };
    // Older versions left the rotation of the page out of account, except for what was drawn.
    let mut annotations = doc.annotations.clone();
    for annotation in &mut annotations {
        annotation.text_rotation = 0;
        for rect in &mut annotation.rects {
            *rect = PdfNormalizedRect {
                left: rect.top,
                top: 1.0 - rect.left - rect.width,
                width: rect.height,
                height: rect.width,
            };
        }
        for point in annotation.ink_strokes.iter_mut().flatten() {
            (point.x, point.y) = (point.y, 1.0 - point.x);
        }
    }
    annotations.push(new_annotation("drawn", PdfAnnotationKind::Highlight, "#FF00FF", &drawn_at));
    let data = PdfOverlayData { annotations, ..Default::default() };
    fx.core.pdf().save_pdf_overlay(&doc.doc_id, data).expect("save overlay");
    fx.core.pdf().close_pdf_document(&doc.doc_id);
    let overlays = fx.path.with_file_name("data").join("overlays");
    let file = std::fs::read_dir(overlays).unwrap().next().unwrap().unwrap().path();
    let mut record: serde_json::Value =
        serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
    record["version"] = 1.into();
    record.as_object_mut().unwrap().remove("base");
    std::fs::write(&file, record.to_string()).unwrap();

    let names = ["highlight", "underline", "ink"];
    let before = objects_named(&fx.path, &names);
    let reopened = fx.open();
    assert_same_place("stored", &reopened.annotations[0].rects[0], &marker);
    assert_same_place("drawn", &reopened.annotations[3].rects[0], &drawn_at);
    let overlay = reopened.overlay.clone().expect("overlay");
    fx.core.pdf().embed_pdf_document(&reopened.doc_id, overlay.data).expect_embedded("embed");
    assert_eq!(objects_named(&fx.path, &names), before);
}

/// Asks for all renders at once, while the renderer is still busy with something else, and
/// returns how many were done.
fn count_rendered(requests: &[(usize, u32)]) -> usize {
    let dir = TempDir::new().expect("temp dir");
    let path = dir.path().join("mixed.pdf");
    let pages: Vec<PageSpec> = (0..8)
        .map(|i| PageSpec {
            width_pt: 300.0 + 60.0 * i as f32,
            height_pt: 700.0,
            lines: vec![format!("Page {i}")],
        })
        .collect();
    write_test_pdf(&path, &pages, None);
    let core = Arc::new(AppCore::new(dir.path().join("data")).expect("init core"));
    let open = || match core.open_pdf_document(&path, None).expect("open pdf") {
        OpenPdfResponse::Opened { document } => document.doc_id,
        other => panic!("expected Opened, got {other:?}"),
    };
    let (doc_id, busy_id) = (open(), open());

    let busy = {
        let core = core.clone();
        std::thread::spawn(move || {
            for width in [4000, 4001, 4002] {
                core.pdf().render_pdf_page(&busy_id, 0, width).expect("busy render");
            }
        })
    };
    std::thread::sleep(Duration::from_millis(30));
    let barrier = Arc::new(Barrier::new(requests.len()));
    let renders: Vec<_> = requests
        .iter()
        .map(|&(page, width)| {
            let (core, doc_id, barrier) = (core.clone(), doc_id.clone(), barrier.clone());
            std::thread::spawn(move || {
                barrier.wait();
                core.pdf().render_pdf_page(&doc_id, page, width).is_ok()
            })
        })
        .collect();
    let rendered = renders.into_iter().map(|r| r.join().unwrap()).filter(|ok| *ok).count();
    busy.join().unwrap();
    rendered
}

#[test]
fn pages_of_different_widths_are_all_rendered_when_asked_for_together() {
    let requests: Vec<_> = (0..8).map(|page| (page, 400 + 80 * page as u32)).collect();
    assert_eq!(count_rendered(&requests), 8);
}

#[test]
fn outdated_renders_are_skipped() {
    let zooming: Vec<_> = (0..6).map(|step| (0, 400 + 80 * step)).collect();
    assert!(count_rendered(&zooming) < 6, "only the latest size of a page is needed");
}
