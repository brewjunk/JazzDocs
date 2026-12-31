mod common;
#[path = "common/paths.rs"]
mod paths;

use common::pdf_fixtures::{
    write_test_pdf, write_test_pdf_with_acroform, write_test_pdf_with_form_xobject_text,
    write_test_pdf_with_outlines, write_test_pdf_with_subset_font, ExpectEmbedded, OutlineSpec, PageSpec,
};
use jazzdocs_lib::core::{
    AppCore, CoreError, DocumentKind, OpenPdfResponse, PdfAnnotation, PdfAnnotationKind,
    PdfBookmarkItem, PdfFormFieldKind, PdfImagePlacement, PdfNormalizedPoint, PdfNormalizedRect,
    PdfOverlayData, PdfPageSource, PdfPageSpec, PdfTextEdit, Theme,
};
use paths::canonical_path;
use std::path::Path;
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
        .pdf().render_pdf_page(&doc.doc_id, 0, 1224)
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
        .pdf().render_pdf_page(&doc.doc_id, 519, 800)
        .expect("render page 519");
    assert_eq!(page519.page_index, 519);
    assert_eq!(page519.width, 800);
    assert!(page519.png_bytes.starts_with(b"\x89PNG\r\n\x1a\n"));

    // Switching Theme to Dark Mode must NOT invert or alter PDF Document page colors
    core.set_theme(Theme::Dark).expect("set dark theme");
    let page0_dark = core
        .pdf().render_pdf_page(&doc.doc_id, 0, 1224)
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
    core.pdf().close_pdf_document(&doc.doc_id);
    assert!(core.pdf().render_pdf_page(&doc.doc_id, 0, 800).is_err());
}

#[test]
fn password_protected_pdf_prompts_rejects_wrong_password_and_unlocks_on_valid_entry() {
    let data_dir = TempDir::new().expect("temp data dir");
    let docs_dir = TempDir::new().expect("temp docs dir");
    let core = AppCore::new(data_dir.path().to_path_buf()).expect("init core");

    let pdf_path = canonical_path(&docs_dir).join("confidential.pdf");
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
        .pdf().render_pdf_page(&doc.doc_id, 0, 612)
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
        .pdf().search_pdf_document(&doc.doc_id, "jazz", false)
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
        .pdf().search_pdf_document(&doc.doc_id, "jazz", true)
        .expect("case-sensitive search");
    assert_eq!(sensitive.len(), 1);
    assert_eq!(sensitive[0].page_index, 0);

    // Empty query returns empty results cleanly
    assert!(core
        .pdf().search_pdf_document(&doc.doc_id, "", false)
        .expect("empty search")
        .is_empty());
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
                title: "RÃ©sumÃ© â€” Â§1.1".to_string(),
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
        .pdf()
        .embed_pdf_document(
            &doc.doc_id,
            PdfOverlayData {
                bookmarks: updated,
                ..Default::default()
            },
        )
        .expect_embedded("save embedded bookmarks")
        .bookmarks;
    assert_eq!(saved.len(), 3);
    assert_eq!(saved[0].title, "Chapter 2 (Moved First)");

    // Active document remains usable for rendering after atomic save + reload
    let rendered = core
        .pdf().render_pdf_page(&doc.doc_id, 0, 612)
        .expect("render after save");
    assert!(rendered.png_bytes.starts_with(b"\x89PNG\r\n\x1a\n"));

    core.pdf().close_pdf_document(&doc.doc_id);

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
    assert_eq!(reopened.bookmarks[1].children[0].title, "RÃ©sumÃ© â€” Â§1.1");
    assert_eq!(reopened.bookmarks[1].children[0].page_index, Some(1));
    assert!((reopened.bookmarks[1].children[0].y_pt.expect("y_pt") - 412.5).abs() < 0.5);

    assert_eq!(reopened.bookmarks[2].title, "Appendix");
    assert_eq!(reopened.bookmarks[2].page_index, Some(2));
    assert!((reopened.bookmarks[2].y_pt.expect("y_pt") - 680.0).abs() < 0.5);

    // Clearing all bookmarks removes the outline tree cleanly
    let cleared = core
        .pdf()
        .embed_pdf_document(&reopened.doc_id, PdfOverlayData::default())
        .expect_embedded("clear bookmarks")
        .bookmarks;
    assert!(cleared.is_empty());
    core.pdf().close_pdf_document(&reopened.doc_id);

    let reopened_empty = match core
        .open_pdf_document(&pdf_path, None)
        .expect("reopen cleared pdf")
    {
        OpenPdfResponse::Opened { document } => document,
        other => panic!("expected Opened, got {other:?}"),
    };
    assert!(reopened_empty.bookmarks.is_empty());
}

#[test]
fn extracts_selectable_text_spans_with_normalized_bounds_for_pdf_pages() {
    let data_dir = TempDir::new().expect("temp data dir");
    let docs_dir = TempDir::new().expect("temp docs dir");
    let core = AppCore::new(data_dir.path().to_path_buf()).expect("init core");

    let pdf_path = docs_dir.path().join("selectable.pdf");
    write_test_pdf(
        &pdf_path,
        &[PageSpec::letter(vec![
            "First selectable paragraph.".to_string(),
            "Second line for highlight markup.".to_string(),
        ])],
        None,
    );

    let doc = match core
        .open_pdf_document(&pdf_path, None)
        .expect("open selectable pdf")
    {
        OpenPdfResponse::Opened { document } => document,
        other => panic!("expected Opened, got {other:?}"),
    };

    let spans = core
        .pdf().get_pdf_page_text(&doc.doc_id, 0)
        .expect("get page 0 text spans");
    assert!(!spans.is_empty(), "page text spans should be extracted");

    let combined: String = spans.iter().map(|s| s.text.as_str()).collect::<Vec<_>>().join(" ");
    assert!(combined.contains("First selectable paragraph."));
    assert!(combined.contains("Second line for highlight markup."));

    for span in &spans {
        assert!(span.rect.left >= 0.0 && span.rect.left < 1.0);
        assert!(span.rect.top >= 0.0 && span.rect.top < 1.0);
        assert!(span.rect.width > 0.0 && span.rect.left + span.rect.width <= 1.001);
        assert!(span.rect.height > 0.0 && span.rect.top + span.rect.height <= 1.001);
    }

    assert!(core.pdf().get_pdf_page_text(&doc.doc_id, 99).is_err());
}

#[test]
fn embeds_text_markup_and_dual_mode_notes_and_verifies_on_reopen_with_pdfium() {
    let data_dir = TempDir::new().expect("temp data dir");
    let docs_dir = TempDir::new().expect("temp docs dir");
    let core = AppCore::new(data_dir.path().to_path_buf()).expect("init core");

    let pdf_path = docs_dir.path().join("annotated.pdf");
    write_test_pdf(
        &pdf_path,
        &[
            PageSpec::letter(vec![
                "Important passage to highlight.".to_string(),
                "Sentence to underline cleanly.".to_string(),
                "Outdated line to strike through.".to_string(),
            ]),
            PageSpec::letter(vec!["Second page diagram caption.".to_string()]),
        ],
        None,
    );

    let doc = match core
        .open_pdf_document(&pdf_path, None)
        .expect("open pdf for annotation")
    {
        OpenPdfResponse::Opened { document } => document,
        other => panic!("expected Opened, got {other:?}"),
    };
    assert!(doc.annotations.is_empty());

    // Locate real text coordinates on page 0 via search so quad points sit on real text
    let highlight_match = core
        .pdf().search_pdf_document(&doc.doc_id, "Important passage", false)
        .expect("search highlight");
    let underline_match = core
        .pdf().search_pdf_document(&doc.doc_id, "underline cleanly", false)
        .expect("search underline");
    let strike_match = core
        .pdf().search_pdf_document(&doc.doc_id, "Outdated line", false)
        .expect("search strikeout");

    let annotations = vec![
        PdfAnnotation {
            id: "ann-hl-1".to_string(),
            kind: PdfAnnotationKind::Highlight,
            page_index: 0,
            rects: highlight_match[0].rects.clone(),
            color: "#A8D5BA".to_string(),
            quoted_text: "Important passage".to_string(),
            note: "Key thesis â€” verify citation.".to_string(),
            ink_strokes: Vec::new(),
            stroke_width: None,
            opacity: None,
            font_size: None,
            text_rotation: 0,
        },
        PdfAnnotation {
            id: "ann-ul-1".to_string(),
            kind: PdfAnnotationKind::Underline,
            page_index: 0,
            rects: underline_match[0].rects.clone(),
            color: "#3B82F6".to_string(),
            quoted_text: "underline cleanly".to_string(),
            note: String::new(),
            ink_strokes: Vec::new(),
            stroke_width: None,
            opacity: None,
            font_size: None,
            text_rotation: 0,
        },
        PdfAnnotation {
            id: "ann-st-1".to_string(),
            kind: PdfAnnotationKind::Strikethrough,
            page_index: 0,
            rects: strike_match[0].rects.clone(),
            color: "#DC2626".to_string(),
            quoted_text: "Outdated line".to_string(),
            note: String::new(),
            ink_strokes: Vec::new(),
            stroke_width: None,
            opacity: None,
            font_size: None,
            text_rotation: 0,
        },
        PdfAnnotation {
            id: "ann-note-1".to_string(),
            kind: PdfAnnotationKind::Note,
            page_index: 1,
            rects: vec![PdfNormalizedRect {
                left: 0.42,
                top: 0.35,
                width: 0.03,
                height: 0.03,
            }],
            color: "#F4D06F".to_string(),
            quoted_text: String::new(),
            note: "Standalone margin note â€” check figure 2.".to_string(),
            ink_strokes: Vec::new(),
            stroke_width: None,
            opacity: None,
            font_size: None,
            text_rotation: 0,
        },
    ];

    let saved = core
        .pdf()
        .embed_pdf_document(
            &doc.doc_id,
            PdfOverlayData {
                annotations,
                ..Default::default()
            },
        )
        .expect_embedded("embed annotations into pdf")
        .annotations;
    assert_eq!(saved.len(), 4);

    // Active handle remains renderable after atomic save + reload
    let rendered = core
        .pdf().render_pdf_page(&doc.doc_id, 0, 612)
        .expect("render after annotation save");
    assert!(rendered.png_bytes.starts_with(b"\x89PNG\r\n\x1a\n"));

    core.pdf().close_pdf_document(&doc.doc_id);

    // Reopen fresh with real PDFium and verify all 4 standard PDF annotations round-tripped
    let reopened = match core
        .open_pdf_document(&pdf_path, None)
        .expect("reopen annotated pdf")
    {
        OpenPdfResponse::Opened { document } => document,
        other => panic!("expected Opened, got {other:?}"),
    };

    assert_eq!(reopened.annotations.len(), 4);

    let hl = reopened
        .annotations
        .iter()
        .find(|a| a.kind == PdfAnnotationKind::Highlight)
        .expect("highlight annotation");
    assert_eq!(hl.page_index, 0);
    assert_eq!(hl.color, "#A8D5BA");
    assert_eq!(hl.note, "Key thesis â€” verify citation.");
    assert!(!hl.rects.is_empty());
    assert!(
        hl.quoted_text.contains("Important"),
        "expected PDFium to extract underlying highlight text, got: {:?}",
        hl.quoted_text
    );

    let ul = reopened
        .annotations
        .iter()
        .find(|a| a.kind == PdfAnnotationKind::Underline)
        .expect("underline annotation");
    assert_eq!(ul.page_index, 0);
    assert_eq!(ul.color, "#3B82F6");
    assert!(!ul.rects.is_empty());

    let st = reopened
        .annotations
        .iter()
        .find(|a| a.kind == PdfAnnotationKind::Strikethrough)
        .expect("strikethrough annotation");
    assert_eq!(st.page_index, 0);
    assert_eq!(st.color, "#DC2626");
    assert!(!st.rects.is_empty());

    let note = reopened
        .annotations
        .iter()
        .find(|a| a.kind == PdfAnnotationKind::Note)
        .expect("standalone note annotation");
    assert_eq!(note.page_index, 1);
    assert_eq!(note.color, "#F4D06F");
    assert_eq!(note.note, "Standalone margin note â€” check figure 2.");
    assert!((note.rects[0].left - 0.42).abs() < 0.02);
    assert!((note.rects[0].top - 0.35).abs() < 0.02);

    // Deleting annotations and re-saving removes them from the PDF
    let remaining = vec![note.clone()];
    let after_delete = core
        .pdf()
        .embed_pdf_document(
            &reopened.doc_id,
            PdfOverlayData {
                annotations: remaining,
                ..Default::default()
            },
        )
        .expect_embedded("save after deleting annotations")
        .annotations;
    assert_eq!(after_delete.len(), 1);
    core.pdf().close_pdf_document(&reopened.doc_id);

    let reopened_after_delete = match core
        .open_pdf_document(&pdf_path, None)
        .expect("reopen after delete")
    {
        OpenPdfResponse::Opened { document } => document,
        other => panic!("expected Opened, got {other:?}"),
    };
    assert_eq!(reopened_after_delete.annotations.len(), 1);
    assert_eq!(reopened_after_delete.annotations[0].kind, PdfAnnotationKind::Note);
}

#[test]
fn embeds_text_box_and_freehand_ink_annotations_and_verifies_on_reopen_with_pdfium() {
    let data_dir = TempDir::new().expect("temp data dir");
    let docs_dir = TempDir::new().expect("temp docs dir");
    let core = AppCore::new(data_dir.path().to_path_buf()).expect("init core");

    let pdf_path = docs_dir.path().join("freeform.pdf");
    write_test_pdf(
        &pdf_path,
        &[
            PageSpec::letter(vec!["Page 1 architecture overview.".to_string()]),
            PageSpec::letter(vec!["Page 2 sketch area.".to_string()]),
        ],
        None,
    );

    let doc = match core
        .open_pdf_document(&pdf_path, None)
        .expect("open pdf for freeform annotations")
    {
        OpenPdfResponse::Opened { document } => document,
        other => panic!("expected Opened, got {other:?}"),
    };
    assert!(doc.annotations.is_empty());

    let annotations = vec![
        PdfAnnotation {
            id: "ann-tb-1".to_string(),
            kind: PdfAnnotationKind::TextBox,
            page_index: 0,
            rects: vec![PdfNormalizedRect {
                left: 0.15,
                top: 0.20,
                width: 0.35,
                height: 0.12,
            }],
            color: "#1D4ED8".to_string(),
            quoted_text: String::new(),
            note: "Callout â€” check latency budget".to_string(),
            ink_strokes: Vec::new(),
            stroke_width: None,
            opacity: None,
            font_size: Some(14.0),
            text_rotation: 0,
        },
        PdfAnnotation {
            id: "ann-ink-1".to_string(),
            kind: PdfAnnotationKind::Ink,
            page_index: 1,
            rects: vec![PdfNormalizedRect {
                left: 0.20,
                top: 0.30,
                width: 0.40,
                height: 0.25,
            }],
            color: "#DC2626".to_string(),
            quoted_text: String::new(),
            note: String::new(),
            ink_strokes: vec![vec![
                PdfNormalizedPoint { x: 0.20, y: 0.30 },
                PdfNormalizedPoint { x: 0.35, y: 0.42 },
                PdfNormalizedPoint { x: 0.60, y: 0.55 },
            ]],
            stroke_width: Some(3.5),
            opacity: None,
            font_size: None,
            text_rotation: 0,
        },
    ];

    let saved = core
        .pdf()
        .embed_pdf_document(
            &doc.doc_id,
            PdfOverlayData {
                annotations,
                ..Default::default()
            },
        )
        .expect_embedded("embed text box and ink annotations")
        .annotations;
    assert_eq!(saved.len(), 2);

    core.pdf().close_pdf_document(&doc.doc_id);

    // Reopen fresh with real PDFium and verify standard FreeText and Ink annotations round-tripped
    let reopened = match core
        .open_pdf_document(&pdf_path, None)
        .expect("reopen freeform pdf")
    {
        OpenPdfResponse::Opened { document } => document,
        other => panic!("expected Opened, got {other:?}"),
    };

    assert_eq!(reopened.annotations.len(), 2);

    let tb = reopened
        .annotations
        .iter()
        .find(|a| a.kind == PdfAnnotationKind::TextBox)
        .expect("text box annotation");
    assert_eq!(tb.page_index, 0);
    assert_eq!(tb.color, "#1D4ED8");
    assert_eq!(tb.note, "Callout â€” check latency budget");
    assert_eq!(tb.rects.len(), 1);
    assert!((tb.rects[0].left - 0.15).abs() < 0.01);
    assert!((tb.rects[0].top - 0.20).abs() < 0.01);
    assert!((tb.rects[0].width - 0.35).abs() < 0.01);
    assert!((tb.rects[0].height - 0.12).abs() < 0.01);
    assert!((tb.font_size.unwrap_or(0.0) - 14.0).abs() < 0.5);

    let ink = reopened
        .annotations
        .iter()
        .find(|a| a.kind == PdfAnnotationKind::Ink)
        .expect("ink annotation");
    assert_eq!(ink.page_index, 1);
    assert_eq!(ink.color, "#DC2626");
    assert_eq!(ink.ink_strokes.len(), 1);
    assert_eq!(ink.ink_strokes[0].len(), 3);
    assert!((ink.ink_strokes[0][0].x - 0.20).abs() < 0.01);
    assert!((ink.ink_strokes[0][0].y - 0.30).abs() < 0.01);
    assert!((ink.ink_strokes[0][2].x - 0.60).abs() < 0.01);
    assert!((ink.ink_strokes[0][2].y - 0.55).abs() < 0.01);
    assert!((ink.stroke_width.unwrap_or(0.0) - 3.5).abs() < 0.25);

    // Move/resize/edit Text Box and delete Ink stroke, then verify round-trip
    let mut moved_tb = tb.clone();
    moved_tb.rects = vec![PdfNormalizedRect {
        left: 0.40,
        top: 0.50,
        width: 0.45,
        height: 0.18,
    }];
    moved_tb.note = "Moved & resized callout".to_string();

    let after_edit = core
        .pdf()
        .embed_pdf_document(
            &reopened.doc_id,
            PdfOverlayData {
                annotations: vec![moved_tb],
                ..Default::default()
            },
        )
        .expect_embedded("save updated text box and deleted ink")
        .annotations;
    assert_eq!(after_edit.len(), 1);
    core.pdf().close_pdf_document(&reopened.doc_id);

    let reopened_after = match core
        .open_pdf_document(&pdf_path, None)
        .expect("reopen after update")
    {
        OpenPdfResponse::Opened { document } => document,
        other => panic!("expected Opened, got {other:?}"),
    };
    assert_eq!(reopened_after.annotations.len(), 1);
    let updated_tb = &reopened_after.annotations[0];
    assert_eq!(updated_tb.kind, PdfAnnotationKind::TextBox);
    assert_eq!(updated_tb.note, "Moved & resized callout");
    assert!((updated_tb.rects[0].left - 0.40).abs() < 0.01);
    assert!((updated_tb.rects[0].top - 0.50).abs() < 0.01);
    assert!((updated_tb.rects[0].width - 0.45).abs() < 0.01);
    assert!((updated_tb.rects[0].height - 0.18).abs() < 0.01);
}

#[test]
fn applies_page_rotations_reorder_delete_insert_and_persists_via_pdfium_round_trip() {
    let data_dir = TempDir::new().expect("temp data dir");
    let docs_dir = TempDir::new().expect("temp docs dir");
    let core = AppCore::new(data_dir.path().to_path_buf()).expect("init core");

    let pdf_path = docs_dir.path().join("organize.pdf");
    write_test_pdf(
        &pdf_path,
        &[
            PageSpec::letter(vec!["Alpha Page Content".to_string()]),
            PageSpec::letter(vec!["Beta Page Content".to_string()]),
            PageSpec::letter(vec!["Gamma Page Content".to_string()]),
        ],
        None,
    );

    let doc = match core
        .open_pdf_document(&pdf_path, None)
        .expect("open pdf for page operations")
    {
        OpenPdfResponse::Opened { document } => document,
        other => panic!("expected Opened, got {other:?}"),
    };
    assert_eq!(doc.page_count, 3);
    assert_eq!(doc.pages[0].rotation_degrees, 0);

    // Reject empty page plan (cannot delete all pages)
    assert!(core.pdf().apply_pdf_page_plan(&doc.doc_id, &[]).is_err());

    let original_plan = vec![
        PdfPageSpec {
            source: PdfPageSource::Original { page_index: 0 },
            rotation_delta: 0,
        },
        PdfPageSpec {
            source: PdfPageSource::Original { page_index: 1 },
            rotation_delta: 0,
        },
        PdfPageSpec {
            source: PdfPageSource::Original { page_index: 2 },
            rotation_delta: 0,
        },
    ];

    // Reorder Gamma first (rotated 90Â° CW), insert blank Letter page, keep Alpha (rotated 180Â°), delete Beta
    let edited_plan = vec![
        PdfPageSpec {
            source: PdfPageSource::Original { page_index: 2 },
            rotation_delta: 90,
        },
        PdfPageSpec {
            source: PdfPageSource::Blank {
                width_pt: 612.0,
                height_pt: 792.0,
            },
            rotation_delta: 0,
        },
        PdfPageSpec {
            source: PdfPageSource::Original { page_index: 0 },
            rotation_delta: 180,
        },
    ];

    let live_pages = core
        .pdf().apply_pdf_page_plan(&doc.doc_id, &edited_plan)
        .expect("apply edited page plan");
    assert_eq!(live_pages.len(), 3);
    assert_eq!(live_pages[0].rotation_degrees, 90);
    assert!(
        live_pages[0].width_pt > live_pages[0].height_pt,
        "90-degree rotated Letter page should report landscape dimensions"
    );
    assert_eq!(live_pages[1].rotation_degrees, 0);
    assert_eq!(live_pages[2].rotation_degrees, 180);

    // Live rendering reflects rotated landscape aspect ratio on page 0
    let rendered0 = core
        .pdf().render_pdf_page(&doc.doc_id, 0, 792)
        .expect("render rotated page 0");
    assert!(rendered0.width > rendered0.height);

    // Undo back to original plan restores deleted Beta page intact
    let undone_pages = core
        .pdf().apply_pdf_page_plan(&doc.doc_id, &original_plan)
        .expect("undo page plan");
    assert_eq!(undone_pages.len(), 3);
    assert_eq!(undone_pages[0].rotation_degrees, 0);
    let beta_spans = core
        .pdf().get_pdf_page_text(&doc.doc_id, 1)
        .expect("read restored beta page");
    assert!(
        beta_spans.iter().any(|s| s.text.contains("Beta Page")),
        "undo must restore deleted page content"
    );

    // Redo edited plan and save to disk via PDFium
    core.pdf().apply_pdf_page_plan(&doc.doc_id, &edited_plan)
        .expect("redo edited page plan");
    let saved_pages = core
        .pdf()
        .embed_pdf_document(
            &doc.doc_id,
            PdfOverlayData {
                page_specs: Some(edited_plan.clone()),
                ..Default::default()
            },
        )
        .expect_embedded("save updated page structure")
        .pages;
    assert_eq!(saved_pages.len(), 3);
    assert_eq!(saved_pages[0].rotation_degrees, 90);
    assert_eq!(saved_pages[2].rotation_degrees, 180);

    core.pdf().close_pdf_document(&doc.doc_id);

    // Reopen fresh with real PDFium and verify round-trip page counts, rotations, and content
    let reopened = match core
        .open_pdf_document(&pdf_path, None)
        .expect("reopen saved pdf")
    {
        OpenPdfResponse::Opened { document } => document,
        other => panic!("expected Opened, got {other:?}"),
    };
    assert_eq!(reopened.page_count, 3);
    assert_eq!(reopened.pages[0].rotation_degrees, 90);
    assert!(reopened.pages[0].width_pt > reopened.pages[0].height_pt);
    assert_eq!(reopened.pages[1].rotation_degrees, 0);
    assert_eq!(reopened.pages[2].rotation_degrees, 180);

    let p0_text = core
        .pdf().get_pdf_page_text(&reopened.doc_id, 0)
        .expect("page 0 text");
    assert!(p0_text.iter().any(|s| s.text.contains("Gamma Page")));

    let p1_text = core
        .pdf().get_pdf_page_text(&reopened.doc_id, 1)
        .expect("blank page 1 text");
    assert!(p1_text.is_empty(), "inserted blank page should have no text");

    let p2_text = core
        .pdf().get_pdf_page_text(&reopened.doc_id, 2)
        .expect("page 2 text");
    assert!(p2_text.iter().any(|s| s.text.contains("Alpha Page")));

    core.pdf().close_pdf_document(&reopened.doc_id);
}

#[test]
fn merges_external_pdf_and_extracts_selected_pages_to_new_pdf_via_pdfium() {
    let data_dir = TempDir::new().expect("temp data dir");
    let docs_dir = TempDir::new().expect("temp docs dir");
    let core = AppCore::new(data_dir.path().to_path_buf()).expect("init core");

    let main_path = docs_dir.path().join("main.pdf");
    write_test_pdf(
        &main_path,
        &[
            PageSpec::letter(vec!["Main Page One".to_string()]),
            PageSpec::letter(vec!["Main Page Two".to_string()]),
        ],
        None,
    );

    let appendix_path = docs_dir.path().join("appendix.pdf");
    write_test_pdf(
        &appendix_path,
        &[
            PageSpec::letter(vec!["Appendix Alpha".to_string()]),
            PageSpec::letter(vec!["Appendix Beta".to_string()]),
        ],
        None,
    );

    let inspected = core
        .pdf().inspect_pdf_pages(&appendix_path)
        .expect("inspect appendix pages");
    assert_eq!(inspected.len(), 2);

    let doc = match core
        .open_pdf_document(&main_path, None)
        .expect("open main pdf")
    {
        OpenPdfResponse::Opened { document } => document,
        other => panic!("expected Opened, got {other:?}"),
    };

    let appendix_str = appendix_path.to_string_lossy().to_string();
    let merged_plan = vec![
        PdfPageSpec {
            source: PdfPageSource::Original { page_index: 0 },
            rotation_delta: 0,
        },
        PdfPageSpec {
            source: PdfPageSource::External {
                path: appendix_str.clone(),
                page_index: 0,
            },
            rotation_delta: 270,
        },
        PdfPageSpec {
            source: PdfPageSource::External {
                path: appendix_str,
                page_index: 1,
            },
            rotation_delta: 0,
        },
        PdfPageSpec {
            source: PdfPageSource::Original { page_index: 1 },
            rotation_delta: 0,
        },
    ];

    let merged_pages = core
        .pdf().apply_pdf_page_plan(&doc.doc_id, &merged_plan)
        .expect("apply merged plan");
    assert_eq!(merged_pages.len(), 4);
    assert_eq!(merged_pages[1].rotation_degrees, 270);

    // Extract selected pages [0, 1, 3] (Main One, rotated Appendix Alpha, Main Two) into a new PDF
    let extracted_path = docs_dir.path().join("excerpt.pdf");
    core.pdf().extract_pdf_pages(&doc.doc_id, &[0, 1, 3], &extracted_path)
        .expect("extract selected pages");

    // Persist the merged active document too
    core.pdf()
        .embed_pdf_document(
            &doc.doc_id,
            PdfOverlayData {
                page_specs: Some(merged_plan.clone()),
                ..Default::default()
            },
        )
        .expect_embedded("save merged document");
    core.pdf().close_pdf_document(&doc.doc_id);

    // Verify merged document on reopen via PDFium
    let reopened_main = match core
        .open_pdf_document(&main_path, None)
        .expect("reopen merged main pdf")
    {
        OpenPdfResponse::Opened { document } => document,
        other => panic!("expected Opened, got {other:?}"),
    };
    assert_eq!(reopened_main.page_count, 4);
    assert_eq!(reopened_main.pages[1].rotation_degrees, 270);
    assert!(core
        .pdf().get_pdf_page_text(&reopened_main.doc_id, 1)
        .expect("page 1 text")
        .iter()
        .any(|s| s.text.contains("Appendix Alpha")));
    assert!(core
        .pdf().get_pdf_page_text(&reopened_main.doc_id, 2)
        .expect("page 2 text")
        .iter()
        .any(|s| s.text.contains("Appendix Beta")));
    core.pdf().close_pdf_document(&reopened_main.doc_id);

    // Verify extracted PDF on open via PDFium
    let reopened_excerpt = match core
        .open_pdf_document(&extracted_path, None)
        .expect("open extracted pdf")
    {
        OpenPdfResponse::Opened { document } => document,
        other => panic!("expected Opened, got {other:?}"),
    };
    assert_eq!(reopened_excerpt.page_count, 3);
    assert_eq!(reopened_excerpt.pages[0].rotation_degrees, 0);
    assert_eq!(reopened_excerpt.pages[1].rotation_degrees, 270);
    assert_eq!(reopened_excerpt.pages[2].rotation_degrees, 0);
    assert!(core
        .pdf().get_pdf_page_text(&reopened_excerpt.doc_id, 0)
        .expect("excerpt page 0")
        .iter()
        .any(|s| s.text.contains("Main Page One")));
    assert!(core
        .pdf().get_pdf_page_text(&reopened_excerpt.doc_id, 1)
        .expect("excerpt page 1")
        .iter()
        .any(|s| s.text.contains("Appendix Alpha")));
    assert!(core
        .pdf().get_pdf_page_text(&reopened_excerpt.doc_id, 2)
        .expect("excerpt page 2")
        .iter()
        .any(|s| s.text.contains("Main Page Two")));
    core.pdf().close_pdf_document(&reopened_excerpt.doc_id);
}

#[test]
fn edits_existing_text_blocks_in_place_with_subset_font_fallback_and_persists_via_pdfium() {
    let data_dir = TempDir::new().expect("temp data dir");
    let docs_dir = TempDir::new().expect("temp docs dir");
    let core = AppCore::new(data_dir.path().to_path_buf()).expect("init core");

    let pdf_path = docs_dir.path().join("editable_text.pdf");
    write_test_pdf_with_subset_font(
        &pdf_path,
        "Original Standard Heading",
        "Original Subsetted Paragraph",
    );

    let doc = match core
        .open_pdf_document(&pdf_path, None)
        .expect("open pdf with subset font")
    {
        OpenPdfResponse::Opened { document } => document,
        other => panic!("expected Opened, got {other:?}"),
    };

    let blocks = core
        .pdf().get_pdf_page_text_blocks(&doc.doc_id, 0)
        .expect("read page text blocks");
    assert_eq!(blocks.len(), 2);

    let std_block = blocks
        .iter()
        .find(|b| b.text.contains("Original Standard Heading"))
        .expect("standard font block");
    assert!(!std_block.is_subset_font);

    let sub_block = blocks
        .iter()
        .find(|b| b.text.contains("Original Subsetted Paragraph"))
        .expect("subset font block");
    assert!(sub_block.is_subset_font);
    assert_eq!(sub_block.fallback_font, "Times-Bold");

    // Apply live in-place text edits
    let edits = vec![
        PdfTextEdit {
            page_index: 0,
            object_index: std_block.object_index,
            text: "Updated Standard Heading".to_string(),
            original_text: None,
        },
        PdfTextEdit {
            page_index: 0,
            object_index: sub_block.object_index,
            text: "Updated With Fallback Font".to_string(),
            original_text: None,
        },
    ];
    core.pdf().apply_pdf_text_edits(&doc.doc_id, &edits)
        .expect("apply live text edits");

    let live_text: String = core
        .pdf().get_pdf_page_text(&doc.doc_id, 0)
        .expect("live text")
        .into_iter()
        .map(|s| s.text)
        .collect::<Vec<_>>()
        .join(" ");
    assert!(live_text.contains("Updated Standard Heading"));
    assert!(live_text.contains("Updated With Fallback Font"));

    // Re-reading text blocks after subsetted replacement must preserve base object_index values
    let blocks_after_edit = core
        .pdf().get_pdf_page_text_blocks(&doc.doc_id, 0)
        .expect("re-read text blocks after edit");
    let sub_after_edit = blocks_after_edit
        .iter()
        .find(|b| b.object_index == sub_block.object_index)
        .expect("subset block keeps stable object_index");
    assert_eq!(sub_after_edit.text, "Updated With Fallback Font");

    // Undo back to empty edits restores the original base text cleanly
    core.pdf().apply_pdf_text_edits(&doc.doc_id, &[])
        .expect("undo live text edits");
    let restored_text: String = core
        .pdf().get_pdf_page_text(&doc.doc_id, 0)
        .expect("restored text")
        .into_iter()
        .map(|s| s.text)
        .collect::<Vec<_>>()
        .join(" ");
    assert!(restored_text.contains("Original Standard Heading"));
    assert!(restored_text.contains("Original Subsetted Paragraph"));

    // Re-apply and save into the .pdf
    core.pdf()
        .embed_pdf_document(
            &doc.doc_id,
            PdfOverlayData {
                text_edits: edits.clone(),
                ..Default::default()
            },
        )
        .expect_embedded("save text edits");
    core.pdf().close_pdf_document(&doc.doc_id);

    // Reopen via real PDFium and verify persisted text
    let reopened = match core
        .open_pdf_document(&pdf_path, None)
        .expect("reopen edited pdf")
    {
        OpenPdfResponse::Opened { document } => document,
        other => panic!("expected Opened, got {other:?}"),
    };
    let persisted_text: String = core
        .pdf().get_pdf_page_text(&reopened.doc_id, 0)
        .expect("persisted text")
        .into_iter()
        .map(|s| s.text)
        .collect::<Vec<_>>()
        .join(" ");
    assert!(persisted_text.contains("Updated Standard Heading"));
    assert!(persisted_text.contains("Updated With Fallback Font"));
    assert!(!persisted_text.contains("Original Standard Heading"));
    assert!(!persisted_text.contains("Original Subsetted Paragraph"));
    core.pdf().close_pdf_document(&reopened.doc_id);
}

#[test]
fn text_edits_applied_again_after_a_page_plan_are_in_search_and_extracted_pages() {
    let data_dir = TempDir::new().expect("temp data dir");
    let docs_dir = TempDir::new().expect("temp docs dir");
    let core = AppCore::new(data_dir.path().to_path_buf()).expect("init core");
    let pdf_path = docs_dir.path().join("undo_page_operation.pdf");
    write_test_pdf_with_subset_font(&pdf_path, "Original Heading", "Original Paragraph");
    let open = |path: &Path| match core.open_pdf_document(path, None).expect("open pdf") {
        OpenPdfResponse::Opened { document } => document.doc_id,
        other => panic!("expected Opened, got {other:?}"),
    };
    let doc_id = open(&pdf_path);
    let matches = |doc_id: &str| {
        let found = core.pdf().search_pdf_document(doc_id, "Revised", false);
        found.expect("search").len()
    };
    let blocks = core.pdf().get_pdf_page_text_blocks(&doc_id, 0).expect("text blocks");
    let heading = blocks.iter().find(|b| b.text.contains("Heading")).expect("heading");
    let edits = [PdfTextEdit {
        page_index: 0,
        object_index: heading.object_index,
        text: "Revised Heading".to_string(),
        original_text: None,
    }];
    let plan = |rotation_delta| {
        [PdfPageSpec { source: PdfPageSource::Original { page_index: 0 }, rotation_delta }]
    };

    core.pdf().apply_pdf_text_edits(&doc_id, &edits).expect("edit text");
    core.pdf().apply_pdf_page_plan(&doc_id, &plan(90)).expect("rotate");
    core.pdf().apply_pdf_page_plan(&doc_id, &plan(0)).expect("undo the rotation");
    // The app has to apply the text edits again after every page plan.
    assert_eq!(matches(&doc_id), 0);
    core.pdf().apply_pdf_text_edits(&doc_id, &edits).expect("edit text again");
    assert_eq!(matches(&doc_id), 1);

    let extracted_path = docs_dir.path().join("extracted.pdf");
    core.pdf().extract_pdf_pages(&doc_id, &[0], &extracted_path).expect("extract");
    let extracted_id = open(&extracted_path);
    assert_eq!(matches(&extracted_id), 1);
    core.pdf().close_pdf_document(&extracted_id);
    core.pdf().close_pdf_document(&doc_id);
}

#[test]
fn inserts_images_onto_pdf_pages_and_persists_via_pdfium_round_trip() {
    let data_dir = TempDir::new().expect("temp data dir");
    let docs_dir = TempDir::new().expect("temp docs dir");
    let core = AppCore::new(data_dir.path().to_path_buf()).expect("init core");

    let pdf_path = docs_dir.path().join("image_target.pdf");
    write_test_pdf(
        &pdf_path,
        &[PageSpec::letter(vec!["Signature Page".to_string()])],
        None,
    );

    // Write a solid red 24x24 PNG signature graphic on disk
    let img_path = docs_dir.path().join("signature.png");
    let img = image::RgbaImage::from_pixel(24, 24, image::Rgba([220, 20, 30, 255]));
    img.save(&img_path).expect("save signature png");

    let data_url = core
        .pdf().read_image_as_data_url(&img_path)
        .expect("read image as data url");
    assert!(data_url.starts_with("data:image/png;base64,"));

    let doc = match core
        .open_pdf_document(&pdf_path, None)
        .expect("open pdf")
    {
        OpenPdfResponse::Opened { document } => document,
        other => panic!("expected Opened, got {other:?}"),
    };

    let placement = PdfImagePlacement {
        id: "img-1".to_string(),
        rotation: 0,
        page_index: 0,
        rect: PdfNormalizedRect {
            left: 0.25,
            top: 0.4,
            width: 0.3,
            height: 0.2,
        },
        image_data_url: data_url,
    };

    core.pdf()
        .embed_pdf_document(
            &doc.doc_id,
            PdfOverlayData {
                images: vec![placement],
                ..Default::default()
            },
        )
        .expect_embedded("save image placement");
    core.pdf().close_pdf_document(&doc.doc_id);

    // Reopen via real PDFium and verify rendered pixels inside the placed image rect are red
    let reopened = match core
        .open_pdf_document(&pdf_path, None)
        .expect("reopen pdf with image")
    {
        OpenPdfResponse::Opened { document } => document,
        other => panic!("expected Opened, got {other:?}"),
    };
    let rendered = core
        .pdf().render_pdf_page(&reopened.doc_id, 0, 612)
        .expect("render page 0 with image");
    let rgba = image::load_from_memory(&rendered.png_bytes)
        .expect("decode rendered page")
        .to_rgba8();
    // Center of rect (left=0.25..0.55 => x=0.40, top=0.40..0.60 => y=0.50)
    let cx = (rgba.width() as f32 * 0.40) as u32;
    let cy = (rgba.height() as f32 * 0.50) as u32;
    let pixel = rgba.get_pixel(cx, cy).0;
    assert!(
        pixel[0] > 180 && pixel[1] < 60 && pixel[2] < 60,
        "expected red signature pixel at ({cx},{cy}), got {pixel:?}"
    );
    core.pdf().close_pdf_document(&reopened.doc_id);
}

#[test]
fn reads_and_persists_acroform_text_checkbox_radio_and_select_fields_via_pdfium_round_trip() {
    let data_dir = TempDir::new().expect("temp data dir");
    let docs_dir = TempDir::new().expect("temp docs dir");
    let core = AppCore::new(data_dir.path().to_path_buf()).expect("init core");

    let pdf_path = docs_dir.path().join("acroform.pdf");
    write_test_pdf_with_acroform(&pdf_path);

    let doc = match core
        .open_pdf_document(&pdf_path, None)
        .expect("open acroform pdf")
    {
        OpenPdfResponse::Opened { document } => document,
        other => panic!("expected Opened, got {other:?}"),
    };

    assert_eq!(doc.form_fields.len(), 5);

    let text_field = doc
        .form_fields
        .iter()
        .find(|f| f.name == "full_name")
        .expect("text field");
    assert_eq!(text_field.kind, PdfFormFieldKind::Text);
    assert_eq!(text_field.value, "Initial Name");

    let checkbox = doc
        .form_fields
        .iter()
        .find(|f| f.name == "agree_terms")
        .expect("checkbox field");
    assert_eq!(checkbox.kind, PdfFormFieldKind::Checkbox);
    assert!(!checkbox.checked);

    let radios: Vec<_> = doc
        .form_fields
        .iter()
        .filter(|f| f.name == "plan_tier")
        .collect();
    assert_eq!(radios.len(), 2);
    assert!(radios.iter().all(|r| r.kind == PdfFormFieldKind::Radio));
    assert_eq!(radios.iter().filter(|r| r.checked).count(), 1);

    let select = doc
        .form_fields
        .iter()
        .find(|f| f.name == "country")
        .expect("select field");
    assert_eq!(select.kind, PdfFormFieldKind::Select);
    assert_eq!(select.value, "USA");
    assert_eq!(select.options, vec!["USA", "Canada", "Japan"]);

    // Fill all four field kinds
    let mut updated = doc.form_fields.clone();
    for field in &mut updated {
        match field.name.as_str() {
            "full_name" => field.value = "Miles Davis".to_string(),
            "agree_terms" => field.checked = true,
            "plan_tier" => {
                field.checked = field.export_value == "Pro";
            }
            "country" => field.value = "Japan".to_string(),
            _ => {}
        }
    }

    let saved_fields = core
        .pdf()
        .embed_pdf_document(
            &doc.doc_id,
            PdfOverlayData {
                form_fields: updated,
                ..Default::default()
            },
        )
        .expect_embedded("save acroform edits")
        .form_fields;
    assert_eq!(saved_fields.len(), 5);
    core.pdf().close_pdf_document(&doc.doc_id);

    // Reopen via real PDFium and verify all persisted AcroForm values
    let reopened = match core
        .open_pdf_document(&pdf_path, None)
        .expect("reopen acroform pdf")
    {
        OpenPdfResponse::Opened { document } => document,
        other => panic!("expected Opened, got {other:?}"),
    };

    let text_after = reopened
        .form_fields
        .iter()
        .find(|f| f.name == "full_name")
        .expect("reopened text field");
    assert_eq!(text_after.value, "Miles Davis");

    let checkbox_after = reopened
        .form_fields
        .iter()
        .find(|f| f.name == "agree_terms")
        .expect("reopened checkbox");
    assert!(checkbox_after.checked);

    let basic_after = reopened
        .form_fields
        .iter()
        .find(|f| f.name == "plan_tier" && f.export_value == "Basic")
        .expect("reopened basic radio");
    let pro_after = reopened
        .form_fields
        .iter()
        .find(|f| f.name == "plan_tier" && f.export_value == "Pro")
        .expect("reopened pro radio");
    assert!(!basic_after.checked);
    assert!(pro_after.checked);

    let select_after = reopened
        .form_fields
        .iter()
        .find(|f| f.name == "country")
        .expect("reopened select");
    assert_eq!(select_after.value, "Japan");

    core.pdf().close_pdf_document(&reopened.doc_id);
}

#[test]
fn saves_pdf_overlay_without_mutating_source_and_auto_reloads_on_reopen() {
    let data_dir = TempDir::new().expect("temp data dir");
    let docs_dir = TempDir::new().expect("temp docs dir");
    let core = AppCore::new(data_dir.path().to_path_buf()).expect("init core");

    let pdf_path = docs_dir.path().join("contract.pdf");
    write_test_pdf(
        &pdf_path,
        &[
            PageSpec::letter(vec!["Original Clause Alpha".to_string()]),
            PageSpec::letter(vec!["Appendix Beta".to_string()]),
        ],
        None,
    );
    let original_bytes = std::fs::read(&pdf_path).expect("read original pdf bytes");

    let doc = match core
        .open_pdf_document(&pdf_path, None)
        .expect("open pdf")
    {
        OpenPdfResponse::Opened { document } => document,
        other => panic!("expected Opened, got {other:?}"),
    };
    assert!(doc.overlay.is_none());

    // Locate text block for in-place text edit
    let blocks = core
        .pdf().get_pdf_page_text_blocks(&doc.doc_id, 0)
        .expect("read page 0 text blocks");
    let target_block = blocks
        .iter()
        .find(|b| b.text.contains("Original Clause Alpha"))
        .expect("find target text block");

    let overlay_bookmarks = vec![PdfBookmarkItem {
        id: "bm-1".to_string(),
        title: "Key Clause".to_string(),
        page_index: Some(0),
        y_pt: Some(720.0),
        children: vec![],
    }];
    let overlay_annotations = vec![
        PdfAnnotation {
            id: "ann-1".to_string(),
            kind: PdfAnnotationKind::Highlight,
            page_index: 0,
            rects: vec![PdfNormalizedRect {
                left: 0.1,
                top: 0.1,
                width: 0.35,
                height: 0.04,
            }],
            color: "#F4D06F".to_string(),
            quoted_text: "Original Clause Alpha".to_string(),
            note: "Review with legal".to_string(),
            ink_strokes: vec![],
            stroke_width: None,
            opacity: None,
            font_size: None,
            text_rotation: 0,
        },
        PdfAnnotation {
            id: "ann-2".to_string(),
            kind: PdfAnnotationKind::Note,
            page_index: 1,
            rects: vec![PdfNormalizedRect {
                left: 0.5,
                top: 0.25,
                width: 0.04,
                height: 0.04,
            }],
            color: "#93C5FD".to_string(),
            quoted_text: String::new(),
            note: "Standalone margin note".to_string(),
            ink_strokes: vec![],
            stroke_width: None,
            opacity: None,
            font_size: None,
            text_rotation: 0,
        },
    ];
    let overlay_page_specs = vec![
        PdfPageSpec {
            source: PdfPageSource::Original { page_index: 0 },
            rotation_delta: 90,
        },
        PdfPageSpec {
            source: PdfPageSource::Original { page_index: 1 },
            rotation_delta: 0,
        },
    ];
    let overlay_text_edits = vec![PdfTextEdit {
        page_index: 0,
        object_index: target_block.object_index,
        text: "Revised Clause Gamma".to_string(),
        original_text: None,
    }];
    let overlay_images = vec![PdfImagePlacement {
        id: "img-1".to_string(),
        rotation: 0,
        page_index: 0,
        rect: PdfNormalizedRect {
            left: 0.2,
            top: 0.5,
            width: 0.15,
            height: 0.1,
        },
        image_data_url:
            "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
                .to_string(),
    }];

    let saved_overlay = core
        .pdf().save_pdf_overlay(
            &doc.doc_id,
            PdfOverlayData {
                overlay_mode: true,
                bookmarks: overlay_bookmarks.clone(),
                annotations: overlay_annotations.clone(),
                page_specs: Some(overlay_page_specs.clone()),
                text_edits: overlay_text_edits.clone(),
                images: overlay_images.clone(),
                form_fields: vec![],
            },
        )
        .expect("save pdf overlay");

    assert!(saved_overlay.data.overlay_mode);
    assert!(!saved_overlay.hash_mismatch);
    assert_eq!(saved_overlay.source_sha256, saved_overlay.saved_sha256);
    assert_eq!(saved_overlay.source_sha256.len(), 64);

    // Source PDF bytes on disk MUST remain completely untouched
    let bytes_after_overlay = std::fs::read(&pdf_path).expect("read pdf bytes after overlay");
    assert_eq!(
        original_bytes, bytes_after_overlay,
        "Saving a PDF Overlay must never mutate source .pdf bytes on disk"
    );

    core.pdf().close_pdf_document(&doc.doc_id);

    // Reopen the PDF Document and verify the PDF Overlay auto-reloads everything
    let reopened = match core
        .open_pdf_document(&pdf_path, None)
        .expect("reopen pdf with overlay")
    {
        OpenPdfResponse::Opened { document } => document,
        other => panic!("expected Opened, got {other:?}"),
    };

    let restored_overlay = reopened
        .overlay
        .as_ref()
        .expect("overlay should be restored on reopen");
    assert!(restored_overlay.data.overlay_mode);
    assert!(!restored_overlay.hash_mismatch);
    assert_eq!(reopened.bookmarks.len(), 1);
    assert_eq!(reopened.bookmarks[0].title, "Key Clause");
    assert_eq!(reopened.annotations.len(), 2);
    assert_eq!(reopened.annotations[0].note, "Review with legal");
    assert_eq!(reopened.annotations[1].note, "Standalone margin note");
    assert_eq!(restored_overlay.data.images.len(), 1);
    assert_eq!(restored_overlay.data.text_edits.len(), 1);
    assert_eq!(reopened.pages[0].rotation_degrees, 90);

    // Live PDFium document reflects the restored overlaid text edit
    let matches = core
        .pdf().search_pdf_document(&reopened.doc_id, "Revised Clause Gamma", true)
        .expect("search overlaid text");
    assert_eq!(matches.len(), 1);
    assert_eq!(matches[0].page_index, 0);

    core.pdf().close_pdf_document(&reopened.doc_id);
}

#[test]
fn embeds_pdf_overlay_into_source_and_saves_embedded_copy_without_mutating_original() {
    let data_dir = TempDir::new().expect("temp data dir");
    let clean_data_dir = TempDir::new().expect("clean data dir");
    let docs_dir = TempDir::new().expect("temp docs dir");
    let core = AppCore::new(data_dir.path().to_path_buf()).expect("init core");
    let clean_core = AppCore::new(clean_data_dir.path().to_path_buf()).expect("init clean core");

    let pdf_path = docs_dir.path().join("proposal.pdf");
    let copy_path = docs_dir.path().join("proposal-copy.pdf");
    write_test_pdf(
        &pdf_path,
        &[
            PageSpec::letter(vec!["Draft Heading One".to_string()]),
            PageSpec::letter(vec!["Second Page Body".to_string()]),
        ],
        None,
    );
    let original_bytes = std::fs::read(&pdf_path).expect("read original bytes");

    let doc = match core.open_pdf_document(&pdf_path, None).expect("open pdf") {
        OpenPdfResponse::Opened { document } => document,
        other => panic!("expected Opened, got {other:?}"),
    };
    let blocks = core
        .pdf().get_pdf_page_text_blocks(&doc.doc_id, 0)
        .expect("get text blocks");
    let target_block = blocks
        .iter()
        .find(|b| b.text.contains("Draft Heading One"))
        .expect("find target text block");

    let overlay_data = PdfOverlayData {
        overlay_mode: true,
        bookmarks: vec![PdfBookmarkItem {
            id: "bm-1".to_string(),
            title: "Approved Section".to_string(),
            page_index: Some(0),
            y_pt: Some(700.0),
            children: vec![],
        }],
        annotations: vec![PdfAnnotation {
            id: "ann-1".to_string(),
            kind: PdfAnnotationKind::Highlight,
            page_index: 0,
            rects: vec![PdfNormalizedRect {
                left: 0.1,
                top: 0.1,
                width: 0.3,
                height: 0.04,
            }],
            color: "#F4D06F".to_string(),
            quoted_text: "Draft Heading One".to_string(),
            note: "Ready to embed".to_string(),
            ink_strokes: vec![],
            stroke_width: None,
            opacity: None,
            font_size: None,
            text_rotation: 0,
        }],
        page_specs: Some(vec![
            PdfPageSpec {
                source: PdfPageSource::Original { page_index: 0 },
                rotation_delta: 90,
            },
            PdfPageSpec {
                source: PdfPageSource::Original { page_index: 1 },
                rotation_delta: 0,
            },
        ]),
        text_edits: vec![PdfTextEdit {
            page_index: 0,
            object_index: target_block.object_index,
            text: "Final Heading One".to_string(),
            original_text: None,
        }],
        images: vec![PdfImagePlacement {
            id: "img-1".to_string(),
            rotation: 0,
            page_index: 0,
            rect: PdfNormalizedRect {
                left: 0.2,
                top: 0.5,
                width: 0.15,
                height: 0.1,
            },
            image_data_url:
                "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
                    .to_string(),
        }],
        form_fields: vec![],
    };

    core.pdf().save_pdf_overlay(&doc.doc_id, overlay_data.clone())
        .expect("save overlay");

    // Save a Copy rejects overwriting the currently open source PDF
    let overwrite_err = core
        .pdf().save_pdf_copy(&doc.doc_id, &pdf_path, overlay_data.clone())
        .expect_err("save_pdf_copy must reject overwriting the original source PDF");
    assert!(matches!(overwrite_err, CoreError::Pdf(_)));

    // 1. Save a Copy writes an embedded copy to a new path without altering the original
    core.pdf().save_pdf_copy(&doc.doc_id, &copy_path, overlay_data.clone())
        .expect("save pdf copy");
    assert_eq!(
        original_bytes,
        std::fs::read(&pdf_path).expect("read original after copy"),
        "Save a Copy must leave the original PDF untouched"
    );

    let opened_copy = match clean_core
        .open_pdf_document(&copy_path, None)
        .expect("open copy in clean core")
    {
        OpenPdfResponse::Opened { document } => document,
        other => panic!("expected Opened, got {other:?}"),
    };
    assert!(opened_copy.overlay.is_none());
    assert_eq!(opened_copy.bookmarks.len(), 1);
    assert_eq!(opened_copy.bookmarks[0].title, "Approved Section");
    assert_eq!(opened_copy.annotations.len(), 1);
    assert_eq!(opened_copy.annotations[0].note, "Ready to embed");
    assert_eq!(opened_copy.pages[0].rotation_degrees, 90);
    let copy_matches = clean_core
        .pdf().search_pdf_document(&opened_copy.doc_id, "Final Heading One", true)
        .expect("search copy text");
    assert_eq!(copy_matches.len(), 1);
    clean_core.pdf().close_pdf_document(&opened_copy.doc_id);

    // 2. Embed into PDF bakes the overlay into the source PDF and clears the stale overlay
    let embedded_doc = core
        .pdf()
        .embed_pdf_document(&doc.doc_id, overlay_data)
        .expect_embedded("embed pdf overlay");
    assert!(embedded_doc.overlay.is_none());
    assert_eq!(embedded_doc.bookmarks.len(), 1);
    assert_eq!(embedded_doc.annotations.len(), 1);
    assert_eq!(embedded_doc.pages[0].rotation_degrees, 90);
    assert_ne!(
        original_bytes,
        std::fs::read(&pdf_path).expect("read embedded source bytes"),
        "Embed into PDF must update the source .pdf on disk"
    );
    core.pdf().close_pdf_document(&doc.doc_id);

    // Reopening in the SAME core must see no stale overlay and all embedded structures
    let reopened = match core
        .open_pdf_document(&pdf_path, None)
        .expect("reopen embedded pdf")
    {
        OpenPdfResponse::Opened { document } => document,
        other => panic!("expected Opened, got {other:?}"),
    };
    assert!(
        reopened.overlay.is_none(),
        "Embed into PDF must clear the stale overlay"
    );
    assert_eq!(reopened.bookmarks.len(), 1);
    assert_eq!(reopened.bookmarks[0].title, "Approved Section");
    assert_eq!(reopened.annotations.len(), 1);
    assert_eq!(reopened.annotations[0].note, "Ready to embed");
    assert_eq!(reopened.pages[0].rotation_degrees, 90);
    let source_matches = core
        .pdf().search_pdf_document(&reopened.doc_id, "Final Heading One", true)
        .expect("search embedded source text");
    assert_eq!(source_matches.len(), 1);
    core.pdf().close_pdf_document(&reopened.doc_id);
}

#[test]
fn detects_external_pdf_hash_mismatch_on_open_and_poll_with_keep_copy_and_clear_resolutions() {
    let data_dir = TempDir::new().expect("temp data dir");
    let clean_data_dir = TempDir::new().expect("clean data dir");
    let docs_dir = TempDir::new().expect("temp docs dir");
    let core = AppCore::new(data_dir.path().to_path_buf()).expect("init core");
    let clean_core = AppCore::new(clean_data_dir.path().to_path_buf()).expect("init clean core");

    let pdf_path = docs_dir.path().join("report.pdf");
    let conflict_copy_path = docs_dir.path().join("report-conflict-copy.pdf");
    write_test_pdf(
        &pdf_path,
        &[PageSpec::letter(vec!["Version One Content".to_string()])],
        None,
    );

    // Open and save a PDF Overlay
    let doc = match core.open_pdf_document(&pdf_path, None).expect("open pdf") {
        OpenPdfResponse::Opened { document } => document,
        other => panic!("expected Opened, got {other:?}"),
    };
    let overlay_data = PdfOverlayData {
        overlay_mode: true,
        bookmarks: vec![PdfBookmarkItem {
            id: "bm-1".to_string(),
            title: "My Overlay Bookmark".to_string(),
            page_index: Some(0),
            y_pt: Some(720.0),
            children: vec![],
        }],
        annotations: vec![PdfAnnotation {
            id: "ann-1".to_string(),
            kind: PdfAnnotationKind::Note,
            page_index: 0,
            rects: vec![PdfNormalizedRect {
                left: 0.3,
                top: 0.3,
                width: 0.04,
                height: 0.04,
            }],
            color: "#F4D06F".to_string(),
            quoted_text: String::new(),
            note: "Important external-conflict note".to_string(),
            ink_strokes: vec![],
            stroke_width: None,
            opacity: None,
            font_size: None,
            text_rotation: 0,
        }],
        page_specs: None,
        text_edits: vec![],
        images: vec![],
        form_fields: vec![],
    };
    let saved = core
        .pdf().save_pdf_overlay(&doc.doc_id, overlay_data.clone())
        .expect("save overlay");
    assert!(!saved.hash_mismatch);
    assert!(core.pdf().poll_external_pdf_changes().is_empty());

    // Close PDF, modify the source .pdf externally, and reopen -> must detect SHA-256 mismatch
    core.pdf().close_pdf_document(&doc.doc_id);
    write_test_pdf(
        &pdf_path,
        &[PageSpec::letter(vec!["Version Two External Edit".to_string()])],
        None,
    );
    let external_bytes = std::fs::read(&pdf_path).expect("read externally modified pdf");

    let reopened = match core
        .open_pdf_document(&pdf_path, None)
        .expect("reopen externally modified pdf")
    {
        OpenPdfResponse::Opened { document } => document,
        other => panic!("expected Opened, got {other:?}"),
    };
    let conflict_overlay = reopened
        .overlay
        .as_ref()
        .expect("overlay must NOT be silently dropped on hash mismatch");
    assert!(
        conflict_overlay.hash_mismatch,
        "external modification must set hash_mismatch = true"
    );
    assert_ne!(
        conflict_overlay.source_sha256,
        conflict_overlay.saved_sha256
    );
    assert_eq!(reopened.annotations.len(), 1);
    assert_eq!(
        reopened.annotations[0].note,
        "Important external-conflict note"
    );
    assert_eq!(reopened.bookmarks.len(), 1);

    // Resolution A: Embed to Copy writes an embedded copy without modifying the externally-edited source
    core.pdf().save_pdf_copy(&reopened.doc_id, &conflict_copy_path, overlay_data.clone())
        .expect("embed to copy");
    assert_eq!(
        external_bytes,
        std::fs::read(&pdf_path).expect("source unchanged after embed to copy")
    );
    let opened_copy = match clean_core
        .open_pdf_document(&conflict_copy_path, None)
        .expect("open conflict copy")
    {
        OpenPdfResponse::Opened { document } => document,
        other => panic!("expected Opened, got {other:?}"),
    };
    assert_eq!(opened_copy.annotations.len(), 1);
    assert_eq!(opened_copy.bookmarks.len(), 1);
    clean_core.pdf().close_pdf_document(&opened_copy.doc_id);

    // Resolution B: Keep Overlay reloads the externally modified PDF and rebinds the overlay SHA-256
    let kept_doc = core
        .pdf().keep_pdf_overlay(&reopened.doc_id, overlay_data.clone())
        .expect("keep overlay");
    let kept_overlay = kept_doc.overlay.as_ref().expect("kept overlay snapshot");
    assert!(!kept_overlay.hash_mismatch);
    assert_eq!(kept_overlay.source_sha256, kept_overlay.saved_sha256);

    // Live polling: modifying the file while open detects external change via poll_external_pdf_changes
    write_test_pdf(
        &pdf_path,
        &[PageSpec::letter(vec!["Version Three Live External Edit".to_string()])],
        None,
    );
    let external_changes = core.pdf().poll_external_pdf_changes();
    assert_eq!(external_changes.len(), 1);
    assert_eq!(external_changes[0].doc_id, reopened.doc_id);
    // Subsequent poll with no new file change does not re-emit
    assert!(core.pdf().poll_external_pdf_changes().is_empty());

    // Keep Overlay after live external edit reloads PDFium so the live document reflects Version Three
    let kept_live = core
        .pdf().keep_pdf_overlay(&reopened.doc_id, overlay_data.clone())
        .expect("keep overlay after live edit");
    assert!(!kept_live.overlay.as_ref().expect("overlay").hash_mismatch);
    let live_matches = core
        .pdf().search_pdf_document(&reopened.doc_id, "Version Three Live External Edit", true)
        .expect("search live reloaded text");
    assert_eq!(live_matches.len(), 1);

    // Resolution C: Clear Overlay removes the local overlay and reloads clean source PDF from disk
    let cleared_doc = core
        .pdf().clear_pdf_overlay(&reopened.doc_id)
        .expect("clear pdf overlay");
    assert!(cleared_doc.overlay.is_none());
    assert!(cleared_doc.annotations.is_empty());
    assert!(cleared_doc.bookmarks.is_empty());
    let matches = core
        .pdf().search_pdf_document(&cleared_doc.doc_id, "Version Three Live External Edit", true)
        .expect("search reloaded pdf");
    assert_eq!(matches.len(), 1);
    core.pdf().close_pdf_document(&reopened.doc_id);

    // Reopening after Clear Overlay confirms no overlay remains
    let reopened_clean = match core
        .open_pdf_document(&pdf_path, None)
        .expect("reopen after clear")
    {
        OpenPdfResponse::Opened { document } => document,
        other => panic!("expected Opened, got {other:?}"),
    };
    assert!(reopened_clean.overlay.is_none());
    assert!(reopened_clean.annotations.is_empty());
    core.pdf().close_pdf_document(&reopened_clean.doc_id);
}

#[test]
fn edits_text_inside_form_xobject_and_multiple_blocks_after_page_rotation() {
    let data_dir = TempDir::new().expect("temp data dir");
    let docs_dir = TempDir::new().expect("temp docs dir");
    let core = AppCore::new(data_dir.path().to_path_buf()).expect("init core");

    // 1. Form XObject text must be discoverable and editable
    let form_pdf = docs_dir.path().join("form_xobj.pdf");
    write_test_pdf_with_form_xobject_text(&form_pdf, "Nested Form Heading");

    let doc = match core
        .open_pdf_document(&form_pdf, None)
        .expect("open form xobject pdf")
    {
        OpenPdfResponse::Opened { document } => document,
        other => panic!("expected Opened, got {other:?}"),
    };

    let blocks = core
        .pdf()
        .get_pdf_page_text_blocks(&doc.doc_id, 0)
        .expect("read form xobject text blocks");
    assert_eq!(blocks.len(), 1, "expected nested Form XObject text block to be discovered");
    assert!(blocks[0].text.contains("Nested Form Heading"));
    // Translated to (72+10=82, 660+20=680) on 612x792 page => left ~0.13, top ~0.12
    assert!(blocks[0].rect.left > 0.10 && blocks[0].rect.left < 0.20);
    assert!(blocks[0].rect.top > 0.08 && blocks[0].rect.top < 0.20);

    let edit = vec![PdfTextEdit {
        page_index: 0,
        object_index: blocks[0].object_index,
        text: "Edited Form Heading".to_string(),
        original_text: None,
    }];
    core.pdf()
        .apply_pdf_text_edits(&doc.doc_id, &edit)
        .expect("apply edit to form xobject text");

    let live_text: String = core
        .pdf()
        .get_pdf_page_text(&doc.doc_id, 0)
        .expect("live text")
        .into_iter()
        .map(|s| s.text)
        .collect::<Vec<_>>()
        .join(" ");
    assert!(
        live_text.contains("Edited Form Heading"),
        "expected edited form text, got: {live_text}"
    );

    core.pdf()
        .embed_pdf_document(
            &doc.doc_id,
            PdfOverlayData {
                text_edits: edit,
                ..Default::default()
            },
        )
        .expect_embedded("embed form xobject text edit");
    core.pdf().close_pdf_document(&doc.doc_id);

    let reopened = match core
        .open_pdf_document(&form_pdf, None)
        .expect("reopen edited form pdf")
    {
        OpenPdfResponse::Opened { document } => document,
        other => panic!("expected Opened, got {other:?}"),
    };
    let persisted_text: String = core
        .pdf()
        .get_pdf_page_text(&reopened.doc_id, 0)
        .expect("persisted text")
        .into_iter()
        .map(|s| s.text)
        .collect::<Vec<_>>()
        .join(" ");
    assert!(persisted_text.contains("Edited Form Heading"));
    core.pdf().close_pdf_document(&reopened.doc_id);

    // 2. Multiple sequential text edits after applying a page rotation keep stable object_index
    let rotated_pdf = docs_dir.path().join("rotated_text.pdf");
    write_test_pdf_with_subset_font(&rotated_pdf, "First Rotated Block", "Second Subset Block");
    let rdoc = match core
        .open_pdf_document(&rotated_pdf, None)
        .expect("open rotated pdf")
    {
        OpenPdfResponse::Opened { document } => document,
        other => panic!("expected Opened, got {other:?}"),
    };

    core.pdf()
        .apply_pdf_page_plan(
            &rdoc.doc_id,
            &[PdfPageSpec {
                source: PdfPageSource::Original { page_index: 0 },
                rotation_delta: 90,
            }],
        )
        .expect("rotate page 90");

    let rblocks1 = core
        .pdf()
        .get_pdf_page_text_blocks(&rdoc.doc_id, 0)
        .expect("read blocks after rotate");
    assert_eq!(rblocks1.len(), 2);

    // Edit block 1 (subset font — triggers remove + append!)
    let edit1 = vec![PdfTextEdit {
        page_index: 0,
        object_index: rblocks1[1].object_index,
        text: "Subset Edited Once".to_string(),
        original_text: None,
    }];
    core.pdf()
        .apply_pdf_text_edits(&rdoc.doc_id, &edit1)
        .expect("apply first edit on rotated page");

    // Re-read blocks: indices must remain identical to rblocks1
    let rblocks2 = core
        .pdf()
        .get_pdf_page_text_blocks(&rdoc.doc_id, 0)
        .expect("re-read blocks after first edit");
    assert_eq!(rblocks2[0].object_index, rblocks1[0].object_index);
    assert_eq!(rblocks2[1].object_index, rblocks1[1].object_index);
    assert_eq!(rblocks2[1].text, "Subset Edited Once");

    // Apply second edit on block 0 alongside edit 1
    let edit2 = vec![
        edit1[0].clone(),
        PdfTextEdit {
            page_index: 0,
            object_index: rblocks2[0].object_index,
            text: "Standard Edited Twice".to_string(),
            original_text: None,
        },
    ];
    core.pdf()
        .apply_pdf_text_edits(&rdoc.doc_id, &edit2)
        .expect("apply second edit on rotated page");
    let live_rot_text: String = core
        .pdf()
        .get_pdf_page_text(&rdoc.doc_id, 0)
        .expect("live rotated text")
        .into_iter()
        .map(|s| s.text)
        .collect::<Vec<_>>()
        .join(" ");
    assert!(live_rot_text.contains("Subset Edited Once"));
    assert!(live_rot_text.contains("Standard Edited Twice"));
    core.pdf().close_pdf_document(&rdoc.doc_id);
}

#[test]
fn rejects_malformed_and_oversized_dimension_pdfs_gracefully_without_crashing_worker() {
    let data_dir = TempDir::new().expect("temp data dir");
    let docs_dir = TempDir::new().expect("temp docs dir");
    let core = AppCore::new(data_dir.path().to_path_buf()).expect("init core");

    // 1. Empty 0-byte PDF file
    let empty_pdf = docs_dir.path().join("empty.pdf");
    std::fs::write(&empty_pdf, b"").expect("write empty pdf");
    let empty_err = core
        .open_pdf_document(&empty_pdf, None)
        .expect_err("empty PDF should fail gracefully");
    assert!(
        matches!(empty_err, CoreError::Pdf(ref msg) if msg.to_ascii_lowercase().contains("empty")),
        "expected empty PDF error, got: {empty_err:?}"
    );

    // 2. Corrupted / garbage bytes with .pdf extension
    let garbage_pdf = docs_dir.path().join("corrupt.pdf");
    std::fs::write(&garbage_pdf, b"not a valid pdf file at all 12345").expect("write corrupt pdf");
    let corrupt_err = core
        .open_pdf_document(&garbage_pdf, None)
        .expect_err("corrupt PDF should fail gracefully");
    assert!(matches!(corrupt_err, CoreError::Pdf(_)));

    // 3. Truncated PDF header with broken xref
    let truncated_pdf = docs_dir.path().join("truncated.pdf");
    std::fs::write(&truncated_pdf, b"%PDF-1.7\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R")
        .expect("write truncated pdf");
    let trunc_err = core
        .open_pdf_document(&truncated_pdf, None)
        .expect_err("truncated PDF should fail gracefully");
    assert!(matches!(trunc_err, CoreError::Pdf(_)));

    // 4. Valid PDF structure with 0 pages
    let zero_page_pdf = docs_dir.path().join("zero_pages.pdf");
    {
        let mut doc = lopdf::Document::with_version("1.7");
        let pages_id = doc.new_object_id();
        let mut pages_dict = lopdf::Dictionary::new();
        pages_dict.set("Type", lopdf::Object::Name(b"Pages".to_vec()));
        pages_dict.set("Kids", lopdf::Object::Array(vec![]));
        pages_dict.set("Count", lopdf::Object::Integer(0));
        doc.objects
            .insert(pages_id, lopdf::Object::Dictionary(pages_dict));

        let catalog_id = doc.new_object_id();
        let mut catalog_dict = lopdf::Dictionary::new();
        catalog_dict.set("Type", lopdf::Object::Name(b"Catalog".to_vec()));
        catalog_dict.set("Pages", lopdf::Object::Reference(pages_id));
        doc.objects
            .insert(catalog_id, lopdf::Object::Dictionary(catalog_dict));
        doc.trailer.set("Root", lopdf::Object::Reference(catalog_id));
        doc.save(&zero_page_pdf).expect("save 0-page pdf");
    }
    let zero_err = core
        .open_pdf_document(&zero_page_pdf, None)
        .expect_err("0-page PDF should fail gracefully");
    assert!(
        matches!(zero_err, CoreError::Pdf(ref msg) if msg.contains("no pages")),
        "expected no pages error, got: {zero_err:?}"
    );

    // 5. PDF with oversized page dimensions (> 14,400 pt PDF spec maximum)
    let huge_dim_pdf = docs_dir.path().join("huge_page.pdf");
    write_test_pdf(
        &huge_dim_pdf,
        &[PageSpec {
            width_pt: 50_000.0,
            height_pt: 50_000.0,
            lines: vec!["Oversized page".to_string()],
        }],
        None,
    );
    let dim_err = core
        .open_pdf_document(&huge_dim_pdf, None)
        .expect_err("oversized page dimension PDF should fail gracefully");
    assert!(
        matches!(dim_err, CoreError::Pdf(ref msg) if msg.contains("dimensions")),
        "expected invalid dimensions error, got: {dim_err:?}"
    );

    // 6. Worker remains healthy and opens/renders a valid PDF immediately afterwards
    let valid_pdf = docs_dir.path().join("healthy.pdf");
    write_test_pdf(
        &valid_pdf,
        &[PageSpec::letter(vec!["Still Healthy".to_string()])],
        None,
    );
    let opened = core
        .open_pdf_document(&valid_pdf, None)
        .expect("worker should remain healthy after malformed PDFs");
    let doc = match opened {
        OpenPdfResponse::Opened { document } => document,
        other => panic!("expected Opened, got {other:?}"),
    };
    let rendered = core
        .pdf()
        .render_pdf_page(&doc.doc_id, 0, 600)
        .expect("render valid pdf after malformed inputs");
    assert!(rendered.png_bytes.starts_with(b"\x89PNG\r\n\x1a\n"));
    core.pdf().close_pdf_document(&doc.doc_id);
}

#[test]
fn opens_and_renders_action_embedded_pdf_without_executing_javascript_or_launch_actions() {
    let data_dir = TempDir::new().expect("temp data dir");
    let docs_dir = TempDir::new().expect("temp docs dir");
    let core = AppCore::new(data_dir.path().to_path_buf()).expect("init core");

    let pdf_path = docs_dir.path().join("action_embedded.pdf");
    write_test_pdf(
        &pdf_path,
        &[PageSpec::letter(vec!["Untrusted Action PDF".to_string()])],
        None,
    );

    // Inject /OpenAction (JavaScript), /AA (Launch), a Link annotation (/Launch + /URI),
    // and an Outline item whose /A is a /URI action.
    {
        let mut doc = lopdf::Document::load(&pdf_path).expect("load fixture with lopdf");
        let catalog_id = doc
            .trailer
            .get(b"Root")
            .and_then(lopdf::Object::as_reference)
            .expect("catalog ref");
        let first_page_id = *doc.get_pages().values().next().expect("first page");

        let mut js_action = lopdf::Dictionary::new();
        js_action.set("Type", lopdf::Object::Name(b"Action".to_vec()));
        js_action.set("S", lopdf::Object::Name(b"JavaScript".to_vec()));
        js_action.set(
            "JS",
            lopdf::Object::String(
                b"app.alert('xss');".to_vec(),
                lopdf::StringFormat::Literal,
            ),
        );

        let mut launch_action = lopdf::Dictionary::new();
        launch_action.set("Type", lopdf::Object::Name(b"Action".to_vec()));
        launch_action.set("S", lopdf::Object::Name(b"Launch".to_vec()));
        launch_action.set(
            "F",
            lopdf::Object::String(b"calc.exe".to_vec(), lopdf::StringFormat::Literal),
        );

        let mut aa_dict = lopdf::Dictionary::new();
        aa_dict.set("O", lopdf::Object::Dictionary(launch_action.clone()));

        let mut uri_action = lopdf::Dictionary::new();
        uri_action.set("Type", lopdf::Object::Name(b"Action".to_vec()));
        uri_action.set("S", lopdf::Object::Name(b"URI".to_vec()));
        uri_action.set(
            "URI",
            lopdf::Object::String(
                b"https://evil.example/auto".to_vec(),
                lopdf::StringFormat::Literal,
            ),
        );

        let outline_item_id = doc.new_object_id();
        let outlines_root_id = doc.new_object_id();

        let mut item_dict = lopdf::Dictionary::new();
        item_dict.set(
            "Title",
            lopdf::Object::String(b"External Link Bookmark".to_vec(), lopdf::StringFormat::Literal),
        );
        item_dict.set("Parent", lopdf::Object::Reference(outlines_root_id));
        item_dict.set("A", lopdf::Object::Dictionary(uri_action));
        doc.objects
            .insert(outline_item_id, lopdf::Object::Dictionary(item_dict));

        let mut root_outlines = lopdf::Dictionary::new();
        root_outlines.set("Type", lopdf::Object::Name(b"Outlines".to_vec()));
        root_outlines.set("First", lopdf::Object::Reference(outline_item_id));
        root_outlines.set("Last", lopdf::Object::Reference(outline_item_id));
        root_outlines.set("Count", lopdf::Object::Integer(1));
        doc.objects
            .insert(outlines_root_id, lopdf::Object::Dictionary(root_outlines));

        let catalog = doc
            .get_object_mut(catalog_id)
            .and_then(lopdf::Object::as_dict_mut)
            .expect("catalog dict");
        catalog.set("OpenAction", lopdf::Object::Dictionary(js_action));
        catalog.set("AA", lopdf::Object::Dictionary(aa_dict));
        catalog.set("Outlines", lopdf::Object::Reference(outlines_root_id));

        let link_annot_id = doc.new_object_id();
        let mut link_dict = lopdf::Dictionary::new();
        link_dict.set("Type", lopdf::Object::Name(b"Annot".to_vec()));
        link_dict.set("Subtype", lopdf::Object::Name(b"Link".to_vec()));
        link_dict.set(
            "Rect",
            lopdf::Object::Array(vec![
                lopdf::Object::Real(72.0),
                lopdf::Object::Real(700.0),
                lopdf::Object::Real(220.0),
                lopdf::Object::Real(720.0),
            ]),
        );
        link_dict.set("A", lopdf::Object::Dictionary(launch_action));
        doc.objects
            .insert(link_annot_id, lopdf::Object::Dictionary(link_dict));

        let page_dict = doc
            .get_object_mut(first_page_id)
            .and_then(lopdf::Object::as_dict_mut)
            .expect("page dict");
        page_dict.set(
            "Annots",
            lopdf::Object::Array(vec![lopdf::Object::Reference(link_annot_id)]),
        );

        doc.save(&pdf_path).expect("save action-embedded pdf");
    }

    let opened = core
        .open_pdf_document(&pdf_path, None)
        .expect("open action-embedded PDF safely");
    let doc = match opened {
        OpenPdfResponse::Opened { document } => document,
        other => panic!("expected Opened, got {other:?}"),
    };

    assert_eq!(doc.page_count, 1);
    // Bookmark with external /URI action has no local destination and never triggers navigation
    assert_eq!(doc.bookmarks.len(), 1);
    assert_eq!(doc.bookmarks[0].title, "External Link Bookmark");
    assert_eq!(doc.bookmarks[0].page_index, None);

    // Link /Launch annotation is not exposed as an interactive executable action
    assert!(doc.annotations.is_empty());

    let rendered = core
        .pdf()
        .render_pdf_page(&doc.doc_id, 0, 600)
        .expect("render page 0 of action-embedded PDF");
    assert!(rendered.png_bytes.starts_with(b"\x89PNG\r\n\x1a\n"));

    core.pdf().close_pdf_document(&doc.doc_id);
}

#[test]
fn embed_and_extract_reject_readonly_target_without_modifying_it() {
    let data_dir = TempDir::new().expect("temp data dir");
    let docs_dir = TempDir::new().expect("temp docs dir");
    let core = AppCore::new(data_dir.path().to_path_buf()).expect("init core");

    let source_pdf = canonical_path(&docs_dir).join("readonly-source.pdf");
    write_test_pdf(
        &source_pdf,
        &[
            PageSpec::letter(vec!["Page One".to_string()]),
            PageSpec::letter(vec!["Page Two".to_string()]),
        ],
        None,
    );
    let source_bytes_before = std::fs::read(&source_pdf).expect("read source pdf");

    let extract_target = canonical_path(&docs_dir).join("readonly-extract.pdf");
    write_test_pdf(
        &extract_target,
        &[PageSpec::letter(vec!["Original Target".to_string()])],
        None,
    );
    let target_bytes_before = std::fs::read(&extract_target).expect("read extract target");

    let mut source_perms = std::fs::metadata(&source_pdf).expect("source meta").permissions();
    source_perms.set_readonly(true);
    std::fs::set_permissions(&source_pdf, source_perms).expect("set source readonly");

    let mut target_perms = std::fs::metadata(&extract_target).expect("target meta").permissions();
    target_perms.set_readonly(true);
    std::fs::set_permissions(&extract_target, target_perms).expect("set target readonly");

    let opened = core
        .open_pdf_document(&source_pdf, None)
        .expect("open readonly PDF");
    let doc = match opened {
        OpenPdfResponse::Opened { document } => document,
        other => panic!("expected Opened, got {other:?}"),
    };

    let overlay_data = PdfOverlayData {
        bookmarks: vec![PdfBookmarkItem {
            id: "ro-bm-1".to_string(),
            title: "Should not embed into read-only PDF".to_string(),
            page_index: Some(0),
            y_pt: Some(700.0),
            children: Vec::new(),
        }],
        ..PdfOverlayData::default()
    };

    let embed_err = core
        .pdf()
        .embed_pdf_document(&doc.doc_id, overlay_data)
        .expect_err("embedding into a read-only PDF must fail");
    assert!(
        matches!(&embed_err, CoreError::Io(io_err) if io_err.kind() == std::io::ErrorKind::PermissionDenied),
        "expected PermissionDenied for read-only embed, got {embed_err:?}"
    );
    assert_eq!(
        std::fs::read(&source_pdf).expect("re-read source pdf"),
        source_bytes_before,
        "read-only source PDF must remain unchanged"
    );

    let extract_err = core
        .pdf()
        .extract_pdf_pages(&doc.doc_id, &[0], &extract_target)
        .expect_err("extracting over a read-only PDF must fail");
    assert!(
        matches!(&extract_err, CoreError::Io(io_err) if io_err.kind() == std::io::ErrorKind::PermissionDenied),
        "expected PermissionDenied for read-only extract, got {extract_err:?}"
    );
    assert_eq!(
        std::fs::read(&extract_target).expect("re-read extract target"),
        target_bytes_before,
        "read-only extract target PDF must remain unchanged"
    );

    let stray_temps: Vec<_> = std::fs::read_dir(docs_dir.path())
        .expect("read docs dir")
        .filter_map(|e| e.ok())
        .filter(|e| e.file_name().to_string_lossy().ends_with(".tmp"))
        .collect();
    assert!(stray_temps.is_empty(), "no stray .tmp files should remain: {stray_temps:?}");

    core.pdf().close_pdf_document(&doc.doc_id);

    // Restore write permissions so TempDir cleanup succeeds on Windows.
    #[cfg(windows)]
    {
        #[allow(clippy::permissions_set_readonly_false)]
        for path in [&source_pdf, &extract_target] {
            if let Ok(meta) = std::fs::metadata(path) {
                let mut perms = meta.permissions();
                perms.set_readonly(false);
                let _ = std::fs::set_permissions(path, perms);
            }
        }
    }
}

