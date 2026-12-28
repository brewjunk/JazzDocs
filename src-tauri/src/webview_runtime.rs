//! Checks for the Microsoft WebView2 Runtime before Tauri starts. Tauri can only show its window
//! with it, and explains its absence in words for developers.

use crate::core::CoreError;

/// Microsoft's permanent link to the small installer, the Evergreen Bootstrapper.
#[cfg(windows)]
const DOWNLOAD_URL: &str = "https://go.microsoft.com/fwlink/p/?LinkId=2124703";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MissingRuntimeAnswer {
    GetWebView2,
    Close,
}

pub trait WebViewRuntimeAdapter {
    fn is_installed(&self) -> bool;
    /// Tells the user that WebView2 is missing and waits for the answer.
    fn show_missing_message(&self) -> Result<MissingRuntimeAnswer, CoreError>;
    fn open_download(&self) -> Result<(), CoreError>;
}

/// Tells the user when WebView2 is missing, and starts the download if they want it. Returns whether
/// JazzDocs should go on and start Tauri.
pub fn check_before_start(runtime: &dyn WebViewRuntimeAdapter) -> bool {
    if runtime.is_installed() {
        return true;
    }
    match runtime.show_missing_message() {
        Ok(MissingRuntimeAnswer::GetWebView2) => {
            // Windows tells the user itself when it has no browser for the link.
            let _ = runtime.open_download();
            false
        }
        Ok(MissingRuntimeAnswer::Close) => false,
        // The message of Tauri is better than an app that does not open and says nothing.
        Err(_) => true,
    }
}

#[cfg(windows)]
pub struct WindowsWebViewRuntime;

#[cfg(windows)]
impl WebViewRuntimeAdapter for WindowsWebViewRuntime {
    /// Asks the way Tauri does, so that both always agree.
    fn is_installed(&self) -> bool {
        tauri::webview_version().is_ok()
    }

    fn show_missing_message(&self) -> Result<MissingRuntimeAnswer, CoreError> {
        win::show_missing_message()
            .map_err(|e| CoreError::Desktop(format!("Failed to show the WebView2 message: {e}")))
    }

    fn open_download(&self) -> Result<(), CoreError> {
        use crate::desktop::{DesktopAdapter, WindowsDesktopAdapter};
        WindowsDesktopAdapter.open_url_in_browser(DOWNLOAD_URL)
    }
}

#[cfg(windows)]
mod win {
    use super::MissingRuntimeAnswer;
    use std::mem::{size_of, transmute};
    use std::ptr;
    use windows::core::{s, w, Error, BOOL, HRESULT};
    use windows::Win32::System::LibraryLoader::{
        GetProcAddress, LoadLibraryExW, LOAD_LIBRARY_SEARCH_SYSTEM32,
    };
    use windows::Win32::UI::Controls::{
        TASKDIALOGCONFIG, TASKDIALOGCONFIG_0, TASKDIALOG_BUTTON, TDF_ALLOW_DIALOG_CANCELLATION,
        TD_INFORMATION_ICON,
    };
    use windows::Win32::UI::WindowsAndMessaging::{SetProcessDPIAware, IDCANCEL};

    const GET_WEBVIEW2: i32 = 100;

    type TaskDialogIndirectFn =
        unsafe extern "system" fn(*const TASKDIALOGCONFIG, *mut i32, *mut i32, *mut BOOL) -> HRESULT;

    pub fn show_missing_message() -> Result<MissingRuntimeAnswer, Error> {
        // Loaded at run time, because only programs with the manifest of the app, and so not the
        // tests, get the version of this DLL that has the function.
        // SAFETY: The names are null-terminated literals, and only System32 is searched, which
        // prevents DLL hijacking. The DLL is never unloaded, so the function stays valid.
        let task_dialog = unsafe {
            let library = LoadLibraryExW(w!("comctl32.dll"), None, LOAD_LIBRARY_SEARCH_SYSTEM32)?;
            GetProcAddress(library, s!("TaskDialogIndirect")).ok_or_else(Error::from_thread)?
        };
        // SAFETY: The signature is the documented one of `TaskDialogIndirect`.
        let task_dialog: TaskDialogIndirectFn = unsafe { transmute(task_dialog) };

        // Tauri does this for its windows, but it has not started yet. Without it, the message is
        // blurry on scaled screens.
        // SAFETY: The function takes nothing, and the process has no window yet.
        let _ = unsafe { SetProcessDPIAware() };

        let buttons = [
            TASKDIALOG_BUTTON {
                nButtonID: GET_WEBVIEW2,
                pszButtonText: w!("Get WebView2"),
            },
            TASKDIALOG_BUTTON {
                nButtonID: IDCANCEL.0,
                pszButtonText: w!("Close"),
            },
        ];
        let config = TASKDIALOGCONFIG {
            cbSize: size_of::<TASKDIALOGCONFIG>() as u32,
            dwFlags: TDF_ALLOW_DIALOG_CANCELLATION,
            pszWindowTitle: w!("JazzDocs"),
            Anonymous1: TASKDIALOGCONFIG_0 {
                pszMainIcon: TD_INFORMATION_ICON,
            },
            pszMainInstruction: w!("JazzDocs needs one more thing from Microsoft"),
            pszContent: w!(
                "Microsoft WebView2 is missing on this PC. It is free, and JazzDocs uses it to show its window. Install it, then open JazzDocs again."
            ),
            cButtons: buttons.len() as u32,
            pButtons: buttons.as_ptr(),
            nDefaultButton: GET_WEBVIEW2,
            ..Default::default()
        };
        let mut pressed = 0;
        // SAFETY: `config` has its exact size and points to literals and to `buttons`, which lives
        // until the dialog closes. The two results that are not needed may be null.
        unsafe { task_dialog(&config, &mut pressed, ptr::null_mut(), ptr::null_mut()) }.ok()?;

        Ok(if pressed == GET_WEBVIEW2 {
            MissingRuntimeAnswer::GetWebView2
        } else {
            MissingRuntimeAnswer::Close
        })
    }
}
