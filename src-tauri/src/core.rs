use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use thiserror::Error;

const MAX_RECENT_DOCUMENTS: usize = 10;

#[derive(Debug, Error)]
pub enum CoreError {
    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),
    #[error("Serialization error: {0}")]
    Serialization(#[from] serde_json::Error),
    #[error("Unsupported document format: {0}")]
    UnsupportedFormat(String),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum Theme {
    #[default]
    Light,
    Dark,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
pub struct AppPreferences {
    pub theme: Theme,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DocumentKind {
    Markdown,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RecentDocument {
    pub path: String,
    pub title: String,
    pub kind: DocumentKind,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MarkdownDocument {
    pub path: Option<String>,
    pub title: String,
    pub content: String,
}

pub struct AppCore {
    app_data_dir: PathBuf,
}

impl AppCore {
    pub fn new(app_data_dir: PathBuf) -> Result<Self, CoreError> {
        fs::create_dir_all(&app_data_dir)?;
        Ok(Self { app_data_dir })
    }

    fn preferences_path(&self) -> PathBuf {
        self.app_data_dir.join("preferences.json")
    }

    fn recent_documents_path(&self) -> PathBuf {
        self.app_data_dir.join("recent_documents.json")
    }

    fn read_json_or_default<T: DeserializeOwned + Default>(
        &self,
        path: &Path,
    ) -> Result<T, CoreError> {
        if !path.exists() {
            return Ok(T::default());
        }
        let raw = fs::read_to_string(path)?;
        Ok(serde_json::from_str(&raw)?)
    }

    fn write_json<T: Serialize>(&self, path: &Path, value: &T) -> Result<(), CoreError> {
        let json = serde_json::to_string_pretty(value)?;
        fs::write(path, json)?;
        Ok(())
    }

    pub fn get_preferences(&self) -> Result<AppPreferences, CoreError> {
        self.read_json_or_default(&self.preferences_path())
    }

    pub fn set_theme(&self, theme: Theme) -> Result<AppPreferences, CoreError> {
        let mut prefs = self.get_preferences()?;
        prefs.theme = theme;
        self.write_json(&self.preferences_path(), &prefs)?;
        Ok(prefs)
    }

    pub fn list_recent_documents(&self) -> Result<Vec<RecentDocument>, CoreError> {
        self.read_json_or_default(&self.recent_documents_path())
    }

    fn record_recent_document(&self, path: &Path, kind: DocumentKind) -> Result<(), CoreError> {
        let mut recent = self.list_recent_documents()?;
        let path_str = path.to_string_lossy().to_string();
        let title = document_title(path);
        recent.retain(|entry| !paths_equal(&entry.path, &path_str));
        recent.insert(
            0,
            RecentDocument {
                path: path_str,
                title,
                kind,
            },
        );
        recent.truncate(MAX_RECENT_DOCUMENTS);
        self.write_json(&self.recent_documents_path(), &recent)
    }

    pub fn create_markdown_document(&self) -> MarkdownDocument {
        MarkdownDocument {
            path: None,
            title: "Untitled.md".to_string(),
            content: String::new(),
        }
    }

    pub fn open_markdown_document(&self, path: &Path) -> Result<MarkdownDocument, CoreError> {
        ensure_markdown_extension(path)?;
        let content = fs::read_to_string(path)?;
        self.record_recent_document(path, DocumentKind::Markdown)?;
        Ok(MarkdownDocument {
            path: Some(path.to_string_lossy().to_string()),
            title: document_title(path),
            content,
        })
    }

    pub fn save_markdown_document(
        &self,
        path: &Path,
        content: &str,
    ) -> Result<MarkdownDocument, CoreError> {
        ensure_markdown_extension(path)?;
        if let Some(parent) = path.parent() {
            if !parent.as_os_str().is_empty() {
                fs::create_dir_all(parent)?;
            }
        }
        fs::write(path, content)?;
        self.record_recent_document(path, DocumentKind::Markdown)?;
        Ok(MarkdownDocument {
            path: Some(path.to_string_lossy().to_string()),
            title: document_title(path),
            content: content.to_string(),
        })
    }
}

fn ensure_markdown_extension(path: &Path) -> Result<(), CoreError> {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase());
    match ext.as_deref() {
        Some("md") | Some("markdown") => Ok(()),
        _ => Err(CoreError::UnsupportedFormat(
            path.to_string_lossy().to_string(),
        )),
    }
}

fn document_title(path: &Path) -> String {
    path.file_name()
        .and_then(|n| n.to_str())
        .map(|s| s.to_string())
        .unwrap_or_else(|| "Untitled.md".to_string())
}

fn paths_equal(a: &str, b: &str) -> bool {
    if cfg!(windows) {
        a.eq_ignore_ascii_case(b)
    } else {
        a == b
    }
}
