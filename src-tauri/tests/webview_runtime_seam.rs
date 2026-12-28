use jazzdocs_lib::core::CoreError;
use jazzdocs_lib::webview_runtime::{check_before_start, MissingRuntimeAnswer, WebViewRuntimeAdapter};
use std::cell::RefCell;

/// A PC on which the user gives a fixed answer. Without an answer, Windows cannot show the message.
struct FakePc {
    has_runtime: bool,
    answer: Option<MissingRuntimeAnswer>,
    seen: RefCell<Vec<&'static str>>,
}

impl FakePc {
    fn new(has_runtime: bool, answer: Option<MissingRuntimeAnswer>) -> Self {
        Self { has_runtime, answer, seen: RefCell::default() }
    }
}

impl WebViewRuntimeAdapter for FakePc {
    fn is_installed(&self) -> bool {
        self.has_runtime
    }

    fn show_missing_message(&self) -> Result<MissingRuntimeAnswer, CoreError> {
        self.seen.borrow_mut().push("message");
        self.answer.ok_or_else(|| CoreError::Desktop("no message".to_string()))
    }

    fn open_download(&self) -> Result<(), CoreError> {
        self.seen.borrow_mut().push("download");
        Ok(())
    }
}

#[test]
fn starts_without_a_message_when_webview2_is_installed() {
    let pc = FakePc::new(true, Some(MissingRuntimeAnswer::Close));
    assert!(check_before_start(&pc));
    assert!(pc.seen.borrow().is_empty());
}

#[test]
fn closing_the_message_ends_jazzdocs_without_a_download() {
    let pc = FakePc::new(false, Some(MissingRuntimeAnswer::Close));
    assert!(!check_before_start(&pc));
    assert_eq!(*pc.seen.borrow(), ["message"]);
}

#[test]
fn get_webview2_starts_the_download_and_ends_jazzdocs() {
    let pc = FakePc::new(false, Some(MissingRuntimeAnswer::GetWebView2));
    assert!(!check_before_start(&pc));
    assert_eq!(*pc.seen.borrow(), ["message", "download"]);
}

#[test]
fn leaves_the_message_to_tauri_when_windows_cannot_show_it() {
    let pc = FakePc::new(false, None);
    assert!(check_before_start(&pc));
    assert_eq!(*pc.seen.borrow(), ["message"]);
}

#[cfg(windows)]
#[test]
fn notices_that_webview2_is_missing() {
    use jazzdocs_lib::webview_runtime::WindowsWebViewRuntime;

    // WebView2 is only looked for in this folder when the variable is set. No other test here
    // asks Windows.
    let empty = tempfile::tempdir().expect("temp dir");
    std::env::set_var("WEBVIEW2_BROWSER_EXECUTABLE_FOLDER", empty.path());
    assert!(!WindowsWebViewRuntime.is_installed());
}
