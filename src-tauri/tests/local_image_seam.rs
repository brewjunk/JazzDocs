#[cfg(windows)]
use jazzdocs_lib::core::CoreError;
#[cfg(windows)]
use jazzdocs_lib::ipc_validation::{validate_document_image_path, IMAGE_EXTENSIONS};
use jazzdocs_lib::local_image::local_image_response;
use std::fs;
use std::path::Path;
use tempfile::tempdir;

fn url_path(file: &Path) -> String {
    let encoded: String = file
        .to_string_lossy()
        .bytes()
        .map(|b| format!("%{b:02X}"))
        .collect();
    format!("/{encoded}")
}

#[test]
fn serves_local_images_with_their_content_type() {
    let dir = tempdir().unwrap();
    for (name, content_type) in [
        ("a chart é.png", "image/png"),
        ("photo.JPG", "image/jpeg"),
        ("logo.svg", "image/svg+xml"),
    ] {
        let file = dir.path().join(name);
        fs::write(&file, name).unwrap();

        let response = local_image_response(&url_path(&file));

        assert_eq!(response.status(), 200, "{name}");
        assert_eq!(response.headers()["content-type"], content_type);
        assert_eq!(response.body(), name.as_bytes());
    }
}

#[test]
fn refuses_files_that_are_not_images_and_paths_that_are_not_absolute() {
    let dir = tempdir().unwrap();
    let secret = dir.path().join("secret.txt");
    fs::write(&secret, "secret").unwrap();
    let image = dir.path().join("a.png");
    fs::write(&image, "image").unwrap();

    for path in [
        url_path(&secret),
        url_path(&dir.path().join("missing.png")),
        url_path(&dir.path().join("sub").join("..").join("a.png")),
        "/a.png".to_string(),
        "/".to_string(),
        String::new(),
    ] {
        let response = local_image_response(&path);
        assert_eq!(response.status(), 404, "{path}");
        assert!(response.body().is_empty());
    }
}

#[cfg(windows)]
#[test]
fn refuses_network_images_without_contacting_the_server() {
    // An Io error would mean the path had already been handed to Windows.
    let refused_from_text_alone = |path: &str, document_dir: Option<&str>| {
        matches!(
            validate_document_image_path(
                Path::new(path),
                document_dir.map(Path::new),
                IMAGE_EXTENSIONS
            ),
            Err(CoreError::InvalidInput(_))
        )
    };

    for path in [
        r"\\localhost\missing\a.png",
        "//localhost/missing/a.png",
        r"/\localhost/missing/a.png",
        r"\/localhost\missing\a.png",
        r"\\localhost@8080\missing\a.png",
        r"\\?\UNC\localhost\missing\a.png",
        r"\\.\UNC\localhost\missing\a.png",
        r"//?/UNC/localhost/missing/a.png",
    ] {
        assert!(refused_from_text_alone(path, None), "{path}");
        assert!(refused_from_text_alone(path, Some(r"C:\Docs")), "{path}");
        assert!(refused_from_text_alone(path, Some(r"\\localhost\other")), "{path}");
        assert!(refused_from_text_alone(path, Some(r"\\other\missing")), "{path}");
    }

    // The Document's own share is allowed, so this one does reach the filesystem.
    assert!(!refused_from_text_alone(
        r"\\LOCALHOST\missing\a.png",
        Some(r"\\localhost\missing\docs")
    ));
}
