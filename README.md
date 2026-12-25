#### JazzDocs 
Clean and simple
PDF Viewer/Editor + MD Viewer/Editor
Built in Rust & TypeScript.

A minimalist Windows desktop app for viewing, annotating, and editing PDFs alongside writing Markdown. Built with Tauri, Rust, and Svelte.

## Install & Run

You'll need Windows, [Node.js](https://nodejs.org/) (22+), [Rust](https://rustup.rs/), and the Visual Studio C++ Build Tools.

```powershell
git clone https://github.com/brewjunk/JazzDocs.git
cd JazzDocs
npm install
.\scripts\fetch-pdfium.ps1
npm run tauri dev
```

To build a Windows installer (`.msi` / `.exe`), run `npm run tauri build`.

## Version & Contributing

JazzDocs is currently at **v0.1.0** (early development, Windows-only, MIT licensed).

Issues, bug reports, and pull requests are welcome. If you're submitting code, run `npm run verify` first to check types, tests, and Rust lints.
