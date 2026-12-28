//! The last page of each **PDF Document**, which JazzDocs returns to when it is opened again.

#[path = "common/native_path.rs"]
mod native_path;

use jazzdocs_lib::core::AppCore;
use native_path::native_path;
use std::fs;
use std::path::Path;
use tempfile::TempDir;

const TEXTBOOK: &str = r"C:\Docs\Textbook.pdf";
const PAPER: &str = r"C:\Docs\Paper.pdf";

fn new_core(data_dir: &TempDir) -> AppCore {
    AppCore::new(data_dir.path().to_path_buf()).expect("init core")
}

fn last_page(core: &AppCore, path: &str) -> Option<usize> {
    core.get_last_page(Path::new(&native_path(path)))
}

fn save(core: &AppCore, path: &str, page: usize) {
    core.save_last_page(Path::new(&native_path(path)), page)
        .expect("save last page");
}

#[test]
fn the_last_page_is_still_known_after_a_restart() {
    let data_dir = TempDir::new().expect("temp dir");
    let core = new_core(&data_dir);
    assert_eq!(last_page(&core, TEXTBOOK), None);
    save(&core, TEXTBOOK, 12);
    save(&core, PAPER, 3);
    save(&core, TEXTBOOK, 240);

    let restarted = new_core(&data_dir);
    assert_eq!(last_page(&restarted, TEXTBOOK), Some(240));
    assert_eq!(last_page(&restarted, PAPER), Some(3));
}

#[cfg(windows)]
#[test]
fn a_path_written_another_way_is_the_same_pdf_document() {
    let data_dir = TempDir::new().expect("temp dir");
    let core = new_core(&data_dir);
    save(&core, TEXTBOOK, 12);
    assert_eq!(last_page(&core, "c:/docs/TEXTBOOK.PDF"), Some(12));

    save(&core, "c:/docs/TEXTBOOK.PDF", 30);
    assert_eq!(last_page(&core, TEXTBOOK), Some(30));
}

#[test]
fn only_the_path_and_the_page_are_stored() {
    let data_dir = TempDir::new().expect("temp dir");
    save(&new_core(&data_dir), TEXTBOOK, 12);
    let stored = fs::read(data_dir.path().join("last_pages.json")).expect("read file");
    let stored: serde_json::Value = serde_json::from_slice(&stored).expect("valid JSON");
    assert_eq!(stored, serde_json::json!([{ "path": native_path(TEXTBOOK), "page": 12 }]));
}

#[test]
fn the_pdf_document_used_longest_ago_goes_first_when_there_are_more_than_200() {
    let data_dir = TempDir::new().expect("temp dir");
    let core = new_core(&data_dir);
    let path = |n: usize| format!(r"C:\Docs\{n}.pdf");
    for n in 1..=200 {
        save(&core, &path(n), n);
    }
    // Using the oldest one again makes the second one the oldest.
    save(&core, &path(1), 7);
    save(&core, &path(201), 201);

    assert_eq!(last_page(&core, &path(1)), Some(7));
    assert_eq!(last_page(&core, &path(2)), None);
    assert_eq!(last_page(&core, &path(3)), Some(3));
    assert_eq!(last_page(&core, &path(201)), Some(201));
}

#[test]
fn windows_that_store_pages_at_the_same_time_keep_each_others_entries() {
    let data_dir = TempDir::new().expect("temp dir");
    let core = new_core(&data_dir);
    std::thread::scope(|scope| {
        for window in 0..4 {
            let core = &core;
            scope.spawn(move || {
                for n in 1..=10 {
                    save(core, &format!(r"C:\Docs\{window}-{n}.pdf"), n);
                }
            });
        }
    });
    for window in 0..4 {
        for n in 1..=10 {
            assert_eq!(last_page(&core, &format!(r"C:\Docs\{window}-{n}.pdf")), Some(n));
        }
    }
}

#[test]
fn a_damaged_file_counts_as_missing_and_can_be_written_again() {
    for damaged in [&b""[..], b"[{\"path\":", &[0; 64], b"{\"path\":1}"] {
        let data_dir = TempDir::new().expect("temp dir");
        fs::write(data_dir.path().join("last_pages.json"), damaged).expect("damage file");
        let core = new_core(&data_dir);
        assert_eq!(last_page(&core, TEXTBOOK), None);
        save(&core, TEXTBOOK, 12);
        assert_eq!(last_page(&core, TEXTBOOK), Some(12));
    }
}

#[cfg(windows)]
#[test]
fn a_locked_file_gives_no_page_and_keeps_its_entries() {
    use std::os::windows::fs::OpenOptionsExt;
    let data_dir = TempDir::new().expect("temp dir");
    let core = new_core(&data_dir);
    save(&core, TEXTBOOK, 12);
    let locked = fs::OpenOptions::new()
        .read(true)
        .write(true)
        .share_mode(0)
        .open(data_dir.path().join("last_pages.json"))
        .expect("lock file");

    assert_eq!(last_page(&core, TEXTBOOK), None);
    assert!(core.save_last_page(Path::new(PAPER), 3).is_err());

    drop(locked);
    assert_eq!(last_page(&core, TEXTBOOK), Some(12));
}
