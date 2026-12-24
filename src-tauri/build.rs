use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

const PDFIUM_VERSION: &str = "8179";

fn is_valid_dll(path: &Path) -> bool {
    let Ok(bytes) = fs::read(path) else {
        return false;
    };
    bytes.len() > 100_000 && bytes.starts_with(b"MZ")
}

fn ensure_pdfium_dll(manifest_dir: &Path) -> PathBuf {
    println!("cargo:rerun-if-env-changed=PDFIUM_DLL_PATH");
    println!("cargo:rerun-if-env-changed=PDFIUM_LIB_DIR");

    let resources_dir = manifest_dir.join("resources");
    let target_dll = resources_dir.join("pdfium.dll");
    println!("cargo:rerun-if-changed={}", target_dll.display());

    // 1. Honor explicit PDFIUM_DLL_PATH override if provided
    if let Ok(explicit_dll) = env::var("PDFIUM_DLL_PATH") {
        let explicit_path = PathBuf::from(&explicit_dll);
        if is_valid_dll(&explicit_path) {
            if !is_valid_dll(&target_dll) {
                let _ = fs::create_dir_all(&resources_dir);
                let _ = fs::copy(&explicit_path, &target_dll);
            }
            return explicit_path
                .parent()
                .map(Path::to_path_buf)
                .unwrap_or(resources_dir);
        }
    }

    // 2. Honor PDFIUM_LIB_DIR override if provided
    if let Ok(lib_dir) = env::var("PDFIUM_LIB_DIR") {
        let candidate = PathBuf::from(&lib_dir).join("pdfium.dll");
        if is_valid_dll(&candidate) {
            if !is_valid_dll(&target_dll) {
                let _ = fs::create_dir_all(&resources_dir);
                let _ = fs::copy(&candidate, &target_dll);
            }
            return PathBuf::from(lib_dir);
        }
    }

    // 3. Reuse already-provisioned src-tauri/resources/pdfium.dll
    if is_valid_dll(&target_dll) {
        return resources_dir;
    }

    // 4. Automatically provision Apache-2.0 Windows pdfium.dll via scripts/fetch-pdfium.ps1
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

    resources_dir
}

fn main() {
    let manifest_dir = PathBuf::from(env::var("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR"));
    let pdfium_dir = ensure_pdfium_dll(&manifest_dir);
    println!("cargo:rustc-env=JAZZDOCS_PDFIUM_DIR={}", pdfium_dir.display());
    tauri_build::build()
}
