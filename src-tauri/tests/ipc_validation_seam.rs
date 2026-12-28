use jazzdocs_lib::core::{
    AppCore, CoreError, DocumentKind, PdfOverlayData, PdfPageSource, PdfPageSpec, ShareChannel,
    ShareDocumentRequest,
};
use jazzdocs_lib::desktop::DesktopAdapter;
use jazzdocs_lib::pdf::PrintJob;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use tempfile::tempdir;

#[derive(Default)]
struct RecordingDesktopAdapter {
    opened_urls: Mutex<Vec<String>>,
    revealed_paths: Mutex<Vec<PathBuf>>,
}

impl RecordingDesktopAdapter {
    fn urls(&self) -> Vec<String> {
        self.opened_urls.lock().unwrap().clone()
    }

    fn revealed(&self) -> Vec<PathBuf> {
        self.revealed_paths.lock().unwrap().clone()
    }
}

impl DesktopAdapter for RecordingDesktopAdapter {
    fn print_document(&self, _job: &PrintJob) -> Result<jazzdocs_lib::desktop::PrintOutcome, CoreError> {
        Ok(jazzdocs_lib::desktop::PrintOutcome::Printed)
    }

    fn share_via_default_mail(
        &self,
        _path: &Path,
        _subject: &str,
    ) -> Result<Option<String>, CoreError> {
        Ok(None)
    }

    fn copy_file_to_clipboard(&self, _path: &Path) -> Result<(), CoreError> {
        Ok(())
    }

    fn open_url_in_browser(&self, url: &str) -> Result<(), CoreError> {
        self.opened_urls.lock().unwrap().push(url.to_string());
        Ok(())
    }

    fn open_default_apps_settings(&self) -> Result<(), CoreError> {
        Ok(())
    }

    fn opens_with_jazzdocs(&self, _: &str) -> Result<bool, CoreError> {
        Ok(false)
    }

    fn reveal_in_explorer(&self, path: &Path) -> Result<(), CoreError> {
        self.revealed_paths.lock().unwrap().push(path.to_path_buf());
        Ok(())
    }
}

#[test]
fn open_external_url_allowlists_http_https_mailto_and_blocks_disallowed_schemes() {
    let dir = tempdir().unwrap();
    let adapter = Arc::new(RecordingDesktopAdapter::default());
    let core = AppCore::with_desktop_adapter(dir.path().to_path_buf(), adapter.clone()).unwrap();

    // Allowed safe schemes
    core.open_external_url("https://github.com/brewjunk/JazzDocs")
        .expect("https URL should be allowed");
    core.open_external_url("http://example.com/docs")
        .expect("http URL should be allowed");
    core.open_external_url("mailto:support@jazzdocs.dev?subject=Help")
        .expect("mailto URL should be allowed");
    core.open_external_url("  HTTPS://JAZZDOCS.DEV/guide  ")
        .expect("trimmed uppercase https URL should be allowed");

    assert_eq!(
        adapter.urls(),
        vec![
            "https://github.com/brewjunk/JazzDocs",
            "http://example.com/docs",
            "mailto:support@jazzdocs.dev?subject=Help",
            "HTTPS://JAZZDOCS.DEV/guide",
        ]
    );

    // Disallowed / dangerous schemes and payloads must never reach the desktop adapter
    let disallowed = [
        "file:///C:/Windows/System32/calc.exe",
        "FILE://server/share/evil.exe",
        "javascript:alert(1)",
        "JavaScript:alert(document.domain)",
        "vbscript:msgbox(1)",
        "data:text/html,<script>alert(1)</script>",
        "ms-msdt:/id PCWDiagnostic",
        "ms-settings:defaultapps",
        r"C:\Windows\System32\cmd.exe",
        r"\\server\share\payload.exe",
        "https://example.com/\r\nInjected: 1",
        "https://example.com/\0null",
        "https://",
        "http://",
        "mailto:",
        "   ",
        "",
    ];

    for bad in disallowed {
        let res = core.open_external_url(bad);
        assert!(
            res.is_err(),
            "expected disallowed URL to be rejected: {bad:?}"
        );
    }

    // Adapter should still only contain the 4 allowed URLs
    assert_eq!(adapter.urls().len(), 4);
}

#[test]
fn markdown_and_desktop_commands_reject_path_traversal_and_unexpected_types() {
    let dir = tempdir().unwrap();
    let sub = dir.path().join("nested");
    fs::create_dir_all(&sub).unwrap();

    let valid_md = dir.path().join("notes.md");
    fs::write(&valid_md, "# Hello").unwrap();

    let secret_exe = dir.path().join("payload.exe");
    fs::write(&secret_exe, b"MZ").unwrap();

    let adapter = Arc::new(RecordingDesktopAdapter::default());
    let core = AppCore::with_desktop_adapter(dir.path().join("appdata"), adapter.clone()).unwrap();

    // Path traversal (.. segment) pointing at an existing valid .md file must still be rejected
    let traversal_md = sub.join("..").join("notes.md");
    assert!(
        core.open_markdown_document(&traversal_md).is_err(),
        "open_markdown_document must reject path traversal"
    );
    assert!(
        core.save_markdown_document(&traversal_md, "overwrite").is_err(),
        "save_markdown_document must reject path traversal"
    );
    assert!(
        core.create_markdown_from_template("blank-note", &traversal_md, None, None, true)
            .is_err(),
        "create_markdown_from_template must reject path traversal"
    );

    // Relative paths must be rejected
    assert!(
        core.open_markdown_document(Path::new("notes.md")).is_err(),
        "open_markdown_document must reject relative paths"
    );
    assert!(
        core.save_markdown_document(Path::new("../escape.md"), "x")
            .is_err(),
        "save_markdown_document must reject relative traversal paths"
    );

    // Windows device path and verbatim prefix traversal must be rejected
    assert!(
        core.open_markdown_document(Path::new(r"\\.\CON.md")).is_err(),
        "open_markdown_document must reject Windows device paths"
    );
    assert!(
        core.open_markdown_document(Path::new(r"\\./CON.md")).is_err(),
        "open_markdown_document must reject mixed-separator Windows device paths"
    );
    assert!(
        core.open_markdown_document(Path::new(r"\/?\C:\notes.md")).is_err(),
        "open_markdown_document must reject mixed-separator Windows verbatim paths"
    );
    let verbatim_traversal = format!(r"\\?\{}\..\escaped.md", sub.display());
    assert!(
        core.save_markdown_document(Path::new(&verbatim_traversal), "nope")
            .is_err(),
        "save_markdown_document must reject Windows verbatim prefix traversal"
    );
    assert!(
        core.open_markdown_document(Path::new(r"\\?\GLOBALROOT\Device\Harddisk0\a.md"))
            .is_err(),
        "open_markdown_document must reject Windows verbatim namespace paths"
    );

    // Export / Print Markdown must reject traversal in source_path and output_path
    let traversal_pdf = sub.join("..").join("out.pdf");
    assert!(
        core.export_markdown_to_pdf("# hi", None, &traversal_pdf)
            .is_err(),
        "export_markdown_to_pdf must reject traversal output_path"
    );
    assert!(
        core.export_markdown_to_pdf("# hi", Some(&traversal_md), &dir.path().join("ok.pdf"))
            .is_err(),
        "export_markdown_to_pdf must reject traversal source_path"
    );
    assert!(
        core.print_markdown_document("# hi", Some(&traversal_md), "Title")
            .is_err(),
        "print_markdown_document must reject traversal source_path"
    );

    // Share must reject traversal paths
    assert!(
        core.share_document(ShareDocumentRequest {
            channel: ShareChannel::Gmail,
            kind: DocumentKind::Markdown,
            path: Some(traversal_md.to_string_lossy().to_string()),
            has_unsaved_changes: false,
            has_unembedded_overlay: false,
        })
        .is_err(),
        "share_document must reject traversal paths"
    );

    // reveal_in_explorer must reject traversal and unexpected file types (.exe)
    assert!(
        core.reveal_in_explorer(&traversal_md).is_err(),
        "reveal_in_explorer must reject traversal paths"
    );
    assert!(
        core.reveal_in_explorer(&secret_exe).is_err(),
        "reveal_in_explorer must reject non-document file types"
    );
    assert!(adapter.revealed().is_empty());

    // Valid non-canonical path (redundant `.` segment) is canonicalized and succeeds
    let dot_md = dir.path().join(".").join("notes.md");
    let opened = core
        .open_markdown_document(&dot_md)
        .expect("canonicalizable markdown path should open");
    let opened_path = opened.path.expect("opened markdown should have path");
    assert!(
        !opened_path.contains(r"\.\") && !opened_path.contains("/./"),
        "opened path should be canonicalized: {opened_path}"
    );

    core.reveal_in_explorer(&dot_md)
        .expect("canonicalizable document should reveal");
    assert_eq!(adapter.revealed().len(), 1);
    let revealed_str = adapter.revealed()[0].to_string_lossy().to_string();
    assert!(
        !revealed_str.contains(r"\.\") && !revealed_str.contains("/./"),
        "revealed path should be canonicalized: {revealed_str}"
    );
}

#[test]
fn pdf_and_image_commands_reject_path_traversal_and_unexpected_types() {
    let dir = tempdir().unwrap();
    let sub = dir.path().join("nested");
    fs::create_dir_all(&sub).unwrap();

    // Create a minimal real PDF via Markdown export so PDFium can open it
    let core = AppCore::with_desktop_adapter(
        dir.path().join("appdata"),
        Arc::new(RecordingDesktopAdapter::default()),
    )
    .unwrap();
    let valid_pdf = dir.path().join("sample.pdf");
    core.export_markdown_to_pdf("# Sample PDF", None, &valid_pdf)
        .expect("export sample pdf");

    let traversal_pdf = sub.join("..").join("sample.pdf");
    assert!(
        core.open_pdf_document(&traversal_pdf, None).is_err(),
        "open_pdf_document must reject path traversal"
    );
    assert!(
        core.pdf().inspect_pdf_pages(&traversal_pdf).is_err(),
        "inspect_pdf_pages must reject path traversal"
    );

    // Open the valid PDF so we can test doc_id-scoped commands that accept output/external paths
    let opened = core
        .open_pdf_document(&valid_pdf, None)
        .expect("open valid pdf");
    let doc_id = match opened {
        jazzdocs_lib::core::OpenPdfResponse::Opened { document } => document.doc_id,
        other => panic!("expected Opened, got {other:?}"),
    };

    assert!(
        core.pdf()
            .extract_pdf_pages(&doc_id, &[0], &sub.join("..").join("extracted.pdf"))
            .is_err(),
        "extract_pdf_pages must reject traversal output_path"
    );
    assert!(
        core.pdf()
            .save_pdf_copy(
                &doc_id,
                &sub.join("..").join("copy.pdf"),
                PdfOverlayData::default(),
            )
            .is_err(),
        "save_pdf_copy must reject traversal output_path"
    );
    assert!(
        core.pdf()
            .apply_pdf_page_plan(
                &doc_id,
                &[PdfPageSpec {
                    source: PdfPageSource::External {
                        path: traversal_pdf.to_string_lossy().to_string(),
                        page_index: 0,
                    },
                    rotation_delta: 0,
                }],
            )
            .is_err(),
        "apply_pdf_page_plan must reject traversal in external PDF path"
    );

    // Overlay/embed/copy commands must also reject traversal inside PdfOverlayData.page_specs
    let bad_overlay = PdfOverlayData {
        page_specs: Some(vec![PdfPageSpec {
            source: PdfPageSource::External {
                path: traversal_pdf.to_string_lossy().to_string(),
                page_index: 0,
            },
            rotation_delta: 0,
        }]),
        ..PdfOverlayData::default()
    };
    assert!(
        core.pdf()
            .save_pdf_overlay(&doc_id, bad_overlay.clone())
            .is_err(),
        "save_pdf_overlay must reject traversal in page_specs external PDF path"
    );
    assert!(
        core.pdf()
            .embed_pdf_document(&doc_id, bad_overlay.clone())
            .is_err(),
        "embed_pdf_document must reject traversal in page_specs external PDF path"
    );
    assert!(
        core.pdf()
            .keep_pdf_overlay(&doc_id, bad_overlay.clone())
            .is_err(),
        "keep_pdf_overlay must reject traversal in page_specs external PDF path"
    );
    assert!(
        core.pdf()
            .save_pdf_copy(&doc_id, &dir.path().join("copy-ok.pdf"), bad_overlay)
            .is_err(),
        "save_pdf_copy must reject traversal in page_specs external PDF path"
    );

    // read_image_as_data_url must reject path traversal and non-image extensions
    let fake_txt = dir.path().join("secret.txt");
    fs::write(&fake_txt, "not an image").unwrap();
    assert!(
        core.pdf().read_image_as_data_url(&fake_txt).is_err(),
        "read_image_as_data_url must reject non-image file extensions"
    );
    assert!(
        core.pdf()
            .read_image_as_data_url(&sub.join("..").join("pic.png"))
            .is_err(),
        "read_image_as_data_url must reject path traversal"
    );
}

