use image::{ImageBuffer, Rgba, RgbaImage};
use jazzdocs_lib::core::{AppCore, CoreError, OpenPdfResponse, PdfDocumentInfo, Theme};
use jazzdocs_lib::desktop::DesktopAdapter;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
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

struct RecordingDesktopAdapter {
    printed_paths: Mutex<Vec<PathBuf>>,
}

impl RecordingDesktopAdapter {
    fn new() -> Self {
        Self {
            printed_paths: Mutex::new(Vec::new()),
        }
    }

    fn printed(&self) -> Vec<PathBuf> {
        self.printed_paths.lock().expect("lock").clone()
    }
}

impl DesktopAdapter for RecordingDesktopAdapter {
    fn print_document(&self, path: &Path) -> Result<(), CoreError> {
        self.printed_paths
            .lock()
            .expect("lock")
            .push(path.to_path_buf());
        Ok(())
    }

    fn share_via_default_mail(&self, _path: &Path, _subject: &str) -> Result<Option<String>, CoreError> {
        Ok(None)
    }

    fn copy_file_to_clipboard(&self, _path: &Path) -> Result<(), CoreError> {
        Ok(())
    }

    fn open_url_in_browser(&self, _url: &str) -> Result<(), CoreError> {
        Ok(())
    }

    fn reveal_in_explorer(&self, _path: &Path) -> Result<(), CoreError> {
        Ok(())
    }
}

#[test]
fn prints_active_markdown_document_as_light_paper_pdf_via_desktop_adapter() {
    let data_dir = TempDir::new().expect("temp data dir");
    let docs_dir = TempDir::new().expect("temp docs dir");
    let adapter = Arc::new(RecordingDesktopAdapter::new());
    let core = AppCore::with_desktop_adapter(data_dir.path().to_path_buf(), adapter.clone())
        .expect("init core with recording adapter");

    core.set_theme(Theme::Dark).expect("enable dark mode");

    let md_path = docs_dir.path().join("notes.md");
    let markdown = "# Print Me\n\n- [x] Ready for printer";
    fs::write(&md_path, markdown).expect("write md");

    core.print_markdown_document(markdown, Some(&md_path), "notes.md")
        .expect("print markdown document");

    let printed = adapter.printed();
    assert_eq!(printed.len(), 1);
    let printed_pdf = &printed[0];
    assert!(printed_pdf.exists(), "generated print PDF must exist");
    assert_eq!(
        printed_pdf.extension().and_then(|e| e.to_str()),
        Some("pdf")
    );

    // Confirm printed PDF is valid and contains the Markdown text on white paper
    let doc = open_pdf_doc(&core, printed_pdf);
    let matches = core
        .pdf().search_pdf_document(&doc.doc_id, "Ready for printer", false)
        .expect("search printed pdf");
    assert!(!matches.is_empty());

    let img = render_page_rgba(&core, &doc.doc_id, 0);
    assert_eq!(img.get_pixel(4, 4).0, [255, 255, 255, 255]);

    core.pdf().close_pdf_document(&doc.doc_id);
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
