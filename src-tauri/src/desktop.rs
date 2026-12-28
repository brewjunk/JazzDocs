use crate::core::CoreError;
use crate::pdf::PrintJob;
use std::path::Path;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PrintOutcome {
    Printed,
    /// The user closed the print dialog.
    Cancelled,
}

pub trait DesktopAdapter: Send + Sync {
    fn print_document(&self, job: &PrintJob) -> Result<PrintOutcome, CoreError>;
    fn share_via_default_mail(&self, path: &Path, subject: &str) -> Result<Option<String>, CoreError>;
    fn copy_file_to_clipboard(&self, path: &Path) -> Result<(), CoreError>;
    fn open_url_in_browser(&self, url: &str) -> Result<(), CoreError>;
    fn open_default_apps_settings(&self) -> Result<(), CoreError>;
    /// Whether Windows opens files with this extension, such as `.pdf`, with JazzDocs. It counts as no
    /// when Windows cannot name the app.
    fn opens_with_jazzdocs(&self, extension: &str) -> Result<bool, CoreError>;
    fn reveal_in_explorer(&self, path: &Path) -> Result<(), CoreError>;
    fn open_folder_in_explorer(&self, path: &Path) -> Result<(), CoreError> {
        self.reveal_in_explorer(path)
    }
    fn move_to_recycle_bin(&self, path: &Path) -> Result<(), CoreError> {
        Err(CoreError::Desktop(format!(
            "Moving '{}' to the Recycle Bin is only supported on Windows",
            path.display()
        )))
    }
}

/// The identity of the packaged app, which comes from `msix/AppxManifest.template.xml`.
const PACKAGED_APP_ID: &str = "brewjunk.JazzDocs_nhpd9qa7wysaa!JazzDocs";
const EXECUTABLE_NAME: &str = "jazzdocs.exe";

/// The Default apps page of Windows Settings. Only the packaged app has an identity by which
/// Windows can show its own entry there.
pub fn default_apps_settings_uri(is_packaged: bool) -> String {
    if is_packaged {
        format!("ms-settings:defaultapps?registeredAUMID={PACKAGED_APP_ID}")
    } else {
        "ms-settings:defaultapps".to_string()
    }
}

/// Whether an app that Windows describes is JazzDocs, however it was installed. Windows knows the
/// packaged app by its identity and the one from an installer by its executable.
pub fn is_jazzdocs(app_id: Option<&str>, executable: Option<&str>) -> bool {
    app_id == Some(PACKAGED_APP_ID)
        || executable
            .and_then(|path| path.rsplit('\\').next())
            .is_some_and(|name| name.eq_ignore_ascii_case(EXECUTABLE_NAME))
}

pub struct WindowsDesktopAdapter;

#[cfg(windows)]
mod win {
    use super::PrintOutcome;
    use crate::core::CoreError;
    use crate::pdf::{PrintJob, PrintedPdfPage};
    use std::ffi::{c_void, OsStr, OsString};
    use std::mem::{size_of, transmute};
    use std::os::windows::ffi::OsStrExt;
    use std::path::{Path, PathBuf};
    use std::ptr;

    const ERROR_INSUFFICIENT_BUFFER: i32 = 122;
    const COINIT_APARTMENTTHREADED: u32 = 0x2;
    const COINIT_DISABLE_OLE1DDE: u32 = 0x4;
    const SW_SHOWNORMAL: i32 = 1;

    const S_OK: i32 = 0;
    const ASSOCF_NOTRUNCATE: u32 = 0x20;
    const ASSOCSTR_EXECUTABLE: i32 = 2;
    const ASSOCSTR_APPID: i32 = 21;
    const MAX_ASSOC_LENGTH: usize = 1024;

    const PD_PAGENUMS: u32 = 0x0000_0002;
    const PD_NOSELECTION: u32 = 0x0000_0004;
    const PD_RETURNDC: u32 = 0x0000_0100;
    const PD_USEDEVMODECOPIESANDCOLLATE: u32 = 0x0004_0000;
    const HORZRES: i32 = 8;
    const VERTRES: i32 = 10;
    const HALFTONE: i32 = 4;
    const BI_RGB: u32 = 0;
    const DIB_RGB_COLORS: u32 = 0;
    const SRCCOPY: u32 = 0x00CC_0020;
    const MAX_PRINT_RENDER_WIDTH: u32 = 2550;
    const MAX_PRINT_RENDER_HEIGHT: u32 = 3300;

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

    #[link(name = "shlwapi")]
    extern "system" {
        fn AssocQueryStringW(
            flags: u32,
            str: i32,
            psz_assoc: *const u16,
            psz_extra: *const u16,
            psz_out: *mut u16,
            pcch_out: *mut u32,
        ) -> i32;
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn LoadLibraryExW(
            lp_lib_file_name: *const u16,
            h_file: *mut c_void,
            dw_flags: u32,
        ) -> *mut c_void;
        fn FreeLibrary(h_lib_module: *mut c_void) -> i32;
        fn GetCurrentPackageFullName(
            package_full_name_length: *mut u32,
            package_full_name: *mut u16,
        ) -> i32;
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

    #[link(name = "comdlg32")]
    extern "system" {
        fn PrintDlgW(lppd: *mut PrintDlgW) -> i32;
        fn CommDlgExtendedError() -> u32;
    }

    #[link(name = "gdi32")]
    extern "system" {
        fn GetDeviceCaps(hdc: *mut c_void, index: i32) -> i32;
        fn StartDocW(hdc: *mut c_void, lpdi: *const DocInfoW) -> i32;
        fn EndDoc(hdc: *mut c_void) -> i32;
        fn AbortDoc(hdc: *mut c_void) -> i32;
        fn StartPage(hdc: *mut c_void) -> i32;
        fn EndPage(hdc: *mut c_void) -> i32;
        fn SetStretchBltMode(hdc: *mut c_void, mode: i32) -> i32;
        fn StretchDIBits(
            hdc: *mut c_void,
            x_dest: i32,
            y_dest: i32,
            dest_width: i32,
            dest_height: i32,
            x_src: i32,
            y_src: i32,
            src_width: i32,
            src_height: i32,
            lp_bits: *const c_void,
            lpbmi: *const BitmapInfo,
            i_usage: u32,
            rop: u32,
        ) -> i32;
        fn DeleteDC(hdc: *mut c_void) -> i32;
    }

    #[repr(C)]
    struct PrintDlgW {
        l_struct_size: u32,
        hwnd_owner: *mut c_void,
        h_dev_mode: *mut c_void,
        h_dev_names: *mut c_void,
        h_dc: *mut c_void,
        flags: u32,
        n_from_page: u16,
        n_to_page: u16,
        n_min_page: u16,
        n_max_page: u16,
        n_copies: u16,
        h_instance: *mut c_void,
        l_cust_data: isize,
        lpfn_print_hook: *mut c_void,
        lpfn_setup_hook: *mut c_void,
        lp_print_template_name: *const u16,
        lp_setup_template_name: *const u16,
        h_print_template: *mut c_void,
        h_setup_template: *mut c_void,
    }

    #[repr(C)]
    struct DocInfoW {
        cb_size: i32,
        lpsz_doc_name: *const u16,
        lpsz_output: *const u16,
        lpsz_datatype: *const u16,
        fw_type: u32,
    }

    #[repr(C)]
    struct BitmapInfoHeader {
        bi_size: u32,
        bi_width: i32,
        bi_height: i32,
        bi_planes: u16,
        bi_bit_count: u16,
        bi_compression: u32,
        bi_size_image: u32,
        bi_x_pels_per_meter: i32,
        bi_y_pels_per_meter: i32,
        bi_clr_used: u32,
        bi_clr_important: u32,
    }

    #[repr(C)]
    struct BitmapInfo {
        bmi_header: BitmapInfoHeader,
        bmi_colors: [u32; 1],
    }

    struct PrinterDcGuard(*mut c_void);
    impl Drop for PrinterDcGuard {
        fn drop(&mut self) {
            if !self.0.is_null() {
                // SAFETY: `self.0` is a valid printer DC returned by `PrintDlgW`.
                unsafe { DeleteDC(self.0) };
            }
        }
    }

    struct GlobalHandleGuard(*mut c_void);
    impl Drop for GlobalHandleGuard {
        fn drop(&mut self) {
            if !self.0.is_null() {
                // SAFETY: `self.0` is a Win32 HGLOBAL returned by `PrintDlgW`.
                unsafe { GlobalFree(self.0) };
            }
        }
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

    pub fn print_document(job: &PrintJob) -> Result<PrintOutcome, CoreError> {
        let page_count = job.page_count();
        let max_page_u16 = page_count.min(u16::MAX as usize) as u16;

        let mut pd = PrintDlgW {
            l_struct_size: size_of::<PrintDlgW>() as u32,
            hwnd_owner: ptr::null_mut(),
            h_dev_mode: ptr::null_mut(),
            h_dev_names: ptr::null_mut(),
            h_dc: ptr::null_mut(),
            flags: PD_RETURNDC | PD_NOSELECTION | PD_USEDEVMODECOPIESANDCOLLATE,
            n_from_page: 1,
            n_to_page: max_page_u16,
            n_min_page: 1,
            n_max_page: max_page_u16,
            n_copies: 1,
            h_instance: ptr::null_mut(),
            l_cust_data: 0,
            lpfn_print_hook: ptr::null_mut(),
            lpfn_setup_hook: ptr::null_mut(),
            lp_print_template_name: ptr::null(),
            lp_setup_template_name: ptr::null(),
            h_print_template: ptr::null_mut(),
            h_setup_template: ptr::null_mut(),
        };

        // SAFETY: `pd` is initialized with its exact byte size and valid null pointers.
        let dlg_ok = unsafe { PrintDlgW(&mut pd) };
        let _dev_mode_guard = GlobalHandleGuard(pd.h_dev_mode);
        let _dev_names_guard = GlobalHandleGuard(pd.h_dev_names);

        if dlg_ok == 0 {
            let err_code = unsafe { CommDlgExtendedError() };
            if err_code == 0 {
                return Ok(PrintOutcome::Cancelled);
            }
            return Err(CoreError::Desktop(format!(
                "Could not open Windows Print dialog (code 0x{err_code:04X}). Ensure a printer is configured."
            )));
        }

        if pd.h_dc.is_null() {
            return Err(CoreError::Desktop(
                "Windows Print dialog did not return a valid printer device context.".to_string(),
            ));
        }
        let _dc_guard = PrinterDcGuard(pd.h_dc);

        let (from_page, to_page) = if (pd.flags & PD_PAGENUMS) != 0 {
            let last = page_count - 1;
            let from = (pd.n_from_page.saturating_sub(1) as usize).min(last);
            let to = (pd.n_to_page.saturating_sub(1) as usize).min(last);
            (from.min(to), from.max(to))
        } else {
            (0, page_count - 1)
        };

        // SAFETY: `pd.h_dc` is a valid printer DC guarded by `_dc_guard`.
        let printer_w = unsafe { GetDeviceCaps(pd.h_dc, HORZRES) }.max(1);
        let printer_h = unsafe { GetDeviceCaps(pd.h_dc, VERTRES) }.max(1);

        let render_max_w = (printer_w as u32).min(MAX_PRINT_RENDER_WIDTH);
        let render_max_h = (printer_h as u32).min(MAX_PRINT_RENDER_HEIGHT);
        let wide_doc_name = to_wide_null(OsStr::new(job.title()));
        let doc_info = DocInfoW {
            cb_size: size_of::<DocInfoW>() as i32,
            lpsz_doc_name: wide_doc_name.as_ptr(),
            lpsz_output: ptr::null(),
            lpsz_datatype: ptr::null(),
            fw_type: 0,
        };

        // SAFETY: `pd.h_dc` is valid and `doc_info` points to a live UTF-16 string.
        if unsafe { StartDocW(pd.h_dc, &doc_info) } <= 0 {
            return Err(CoreError::Desktop(
                "Windows printer could not start the print job.".to_string(),
            ));
        }

        // One page at a time, so that a long document does not have to fit into memory.
        let send_pages = || -> Result<(), CoreError> {
            for _ in 0..pd.n_copies.max(1) {
                for page_index in from_page..=to_page {
                    let page = job.render_page(page_index, render_max_w, render_max_h)?;
                    print_page(pd.h_dc, &page, printer_w, printer_h)?;
                }
            }
            Ok(())
        };
        if let Err(err) = send_pages() {
            // SAFETY: `pd.h_dc` is valid and has a started print job.
            unsafe { AbortDoc(pd.h_dc) };
            return Err(err);
        }

        // SAFETY: `pd.h_dc` is valid and has a started print job.
        if unsafe { EndDoc(pd.h_dc) } <= 0 {
            return Err(CoreError::Desktop(
                "Windows printer failed while finalizing the print job.".to_string(),
            ));
        }
        Ok(PrintOutcome::Printed)
    }

    fn print_page(
        h_dc: *mut c_void,
        page: &PrintedPdfPage,
        printer_w: i32,
        printer_h: i32,
    ) -> Result<(), CoreError> {
        // SAFETY: the caller passes a valid printer DC with a started print job.
        if unsafe { StartPage(h_dc) } <= 0 {
            return Err(CoreError::Desktop(
                "Windows printer failed while starting a page.".to_string(),
            ));
        }

        let scale =
            (printer_w as f64 / page.width as f64).min(printer_h as f64 / page.height as f64);
        let dest_w = ((page.width as f64 * scale).round() as i32).max(1);
        let dest_h = ((page.height as f64 * scale).round() as i32).max(1);
        let dest_x = (printer_w - dest_w) / 2;
        let dest_y = (printer_h - dest_h) / 2;

        let bmi = BitmapInfo {
            bmi_header: BitmapInfoHeader {
                bi_size: size_of::<BitmapInfoHeader>() as u32,
                bi_width: page.width as i32,
                bi_height: -(page.height as i32),
                bi_planes: 1,
                bi_bit_count: 32,
                bi_compression: BI_RGB,
                bi_size_image: 0,
                bi_x_pels_per_meter: 0,
                bi_y_pels_per_meter: 0,
                bi_clr_used: 0,
                bi_clr_important: 0,
            },
            bmi_colors: [0],
        };

        // SAFETY: `page.bgra_bytes` has `width * height * 4` bytes matching `bmi`.
        unsafe {
            SetStretchBltMode(h_dc, HALFTONE);
            StretchDIBits(
                h_dc,
                dest_x,
                dest_y,
                dest_w,
                dest_h,
                0,
                0,
                page.width as i32,
                page.height as i32,
                page.bgra_bytes.as_ptr() as *const c_void,
                &bmi,
                DIB_RGB_COLORS,
                SRCCOPY,
            );
        }

        // SAFETY: the page was started above.
        if unsafe { EndPage(h_dc) } <= 0 {
            return Err(CoreError::Desktop(
                "Windows printer failed while finishing a page.".to_string(),
            ));
        }
        Ok(())
    }

    fn percent_encode_mailto_subject(input: &str) -> String {
        let mut out = String::with_capacity(input.len());
        for b in input.bytes() {
            if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
                out.push(b as char);
            } else {
                out.push_str(&format!("%{b:02X}"));
            }
        }
        out
    }

    fn share_via_mailto_fallback(path: &Path, subject: &str) -> Result<Option<String>, CoreError> {
        copy_file_to_clipboard(path)?;
        let mailto = format!(
            "mailto:?subject={}",
            percent_encode_mailto_subject(subject)
        );
        let _com_guard = ComStaGuard::init();
        let verb = to_wide_null(OsStr::new("open"));
        let target = to_wide_null(OsStr::new(&mailto));
        // SAFETY: `verb` and `target` are valid null-terminated UTF-16 strings.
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
            return Ok(Some(
                "Document copied to clipboard. Open your mail app and press Ctrl+V to attach."
                    .to_string(),
            ));
        }
        Ok(Some(
            "Document copied. Press Ctrl+V in your mail app to attach.".to_string(),
        ))
    }

    pub fn share_via_default_mail(path: &Path, subject: &str) -> Result<Option<String>, CoreError> {
        ensure_file_exists(path, "sharing")?;

        let _com_guard = ComStaGuard::init();
        let dll_name = to_wide_null(OsStr::new("mapi32.dll"));
        // SAFETY: `dll_name` is a valid null-terminated UTF-16 string; restricting search to System32 prevents DLL hijacking.
        let h_mod =
            unsafe { LoadLibraryExW(dll_name.as_ptr(), ptr::null_mut(), LOAD_LIBRARY_SEARCH_SYSTEM32) };
        if h_mod.is_null() {
            return share_via_mailto_fallback(path, subject);
        }
        let _module_guard = ModuleGuard(h_mod);

        // SAFETY: `h_mod` is a valid module handle and proc name is null-terminated ASCII.
        let proc = unsafe { GetProcAddress(h_mod, b"MAPISendMailW\0".as_ptr()) };
        if proc.is_null() {
            return share_via_mailto_fallback(path, subject);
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
            Ok(None)
        } else {
            // New Outlook / modern Windows Mail apps do not implement Simple MAPI (often returning code 2).
            // Fall back cleanly to clipboard copy + mailto: compose so sharing still works smoothly.
            share_via_mailto_fallback(path, subject)
        }
    }

    pub fn reveal_in_explorer(path: &Path) -> Result<(), CoreError> {
        ensure_file_exists(path, "revealing in Explorer")?;
        let normalized = normalize_windows_path(path);
        std::process::Command::new("explorer.exe")
            .arg(format!("/select,{}", normalized.display()))
            .spawn()
            .map_err(|e| {
                CoreError::Desktop(format!("Failed to reveal file in Explorer: {e}"))
            })?;
        Ok(())
    }

    pub fn move_to_recycle_bin(path: &Path) -> Result<(), CoreError> {
        use windows::core::PCWSTR;
        use windows::Win32::UI::Shell::{
            SHFileOperationW, FOF_ALLOWUNDO, FOF_NOCONFIRMATION, FOF_NOERRORUI, FOF_SILENT,
            FOF_WANTNUKEWARNING, FO_DELETE, SHFILEOPSTRUCTW,
        };

        ensure_file_exists(path, "moving it to the Recycle Bin")?;
        let _com = ComStaGuard::init();
        // The list of paths ends with a second null.
        let mut from = to_wide_null(normalize_windows_path(path).as_os_str());
        from.push(0);
        let flags =
            FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_NOERRORUI | FOF_SILENT | FOF_WANTNUKEWARNING;
        let mut operation = SHFILEOPSTRUCTW {
            wFunc: FO_DELETE,
            pFrom: PCWSTR(from.as_ptr()),
            fFlags: flags.0 as u16,
            ..Default::default()
        };
        // SAFETY: `operation` and the double-null-terminated `from` outlive the call.
        let code = unsafe { SHFileOperationW(&mut operation) };
        if code != 0 || operation.fAnyOperationsAborted.as_bool() {
            return Err(CoreError::Desktop(format!(
                "Windows could not move {} to the Recycle Bin (code {code})",
                path.display()
            )));
        }
        Ok(())
    }

    pub fn open_folder_in_explorer(path: &Path) -> Result<(), CoreError> {
        if !path.is_dir() {
            return Err(std::io::Error::new(
                std::io::ErrorKind::NotFound,
                format!("Folder not found: {}", path.display()),
            )
            .into());
        }
        let normalized = normalize_windows_path(path);
        std::process::Command::new("explorer.exe")
            .arg(normalized.as_os_str())
            .spawn()
            .map_err(|e| {
                CoreError::Desktop(format!("Failed to open folder in Explorer: {e}"))
            })?;
        Ok(())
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
        let validated = crate::ipc_validation::validate_external_url(url)?;
        shell_open(&validated, "Failed to open URL in default browser")
    }

    pub fn open_default_apps_settings() -> Result<(), CoreError> {
        shell_open(
            &super::default_apps_settings_uri(is_packaged()),
            "Failed to open Default apps in Windows Settings",
        )
    }

    pub fn opens_with_jazzdocs(extension: &str) -> bool {
        let _com_guard = ComStaGuard::init();
        super::is_jazzdocs(
            query_association(extension, ASSOCSTR_APPID).as_deref(),
            query_association(extension, ASSOCSTR_EXECUTABLE).as_deref(),
        )
    }

    /// What Windows knows about the default app of an extension, if it has that detail.
    fn query_association(extension: &str, detail: i32) -> Option<String> {
        let extension = to_wide_null(OsStr::new(extension));
        let mut buffer = [0u16; MAX_ASSOC_LENGTH];
        let mut length = MAX_ASSOC_LENGTH as u32;
        // SAFETY: `extension` is null-terminated and alive across the call, and `length` holds the
        // size of `buffer` in characters.
        let result = unsafe {
            AssocQueryStringW(
                ASSOCF_NOTRUNCATE,
                detail,
                extension.as_ptr(),
                ptr::null(),
                buffer.as_mut_ptr(),
                &mut length,
            )
        };
        if result != S_OK {
            return None;
        }
        let end = buffer.iter().position(|&unit| unit == 0)?;
        Some(String::from_utf16_lossy(&buffer[..end]))
    }

    /// Whether the app runs from its MSIX package.
    fn is_packaged() -> bool {
        let mut length = 0;
        // SAFETY: With a length of 0, Windows only writes the required length to `length`.
        let result = unsafe { GetCurrentPackageFullName(&mut length, ptr::null_mut()) };
        result == ERROR_INSUFFICIENT_BUFFER
    }

    fn shell_open(target: &str, failure: &str) -> Result<(), CoreError> {
        let _com_guard = ComStaGuard::init();
        let verb = to_wide_null(OsStr::new("open"));
        let target = to_wide_null(OsStr::new(target));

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
            return Err(CoreError::Desktop(format!("{failure} (code {result})")));
        }
        Ok(())
    }
}

impl DesktopAdapter for WindowsDesktopAdapter {
    #[cfg(windows)]
    fn print_document(&self, job: &PrintJob) -> Result<PrintOutcome, CoreError> {
        win::print_document(job)
    }

    #[cfg(not(windows))]
    fn print_document(&self, job: &PrintJob) -> Result<PrintOutcome, CoreError> {
        Err(CoreError::Desktop(format!(
            "Printing '{}' is only supported on Windows",
            job.title()
        )))
    }

    #[cfg(windows)]
    fn share_via_default_mail(&self, path: &Path, subject: &str) -> Result<Option<String>, CoreError> {
        win::share_via_default_mail(path, subject)
    }

    #[cfg(not(windows))]
    fn share_via_default_mail(&self, path: &Path, _subject: &str) -> Result<Option<String>, CoreError> {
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

    #[cfg(windows)]
    fn open_default_apps_settings(&self) -> Result<(), CoreError> {
        win::open_default_apps_settings()
    }

    #[cfg(not(windows))]
    fn open_default_apps_settings(&self) -> Result<(), CoreError> {
        Err(CoreError::Desktop(
            "Setting the default app is only supported on Windows".to_string(),
        ))
    }

    #[cfg(windows)]
    fn opens_with_jazzdocs(&self, extension: &str) -> Result<bool, CoreError> {
        Ok(win::opens_with_jazzdocs(extension))
    }

    #[cfg(not(windows))]
    fn opens_with_jazzdocs(&self, extension: &str) -> Result<bool, CoreError> {
        Err(CoreError::Desktop(format!(
            "Finding the default app for '{extension}' is only supported on Windows"
        )))
    }

    #[cfg(windows)]
    fn reveal_in_explorer(&self, path: &Path) -> Result<(), CoreError> {
        win::reveal_in_explorer(path)
    }

    #[cfg(not(windows))]
    fn reveal_in_explorer(&self, path: &Path) -> Result<(), CoreError> {
        Err(CoreError::Desktop(format!(
            "Revealing '{}' in Explorer is only supported on Windows",
            path.display()
        )))
    }

    #[cfg(windows)]
    fn open_folder_in_explorer(&self, path: &Path) -> Result<(), CoreError> {
        win::open_folder_in_explorer(path)
    }

    #[cfg(not(windows))]
    fn open_folder_in_explorer(&self, path: &Path) -> Result<(), CoreError> {
        Err(CoreError::Desktop(format!(
            "Opening folder '{}' in Explorer is only supported on Windows",
            path.display()
        )))
    }

    #[cfg(windows)]
    fn move_to_recycle_bin(&self, path: &Path) -> Result<(), CoreError> {
        win::move_to_recycle_bin(path)
    }
}
