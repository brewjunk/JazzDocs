use crate::core::CoreError;
use crate::ipc_validation::validate_document_image_path;
use crate::markdown_pdf::percent_decode_path;
use std::fs;
use std::path::Path;
use tauri::http::{header, Response, StatusCode};

/// URI scheme the webview uses to show local images in a **Markdown Document**.
/// Replaces Tauri's asset protocol, which opens a path before checking its scope and
/// so contacts any server named in the path.
pub const LOCAL_IMAGE_SCHEME: &str = "localimage";

/// Image types the webview can display, with their content types.
const DISPLAYABLE_IMAGES: &[(&str, &str)] = &[
    ("png", "image/png"),
    ("apng", "image/apng"),
    ("jpg", "image/jpeg"),
    ("jpeg", "image/jpeg"),
    ("jfif", "image/jpeg"),
    ("webp", "image/webp"),
    ("gif", "image/gif"),
    ("bmp", "image/bmp"),
    ("svg", "image/svg+xml"),
    ("avif", "image/avif"),
    ("ico", "image/x-icon"),
];

/// Answers a request whose URL path is `/` followed by a percent-encoded absolute file path.
pub fn local_image_response(url_path: &str) -> Response<Vec<u8>> {
    match read_local_image(url_path) {
        Ok((content_type, bytes)) => {
            let mut response = Response::new(bytes);
            let headers = response.headers_mut();
            headers.insert(
                header::CONTENT_TYPE,
                header::HeaderValue::from_static(content_type),
            );
            headers.insert(
                header::X_CONTENT_TYPE_OPTIONS,
                header::HeaderValue::from_static("nosniff"),
            );
            response
        }
        Err(_) => {
            let mut response = Response::new(Vec::new());
            *response.status_mut() = StatusCode::NOT_FOUND;
            response
        }
    }
}

fn read_local_image(url_path: &str) -> Result<(&'static str, Vec<u8>), CoreError> {
    let decoded = percent_decode_path(url_path.strip_prefix('/').unwrap_or(url_path));
    let extensions: Vec<&str> = DISPLAYABLE_IMAGES.iter().map(|(ext, _)| *ext).collect();
    let path = validate_document_image_path(Path::new(&decoded), None, &extensions)?;
    let extension = path
        .extension()
        .map(|ext| ext.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();
    let content_type = DISPLAYABLE_IMAGES
        .iter()
        .find(|(ext, _)| *ext == extension)
        .map(|(_, content_type)| *content_type)
        .ok_or_else(|| CoreError::UnsupportedFormat(decoded.clone()))?;
    Ok((content_type, fs::read(&path)?))
}
