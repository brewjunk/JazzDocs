use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

const PDFIUM_VERSION: &str = "8179";

/// The PDFium library, and the bytes that such a file starts with on this system.
#[cfg(windows)]
const PDFIUM_LIBRARY: (&str, &[u8]) = ("pdfium.dll", b"MZ");
#[cfg(not(windows))]
const PDFIUM_LIBRARY: (&str, &[u8]) = ("libpdfium.so", b"\x7fELF");

fn is_valid_dll(path: &Path) -> bool {
    let Ok(bytes) = fs::read(path) else {
        return false;
    };
    bytes.len() > 100_000 && bytes.starts_with(PDFIUM_LIBRARY.1)
}

fn stage_override_dll(source_dll: &Path, resources_dir: &Path, target_dll: &Path) -> Option<PathBuf> {
    if !is_valid_dll(source_dll) {
        return None;
    }
    if !is_valid_dll(target_dll) {
        let _ = fs::create_dir_all(resources_dir);
        let _ = fs::copy(source_dll, target_dll);
    }
    Some(
        source_dll
            .parent()
            .map(Path::to_path_buf)
            .unwrap_or_else(|| resources_dir.to_path_buf()),
    )
}

fn ensure_pdfium_dll(manifest_dir: &Path) -> PathBuf {
    println!("cargo:rerun-if-env-changed=PDFIUM_DLL_PATH");
    println!("cargo:rerun-if-env-changed=PDFIUM_LIB_DIR");

    let resources_dir = manifest_dir.join("resources");
    let target_dll = resources_dir.join(PDFIUM_LIBRARY.0);
    println!("cargo:rerun-if-changed={}", target_dll.display());

    if let Ok(explicit_dll) = env::var("PDFIUM_DLL_PATH") {
        if let Some(dir) = stage_override_dll(&PathBuf::from(explicit_dll), &resources_dir, &target_dll) {
            return dir;
        }
    }

    if let Ok(lib_dir) = env::var("PDFIUM_LIB_DIR") {
        let candidate = PathBuf::from(&lib_dir).join(PDFIUM_LIBRARY.0);
        if let Some(dir) = stage_override_dll(&candidate, &resources_dir, &target_dll) {
            return dir;
        }
    }

    if is_valid_dll(&target_dll) {
        return resources_dir;
    }

    if cfg!(target_os = "windows") {
        let script = manifest_dir
            .parent()
            .unwrap_or(manifest_dir)
            .join("scripts")
            .join("fetch-pdfium.ps1");
        if script.exists() {
            let status = Command::new("powershell")
                .args([
                    "-NoProfile",
                    "-ExecutionPolicy",
                    "Bypass",
                    "-File",
                    &script.to_string_lossy(),
                    "-Version",
                    PDFIUM_VERSION,
                    "-Destination",
                    &target_dll.to_string_lossy(),
                ])
                .status();

            match status {
                Ok(exit) if exit.success() && is_valid_dll(&target_dll) => {
                    return resources_dir;
                }
                Ok(exit) => {
                    panic!(
                        "Failed to auto-provision Apache-2.0 pdfium.dll (exit code {:?}). \
                         Run `powershell -File scripts/fetch-pdfium.ps1` with network access \
                         or set PDFIUM_DLL_PATH / PDFIUM_LIB_DIR.",
                        exit.code()
                    );
                }
                Err(err) => {
                    panic!(
                        "Failed to invoke scripts/fetch-pdfium.ps1: {err}. \
                         Provision pdfium.dll into {} or set PDFIUM_DLL_PATH.",
                        target_dll.display()
                    );
                }
            }
        }
    }

    if cfg!(target_os = "linux") {
        let script = manifest_dir
            .parent()
            .unwrap_or(manifest_dir)
            .join("scripts")
            .join("fetch-pdfium.sh");
        let status = Command::new("bash")
            .arg(&script)
            .arg(PDFIUM_VERSION)
            .arg(&target_dll)
            .status();
        if !matches!(status, Ok(exit) if exit.success()) || !is_valid_dll(&target_dll) {
            panic!(
                "Failed to provide {}. Run `bash scripts/fetch-pdfium.sh` with network access \
                 or set PDFIUM_DLL_PATH / PDFIUM_LIB_DIR.",
                target_dll.display()
            );
        }
    }

    resources_dir
}

fn main() {
    let manifest_dir = PathBuf::from(env::var("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR"));
    println!("cargo:rerun-if-changed=icons/icon.ico");
    println!("cargo:rerun-if-changed=icons/32x32.png");
    println!("cargo:rerun-if-changed=icons/128x128.png");
    let pdfium_dir = ensure_pdfium_dll(&manifest_dir);
    println!("cargo:rustc-env=JAZZDOCS_PDFIUM_DIR={}", pdfium_dir.display());
    tauri_build::build()
}
