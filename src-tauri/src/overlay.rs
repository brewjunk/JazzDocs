use crate::core::CoreError;
use crate::fs_util;
use crate::pdf::{
    PdfAnnotation, PdfBookmarkItem, PdfFormFieldInfo, PdfImagePlacement, PdfPageSpec, PdfTextEdit,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::io::{BufReader, Read};
use std::path::{Path, PathBuf};

/// Before version 2, what came from the **PDF Document** was placed as if its pages were not
/// rotated. Now all positions are relative to the page as the user sees it.
const OVERLAY_FORMAT_VERSION: u32 = 2;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct PdfOverlayData {
    #[serde(default)]
    pub overlay_mode: bool,
    #[serde(default)]
    pub bookmarks: Vec<PdfBookmarkItem>,
    #[serde(default)]
    pub annotations: Vec<PdfAnnotation>,
    #[serde(default)]
    pub page_specs: Option<Vec<PdfPageSpec>>,
    #[serde(default)]
    pub text_edits: Vec<PdfTextEdit>,
    #[serde(default)]
    pub images: Vec<PdfImagePlacement>,
    #[serde(default)]
    pub form_fields: Vec<PdfFormFieldInfo>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfOverlayRecord {
    pub version: u32,
    pub canonical_path: String,
    pub source_sha256: String,
    pub data: PdfOverlayData,
    /// What the **PDF Document** held when the edits were made. It tells the user's edits apart
    /// from those another program makes later. Overlays saved by older versions do not have it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base: Option<PdfSourceContent>,
}

/// The content of a **PDF Document** on disk that the user can edit.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct PdfSourceContent {
    pub page_count: usize,
    pub annotations: Vec<PdfAnnotation>,
    pub bookmarks: Vec<PdfBookmarkItem>,
    pub form_fields: Vec<PdfFormFieldInfo>,
}

/// The version of a **PDF Document** that unsaved edits were made on.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfEditedVersion {
    pub sha256: String,
    pub base: Option<PdfSourceContent>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfOverlaySnapshot {
    pub hash_mismatch: bool,
    pub source_sha256: String,
    pub saved_sha256: String,
    #[serde(flatten)]
    pub data: PdfOverlayData,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalPdfChange {
    pub doc_id: String,
}

impl PdfOverlayRecord {
    pub fn ignores_page_rotation(&self) -> bool {
        self.version < 2
    }
}

impl PdfOverlaySnapshot {
    pub fn from_record(record: &PdfOverlayRecord, current_sha256: &str) -> Self {
        Self {
            hash_mismatch: record.source_sha256 != current_sha256,
            source_sha256: current_sha256.to_string(),
            saved_sha256: record.source_sha256.clone(),
            data: record.data.clone(),
        }
    }
}

pub fn canonical_pdf_path(path: &Path) -> String {
    let resolved = fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    let raw = resolved.to_string_lossy();
    let stripped = if cfg!(windows) {
        raw.strip_prefix(r"\\?\").unwrap_or(&raw)
    } else {
        raw.as_ref()
    };
    fs_util::normalize_path_key(stripped)
}

pub fn sha256_file(path: &Path) -> Result<String, CoreError> {
    let file = File::open(path)?;
    let mut reader = BufReader::with_capacity(64 * 1024, file);
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = reader.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hex_encode(&hasher.finalize()))
}

fn sha256_str(input: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(input.as_bytes());
    hex_encode(&hasher.finalize())
}

fn hex_encode(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for &b in bytes {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0x0f) as usize] as char);
    }
    out
}

fn overlay_file_path(app_data_dir: &Path, canonical_path: &str) -> PathBuf {
    let key_hash = sha256_str(canonical_path);
    app_data_dir.join("overlays").join(format!("{key_hash}.json"))
}

pub fn read_overlay(
    app_data_dir: &Path,
    path: &Path,
) -> Result<Option<PdfOverlayRecord>, CoreError> {
    let canonical = canonical_pdf_path(path);
    let overlay_path = overlay_file_path(app_data_dir, &canonical);
    if !overlay_path.exists() {
        return Ok(None);
    }
    let raw = fs::read_to_string(&overlay_path)?;
    let record: PdfOverlayRecord = serde_json::from_str(&raw)?;
    Ok(Some(record))
}

pub fn write_overlay(
    app_data_dir: &Path,
    path: &Path,
    source_sha256: &str,
    data: PdfOverlayData,
    base: Option<PdfSourceContent>,
) -> Result<PdfOverlayRecord, CoreError> {
    let canonical = canonical_pdf_path(path);
    let overlay_path = overlay_file_path(app_data_dir, &canonical);
    if let Some(parent) = overlay_path.parent() {
        fs::create_dir_all(parent)?;
    }

    let record = PdfOverlayRecord {
        version: OVERLAY_FORMAT_VERSION,
        canonical_path: canonical,
        source_sha256: source_sha256.to_string(),
        data,
        base,
    };
    let json = serde_json::to_string_pretty(&record)?;
    fs_util::write_atomic(&overlay_path, json.as_bytes())?;

    Ok(record)
}

pub fn delete_overlay(app_data_dir: &Path, path: &Path) -> Result<bool, CoreError> {
    let canonical = canonical_pdf_path(path);
    let overlay_path = overlay_file_path(app_data_dir, &canonical);
    if !overlay_path.exists() {
        return Ok(false);
    }
    fs::remove_file(&overlay_path)?;
    Ok(true)
}
