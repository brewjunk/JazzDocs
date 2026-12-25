## Agent skills

### Issue tracker

Issues and specs are tracked in GitHub Issues for `brewjunk/JazzDocs` via the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Uses the default five triage labels (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context layout (`GLOSSARY.md` and `docs/adr/` at the repo root). See `docs/agents/domain.md`.

### Coding standards

Review-time standards and cross-file invariants live in `CODING_STANDARDS.md`.

### Build & test environment (Windows)

- **Rust (`cargo check` / `cargo test` / `cargo clippy`)**: Plain PowerShell lacks MSVC `link.exe` on `PATH`. Load VS Build Tools (`vcvars64.bat`) before running `cargo` against `src-tauri/Cargo.toml`.
- **PDFium**: `src-tauri/build.rs` expects `src-tauri/resources/pdfium.dll` (or `PDFIUM_DLL_PATH` / `PDFIUM_LIB_DIR`); when absent on Windows, it runs `scripts/fetch-pdfium.ps1` (requires network).
- **PowerShell 5.1 UTF-8**: Avoid `Get-Content`/`Set-Content -Encoding UTF8` on source files (PS 5.1 reads BOM-less UTF-8 as Windows-1252 and writes a BOM); use `[System.IO.File]::ReadAllText`/`WriteAllText` with `[System.Text.UTF8Encoding]::new($false)`.
- **Verification**: Run `npm run verify` (`scripts/verify.ps1`) before finishing a feature — it auto-loads MSVC `vcvars64.bat` and runs UTF-8 BOM, glossary copy, `svelte-check`, Vitest, Rust clippy, and Rust seam tests.
