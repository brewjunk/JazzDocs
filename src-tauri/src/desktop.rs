use crate::core::CoreError;
use std::path::Path;

pub trait DesktopAdapter: Send + Sync {
    fn print_document(&self, path: &Path) -> Result<(), CoreError>;
    fn share_via_default_mail(&self, path: &Path, subject: &str) -> Result<(), CoreError>;
    fn copy_file_to_clipboard(&self, path: &Path) -> Result<(), CoreError>;
    fn open_url_in_browser(&self, url: &str) -> Result<(), CoreError>;
}

pub struct WindowsDesktopAdapter;

#[cfg(windows)]
mod win {
    use crate::core::CoreError;
    use std::ffi::{c_void, OsStr, OsString};
    use std::mem::{size_of, transmute};
    use std::os::windows::ffi::OsStrExt;
    use std::path::{Path, PathBuf};
    use std::ptr;

    const COINIT_APARTMENTTHREADED: u32 = 0x2;
    const COINIT_DISABLE_OLE1DDE: u32 = 0x4;
    const SW_SHOWNORMAL: i32 = 1;
    const SE_ERR_NOASSOC: isize = 31;

    const GMEM_MOVEABLE: u32 = 0x0002;
    const GMEM_ZEROINIT: u32 = 0x0040;
    const CF_HDROP: u32 = 15;
    const LOAD_LIBRARY_SEARCH_SYSTEM32: u32 = 0x0000_0800;
    const OPEN_CLIPBOARD_RETRIES: usize = 10;
    const OPEN_CLIPBOARD_RETRY_MS: u64 = 15;

    const MAPI_LOGON_UI: u32 = 0x0000_0001;
    const MAPI_DIALOG: u32 = 0x0000_0008;
    const SUCCESS_SUCCESS: u32 = 0;
    const MAPI_USER_ABORT: u32 = 1;

    #[link(name = "ole32")]
    extern "system" {
        fn CoInitializeEx(pv_reserved: *mut c_void, dw_co_init: u32) -> i32;
        fn CoUninitialize();
    }

    #[link(name = "shell32")]
    extern "system" {
        fn ShellExecuteW(
            hwnd: *mut c_void,
            lp_operation: *const u16,
            lp_file: *const u16,
            lp_parameters: *const u16,
            lp_directory: *const u16,
            n_show_cmd: i32,
        ) -> isize;
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn LoadLibraryExW(
            lp_lib_file_name: *const u16,
            h_file: *mut c_void,
            dw_flags: u32,
        ) -> *mut c_void;
        fn FreeLibrary(h_lib_module: *mut c_void) -> i32;
        fn GetProcAddress(h_module: *mut c_void, lp_proc_name: *const u8) -> *const c_void;
        fn GlobalAlloc(u_flags: u32, dw_bytes: usize) -> *mut c_void;
        fn GlobalLock(h_mem: *mut c_void) -> *mut c_void;
        fn GlobalUnlock(h_mem: *mut c_void) -> i32;
        fn GlobalFree(h_mem: *mut c_void) -> *mut c_void;
    }

    #[link(name = "user32")]
    extern "system" {
        fn OpenClipboard(h_wnd_new_owner: *mut c_void) -> i32;
        fn EmptyClipboard() -> i32;
        fn SetClipboardData(u_format: u32, h_mem: *mut c_void) -> *mut c_void;
        fn CloseClipboard() -> i32;
    }

    #[repr(C)]
    struct DropFiles {
        p_files: u32,
        pt_x: i32,
        pt_y: i32,
        f_nc: i32,
        f_wide: i32,
    }

    #[repr(C)]
    struct MapiFileDescW {
        ul_reserved: u32,
        fl_flags: u32,
        n_position: u32,
        lpsz_path_name: *mut u16,
        lpsz_file_name: *mut u16,
        lp_file_type: *mut c_void,
    }

    #[repr(C)]
    struct MapiMessageW {
        ul_reserved: u32,
        lpsz_subject: *mut u16,
        lpsz_note_text: *mut u16,
        lpsz_message_type: *mut u16,
        lpsz_date_received: *mut u16,
        lpsz_conversation_id: *mut u16,
        fl_flags: u32,
        lp_originator: *mut c_void,
        n_recip_count: u32,
        lp_recips: *mut c_void,
        n_file_count: u32,
        lp_files: *mut MapiFileDescW,
    }

    type MapiSendMailWFn =
        unsafe extern "system" fn(usize, usize, *mut MapiMessageW, u32, u32) -> u32;

    struct ComStaGuard(bool);
    impl ComStaGuard {
        fn init() -> Self {
            // SAFETY: Initializing STA COM on the current thread for ShellExecuteW / MAPI.
            let hr = unsafe {
                CoInitializeEx(
                    ptr::null_mut(),
                    COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE,
                )
            };
            Self(hr >= 0)
        }
    }
    impl Drop for ComStaGuard {
        fn drop(&mut self) {
            if self.0 {
                // SAFETY: Paired with a successful CoInitializeEx on this thread.
                unsafe { CoUninitialize() };
            }
        }
    }

    struct ModuleGuard(*mut c_void);
    impl Drop for ModuleGuard {
        fn drop(&mut self) {
            if !self.0.is_null() {
                // SAFETY: Handle came from LoadLibraryW and is freed once here.
                unsafe { FreeLibrary(self.0) };
            }
        }
    }

    struct ClipboardGuard;
    impl Drop for ClipboardGuard {
        fn drop(&mut self) {
            // SAFETY: Paired with a successful OpenClipboard call.
            unsafe { CloseClipboard() };
        }
    }

    fn to_wide_null(s: &OsStr) -> Vec<u16> {
        s.encode_wide().chain(std::iter::once(0)).collect()
    }

    fn normalize_windows_path(path: &Path) -> PathBuf {
        let resolved = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
        let raw = resolved.to_string_lossy();
        if let Some(unc_rest) = raw.strip_prefix(r"\\?\UNC\") {
            PathBuf::from(format!(r"\\{unc_rest}"))
        } else if let Some(stripped) = raw.strip_prefix(r"\\?\") {
            PathBuf::from(stripped)
        } else {
            resolved
        }
    }

    fn ensure_file_exists(path: &Path, action: &str) -> Result<(), CoreError> {
        if !path.exists() {
            return Err(std::io::Error::new(
                std::io::ErrorKind::NotFound,
                format!("Document not found for {action}: {}", path.display()),
            )
            .into());
        }
        Ok(())
    }

    pub fn print_document(path: &Path) -> Result<(), CoreError> {
        ensure_file_exists(path, "printing")?;

        let _com_guard = ComStaGuard::init();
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

    pub fn share_via_default_mail(path: &Path, subject: &str) -> Result<(), CoreError> {
        ensure_file_exists(path, "sharing")?;

        let _com_guard = ComStaGuard::init();
        let dll_name = to_wide_null(OsStr::new("mapi32.dll"));
        // SAFETY: `dll_name` is a valid null-terminated UTF-16 string; restricting search to System32 prevents DLL hijacking.
        let h_mod =
            unsafe { LoadLibraryExW(dll_name.as_ptr(), ptr::null_mut(), LOAD_LIBRARY_SEARCH_SYSTEM32) };
        if h_mod.is_null() {
            return Err(CoreError::Desktop(
                "Windows MAPI (mapi32.dll) is unavailable. Configure Outlook or a default mail client."
                    .to_string(),
            ));
        }
        let _module_guard = ModuleGuard(h_mod);

        // SAFETY: `h_mod` is a valid module handle and proc name is null-terminated ASCII.
        let proc = unsafe { GetProcAddress(h_mod, b"MAPISendMailW\0".as_ptr()) };
        if proc.is_null() {
            return Err(CoreError::Desktop(
                "Windows MAPI MAPISendMailW is unavailable on this system.".to_string(),
            ));
        }
        // SAFETY: `MAPISendMailW` matches the documented Win32 Simple MAPI signature.
        let send_mail_w: MapiSendMailWFn = unsafe { transmute(proc) };

        let normalized = normalize_windows_path(path);
        let file_name = normalized
            .file_name()
            .unwrap_or_else(|| OsStr::new("Document"));
        let mut wide_path = to_wide_null(normalized.as_os_str());
        let mut wide_file_name = to_wide_null(file_name);
        let mut wide_subject = to_wide_null(OsStr::new(subject));
        let mut wide_note = to_wide_null(OsStr::new(""));

        let mut file_desc = MapiFileDescW {
            ul_reserved: 0,
            fl_flags: 0,
            n_position: u32::MAX,
            lpsz_path_name: wide_path.as_mut_ptr(),
            lpsz_file_name: wide_file_name.as_mut_ptr(),
            lp_file_type: ptr::null_mut(),
        };

        let mut message = MapiMessageW {
            ul_reserved: 0,
            lpsz_subject: wide_subject.as_mut_ptr(),
            lpsz_note_text: wide_note.as_mut_ptr(),
            lpsz_message_type: ptr::null_mut(),
            lpsz_date_received: ptr::null_mut(),
            lpsz_conversation_id: ptr::null_mut(),
            fl_flags: 0,
            lp_originator: ptr::null_mut(),
            n_recip_count: 0,
            lp_recips: ptr::null_mut(),
            n_file_count: 1,
            lp_files: &mut file_desc,
        };

        // SAFETY: All pointers in `message` and `file_desc` point to live null-terminated UTF-16 buffers.
        let status = unsafe {
            send_mail_w(
                0,
                0,
                &mut message,
                MAPI_LOGON_UI | MAPI_DIALOG,
                0,
            )
        };

        if status == SUCCESS_SUCCESS || status == MAPI_USER_ABORT {
            Ok(())
        } else {
            Err(CoreError::Desktop(format!(
                "Could not open default mail client via Windows MAPI (code {status}). Ensure Outlook or a default mail client is configured."
            )))
        }
    }

    pub fn copy_file_to_clipboard(path: &Path) -> Result<(), CoreError> {
        ensure_file_exists(path, "clipboard copy")?;

        let normalized = normalize_windows_path(path);
        let mut wide_double_null: Vec<u16> = OsString::from(normalized.as_os_str())
            .encode_wide()
            .collect();
        wide_double_null.push(0);
        wide_double_null.push(0);

        let header_size = size_of::<DropFiles>();
        let path_bytes = wide_double_null.len() * size_of::<u16>();
        let total_bytes = header_size + path_bytes;

        // SAFETY: Allocating movable global memory for CF_HDROP clipboard payload.
        let h_mem = unsafe { GlobalAlloc(GMEM_MOVEABLE | GMEM_ZEROINIT, total_bytes) };
        if h_mem.is_null() {
            return Err(CoreError::Desktop(
                "Failed to allocate clipboard memory for file attachment.".to_string(),
            ));
        }

        // SAFETY: `h_mem` is non-null and owns `total_bytes` bytes.
        let locked = unsafe { GlobalLock(h_mem) } as *mut u8;
        if locked.is_null() {
            unsafe { GlobalFree(h_mem) };
            return Err(CoreError::Desktop(
                "Failed to lock clipboard memory for file attachment.".to_string(),
            ));
        }

        let drop_files = DropFiles {
            p_files: header_size as u32,
            pt_x: 0,
            pt_y: 0,
            f_nc: 0,
            f_wide: 1,
        };
        // SAFETY: Writing `DropFiles` header followed by UTF-16 double-null path within `total_bytes`.
        unsafe {
            ptr::copy_nonoverlapping(
                &drop_files as *const DropFiles as *const u8,
                locked,
                header_size,
            );
            ptr::copy_nonoverlapping(
                wide_double_null.as_ptr() as *const u8,
                locked.add(header_size),
                path_bytes,
            );
            GlobalUnlock(h_mem);
        }

        // Retry briefly in case another Windows process (e.g. Clipboard History) transiently holds the clipboard.
        let mut opened = false;
        for attempt in 0..OPEN_CLIPBOARD_RETRIES {
            // SAFETY: Opening clipboard with null owner window.
            if unsafe { OpenClipboard(ptr::null_mut()) } != 0 {
                opened = true;
                break;
            }
            if attempt + 1 < OPEN_CLIPBOARD_RETRIES {
                std::thread::sleep(std::time::Duration::from_millis(OPEN_CLIPBOARD_RETRY_MS));
            }
        }
        if !opened {
            unsafe { GlobalFree(h_mem) };
            return Err(CoreError::Desktop(
                "Failed to open Windows clipboard.".to_string(),
            ));
        }
        let _clipboard_guard = ClipboardGuard;

        // SAFETY: Clipboard is currently open on this thread.
        if unsafe { EmptyClipboard() } == 0 {
            unsafe { GlobalFree(h_mem) };
            return Err(CoreError::Desktop(
                "Failed to clear Windows clipboard.".to_string(),
            ));
        }

        // SAFETY: On success, Windows takes ownership of `h_mem`. On failure, we free it.
        if unsafe { SetClipboardData(CF_HDROP, h_mem) }.is_null() {
            unsafe { GlobalFree(h_mem) };
            return Err(CoreError::Desktop(
                "Failed to write file to Windows clipboard (CF_HDROP).".to_string(),
            ));
        }

        Ok(())
    }

    pub fn open_url_in_browser(url: &str) -> Result<(), CoreError> {
        if !url.starts_with("https://") && !url.starts_with("http://") {
            return Err(CoreError::Desktop(format!(
                "Refusing to open non-HTTP(S) URL in browser: {url}"
            )));
        }
        let _com_guard = ComStaGuard::init();
        let verb = to_wide_null(OsStr::new("open"));
        let target = to_wide_null(OsStr::new(url));

        // SAFETY: `verb` and `target` are valid null-terminated UTF-16 buffers alive across the call.
        let result = unsafe {
            ShellExecuteW(
                ptr::null_mut(),
                verb.as_ptr(),
                target.as_ptr(),
                ptr::null(),
                ptr::null(),
                SW_SHOWNORMAL,
            )
        };

        if result <= 32 {
            return Err(CoreError::Desktop(format!(
                "Failed to open URL in default browser (code {result})"
            )));
        }
        Ok(())
    }
}

impl DesktopAdapter for WindowsDesktopAdapter {
    #[cfg(windows)]
    fn print_document(&self, path: &Path) -> Result<(), CoreError> {
        win::print_document(path)
    }

    #[cfg(not(windows))]
    fn print_document(&self, path: &Path) -> Result<(), CoreError> {
        Err(CoreError::Desktop(format!(
            "Printing '{}' is only supported on Windows",
            path.display()
        )))
    }

    #[cfg(windows)]
    fn share_via_default_mail(&self, path: &Path, subject: &str) -> Result<(), CoreError> {
        win::share_via_default_mail(path, subject)
    }

    #[cfg(not(windows))]
    fn share_via_default_mail(&self, path: &Path, _subject: &str) -> Result<(), CoreError> {
        Err(CoreError::Desktop(format!(
            "Sharing '{}' via default mail is only supported on Windows",
            path.display()
        )))
    }

    #[cfg(windows)]
    fn copy_file_to_clipboard(&self, path: &Path) -> Result<(), CoreError> {
        win::copy_file_to_clipboard(path)
    }

    #[cfg(not(windows))]
    fn copy_file_to_clipboard(&self, path: &Path) -> Result<(), CoreError> {
        Err(CoreError::Desktop(format!(
            "Copying '{}' to clipboard is only supported on Windows",
            path.display()
        )))
    }

    #[cfg(windows)]
    fn open_url_in_browser(&self, url: &str) -> Result<(), CoreError> {
        win::open_url_in_browser(url)
    }

    #[cfg(not(windows))]
    fn open_url_in_browser(&self, url: &str) -> Result<(), CoreError> {
        Err(CoreError::Desktop(format!(
            "Opening '{url}' in browser is only supported on Windows"
        )))
    }
}
