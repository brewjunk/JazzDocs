use serde_json::Value;
use std::collections::HashMap;
use std::path::Path;

fn load_tauri_conf() -> Value {
    let manifest_dir = Path::new(env!("CARGO_MANIFEST_DIR"));
    let conf_path = manifest_dir.join("tauri.conf.json");
    let raw = std::fs::read_to_string(&conf_path)
        .unwrap_or_else(|e| panic!("failed to read {}: {e}", conf_path.display()));
    serde_json::from_str(&raw)
        .unwrap_or_else(|e| panic!("failed to parse {}: {e}", conf_path.display()))
}

fn parse_csp_directives(csp: &str) -> HashMap<String, Vec<String>> {
    let mut map = HashMap::new();
    for raw_directive in csp.split(';') {
        let trimmed = raw_directive.trim();
        if trimmed.is_empty() {
            continue;
        }
        let mut parts = trimmed.split_whitespace();
        if let Some(name) = parts.next() {
            let sources = parts.map(ToOwned::to_owned).collect::<Vec<_>>();
            map.insert(name.to_ascii_lowercase(), sources);
        }
    }
    map
}

#[test]
fn tauri_conf_enables_remove_unused_commands() {
    let conf = load_tauri_conf();
    assert_eq!(
        conf.pointer("/build/removeUnusedCommands"),
        Some(&Value::Bool(true)),
        "build.removeUnusedCommands must be enabled to strip unused Tauri plugin commands"
    );
}

#[test]
fn tauri_conf_enforces_strict_csp_without_remote_scripts_or_fonts() {
    let conf = load_tauri_conf();
    let csp = conf
        .pointer("/app/security/csp")
        .and_then(Value::as_str)
        .expect("app.security.csp must be an explicit non-null CSP string");

    assert!(!csp.trim().is_empty(), "app.security.csp must not be empty");
    let directives = parse_csp_directives(csp);

    // default-src must be locked to 'self'
    assert_eq!(
        directives.get("default-src").map(Vec::as_slice),
        Some(&["'self'".to_string()][..]),
        "default-src must be strictly 'self'"
    );

    // script-src must block remote scripts, unsafe-inline, unsafe-eval, and wildcards
    let script_src = directives
        .get("script-src")
        .expect("CSP must declare script-src");
    assert_eq!(
        script_src,
        &vec!["'self'".to_string()],
        "script-src must be strictly 'self' (no remote CDNs, unsafe-inline, or unsafe-eval)"
    );

    // font-src must be strictly local ('self') with no external hosts
    let font_src = directives
        .get("font-src")
        .expect("CSP must declare font-src");
    assert_eq!(
        font_src,
        &vec!["'self'".to_string()],
        "font-src must be strictly 'self' (all fonts bundled locally)"
    );

    // style-src must not allow external hosts or wildcards
    let style_src = directives
        .get("style-src")
        .expect("CSP must declare style-src");
    assert!(
        style_src.contains(&"'self'".to_string()),
        "style-src must include 'self'"
    );
    for source in style_src {
        assert!(
            !source.starts_with("http:")
                && !source.starts_with("https:")
                && !source.contains('*'),
            "style-src must not rely on external hosts or wildcards (found {source})"
        );
    }

    // connect-src must be restricted to Tauri IPC + GitHub Releases latest API endpoint
    let connect_src = directives
        .get("connect-src")
        .expect("CSP must declare connect-src");
    let allowed_connect = [
        "'self'",
        "ipc:",
        "http://ipc.localhost",
        "https://api.github.com/repos/brewjunk/JazzDocs/releases/latest",
    ];
    for required in ["ipc:", "http://ipc.localhost"] {
        assert!(
            connect_src.iter().any(|s| s == required),
            "connect-src must include {required} for Tauri IPC"
        );
    }
    for source in connect_src {
        assert!(
            allowed_connect.contains(&source.as_str()),
            "connect-src contains unexpected origin {source}"
        );
    }

    // img-src must support bundled assets, the local image protocol, data: PNG/SVG, blob:, and https:
    let img_src = directives
        .get("img-src")
        .expect("CSP must declare img-src");
    for required in ["'self'", "localimage:", "http://localimage.localhost", "data:"] {
        assert!(
            img_src.iter().any(|s| s == required),
            "img-src must include {required}"
        );
    }

    // Hardening directives
    assert_eq!(
        directives.get("object-src").map(Vec::as_slice),
        Some(&["'none'".to_string()][..]),
        "object-src must be 'none'"
    );
    assert_eq!(
        directives.get("base-uri").map(Vec::as_slice),
        Some(&["'self'".to_string()][..]),
        "base-uri must be 'self'"
    );
    assert_eq!(
        directives.get("form-action").map(Vec::as_slice),
        Some(&["'self'".to_string()][..]),
        "form-action must be 'self'"
    );
}

#[test]
fn tauri_conf_keeps_the_asset_protocol_disabled() {
    let conf = load_tauri_conf();
    assert_eq!(
        conf.pointer("/app/security/assetProtocol"),
        None,
        "the asset protocol opens any path before checking its scope; use the localimage protocol"
    );
}

#[test]
fn capabilities_grant_only_minimal_least_privilege_permissions() {
    let manifest_dir = Path::new(env!("CARGO_MANIFEST_DIR"));
    let cap_path = manifest_dir.join("capabilities").join("default.json");
    let raw = std::fs::read_to_string(&cap_path)
        .unwrap_or_else(|e| panic!("failed to read {}: {e}", cap_path.display()));
    let cap: Value = serde_json::from_str(&raw)
        .unwrap_or_else(|e| panic!("failed to parse {}: {e}", cap_path.display()));

    // Windows must be explicitly scoped, not wildcard "*"
    let windows: Vec<&str> = cap
        .get("windows")
        .and_then(Value::as_array)
        .expect("capabilities/default.json must declare windows")
        .iter()
        .filter_map(Value::as_str)
        .collect();
    assert!(
        !windows.contains(&"*"),
        "capabilities/default.json must not use wildcard window '*'"
    );
    assert!(windows.contains(&"main"), "must include main window");
    assert!(
        windows.contains(&"window-*"),
        "must include secondary window-* pattern"
    );

    let permissions: Vec<&str> = cap
        .get("permissions")
        .and_then(Value::as_array)
        .expect("capabilities/default.json must declare permissions")
        .iter()
        .filter_map(Value::as_str)
        .collect();

    let expected = [
        "core:event:allow-listen",
        "core:event:allow-unlisten",
        "core:window:allow-minimize",
        "core:window:allow-toggle-maximize",
        "core:window:allow-internal-toggle-maximize",
        "core:window:allow-set-fullscreen",
        "core:window:allow-close",
        "core:window:allow-destroy",
        "core:window:allow-start-dragging",
        "dialog:allow-open",
        "dialog:allow-save",
    ];

    for forbidden in [
        "core:default",
        "dialog:default",
        "dialog:allow-message",
        "core:event:default",
        "core:window:default",
    ] {
        assert!(
            !permissions.contains(&forbidden),
            "capabilities/default.json must not grant broad permission {forbidden}"
        );
    }

    for perm in &permissions {
        assert!(
            !perm.starts_with("fs:")
                && !perm.starts_with("shell:")
                && !perm.starts_with("opener:")
                && !perm.starts_with("http:"),
            "capabilities/default.json must not grant broad plugin permission {perm}"
        );
        assert!(
            expected.contains(perm),
            "capabilities/default.json contains unexpected permission {perm}"
        );
    }

    for required in expected {
        assert!(
            permissions.contains(&required),
            "capabilities/default.json missing required permission {required}"
        );
    }
}

