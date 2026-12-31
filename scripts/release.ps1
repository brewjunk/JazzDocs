# Sets the version, builds the installers and the MSIX for the Microsoft Store, and checks them.
# It neither commits nor publishes; it prints the commands for that at the end.
#   .\scripts\release.ps1 -Version 1.3.0
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidatePattern('^\d+\.\d+\.\d+$')][string]$Version,
    # Checks packages that were already built.
    [switch]$SkipBuild
)

$ErrorActionPreference = "Stop"
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
. (Join-Path $PSScriptRoot "versions.ps1")

$target = Join-Path $repoRoot "src-tauri\target"
$exe = Join-Path $target "release\jazzdocs.exe"
$setup = Join-Path $target "release\bundle\nsis\JazzDocs_${Version}_x64-setup.exe"
$msi = Join-Path $target "release\bundle\msi\JazzDocs_${Version}_x64_en-US.msi"
$msix = Join-Path $target "msix\JazzDocs_${Version}.0_x64.msix"

function Read-MsiVersion {
    param([string]$Path)
    $installer = New-Object -ComObject WindowsInstaller.Installer
    $database = $installer.OpenDatabase($Path, 0)
    $view = $database.OpenView("SELECT Value FROM Property WHERE Property = 'ProductVersion'")
    $null = $view.Execute()
    $value = $view.Fetch().StringData(1)
    $null = $view.Close()
    return $value
}

function Assert-Equal {
    param([string]$What, [string]$Actual, [string]$Expected)
    if ($Actual -ne $Expected) { throw "$What is '$Actual', expected '$Expected'." }
    Write-Host "OK: $What is $Actual"
}

Push-Location $repoRoot
try {
    if (-not $SkipBuild) {
        $running = Get-Process jazzdocs -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $exe }
        if ($running) { throw "Close the JazzDocs that runs from src-tauri\target\release first. It blocks the build." }
        Set-SharedVersion $repoRoot $Version
        npm run tauri -- build
        if ($LASTEXITCODE -ne 0) { throw "tauri build failed." }
        & (Join-Path $PSScriptRoot "build-msix.ps1") -SkipBuild
    }

    Write-Host "`n==> Checking the packages" -ForegroundColor Cyan
    Assert-Equal "The version in the source files" (Get-SharedVersion $repoRoot) $Version
    foreach ($path in @($exe, $setup, $msi, $msix)) {
        if (-not (Test-Path $path)) { throw "Missing $path" }
    }
    Assert-Equal "The version of jazzdocs.exe" (Get-Item $exe).VersionInfo.ProductVersion $Version
    Assert-Equal "The version of the setup" (Get-Item $setup).VersionInfo.ProductVersion $Version
    Assert-Equal "The version of the MSI" (Read-MsiVersion $msi) $Version

    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $zip = [System.IO.Compression.ZipFile]::OpenRead($msix)
    try {
        $reader = New-Object System.IO.StreamReader ($zip.GetEntry("AppxManifest.xml").Open())
        try { $manifest = [xml]$reader.ReadToEnd() } finally { $reader.Dispose() }
        $stream = $zip.GetEntry("jazzdocs.exe").Open()
        $sha = [System.Security.Cryptography.SHA256]::Create()
        try { $packed = [BitConverter]::ToString($sha.ComputeHash($stream)).Replace("-", "") } finally { $sha.Dispose(); $stream.Dispose() }
    } finally {
        $zip.Dispose()
    }
    Assert-Equal "The version of the MSIX" $manifest.Package.Identity.Version "$Version.0"
    Assert-Equal "The program in the MSIX" $packed (Get-FileHash $exe -Algorithm SHA256).Hash
} finally {
    Pop-Location
}

Write-Host "`nReady. For the Microsoft Store: $msix" -ForegroundColor Green
Write-Host @"

To publish, once CI has passed on the pushed commit:
  git commit -am "chore: release v$Version"; git push
  gh release create v$Version "$setup" "$msi" --target (git rev-parse HEAD) --title "JazzDocs v$Version" --latest --notes-file <notes>
"@
