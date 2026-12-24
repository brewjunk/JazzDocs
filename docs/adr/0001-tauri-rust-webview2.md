# Tauri (Rust Backend + WebView2 Frontend)

JazzDocs is a Windows desktop application built with Tauri — a Rust native backend paired with a Svelte 5 + TypeScript + Tailwind CSS frontend running in WebView2 — rather than Electron or native .NET UI. This delivers a small installer, low memory overhead, zero virtual-DOM overhead on zooming and scrolling, and fast native Rust file I/O, crash-recovery caching, and PDF processing while leveraging mature web editing engines (`ProseMirror` / `CodeMirror 6`) for minimalist Markdown authoring and crisp HiDPI UI.

## Considered Options

- **Native .NET (WinUI 3 / WPF)**: Strong Windows integration, but rich PDF annotation overlays and live inline Markdown editing still typically require commercial controls or embedding WebView2.
- **Electron**: Self-contained Chromium engine with identical cross-platform rendering, rejected due to larger binary size and higher memory footprint when Windows 11 already ships WebView2.
- **Pure native Rust UI (`egui` / `iced`)**: Zero webview overhead, rejected due to substantially higher custom effort for rich Markdown typography and interactive PDF annotation overlays.
