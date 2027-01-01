//! Adds New Markdown File to the right-click menu of folders for the Microsoft Store package, which
//! cannot write the registry entry that the installers use. Windows loads this library into a
//! process of its own, not into Windows Explorer, and finds it through `AppxManifest.xml`.
#![cfg(windows)]

use std::cell::RefCell;
use std::ffi::c_void;
use std::os::windows::ffi::OsStringExt;
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use windows::core::{implement, Interface, IUnknown, Ref, Result, BOOL, GUID, HRESULT, HSTRING, PWSTR};
use windows::Win32::Foundation::{
    CLASS_E_CLASSNOTAVAILABLE, CLASS_E_NOAGGREGATION, E_FAIL, E_NOTIMPL, E_POINTER, HMODULE,
    S_FALSE, S_OK,
};
use windows::Win32::System::Com::{
    CoTaskMemFree, IBindCtx, IClassFactory, IClassFactory_Impl, IServiceProvider,
};
use windows::Win32::System::LibraryLoader::{
    GetModuleFileNameW, GetModuleHandleExW, GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS,
    GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT,
};
use windows::Win32::System::Ole::{IObjectWithSite, IObjectWithSite_Impl};
use windows::Win32::UI::Shell::{
    IEnumExplorerCommand, IExplorerCommand, IExplorerCommand_Impl, IFolderView, IShellBrowser,
    IShellItem, IShellItemArray, SHStrDupW, SID_STopLevelBrowser, ECF_DEFAULT, ECS_ENABLED,
    SIGDN_FILESYSPATH,
};

/// Also in `msix/AppxManifest.template.xml`.
const NEW_MARKDOWN_COMMAND: GUID = GUID::from_u128(0x02fa5fa75dc74d059861969a8d948a24);

/// Objects that are in use. Windows unloads the library only when there are none.
static LIVE_OBJECTS: AtomicUsize = AtomicUsize::new(0);

struct LiveObject;

impl LiveObject {
    fn new() -> Self {
        LIVE_OBJECTS.fetch_add(1, Ordering::SeqCst);
        Self
    }
}

impl Drop for LiveObject {
    fn drop(&mut self) {
        LIVE_OBJECTS.fetch_sub(1, Ordering::SeqCst);
    }
}

// Not agile, because the site belongs to the thread that set it.
#[implement(IExplorerCommand, IObjectWithSite, Agile = false)]
struct NewMarkdownCommand {
    site: RefCell<Option<IUnknown>>,
    _live: LiveObject,
}

impl IExplorerCommand_Impl for NewMarkdownCommand_Impl {
    fn GetTitle(&self, _items: Ref<IShellItemArray>) -> Result<PWSTR> {
        duplicate("New Markdown File")
    }

    fn GetIcon(&self, _items: Ref<IShellItemArray>) -> Result<PWSTR> {
        duplicate(&format!("{},0", beside_library("jazz-md.ico")?.display()))
    }

    fn GetToolTip(&self, _items: Ref<IShellItemArray>) -> Result<PWSTR> {
        Err(E_NOTIMPL.into())
    }

    fn GetCanonicalName(&self) -> Result<GUID> {
        Ok(NEW_MARKDOWN_COMMAND)
    }

    fn GetState(&self, _items: Ref<IShellItemArray>, _ok_to_be_slow: BOOL) -> Result<u32> {
        Ok(ECS_ENABLED.0 as u32)
    }

    fn Invoke(&self, items: Ref<IShellItemArray>, _context: Ref<IBindCtx>) -> Result<()> {
        // A copy, because Windows can set another site while the calls below wait.
        let site = self.site.borrow().clone();
        let folder = items
            .as_ref()
            .and_then(|items| folder_of_items(items).ok())
            .map_or_else(|| folder_of_site(site.as_ref()), Ok)?;
        std::process::Command::new(beside_library("jazzdocs.exe")?)
            .arg("--new-markdown")
            .arg(folder)
            .spawn()
            .map(|_| ())
            .map_err(|_| E_FAIL.into())
    }

    fn GetFlags(&self) -> Result<u32> {
        Ok(ECF_DEFAULT.0 as u32)
    }

    fn EnumSubCommands(&self) -> Result<IEnumExplorerCommand> {
        Err(E_NOTIMPL.into())
    }
}

impl IObjectWithSite_Impl for NewMarkdownCommand_Impl {
    fn SetSite(&self, site: Ref<IUnknown>) -> Result<()> {
        // The old site is released only after the borrow, as that can call back.
        let _old = self.site.replace(site.cloned());
        Ok(())
    }

    fn GetSite(&self, iid: *const GUID, site: *mut *mut c_void) -> Result<()> {
        if site.is_null() {
            return Err(E_POINTER.into());
        }
        // SAFETY: The caller passes valid pointers, and `site` was checked.
        unsafe {
            *site = std::ptr::null_mut();
            match self.site.borrow().as_ref() {
                Some(current) => current.query(iid, site).ok(),
                None => Err(E_FAIL.into()),
            }
        }
    }
}

/// Windows passes the folder itself when the user right-clicks its background.
fn folder_of_items(items: &IShellItemArray) -> Result<PathBuf> {
    // SAFETY: `items` is a valid COM object.
    unsafe { path_of(&items.GetItemAt(0)?) }
}

/// The folder that the window shows, for when Windows passes no folder.
fn folder_of_site(site: Option<&IUnknown>) -> Result<PathBuf> {
    let services: IServiceProvider = site.ok_or(E_FAIL)?.cast()?;
    // SAFETY: All of these are valid COM objects.
    unsafe {
        let browser: IShellBrowser = services.QueryService(&SID_STopLevelBrowser)?;
        let view: IFolderView = browser.QueryActiveShellView()?.cast()?;
        path_of(&view.GetFolder::<IShellItem>()?)
    }
}

unsafe fn path_of(item: &IShellItem) -> Result<PathBuf> {
    let name = item.GetDisplayName(SIGDN_FILESYSPATH)?;
    let path = PathBuf::from(std::ffi::OsString::from_wide(name.as_wide()));
    CoTaskMemFree(Some(name.0 as *const c_void));
    Ok(path)
}

/// The caller frees the text.
fn duplicate(text: &str) -> Result<PWSTR> {
    // SAFETY: The text ends with a zero, as SHStrDupW needs.
    unsafe { SHStrDupW(&HSTRING::from(text)) }
}

/// A file of the package, which has this library next to the app.
fn beside_library(name: &str) -> Result<PathBuf> {
    let mut module = HMODULE::default();
    let mut buffer = [0u16; 1024];
    // SAFETY: The address is inside this library, which stays loaded while its code runs.
    let length = unsafe {
        GetModuleHandleExW(
            GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS | GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT,
            windows::core::PCWSTR(beside_library as *const u16),
            &mut module,
        )?;
        GetModuleFileNameW(Some(module), &mut buffer) as usize
    };
    if length == 0 || length == buffer.len() {
        return Err(E_FAIL.into());
    }
    let library = PathBuf::from(std::ffi::OsString::from_wide(&buffer[..length]));
    Ok(library.with_file_name(name))
}

#[implement(IClassFactory)]
struct CommandFactory {
    _live: LiveObject,
}

impl IClassFactory_Impl for CommandFactory_Impl {
    fn CreateInstance(
        &self,
        outer: Ref<IUnknown>,
        iid: *const GUID,
        object: *mut *mut c_void,
    ) -> Result<()> {
        if object.is_null() {
            return Err(E_POINTER.into());
        }
        // SAFETY: The caller passes valid pointers, and `object` was checked.
        unsafe {
            *object = std::ptr::null_mut();
            if outer.is_some() {
                return Err(CLASS_E_NOAGGREGATION.into());
            }
            let command: IExplorerCommand = NewMarkdownCommand {
                site: RefCell::new(None),
                _live: LiveObject::new(),
            }
            .into();
            command.query(iid, object).ok()
        }
    }

    fn LockServer(&self, lock: BOOL) -> Result<()> {
        if lock.as_bool() {
            LIVE_OBJECTS.fetch_add(1, Ordering::SeqCst);
        } else {
            LIVE_OBJECTS.fetch_sub(1, Ordering::SeqCst);
        }
        Ok(())
    }
}

/// # Safety
/// COM calls this with valid pointers.
#[no_mangle]
pub unsafe extern "system" fn DllGetClassObject(
    class: *const GUID,
    iid: *const GUID,
    object: *mut *mut c_void,
) -> HRESULT {
    if class.is_null() || iid.is_null() || object.is_null() {
        return E_POINTER;
    }
    *object = std::ptr::null_mut();
    if *class != NEW_MARKDOWN_COMMAND {
        return CLASS_E_CLASSNOTAVAILABLE;
    }
    let factory: IClassFactory = CommandFactory { _live: LiveObject::new() }.into();
    factory.query(iid, object)
}

#[no_mangle]
pub extern "system" fn DllCanUnloadNow() -> HRESULT {
    if LIVE_OBJECTS.load(Ordering::SeqCst) == 0 {
        S_OK
    } else {
        S_FALSE
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows::Win32::System::Com::{CoInitializeEx, COINIT_APARTMENTTHREADED};
    use windows::Win32::UI::Shell::{SHCreateItemFromParsingName, SHCreateShellItemArrayFromShellItem};

    #[test]
    fn com_gets_the_command_and_its_folder_and_can_unload_it_afterwards() {
        let parent = tempfile::TempDir::new().expect("temp dir");
        let folder = parent.path().join("Notes ü 笔记");
        std::fs::create_dir(&folder).expect("create folder");
        // SAFETY: The pointers are valid, and COM is set up first.
        unsafe {
            CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok().expect("COM");
            let mut raw = std::ptr::null_mut();
            DllGetClassObject(&NEW_MARKDOWN_COMMAND, &IClassFactory::IID, &mut raw)
                .ok()
                .expect("factory");
            let factory = IClassFactory::from_raw(raw);
            let command: IExplorerCommand = factory.CreateInstance(None).expect("command");
            assert_eq!(DllCanUnloadNow(), S_FALSE);

            let title = command.GetTitle(None).expect("title");
            assert_eq!(title.to_string().expect("text"), "New Markdown File");
            CoTaskMemFree(Some(title.0 as *const c_void));

            let item: IShellItem =
                SHCreateItemFromParsingName(&HSTRING::from(folder.as_path()), None).expect("item");
            let items: IShellItemArray =
                SHCreateShellItemArrayFromShellItem(&item).expect("items");
            // The temp folder can have a short name such as RUNNER~1, which Windows spells out.
            let found = folder_of_items(&items).expect("folder");
            assert_eq!(found.canonicalize().expect("found"), folder.canonicalize().expect("folder"));
            // Without items and without a window, there is no folder to use.
            assert!(command.Invoke(None, None).is_err());

            drop((command, factory));
            assert_eq!(DllCanUnloadNow(), S_OK);
        }
    }

    #[test]
    fn other_classes_are_refused() {
        let mut raw = std::ptr::null_mut();
        // SAFETY: The pointers are valid.
        let result = unsafe { DllGetClassObject(&GUID::zeroed(), &IClassFactory::IID, &mut raw) };
        assert_eq!(result, CLASS_E_CLASSNOTAVAILABLE);
        assert!(raw.is_null());
    }
}
