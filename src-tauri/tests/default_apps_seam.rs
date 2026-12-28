#![cfg(windows)]

use jazzdocs_lib::desktop::{
    default_apps_settings_uri, is_jazzdocs, DesktopAdapter, WindowsDesktopAdapter,
};
use sha2::{Digest, Sha256};
use std::path::Path;

/// The value of an attribute of the first `<tag ...>` in the manifest.
fn attribute<'a>(manifest: &'a str, tag: &str, name: &str) -> &'a str {
    let element = manifest
        .split_once(&format!("<{tag}\n"))
        .and_then(|(_, rest)| rest.split_once('>'))
        .unwrap_or_else(|| panic!("the manifest has no {tag}"))
        .0;
    element
        .split_once(&format!(" {name}=\""))
        .and_then(|(_, rest)| rest.split_once('"'))
        .unwrap_or_else(|| panic!("{tag} has no {name}"))
        .0
}

/// The last part of a package family name: 64 bits of the hash of the publisher, in base 32.
fn publisher_id(publisher: &str) -> String {
    const ALPHABET: &[u8; 32] = b"0123456789abcdefghjkmnpqrstvwxyz";
    let utf16: Vec<u8> = publisher.encode_utf16().flat_map(u16::to_le_bytes).collect();
    let hash = Sha256::digest(&utf16);
    let bits = u128::from(u64::from_be_bytes(hash[..8].try_into().unwrap())) << 1;
    (0..13)
        .rev()
        .map(|digit| ALPHABET[(bits >> (digit * 5)) as usize & 31] as char)
        .collect()
}

/// The identity that Windows gives the packaged app.
fn packaged_app_id() -> String {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("msix/AppxManifest.template.xml");
    let manifest = std::fs::read_to_string(path).unwrap().replace("\r\n", "\n");
    format!(
        "{}_{}!{}",
        attribute(&manifest, "Identity", "Name"),
        publisher_id(attribute(&manifest, "Identity", "Publisher")),
        attribute(&manifest, "Application", "Id"),
    )
}

#[test]
fn packaged_app_opens_its_own_entry_in_default_apps() {
    assert_eq!(
        default_apps_settings_uri(true),
        format!("ms-settings:defaultapps?registeredAUMID={}", packaged_app_id())
    );
}

#[test]
fn unpackaged_app_opens_default_apps_without_an_entry() {
    assert_eq!(default_apps_settings_uri(false), "ms-settings:defaultapps");
}

#[test]
fn recognizes_the_store_package_by_its_identity() {
    // Windows names no executable for packaged apps.
    assert!(is_jazzdocs(Some(&packaged_app_id()), None));
    assert!(!is_jazzdocs(Some("Microsoft.Windows.Photos_8wekyb3d8bbwe!App"), None));
}

#[test]
fn recognizes_the_installed_app_by_its_executable() {
    let installed = r"C:\Users\Ada\AppData\Local\JazzDocs\jazzdocs.exe";
    assert!(is_jazzdocs(None, Some(installed)));
    assert!(is_jazzdocs(None, Some(r"C:\Program Files\JazzDocs\JazzDocs.exe")));
    assert!(!is_jazzdocs(Some("Chrome"), Some(r"C:\Program Files\Google\Chrome\chrome.exe")));
    assert!(!is_jazzdocs(None, Some(r"C:\JazzDocs\jazzdocs.exe\other.exe")));
    assert!(!is_jazzdocs(None, None));
}

#[test]
fn an_extension_without_an_app_does_not_open_with_jazzdocs() {
    let answer = WindowsDesktopAdapter.opens_with_jazzdocs(".jazzdocs-no-such-extension");
    assert!(!answer.expect("Windows answers"));
}
