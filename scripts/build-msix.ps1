[CmdletBinding()]
param(
    [switch]$SkipBuild
)

$ErrorActionPreference = "Stop"
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$tauriDir = Join-Path $repoRoot "src-tauri"
$confPath = Join-Path $tauriDir "tauri.conf.json"
$conf = Get-Content $confPath -Raw | ConvertFrom-Json
$rawVersion = [string]$conf.version
$msixVersion = if ($rawVersion.Split('.').Count -eq 3) { "$rawVersion.0" } else { $rawVersion }

$requiredIcons = @("StoreLogo.png", "Square44x44Logo.png", "Square150x150Logo.png")
$iconsDir = Join-Path $tauriDir "icons"
$missingIcons = $requiredIcons | Where-Object { -not (Test-Path (Join-Path $iconsDir $_)) }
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

$exePath = Join-Path $tauriDir "target\release\jazzdocs.exe"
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
Copy-Item (Join-Path $tauriDir "resources\jazz-pdf.ico") (Join-Path $stageDir "jazz-pdf.ico")
Copy-Item (Join-Path $tauriDir "resources\jazz-md.ico") (Join-Path $stageDir "jazz-md.ico")
Copy-Item (Join-Path $tauriDir "resources\templates") (Join-Path $stageDir "templates") -Recurse

# Stage Store PNG icons
foreach ($icon in $requiredIcons) {
    Copy-Item (Join-Path $iconsDir $icon) (Join-Path $assetsDir $icon)
}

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

Write-Host "==> Packing $outMsix" -ForegroundColor Cyan
& $makeAppx pack /o /d $stageDir /p $outMsix
if ($LASTEXITCODE -ne 0) { throw "MakeAppx failed with exit code $LASTEXITCODE." }

Write-Host "OK: Built $outMsix" -ForegroundColor Green