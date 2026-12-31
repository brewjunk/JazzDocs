# JazzDocs 
Clean and simple

A minimalist Windows desktop PDF & Markdown viewer and editor. Built with Tauri, Rust, and Svelte.

## Download

Download the latest Windows x64 installer (`.exe` or `.msi`) from [GitHub Releases](https://github.com/brewjunk/JazzDocs/releases/latest) and run it. No build tools needed.

### Windows shows a warning?

That's expected. JazzDocs is a small free app and its installer isn't code-signed yet, so Windows doesn't recognise the publisher. To install it:

1. If your browser blocks the download, choose **Keep**.
2. Open the installer. On **"Windows protected your PC"**, click **More info**.
3. Click **Run anyway** and follow the installer.

### Is it safe?

- **Open source:** you can read all the code here, or build it yourself.
- **Tested:** automated tests run on every change.
- **Local:** no account needed, and your documents stay on your PC unless you share them.

Only download JazzDocs from the releases page above.

## Privacy

JazzDocs has no accounts, advertising or tracking. See the [Privacy Policy](https://github.com/brewjunk/JazzDocs/blob/main/PRIVACY.md) for details.

## Build from Source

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

JazzDocs is currently at **v1.2.4** (Windows-only, MIT licensed).

Issues, bug reports, and pull requests are welcome. If you're submitting code, run `npm run verify` first to check types, tests, and Rust lints.
