#!/usr/bin/env bash
# Downloads the PDFium library for Linux. The same build as scripts/fetch-pdfium.ps1 gets for Windows.
set -euo pipefail

version="${1:-8179}"
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
destination="${2:-$root/src-tauri/resources/libpdfium.so}"

if [ -s "$destination" ]; then
    echo "libpdfium.so is already at $destination"
    exit 0
fi

url="https://github.com/bblanchon/pdfium-binaries/releases/download/chromium%2F$version/pdfium-linux-x64.tgz"
temp="$(mktemp -d)"
trap 'rm -rf "$temp"' EXIT

echo "Downloading Apache-2.0 PDFium (chromium/$version) from $url ..."
curl -fsSL -o "$temp/pdfium.tgz" "$url"
tar -xzf "$temp/pdfium.tgz" -C "$temp" lib/libpdfium.so
mkdir -p "$(dirname "$destination")"
cp "$temp/lib/libpdfium.so" "$destination.tmp"
mv "$destination.tmp" "$destination"
echo "PDFium is at $destination"
