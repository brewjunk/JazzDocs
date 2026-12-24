param(
    [string]$Version = "8179",
    [string]$Destination = (Join-Path $PSScriptRoot "..\src-tauri\resources\pdfium.dll")
)

$ErrorActionPreference = "Stop"

$destFull = [System.IO.Path]::GetFullPath($Destination)
$destDir = Split-Path -Parent $destFull

if ((Test-Path $destFull) -and ((Get-Item $destFull).Length -gt 100000)) {
    Write-Host "pdfium.dll already provisioned at $destFull"
    exit 0
}

New-Item -ItemType Directory -Force -Path $destDir | Out-Null

$url = "https://github.com/bblanchon/pdfium-binaries/releases/download/chromium%2F$Version/pdfium-win-x64.tgz"
$tempDir = Join-Path ([System.IO.Path]::GetTempPath()) ("jazzdocs-pdfium-" + [System.Guid]::NewGuid().ToString("N"))
$archivePath = Join-Path $tempDir "pdfium-win-x64.tgz"

try {
    New-Item -ItemType Directory -Force -Path $tempDir | Out-Null
    Write-Host "Downloading Apache-2.0 PDFium (chromium/$Version) from $url ..."
    & curl.exe -fsSL -o $archivePath $url
    if ($LASTEXITCODE -ne 0) {
        throw "curl.exe failed with exit code $LASTEXITCODE"
    }

    & tar.exe -xzf $archivePath -C $tempDir "bin/pdfium.dll"
    if ($LASTEXITCODE -ne 0) {
        throw "tar.exe failed with exit code $LASTEXITCODE"
    }

    $extractedDll = Join-Path $tempDir "bin\pdfium.dll"
    if (-not (Test-Path $extractedDll)) {
        throw "bin/pdfium.dll was not found in downloaded archive"
    }

    $tempDest = "$destFull.tmp"
    Copy-Item -Force $extractedDll $tempDest
    Move-Item -Force $tempDest $destFull
    Write-Host "Provisioned pdfium.dll to $destFull"
}
finally {
    if (Test-Path $tempDir) {
        Remove-Item -Recurse -Force $tempDir -ErrorAction SilentlyContinue
    }
}
