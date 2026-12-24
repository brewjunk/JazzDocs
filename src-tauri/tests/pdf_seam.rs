mod common;

use common::pdf_fixtures::{write_test_pdf, write_test_pdf_with_outlines, OutlineSpec, PageSpec};
use jazzdocs_lib::core::{
    AppCore, CoreError, DocumentKind, OpenPdfResponse, PdfBookmarkItem, Theme,
};
use jazzdocs_lib::desktop::DesktopAdapter;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use tempfile::TempDir;

#[test]
fn opens_large_pdf_lazily_renders_hidpi_pages_and_preserves_page_colors_in_dark_mode() {
    let data_dir = TempDir::new().expect("temp data dir");
    let docs_dir = TempDir::new().expect("temp docs dir");
    let core = AppCore::new(data_dir.path().to_path_buf()).expect("init core");

    // Create a 520-page PDF to verify lazy on-demand rendering works cleanly on 500+ page documents
    let pdf_path = docs_dir.path().join("manual.pdf");
    let pages: Vec<PageSpec> = (0..520)
        .map(|i| {
            PageSpec::letter(vec![format!("JazzDocs Page {}", i + 1)])
        })
        .collect();
    write_test_pdf(&pdf_path, &pages, None);

    let opened = core
        .open_pdf_document(&pdf_path, None)
        .expect("open 520-page PDF");
    let doc = match opened {
        OpenPdfResponse::Opened { document } => document,
        other => panic!("expected Opened, got {other:?}"),
    };

    assert_eq!(doc.title, "manual.pdf");
    assert_eq!(doc.page_count, 520);
    assert_eq!(doc.pages.len(), 520);
    assert!((doc.pages[0].width_pt - 612.0).abs() < 0.5);
    assert!((doc.pages[0].height_pt - 792.0).abs() < 0.5);

    // Recorded in Recent Documents with DocumentKind::Pdf
    let recent = core.list_recent_documents().expect("list recent");
    assert_eq!(recent.len(), 1);
    assert_eq!(recent[0].title, "manual.pdf");
    assert_eq!(recent[0].kind, DocumentKind::Pdf);

    // Lazily render page 0 at HiDPI width (1224px = 2x scale of 612pt)
    let page0_light = core
        .render_pdf_page(&doc.doc_id, 0, 1224)
        .expect("render page 0");
    assert_eq!(page0_light.page_index, 0);
    assert_eq!(page0_light.width, 1224);
    assert!(page0_light.height > 1500);
    assert!(page0_light.png_bytes.starts_with(b"\x89PNG\r\n\x1a\n"));

    // Decode rendered PNG to confirm crisp non-blank paper background + painted content
    let img0 = image::load_from_memory(&page0_light.png_bytes)
        .expect("decode page 0 png")
        .to_rgba8();
    let corner = img0.get_pixel(2, 2);
    assert_eq!(corner.0, [255, 255, 255, 255], "PDF page paper should remain white");
    let has_non_white = img0
        .pixels()
        .any(|p| p.0[0] < 240 || p.0[1] < 240 || p.0[2] < 240);
    assert!(has_non_white, "rendered page should contain visible drawn content");

    // Lazily render the last page (page 519) on demand
    let page519 = core
        .render_pdf_page(&doc.doc_id, 519, 800)
        .expect("render page 519");
    assert_eq!(page519.page_index, 519);
    assert_eq!(page519.width, 800);
    assert!(page519.png_bytes.starts_with(b"\x89PNG\r\n\x1a\n"));

    // Switching Theme to Dark Mode must NOT invert or alter PDF Document page colors
    core.set_theme(Theme::Dark).expect("set dark theme");
    let page0_dark = core
        .render_pdf_page(&doc.doc_id, 0, 1224)
        .expect("render page 0 in dark mode");
    assert_eq!(
        page0_light.png_bytes, page0_dark.png_bytes,
        "Dark Mode must leave PDF Document page pixels completely unchanged"
    );

    // Rejects non-PDF extensions
    let not_pdf = docs_dir.path().join("notes.md");
    std::fs::write(&not_pdf, "# Not a PDF").expect("write md");
    let err = core
        .open_pdf_document(&not_pdf, None)
        .expect_err("reject non-pdf");
    assert!(matches!(err, CoreError::UnsupportedFormat(_)));

    // Closing the PDF frees the handle so further renders fail cleanly
    core.close_pdf_document(&doc.doc_id);
    assert!(core.render_pdf_page(&doc.doc_id, 0, 800).is_err());
}

#[test]
fn password_protected_pdf_prompts_rejects_wrong_password_and_unlocks_on_valid_entry() {
    let data_dir = TempDir::new().expect("temp data dir");
    let docs_dir = TempDir::new().expect("temp docs dir");
    let core = AppCore::new(data_dir.path().to_path_buf()).expect("init core");

    let pdf_path = docs_dir.path().join("confidential.pdf");
    write_test_pdf(
        &pdf_path,
        &[PageSpec::letter(vec!["Top Secret Jazz Charter".to_string()])],
        Some("blue-note-42"),
    );

    // 1. Opening without a password requests one without recording recent
    let prompt = core
        .open_pdf_document(&pdf_path, None)
        .expect("password required response");
    assert_eq!(
        prompt,
        OpenPdfResponse::PasswordRequired {
            path: pdf_path.to_string_lossy().to_string(),
            title: "confidential.pdf".to_string(),
            incorrect_password: false,
        }
    );
    assert!(core.list_recent_documents().expect("recent").is_empty());

    // 2. Retrying with a wrong password flags incorrect_password = true
    let wrong = core
        .open_pdf_document(&pdf_path, Some("wrong-password"))
        .expect("incorrect password response");
    assert_eq!(
        wrong,
        OpenPdfResponse::PasswordRequired {
            path: pdf_path.to_string_lossy().to_string(),
            title: "confidential.pdf".to_string(),
            incorrect_password: true,
        }
    );

    // 3. Retrying with the valid password unlocks, records recent, and renders cleanly
    let unlocked = core
        .open_pdf_document(&pdf_path, Some("blue-note-42"))
        .expect("unlock pdf");
    let doc = match unlocked {
        OpenPdfResponse::Opened { document } => document,
        other => panic!("expected Opened, got {other:?}"),
    };
    assert_eq!(doc.page_count, 1);

    let rendered = core
        .render_pdf_page(&doc.doc_id, 0, 612)
        .expect("render unlocked page");
    assert!(rendered.png_bytes.starts_with(b"\x89PNG\r\n\x1a\n"));
    let recent = core.list_recent_documents().expect("recent after unlock");
    assert_eq!(recent.len(), 1);
    assert_eq!(recent[0].title, "confidential.pdf");
}

#[test]
fn searches_text_across_pdf_pages_with_normalized_bounding_boxes() {
    let data_dir = TempDir::new().expect("temp data dir");
    let docs_dir = TempDir::new().expect("temp docs dir");
    let core = AppCore::new(data_dir.path().to_path_buf()).expect("init core");

    let pdf_path = docs_dir.path().join("searchable.pdf");
    write_test_pdf(
        &pdf_path,
        &[
            PageSpec::letter(vec![
                "JazzDocs makes PDF reading effortless.".to_string(),
                "Simple jazz rhythm on page one.".to_string(),
            ]),
            PageSpec::letter(vec![
                "Nothing matching here.".to_string(),
            ]),
            PageSpec::letter(vec![
                "Another JAZZ match on page three.".to_string(),
            ]),
        ],
        None,
    );

    let doc = match core
        .open_pdf_document(&pdf_path, None)
        .expect("open searchable pdf")
    {
        OpenPdfResponse::Opened { document } => document,
        other => panic!("expected Opened, got {other:?}"),
    };

    // Case-insensitive search finds all 3 occurrences across pages 0 and 2
    let insensitive = core
        .search_pdf_document(&doc.doc_id, "jazz", false)
        .expect("case-insensitive search");
    assert_eq!(insensitive.len(), 3);
    assert_eq!(insensitive[0].page_index, 0);
    assert_eq!(insensitive[1].page_index, 0);
    assert_eq!(insensitive[2].page_index, 2);

    for m in &insensitive {
        assert!(!m.rects.is_empty(), "each search match must include highlight rects");
        for rect in &m.rects {
            assert!(rect.left >= 0.0 && rect.left < 1.0);
            assert!(rect.top >= 0.0 && rect.top < 1.0);
            assert!(rect.width > 0.0 && rect.left + rect.width <= 1.001);
            assert!(rect.height > 0.0 && rect.top + rect.height <= 1.001);
        }
    }
    // Second match on page 0 is below the first match in top-left screen coordinates
    assert!(insensitive[1].rects[0].top > insensitive[0].rects[0].top);

    // Case-sensitive search finds only exact lowercase "jazz" (1 match on page 0)
    let sensitive = core
        .search_pdf_document(&doc.doc_id, "jazz", true)
        .expect("case-sensitive search");
    assert_eq!(sensitive.len(), 1);
    assert_eq!(sensitive[0].page_index, 0);

    // Empty query returns empty results cleanly
    assert!(core
        .search_pdf_document(&doc.doc_id, "", false)
        .expect("empty search")
        .is_empty());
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
}

#[test]
fn prints_active_pdf_document_through_injectable_desktop_adapter() {
    let data_dir = TempDir::new().expect("temp data dir");
    let docs_dir = TempDir::new().expect("temp docs dir");
    let adapter = Arc::new(RecordingDesktopAdapter::new());
    let core = AppCore::with_desktop_adapter(data_dir.path().to_path_buf(), adapter.clone())
        .expect("init core with recording adapter");

    let pdf_path = docs_dir.path().join("report.pdf");
    write_test_pdf(&pdf_path, &[PageSpec::letter(vec!["Quarterly Report".to_string()])], None);

    let doc = match core
        .open_pdf_document(&pdf_path, None)
        .expect("open pdf")
    {
        OpenPdfResponse::Opened { document } => document,
        other => panic!("expected Opened, got {other:?}"),
    };

    core.print_pdf_document(&doc.doc_id)
        .expect("print active pdf");
    assert_eq!(adapter.printed(), vec![pdf_path]);

    // Closing the document prevents further printing
    core.close_pdf_document(&doc.doc_id);
    assert!(core.print_pdf_document(&doc.doc_id).is_err());
    assert_eq!(adapter.printed().len(), 1);
}

#[test]
fn reads_existing_pdf_bookmark_outline_hierarchy_and_destinations() {
    let data_dir = TempDir::new().expect("temp data dir");
    let docs_dir = TempDir::new().expect("temp docs dir");
    let core = AppCore::new(data_dir.path().to_path_buf()).expect("init core");

    let pdf_path = docs_dir.path().join("outlined.pdf");
    write_test_pdf_with_outlines(
        &pdf_path,
        &[
            PageSpec::letter(vec!["Chapter 1".to_string()]),
            PageSpec::letter(vec!["Section 1.1".to_string()]),
            PageSpec::letter(vec!["Section 1.2".to_string()]),
            PageSpec::letter(vec!["Chapter 2".to_string()]),
        ],
        &[
            OutlineSpec {
                title: "Chapter 1".to_string(),
                page_index: 0,
                y_pt: Some(720.0),
                children: vec![
                    OutlineSpec {
                        title: "Section 1.1".to_string(),
                        page_index: 1,
                        y_pt: Some(600.0),
                        children: vec![],
                    },
                    OutlineSpec {
                        title: "Section 1.2".to_string(),
                        page_index: 2,
                        y_pt: Some(500.0),
                        children: vec![],
                    },
                ],
            },
            OutlineSpec {
                title: "Chapter 2".to_string(),
                page_index: 3,
                y_pt: Some(740.0),
                children: vec![],
            },
        ],
        None,
    );

    let doc = match core
        .open_pdf_document(&pdf_path, None)
        .expect("open outlined pdf")
    {
        OpenPdfResponse::Opened { document } => document,
        other => panic!("expected Opened, got {other:?}"),
    };

    assert_eq!(doc.bookmarks.len(), 2);
    assert_eq!(doc.bookmarks[0].title, "Chapter 1");
    assert_eq!(doc.bookmarks[0].page_index, Some(0));
    assert!((doc.bookmarks[0].y_pt.expect("y_pt") - 720.0).abs() < 0.5);

    assert_eq!(doc.bookmarks[0].children.len(), 2);
    assert_eq!(doc.bookmarks[0].children[0].title, "Section 1.1");
    assert_eq!(doc.bookmarks[0].children[0].page_index, Some(1));
    assert!((doc.bookmarks[0].children[0].y_pt.expect("y_pt") - 600.0).abs() < 0.5);

    assert_eq!(doc.bookmarks[0].children[1].title, "Section 1.2");
    assert_eq!(doc.bookmarks[0].children[1].page_index, Some(2));
    assert!((doc.bookmarks[0].children[1].y_pt.expect("y_pt") - 500.0).abs() < 0.5);

    assert_eq!(doc.bookmarks[1].title, "Chapter 2");
    assert_eq!(doc.bookmarks[1].page_index, Some(3));
    assert!((doc.bookmarks[1].y_pt.expect("y_pt") - 740.0).abs() < 0.5);
    assert!(doc.bookmarks[1].children.is_empty());
}

#[test]
fn embeds_updated_bookmarks_into_pdf_and_verifies_on_reopen_with_pdfium() {
    let data_dir = TempDir::new().expect("temp data dir");
    let docs_dir = TempDir::new().expect("temp docs dir");
    let core = AppCore::new(data_dir.path().to_path_buf()).expect("init core");

    let pdf_path = docs_dir.path().join("editable_bookmarks.pdf");
    write_test_pdf_with_outlines(
        &pdf_path,
        &[
            PageSpec::letter(vec!["Page 1 Content".to_string()]),
            PageSpec::letter(vec!["Page 2 Content".to_string()]),
            PageSpec::letter(vec!["Page 3 Content".to_string()]),
            PageSpec::letter(vec!["Page 4 Content".to_string()]),
        ],
        &[
            OutlineSpec {
                title: "Chapter 1".to_string(),
                page_index: 0,
                y_pt: Some(720.0),
                children: vec![
                    OutlineSpec {
                        title: "Section 1.1".to_string(),
                        page_index: 1,
                        y_pt: Some(600.0),
                        children: vec![],
                    },
                    OutlineSpec {
                        title: "Section 1.2".to_string(),
                        page_index: 2,
                        y_pt: Some(500.0),
                        children: vec![],
                    },
                ],
            },
            OutlineSpec {
                title: "Chapter 2".to_string(),
                page_index: 3,
                y_pt: Some(740.0),
                children: vec![],
            },
        ],
        None,
    );

    let doc = match core
        .open_pdf_document(&pdf_path, None)
        .expect("open pdf")
    {
        OpenPdfResponse::Opened { document } => document,
        other => panic!("expected Opened, got {other:?}"),
    };

    // Reorder Chapter 2 first, rename Section 1.1 with Unicode, delete Section 1.2, add Appendix
    let updated = vec![
        PdfBookmarkItem {
            id: "u-1".to_string(),
            title: "Chapter 2 (Moved First)".to_string(),
            page_index: Some(3),
            y_pt: Some(740.0),
            children: vec![],
        },
        PdfBookmarkItem {
            id: "u-2".to_string(),
            title: "Chapter 1".to_string(),
            page_index: Some(0),
            y_pt: Some(720.0),
            children: vec![PdfBookmarkItem {
                id: "u-3".to_string(),
                title: "Résumé — §1.1".to_string(),
                page_index: Some(1),
                y_pt: Some(412.5),
                children: vec![],
            }],
        },
        PdfBookmarkItem {
            id: "u-4".to_string(),
            title: "Appendix".to_string(),
            page_index: Some(2),
            y_pt: Some(680.0),
            children: vec![],
        },
    ];

    let saved = core
        .save_pdf_bookmarks(&doc.doc_id, &updated)
        .expect("save embedded bookmarks");
    assert_eq!(saved.len(), 3);
    assert_eq!(saved[0].title, "Chapter 2 (Moved First)");

    // Active document remains usable for rendering after atomic save + reload
    let rendered = core
        .render_pdf_page(&doc.doc_id, 0, 612)
        .expect("render after save");
    assert!(rendered.png_bytes.starts_with(b"\x89PNG\r\n\x1a\n"));

    core.close_pdf_document(&doc.doc_id);

    // Reopen fresh with real PDFium and verify standard PDF outline tree round-tripped
    let reopened = match core
        .open_pdf_document(&pdf_path, None)
        .expect("reopen saved pdf")
    {
        OpenPdfResponse::Opened { document } => document,
        other => panic!("expected Opened, got {other:?}"),
    };

    assert_eq!(reopened.bookmarks.len(), 3);
    assert_eq!(reopened.bookmarks[0].title, "Chapter 2 (Moved First)");
    assert_eq!(reopened.bookmarks[0].page_index, Some(3));
    assert!((reopened.bookmarks[0].y_pt.expect("y_pt") - 740.0).abs() < 0.5);

    assert_eq!(reopened.bookmarks[1].title, "Chapter 1");
    assert_eq!(reopened.bookmarks[1].page_index, Some(0));
    assert_eq!(reopened.bookmarks[1].children.len(), 1);
    assert_eq!(reopened.bookmarks[1].children[0].title, "Résumé — §1.1");
    assert_eq!(reopened.bookmarks[1].children[0].page_index, Some(1));
    assert!((reopened.bookmarks[1].children[0].y_pt.expect("y_pt") - 412.5).abs() < 0.5);

    assert_eq!(reopened.bookmarks[2].title, "Appendix");
    assert_eq!(reopened.bookmarks[2].page_index, Some(2));
    assert!((reopened.bookmarks[2].y_pt.expect("y_pt") - 680.0).abs() < 0.5);

    // Clearing all bookmarks removes the outline tree cleanly
    let cleared = core
        .save_pdf_bookmarks(&reopened.doc_id, &[])
        .expect("clear bookmarks");
    assert!(cleared.is_empty());
    core.close_pdf_document(&reopened.doc_id);

    let reopened_empty = match core
        .open_pdf_document(&pdf_path, None)
        .expect("reopen cleared pdf")
    {
        OpenPdfResponse::Opened { document } => document,
        other => panic!("expected Opened, got {other:?}"),
    };
    assert!(reopened_empty.bookmarks.is_empty());
}
