use crate::core::CoreError;
use std::fs;
use std::path::Path;

/// Maximum PDF Document file size accepted before hashing or loading into PDFium (256 MiB).
pub const MAX_PDF_FILE_SIZE_BYTES: u64 = 256 * 1024 * 1024;
/// Maximum number of pages accepted in a single PDF Document.
pub const MAX_PDF_PAGE_COUNT: usize = 5_000;
/// Maximum page dimension in PDF points (PDF 1.7 spec maximum is 14,400 pt = 200 inches).
pub const MAX_PDF_PAGE_DIMENSION_PT: f32 = 14_400.0;
/// Minimum valid page dimension in PDF points.
pub const MIN_PDF_PAGE_DIMENSION_PT: f32 = 1.0;

pub(super) fn validate_pdf_file_size(
    path: &Path,
    byte_len: u64,
    max_bytes: u64,
) -> Result<(), CoreError> {
    if byte_len == 0 {
        return Err(CoreError::Pdf(format!(
            "PDF Document '{}' is empty.",
            path.display()
        )));
    }
    if byte_len > max_bytes {
        let max_mb = max_bytes / (1024 * 1024);
        return Err(CoreError::Pdf(format!(
            "PDF Document '{}' exceeds the maximum supported size ({max_mb} MB).",
            path.display()
        )));
    }
    Ok(())
}

pub(super) fn validate_pdf_file_on_disk(path: &Path) -> Result<(), CoreError> {
    let meta = fs::metadata(path)?;
    if !meta.is_file() {
        return Err(CoreError::Pdf(format!(
            "PDF Document path '{}' is not a regular file.",
            path.display()
        )));
    }
    validate_pdf_file_size(path, meta.len(), MAX_PDF_FILE_SIZE_BYTES)
}

pub(super) fn validate_pdf_page_count(page_count: usize) -> Result<(), CoreError> {
    if page_count == 0 {
        return Err(CoreError::Pdf(
            "PDF Document contains no pages.".to_string(),
        ));
    }
    if page_count > MAX_PDF_PAGE_COUNT {
        return Err(CoreError::Pdf(format!(
            "PDF Document has {page_count} pages, exceeding the maximum supported limit of {MAX_PDF_PAGE_COUNT} pages."
        )));
    }
    Ok(())
}

pub(super) fn validate_pdf_page_dimensions(
    page_index: usize,
    width_pt: f32,
    height_pt: f32,
) -> Result<(), CoreError> {
    let valid_w = width_pt.is_finite()
        && (MIN_PDF_PAGE_DIMENSION_PT..=MAX_PDF_PAGE_DIMENSION_PT).contains(&width_pt);
    let valid_h = height_pt.is_finite()
        && (MIN_PDF_PAGE_DIMENSION_PT..=MAX_PDF_PAGE_DIMENSION_PT).contains(&height_pt);
    if !valid_w || !valid_h {
        return Err(CoreError::Pdf(format!(
            "PDF Document page {} has invalid dimensions ({width_pt} x {height_pt} pt).",
            page_index + 1
        )));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_empty_and_oversized_files() {
        let p = Path::new("sample.pdf");
        assert!(validate_pdf_file_size(p, 0, MAX_PDF_FILE_SIZE_BYTES).is_err());
        assert!(validate_pdf_file_size(p, 1024, MAX_PDF_FILE_SIZE_BYTES).is_ok());
        assert!(validate_pdf_file_size(p, MAX_PDF_FILE_SIZE_BYTES, MAX_PDF_FILE_SIZE_BYTES).is_ok());
        assert!(
            validate_pdf_file_size(p, MAX_PDF_FILE_SIZE_BYTES + 1, MAX_PDF_FILE_SIZE_BYTES).is_err()
        );
    }

    #[test]
    fn rejects_zero_and_excessive_page_counts() {
        assert!(validate_pdf_page_count(0).is_err());
        assert!(validate_pdf_page_count(1).is_ok());
        assert!(validate_pdf_page_count(MAX_PDF_PAGE_COUNT).is_ok());
        assert!(validate_pdf_page_count(MAX_PDF_PAGE_COUNT + 1).is_err());
    }

    #[test]
    fn rejects_invalid_or_oversized_page_dimensions() {
        assert!(validate_pdf_page_dimensions(0, 612.0, 792.0).is_ok());
        assert!(validate_pdf_page_dimensions(0, MAX_PDF_PAGE_DIMENSION_PT, MAX_PDF_PAGE_DIMENSION_PT).is_ok());
        assert!(validate_pdf_page_dimensions(0, 0.0, 792.0).is_err());
        assert!(validate_pdf_page_dimensions(0, -10.0, 792.0).is_err());
        assert!(validate_pdf_page_dimensions(0, f32::NAN, 792.0).is_err());
        assert!(validate_pdf_page_dimensions(0, f32::INFINITY, 792.0).is_err());
        assert!(validate_pdf_page_dimensions(0, MAX_PDF_PAGE_DIMENSION_PT + 1.0, 792.0).is_err());
    }
}
