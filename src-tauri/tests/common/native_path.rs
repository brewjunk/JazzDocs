/// A Windows path as this system writes it. Elsewhere `C:\Docs\a.pdf` becomes `/Docs/a.pdf`.
pub fn native_path(path: &str) -> String {
    if cfg!(windows) {
        path.to_string()
    } else {
        path.trim_start_matches("C:").replace('\\', "/")
    }
}
