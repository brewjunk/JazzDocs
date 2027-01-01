[CmdletBinding()]
param(
    [switch]$SkipBuild
)

$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName PresentationCore

function Save-ResizedPng {
    param([string]$SourcePath, [int]$Size, [string]$DestinationPath)
    $source = [System.Drawing.Image]::FromFile($SourcePath)
    $bitmap = New-Object System.Drawing.Bitmap $Size, $Size, ([System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
    # Without tiling, the edges would blend with black.
    $attributes = New-Object System.Drawing.Imaging.ImageAttributes
    try {
        $attributes.SetWrapMode([System.Drawing.Drawing2D.WrapMode]::TileFlipXY)
        $graphics.CompositingMode = [System.Drawing.Drawing2D.CompositingMode]::SourceCopy
        $graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
        $graphics.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
        $target = New-Object System.Drawing.Rectangle 0, 0, $Size, $Size
        $graphics.DrawImage($source, $target, 0, 0, $source.Width, $source.Height, [System.Drawing.GraphicsUnit]::Pixel, $attributes)
        $bitmap.Save($DestinationPath, [System.Drawing.Imaging.ImageFormat]::Png)
    } finally {
        $attributes.Dispose()
        $graphics.Dispose()
        $bitmap.Dispose()
        $source.Dispose()
    }
}

function Save-LargestIconFrame {
    param([string]$IconPath, [string]$DestinationPath)
    $source = [System.IO.File]::OpenRead($IconPath)
    try {
        $decoder = New-Object System.Windows.Media.Imaging.IconBitmapDecoder $source, "PreservePixelFormat", "OnLoad"
        $frame = $decoder.Frames | Sort-Object PixelWidth -Descending | Select-Object -First 1
        $encoder = New-Object System.Windows.Media.Imaging.PngBitmapEncoder
        $encoder.Frames.Add([System.Windows.Media.Imaging.BitmapFrame]::Create($frame))
        $target = [System.IO.File]::Create($DestinationPath)
        try { $encoder.Save($target) } finally { $target.Dispose() }
    } finally {
        $source.Dispose()
    }
}

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$tauriDir = Join-Path $repoRoot "src-tauri"
. (Join-Path $PSScriptRoot "versions.ps1")
$rawVersion = Get-SharedVersion $repoRoot
$msixVersion = if ($rawVersion.Split('.').Count -eq 3) { "$rawVersion.0" } else { $rawVersion }

$requiredIcons = @("StoreLogo.png", "Square44x44Logo.png", "Square150x150Logo.png")
$unplatedSourceIcon = "Square310x310Logo.png"
$iconsDir = Join-Path $tauriDir "icons"
$missingIcons = @($requiredIcons + $unplatedSourceIcon) | Where-Object { -not (Test-Path (Join-Path $iconsDir $_)) }
if ($missingIcons.Count -gt 0) {
    throw "Missing Store PNG icons in src-tauri\icons: $($missingIcons -join ', '). Run: npm run tauri -- icon <path-to-square-png>"
}

if (-not $SkipBuild) {
    Write-Host "==> Building release binary (--no-bundle)" -ForegroundColor Cyan
    Push-Location $repoRoot
    try {
        npm run tauri -- build --no-bundle
        if ($LASTEXITCODE -ne 0) { throw "tauri build failed." }
    } finally {
        Pop-Location
    }
}

Write-Host "==> Building the right-click menu" -ForegroundColor Cyan
cargo build --release --manifest-path (Join-Path $tauriDir "Cargo.toml") -p jazzdocs-explorer-menu
if ($LASTEXITCODE -ne 0) { throw "Building the right-click menu failed." }

$exePath = Join-Path $tauriDir "target\release\jazzdocs.exe"
$menuPath = Join-Path $tauriDir "target\release\jazzdocs_explorer_menu.dll"
$pdfiumPath = Join-Path $tauriDir "resources\pdfium.dll"
if (-not (Test-Path $exePath)) { throw "Missing $exePath" }
if (-not (Test-Path $pdfiumPath)) { throw "Missing $pdfiumPath (run .\scripts\fetch-pdfium.ps1 first)" }

$stageDir = Join-Path $tauriDir "target\msix\stage"
$assetsDir = Join-Path $stageDir "Assets"
$outMsix = Join-Path $tauriDir "target\msix\JazzDocs_${msixVersion}_x64.msix"

if (Test-Path $stageDir) { Remove-Item $stageDir -Recurse -Force }
New-Item -ItemType Directory -Path $assetsDir -Force | Out-Null

# Stage binary and bundled resources
Copy-Item $exePath (Join-Path $stageDir "jazzdocs.exe")
Copy-Item $pdfiumPath (Join-Path $stageDir "pdfium.dll")
Copy-Item $menuPath (Join-Path $stageDir "jazzdocs_explorer_menu.dll")
Copy-Item (Join-Path $tauriDir "resources\jazz-pdf.ico") (Join-Path $stageDir "jazz-pdf.ico")
Copy-Item (Join-Path $tauriDir "resources\jazz-md.ico") (Join-Path $stageDir "jazz-md.ico")
Copy-Item (Join-Path $tauriDir "resources\templates") (Join-Path $stageDir "templates") -Recurse

# Stage Store PNG icons
foreach ($icon in $requiredIcons) {
    Copy-Item (Join-Path $iconsDir $icon) (Join-Path $assetsDir $icon)
}

# Unplated icons keep Windows from drawing its accent color behind the taskbar icon
foreach ($sz in @(16, 24, 32, 48, 256)) {
    foreach ($form in @("unplated", "lightunplated")) {
        Save-ResizedPng (Join-Path $iconsDir $unplatedSourceIcon) $sz (Join-Path $assetsDir "Square44x44Logo.targetsize-${sz}_altform-${form}.png")
    }
}

# File type icons
Save-LargestIconFrame (Join-Path $stageDir "jazz-pdf.ico") (Join-Path $assetsDir "JazzPdfLogo.png")
Save-LargestIconFrame (Join-Path $stageDir "jazz-md.ico") (Join-Path $assetsDir "JazzMdLogo.png")

# Render AppxManifest.xml (UTF-8 without BOM)
$templatePath = Join-Path $tauriDir "msix\AppxManifest.template.xml"
$manifest = [System.IO.File]::ReadAllText($templatePath, [System.Text.Encoding]::UTF8)
$manifest = $manifest.Replace("__VERSION__", $msixVersion)
[System.IO.File]::WriteAllText(
    (Join-Path $stageDir "AppxManifest.xml"),
    $manifest,
    [System.Text.UTF8Encoding]::new($false)
)

# Locate MakeAppx.exe from Windows SDK
$makeAppx = Get-ChildItem "C:\Program Files (x86)\Windows Kits\10\bin\*\x64\MakeAppx.exe" -ErrorAction SilentlyContinue |
    Sort-Object FullName -Descending |
    Select-Object -First 1 -ExpandProperty FullName
if (-not $makeAppx) {
    throw "MakeAppx.exe not found. Install the Windows 10/11 SDK via Visual Studio Installer."
}

$makePri = Join-Path (Split-Path $makeAppx) "MakePri.exe"
if (-not (Test-Path $makePri)) {
    throw "MakePri.exe not found next to $makeAppx. Repair the Windows 10/11 SDK via Visual Studio Installer."
}

# Windows finds the unplated icons only through resources.pri
Write-Host "==> Indexing resources" -ForegroundColor Cyan
$priConfig = Join-Path $tauriDir "target\msix\priconfig.xml"
& $makePri createconfig /cf $priConfig /dq en-US /o
if ($LASTEXITCODE -ne 0) { throw "MakePri createconfig failed with exit code $LASTEXITCODE." }
& $makePri new /pr $stageDir /cf $priConfig /mn (Join-Path $stageDir "AppxManifest.xml") /of (Join-Path $stageDir "resources.pri") /o
if ($LASTEXITCODE -ne 0) { throw "MakePri new failed with exit code $LASTEXITCODE." }

Write-Host "==> Packing $outMsix" -ForegroundColor Cyan
& $makeAppx pack /o /d $stageDir /p $outMsix
if ($LASTEXITCODE -ne 0) { throw "MakeAppx failed with exit code $LASTEXITCODE." }

Write-Host "OK: Built $outMsix" -ForegroundColor Green