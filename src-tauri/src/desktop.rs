use crate::core::CoreError;
use std::path::Path;

pub trait DesktopAdapter: Send + Sync {
    fn print_document(&self, path: &Path) -> Result<(), CoreError>;
}

pub struct WindowsDesktopAdapter;

impl DesktopAdapter for WindowsDesktopAdapter {
    #[cfg(windows)]
    fn print_document(&self, path: &Path) -> Result<(), CoreError> {
        use std::ffi::OsStr;
        use std::os::windows::ffi::OsStrExt;
        use std::ptr;

        fn to_wide_null(s: &OsStr) -> Vec<u16> {
            s.encode_wide().chain(std::iter::once(0)).collect()
        }

        #[link(name = "ole32")]
        extern "system" {
            fn CoInitializeEx(pv_reserved: *mut core::ffi::c_void, dw_co_init: u32) -> i32;
            fn CoUninitialize();
        }

        #[link(name = "shell32")]
        extern "system" {
            fn ShellExecuteW(
                hwnd: *mut core::ffi::c_void,
                lp_operation: *const u16,
                lp_file: *const u16,
                lp_parameters: *const u16,
                lp_directory: *const u16,
                n_show_cmd: i32,
            ) -> isize;
        }

        struct ComStaGuard(bool);
        impl Drop for ComStaGuard {
            fn drop(&mut self) {
                if self.0 {
                    // SAFETY: Paired with a successful CoInitializeEx on this thread.
                    unsafe { CoUninitialize() };
                }
            }
        }

        if !path.exists() {
            return Err(std::io::Error::new(
                std::io::ErrorKind::NotFound,
                format!("Document not found for printing: {}", path.display()),
            )
            .into());
        }

        const COINIT_APARTMENTTHREADED: u32 = 0x2;
        const COINIT_DISABLE_OLE1DDE: u32 = 0x4;
        const SW_SHOWNORMAL: i32 = 1;
        const SE_ERR_NOASSOC: isize = 31;

        // SAFETY: Initializing STA COM on the current thread as required by ShellExecuteW.
        let hr = unsafe {
            CoInitializeEx(
                ptr::null_mut(),
                COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE,
            )
        };
        let _com_guard = ComStaGuard(hr >= 0);

        let verb = to_wide_null(OsStr::new("print"));
        let file = to_wide_null(path.as_os_str());

        // SAFETY: `verb` and `file` are valid null-terminated UTF-16 buffers alive across the call.
        let result = unsafe {
            ShellExecuteW(
                ptr::null_mut(),
                verb.as_ptr(),
                file.as_ptr(),
                ptr::null(),
                ptr::null(),
                SW_SHOWNORMAL,
            )
        };

        // ShellExecuteW returns a value > 32 on success.
        if result <= 32 {
            let detail = if result == SE_ERR_NOASSOC {
                "No Windows print handler is registered for .pdf files"
            } else {
                "Windows ShellExecuteW print dispatch failed"
            };
            return Err(CoreError::Desktop(format!(
                "{detail} for '{}' (code {result})",
                path.display()
            )));
        }
        Ok(())
    }

    #[cfg(not(windows))]
    fn print_document(&self, path: &Path) -> Result<(), CoreError> {
        Err(CoreError::Desktop(format!(
            "Printing '{}' is only supported on Windows",
            path.display()
        )))
    }
}
