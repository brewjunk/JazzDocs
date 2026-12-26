use crate::core::CoreError;
use std::fs;
use std::path::{Component, Path, PathBuf, Prefix};

pub const MARKDOWN_EXTENSIONS: &[&str] = &["md", "markdown"];
pub const PDF_EXTENSIONS: &[&str] = &["pdf"];
pub const DOCUMENT_EXTENSIONS: &[&str] = &["md", "markdown", "pdf"];
pub const IMAGE_EXTENSIONS: &[&str] = &["png", "jpg", "jpeg", "webp", "gif", "bmp"];

/// Strips Windows `\\?\` verbatim prefixes produced by `fs::canonicalize`
/// so returned paths remain compatible with UI display, Explorer, and watchers.
pub fn strip_windows_verbatim_prefix(path: PathBuf) -> PathBuf {
    #[cfg(windows)]
    {
        let raw = path.to_string_lossy();
        if let Some(unc_rest) = raw.strip_prefix(r"\\?\UNC\") {
            return PathBuf::from(format!(r"\\{unc_rest}"));
        }
        if let Some(stripped) = raw.strip_prefix(r"\\?\") {
            return PathBuf::from(stripped);
        }
        path
    }
    #[cfg(not(windows))]
    {
        path
    }
}

fn ensure_allowed_extension(path: &Path, allowed_extensions: &[&str]) -> Result<(), CoreError> {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase());
    if ext
        .as_deref()
        .is_some_and(|actual| allowed_extensions.contains(&actual))
    {
        Ok(())
    } else {
        Err(CoreError::UnsupportedFormat(
            path.to_string_lossy().to_string(),
        ))
    }
}

/// Validates raw path syntax before touching the filesystem:
/// - Rejects empty/whitespace-only paths and ASCII control characters (including NUL).
/// - Rejects Windows device and verbatim namespace paths (`\\.\...`, `\\?\...`, and mixed-separator forms).
/// - Rejects relative paths and any `..` (`Component::ParentDir` or verbatim `Normal("..")`) traversal segment.
/// - Requires a valid file name and an extension in `allowed_extensions`.
pub fn validate_path_syntax(path: &Path, allowed_extensions: &[&str]) -> Result<(), CoreError> {
    let raw = path.to_string_lossy();
    if raw.trim().is_empty() {
        return Err(CoreError::InvalidInput(
            "File path must not be empty.".to_string(),
        ));
    }
    if raw.bytes().any(|b| b < 0x20 || b == 0x7F) {
        return Err(CoreError::InvalidInput(
            "File path contains disallowed control characters.".to_string(),
        ));
    }
    let normalized_slashes = raw.replace('/', r"\");
    if normalized_slashes.starts_with(r"\\.\") || normalized_slashes.starts_with(r"\\?\") {
        return Err(CoreError::InvalidInput(format!(
            "Windows device and verbatim namespace paths are not allowed: {raw}"
        )));
    }
    if !path.is_absolute() {
        return Err(CoreError::InvalidInput(format!(
            "File path must be absolute: {raw}"
        )));
    }
    for component in path.components() {
        match component {
            Component::Prefix(prefix)
                if matches!(
                    prefix.kind(),
                    Prefix::DeviceNS(_)
                        | Prefix::Verbatim(_)
                        | Prefix::VerbatimUNC(_, _)
                        | Prefix::VerbatimDisk(_)
                ) =>
            {
                return Err(CoreError::InvalidInput(format!(
                    "Windows device and verbatim namespace paths are not allowed: {raw}"
                )));
            }
            Component::ParentDir => {
                return Err(CoreError::InvalidInput(format!(
                    "Path traversal ('..') is not allowed: {raw}"
                )));
            }
            Component::Normal(part) if part == ".." => {
                return Err(CoreError::InvalidInput(format!(
                    "Path traversal ('..') is not allowed: {raw}"
                )));
            }
            _ => {}
        }
    }
    if path.file_name().is_none() {
        return Err(CoreError::InvalidInput(format!(
            "File path must include a file name: {raw}"
        )));
    }
    ensure_allowed_extension(path, allowed_extensions)?;
    Ok(())
}

fn canonicalize_existing_file(
    path: &Path,
    allowed_extensions: &[&str],
) -> Result<PathBuf, CoreError> {
    let canonical = strip_windows_verbatim_prefix(fs::canonicalize(path)?);
    if !canonical.is_file() {
        return Err(CoreError::InvalidInput(format!(
            "Expected a regular file path: {}",
            canonical.display()
        )));
    }
    ensure_allowed_extension(&canonical, allowed_extensions)?;
    Ok(canonical)
}

/// Validates and canonicalizes a path to an existing regular file with an
/// allowed extension. Also verifies the canonicalized target's extension so
/// symlinks cannot swap to an unexpected file type.
pub fn validate_existing_file_path(
    path: &Path,
    allowed_extensions: &[&str],
) -> Result<PathBuf, CoreError> {
    validate_path_syntax(path, allowed_extensions)?;
    canonicalize_existing_file(path, allowed_extensions)
}

/// Validates and canonicalizes the path of an image named by a **Document**'s content.
///
/// A **Document** may come from anyone, and Windows sends the user's credentials to any
/// server whose path it touches, even just to check that a file exists. Network paths
/// are therefore refused from their text alone, before any filesystem call. The one
/// exception is the share in `document_dir`, which the user already opened.
pub fn validate_document_image_path(
    path: &Path,
    document_dir: Option<&Path>,
    allowed_extensions: &[&str],
) -> Result<PathBuf, CoreError> {
    validate_path_syntax(path, allowed_extensions)?;
    if let Some(share) = network_share(path) {
        if document_dir.and_then(network_share) != Some(share) {
            return Err(CoreError::InvalidInput(
                "Images on network locations are not loaded.".to_string(),
            ));
        }
    }
    canonicalize_existing_file(path, allowed_extensions)
}

/// The lowercased server and share of a `\\server\share\...` path, or `None` if it is local.
fn network_share(path: &Path) -> Option<(String, String)> {
    match path.components().next()? {
        Component::Prefix(prefix) => match prefix.kind() {
            Prefix::UNC(server, share) => Some((
                server.to_string_lossy().to_lowercase(),
                share.to_string_lossy().to_lowercase(),
            )),
            _ => None,
        },
        _ => None,
    }
}

/// Validates and canonicalizes a target file path for writing (which may not
/// exist yet). When the file already exists, canonicalizes it directly and
/// verifies it is a regular file with an allowed extension. Otherwise,
/// canonicalizes the deepest existing ancestor directory and appends the
/// remaining normal path components.
pub fn validate_writable_file_path(
    path: &Path,
    allowed_extensions: &[&str],
) -> Result<PathBuf, CoreError> {
    validate_path_syntax(path, allowed_extensions)?;

    if path.exists() {
        return canonicalize_existing_file(path, allowed_extensions);
    }

    let mut suffix_components = Vec::new();
    let mut cursor = path;
    loop {
        if cursor.exists() {
            let canonical_ancestor = strip_windows_verbatim_prefix(fs::canonicalize(cursor)?);
            if !canonical_ancestor.is_dir() {
                return Err(CoreError::InvalidInput(format!(
                    "Parent path is not a directory: {}",
                    canonical_ancestor.display()
                )));
            }
            let mut result = canonical_ancestor;
            for part in suffix_components.into_iter().rev() {
                result.push(part);
            }
            ensure_allowed_extension(&result, allowed_extensions)?;
            return Ok(result);
        }

        let Some(name) = cursor.file_name() else {
            return Err(CoreError::InvalidInput(format!(
                "No existing ancestor directory found for path: {}",
                path.display()
            )));
        };
        suffix_components.push(name.to_os_string());
        let Some(parent) = cursor.parent() else {
            return Err(CoreError::InvalidInput(format!(
                "No existing ancestor directory found for path: {}",
                path.display()
            )));
        };
        cursor = parent;
    }
}

/// Validates an external URL before passing it to the OS URL handler.
///
/// Strictly allowlists `https://`, `http://` (requiring a non-empty host),
/// and `mailto:` (requiring a non-empty target), and rejects ASCII control
/// characters or any other scheme (`file:`, `javascript:`, `data:`, etc.).
pub fn validate_external_url(raw: &str) -> Result<String, CoreError> {
    if raw.bytes().any(|b| b < 0x20 || b == 0x7F) {
        return Err(CoreError::InvalidInput(
            "External URL contains disallowed control characters.".to_string(),
        ));
    }

    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(CoreError::InvalidInput(
            "External URL must not be empty.".to_string(),
        ));
    }

    let Some((scheme_raw, rest)) = trimmed.split_once(':') else {
        return Err(CoreError::InvalidInput(format!(
            "External URL is missing a valid scheme: {trimmed}"
        )));
    };

    let scheme = scheme_raw.to_ascii_lowercase();
    match scheme.as_str() {
        "https" | "http" => {
            let Some(after_slashes) = rest.strip_prefix("//") else {
                return Err(CoreError::InvalidInput(format!(
                    "HTTP(S) URL must begin with '{scheme}://': {trimmed}"
                )));
            };
            let authority = after_slashes
                .split(['/', '?', '#'])
                .next()
                .unwrap_or("");
            if authority.is_empty() || authority.contains(char::is_whitespace) {
                return Err(CoreError::InvalidInput(format!(
                    "HTTP(S) URL must include a valid host: {trimmed}"
                )));
            }
            Ok(trimmed.to_string())
        }
        "mailto" => {
            if rest.trim().is_empty() {
                return Err(CoreError::InvalidInput(
                    "mailto: URL must include a recipient address.".to_string(),
                ));
            }
            Ok(trimmed.to_string())
        }
        _ => Err(CoreError::InvalidInput(format!(
            "Refusing to open disallowed URL scheme '{scheme}:'."
        ))),
    }
}
