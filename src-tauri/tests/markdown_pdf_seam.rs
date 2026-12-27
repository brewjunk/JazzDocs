use image::{ImageBuffer, Rgba, RgbaImage};
use jazzdocs_lib::core::{AppCore, CoreError, OpenPdfResponse, PdfDocumentInfo, Theme};
use std::fs;
use std::path::Path;
use tempfile::TempDir;

fn write_solid_png(path: &Path, width: u32, height: u32, rgba: [u8; 4]) {
    let img = ImageBuffer::from_pixel(width, height, Rgba(rgba));
    img.save(path).expect("save test png");
}

fn open_pdf_doc(core: &AppCore, path: &Path) -> PdfDocumentInfo {
    match core
        .open_pdf_document(path, None)
        .expect("open PDF Document with PDFium")
    {
        OpenPdfResponse::Opened { document } => document,
        other => panic!("expected Opened, got {other:?}"),
    }
}

fn render_page_rgba(core: &AppCore, doc_id: &str, page_index: usize) -> RgbaImage {
    let rendered = core
        .pdf().render_pdf_page(doc_id, page_index, 612)
        .expect("render PDF page");
    image::load_from_memory(&rendered.png_bytes)
        .expect("decode rendered png")
        .to_rgba8()
}

#[test]
fn exports_gfm_markdown_with_local_image_to_valid_light_paper_pdf() {
    let data_dir = TempDir::new().expect("temp data dir");
    let docs_dir = TempDir::new().expect("temp docs dir");
    let core = AppCore::new(data_dir.path().to_path_buf()).expect("init core");

    let assets_dir = docs_dir.path().join("images");
    fs::create_dir_all(&assets_dir).expect("create images dir");
    let diagram_path = assets_dir.join("system chart.png");
    // Distinct vivid blue PNG so we can confirm the local image is painted onto the PDF page
    write_solid_png(&diagram_path, 160, 80, [20, 90, 210, 255]);

    let md_path = docs_dir.path().join("architecture.md");
    let markdown = r#"# Architecture Overview & C#

JazzDocs exports **bold**, *italic*, `inline_code`, snake_case_identifier, ~~deprecated~~, and [links](https://example.com).

## Checklist

- [x] Crisp light-paper typography
- [ ] Verify printed margins

## Comparison Table

| Engine | License | Status |
| :--- | :---: | ---: |
| PDFium | Apache-2.0 | Active |
| JazzDocs | MIT | Ready |

## Code Sample

```rust
fn main() {
    println!("Hello JazzDocs PDF!");
}
```

> Minimalist design keeps the focus on your Document.

---

![System Chart](images/system%20chart.png)
"#;
    fs::write(&md_path, markdown).expect("write source markdown");

    let output_pdf = docs_dir.path().join("architecture.pdf");
    core.export_markdown_to_pdf(markdown, Some(&md_path), &output_pdf)
        .expect("export markdown to pdf");

    assert!(output_pdf.exists(), "exported PDF Document must exist");

    // Verify with real PDFium through the AppCore seam
    let doc = open_pdf_doc(&core, &output_pdf);

    assert!(doc.page_count >= 1);
    assert!((doc.pages[0].width_pt - 612.0).abs() < 0.5);
    assert!((doc.pages[0].height_pt - 792.0).abs() < 0.5);

    // Confirm all GFM element text (including trailing # in heading and snake_case prose) is searchable
    for expected in [
        "Architecture Overview & C#",
        "snake_case_identifier",
        "Crisp light-paper typography",
        "Verify printed margins",
        "PDFium",
        "Apache-2.0",
        "Hello JazzDocs PDF!",
        "Minimalist design",
    ] {
        let matches = core
            .pdf().search_pdf_document(&doc.doc_id, expected, false)
            .expect("search exported PDF");
        assert!(
            !matches.is_empty(),
            "expected exported PDF to contain searchable text '{expected}'"
        );
    }

    // Render page 0 and verify white paper background + painted local blue image
    let img = render_page_rgba(&core, &doc.doc_id, 0);

    // Margin corner must be crisp white paper
    let corner = img.get_pixel(4, 4);
    assert_eq!(corner.0, [255, 255, 255, 255], "PDF paper background must be white");

    // Confirm local blue image pixels appear on the rendered PDF (either page 0 or page 1)
    let mut found_blue_image = img
        .pixels()
        .any(|p| p.0[2] > 180 && p.0[0] < 60 && p.0[1] < 130);
    if !found_blue_image && doc.page_count > 1 {
        let img1 = render_page_rgba(&core, &doc.doc_id, 1);
        found_blue_image = img1
            .pixels()
            .any(|p| p.0[2] > 180 && p.0[0] < 60 && p.0[1] < 130);
    }
    assert!(
        found_blue_image,
        "exported PDF must embed and render local PNG image"
    );

    core.pdf().close_pdf_document(&doc.doc_id);
}

#[test]
fn exported_pdf_always_uses_light_paper_styling_even_in_dark_mode() {
    let data_dir = TempDir::new().expect("temp data dir");
    let docs_dir = TempDir::new().expect("temp docs dir");
    let core = AppCore::new(data_dir.path().to_path_buf()).expect("init core");

    let markdown = "# Dark Mode Invariant\n\nThis Document must export on white paper.";

    let light_pdf = docs_dir.path().join("light.pdf");
    core.set_theme(Theme::Light).expect("set light theme");
    core.export_markdown_to_pdf(markdown, None, &light_pdf)
        .expect("export in light mode");

    let dark_pdf = docs_dir.path().join("dark.pdf");
    core.set_theme(Theme::Dark).expect("set dark theme");
    core.export_markdown_to_pdf(markdown, None, &dark_pdf)
        .expect("export in dark mode");

    let light_doc = open_pdf_doc(&core, &light_pdf);
    let dark_doc = open_pdf_doc(&core, &dark_pdf);

    let light_page = core
        .pdf().render_pdf_page(&light_doc.doc_id, 0, 612)
        .expect("render light");
    let dark_page = core
        .pdf().render_pdf_page(&dark_doc.doc_id, 0, 612)
        .expect("render dark");

    assert_eq!(
        light_page.png_bytes, dark_page.png_bytes,
        "Exported PDF in Dark Mode must be identical to Light Mode"
    );

    let img = render_page_rgba(&core, &dark_doc.doc_id, 0);
    assert_eq!(img.get_pixel(4, 4).0, [255, 255, 255, 255]);

    core.pdf().close_pdf_document(&light_doc.doc_id);
    core.pdf().close_pdf_document(&dark_doc.doc_id);
}

#[test]
fn paginates_long_markdown_cleanly_across_multiple_pages_and_rejects_non_pdf_output() {
    let data_dir = TempDir::new().expect("temp data dir");
    let docs_dir = TempDir::new().expect("temp docs dir");
    let core = AppCore::new(data_dir.path().to_path_buf()).expect("init core");

    let mut markdown = String::from("# Multi-Page Report\n\n");
    for i in 1..=65 {
        markdown.push_str(&format!(
            "Paragraph {i}: JazzDocs lays out clean, print-ready prose with standard page margins and automatic page breaks.\n\n"
        ));
    }

    let output_pdf = docs_dir.path().join("report.pdf");
    core.export_markdown_to_pdf(&markdown, None, &output_pdf)
        .expect("export multi-page pdf");

    let doc = open_pdf_doc(&core, &output_pdf);

    assert!(
        doc.page_count >= 2,
        "long markdown must paginate into multiple pages (got {})",
        doc.page_count
    );

    let last_matches = core
        .pdf().search_pdf_document(&doc.doc_id, "Paragraph 65", false)
        .expect("search last paragraph");
    assert!(!last_matches.is_empty());
    assert!(
        last_matches[0].page_index >= 1,
        "final paragraph should appear on a subsequent page"
    );

    core.pdf().close_pdf_document(&doc.doc_id);

    // Rejects non-.pdf extension
    let bad_path = docs_dir.path().join("report.txt");
    let err = core
        .export_markdown_to_pdf(&markdown, None, &bad_path)
        .expect_err("reject non-pdf output path");
    assert!(matches!(err, CoreError::UnsupportedFormat(_)));
    assert!(!bad_path.exists());
}

/// The same file as `path`, addressed through this machine's own network share.
#[cfg(windows)]
fn as_network_path(path: &Path) -> String {
    let raw = path.to_string_lossy();
    let (drive, rest) = raw.split_once(':').expect("temp path has a drive letter");
    format!(r"\\localhost\{drive}${rest}")
}

#[cfg(windows)]
#[test]
fn exporting_never_reads_images_from_network_locations() {
    let dir = TempDir::new().expect("docs dir");
    let core = AppCore::new(dir.path().join("appdata")).expect("init core");
    let image = dir.path().join("chart.png");
    write_solid_png(&image, 20, 20, [0, 0, 255, 255]);
    let source = dir.path().join("report.md");
    fs::write(&source, "# Report").expect("write source");

    let contains_image = |image_src: &str| {
        let output = dir.path().join("out.pdf");
        core.export_markdown_to_pdf(&format!("![chart]({image_src})"), Some(&source), &output)
            .expect("export Markdown Document");
        String::from_utf8_lossy(&fs::read(&output).expect("read export")).contains("/Subtype /Image")
    };

    assert!(contains_image("chart.png"), "a local image must be exported");

    let network = as_network_path(&image);
    for image_src in [
        network.clone(),
        network.replace('\\', "/"),
        network.replacen(r"\\", r"/\", 1),
        network.replacen(r"\\", r"\/", 1),
        network.replacen(r"\\", "%5C%5C", 1),
        network.replacen(r"\\", "%2F%2F", 1),
        network.replacen(r"\\", r"\\?\UNC\", 1),
        format!("<{network}>"),
    ] {
        assert!(!contains_image(&image_src), "read an image over the network: {image_src}");
    }

    // A Document the user opened from a share may still use images beside it.
    let output = dir.path().join("from-share.pdf");
    core.export_markdown_to_pdf(
        "![chart](chart.png)",
        Some(Path::new(&as_network_path(&source))),
        &output,
    )
    .expect("export a Markdown Document opened from a share");
    assert!(String::from_utf8_lossy(&fs::read(&output).unwrap()).contains("/Subtype /Image"));
}

/// Exports `markdown`, and checks that each phrase can be found and that something is drawn there.
fn assert_export_shows(markdown: &str, phrases: &[&str]) -> Vec<String> {
    let dir = TempDir::new().expect("temp dir");
    let core = AppCore::new(dir.path().join("data")).expect("init core");
    let output = dir.path().join("export.pdf");
    let report = core.export_markdown_to_pdf(markdown, None, &output).expect("export");
    let doc = open_pdf_doc(&core, &output);
    for phrase in phrases {
        let matches =
            core.pdf().search_pdf_document(&doc.doc_id, phrase, true).expect("search export");
        let found = matches.first().unwrap_or_else(|| panic!("'{phrase}' is not in the export"));
        let page = render_page_rgba(&core, &doc.doc_id, found.page_index);
        let (width, height) = (page.width() as f32, page.height() as f32);
        let rect = &found.rects[0];
        let is_drawn = page.enumerate_pixels().any(|(x, y, pixel)| {
            let (x, y) = (x as f32 / width, y as f32 / height);
            (rect.left..rect.left + rect.width).contains(&x)
                && (rect.top..rect.top + rect.height).contains(&y)
                && pixel.0[0] < 128
        });
        assert!(is_drawn, "'{phrase}' is invisible");
    }
    report.unsupported_characters
}

#[test]
fn exports_cyrillic_greek_polish_and_chinese_text_in_every_style() {
    let markdown = "# Привет мир\n\n\
        Zażółć gęślą jaźń, **Ελληνικά κείμενα**, *Курсив* and ***Жирный курсив***.\n\n\
        - 简体中文\n- 繁體中文\n1. Świętość\n\n> Цитата\n\n\
        | Имя | 名称 |\n| --- | --- |\n| Łódź | 北京 |\n\n\
        `код` and [ссылка](https://example.com)\n\n```текст\nпечать(\"你好\")\n```\n";
    let unsupported = assert_export_shows(
        markdown,
        &[
            "Привет мир", "Zażółć gęślą jaźń", "Ελληνικά κείμενα", "Курсив", "Жирный курсив",
            "简体中文", "繁體中文", "Świętość", "Цитата", "Имя", "名称", "Łódź", "北京", "код",
            "ссылка", "текст", "печать", "你好",
        ],
    );
    assert_eq!(unsupported, Vec::<String>::new());
}

#[test]
fn chinese_text_without_spaces_wraps_inside_the_margins() {
    let sentence = "这是一个没有空格的很长的中文段落，用来检查换行。";
    let dir = TempDir::new().expect("temp dir");
    let core = AppCore::new(dir.path().join("data")).expect("init core");
    let output = dir.path().join("export.pdf");
    let code = format!("```\n{}\n```", "代码".repeat(60));
    core.export_markdown_to_pdf(&format!("Intro {}\n\n{code}", sentence.repeat(12)), None, &output)
        .expect("export");

    let doc = open_pdf_doc(&core, &output);
    let page = render_page_rgba(&core, &doc.doc_id, 0);
    let ink = |x: u32| (0..page.height()).any(|y| page.get_pixel(x, y).0[0] < 100);
    // The margins are 54 of 612 points, and one pixel is one point.
    assert!(!(0..52).chain(562..612).any(ink), "text runs into the margin");
    assert!((540..558).any(ink), "lines end long before the margin");
    let first_line_ink = (54..558).rev().find(|x| {
        (54..69).any(|y| page.get_pixel(*x, y).0[0] < 100)
    });
    assert!(first_line_ink > Some(530), "Chinese text must continue on the line of 'Intro'");
}

#[test]
fn reports_characters_that_the_export_cannot_show() {
    let unsupported = assert_export_shows(
        "Shalom שלום and Żubr\u{200B}\u{FEFF}",
        &["Shalom ????", "Żubr"],
    );
    assert_eq!(unsupported, ["ו", "ל", "ם", "ש"]);
}

#[test]
fn an_export_holds_only_the_glyphs_it_needs() {
    let dir = TempDir::new().expect("temp dir");
    let core = AppCore::new(dir.path().join("data")).expect("init core");
    let output = dir.path().join("export.pdf");
    core.export_markdown_to_pdf("**Привет** 你好世界", None, &output).expect("export");
    let size = fs::metadata(&output).expect("metadata").len();
    assert!(size < 60_000, "{size} bytes for a few words");
}
