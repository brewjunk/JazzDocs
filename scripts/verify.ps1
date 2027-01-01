[CmdletBinding()]
param(
    [switch]$SkipRust,
    [switch]$SkipFrontend
)

$ErrorActionPreference = "Stop"
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
Push-Location $repoRoot

function Invoke-Step {
    param(
        [string]$Name,
        [scriptblock]$Action
    )
    Write-Host "`n==> $Name" -ForegroundColor Cyan
    $global:LASTEXITCODE = 0
    & $Action
    if ($LASTEXITCODE -ne 0) {
        throw "Step '$Name' failed with exit code $LASTEXITCODE."
    }
}

function Find-VcVars64 {
    $vswhere = Join-Path ${env:ProgramFiles(x86)} "Microsoft Visual Studio\Installer\vswhere.exe"
    if (Test-Path $vswhere) {
        $installPath = & $vswhere -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
        if ($installPath) {
            $candidate = Join-Path $installPath "VC\Auxiliary\Build\vcvars64.bat"
            if (Test-Path $candidate) {
                return $candidate
            }
        }
    }
    foreach ($root in @("C:\Program Files\Microsoft Visual Studio", "C:\Program Files (x86)\Microsoft Visual Studio")) {
        if (Test-Path $root) {
            $found = Get-ChildItem -Path $root -Recurse -Filter "vcvars64.bat" -ErrorAction SilentlyContinue | Select-Object -First 1
            if ($found) {
                return $found.FullName
            }
        }
    }
    return $null
}

function Invoke-CargoWithMsvc {
    param([string]$CargoArgs)
    if ($env:VCToolsInstallDir -and (Get-Command "cl.exe" -ErrorAction SilentlyContinue)) {
        cmd /c "cargo $CargoArgs"
    } else {
        $vcvars = Find-VcVars64
        if (-not $vcvars) {
            throw "MSVC toolchain not found on PATH and vcvars64.bat could not be located."
        }
        cmd /c "call `"$vcvars`" >nul && cargo $CargoArgs"
    }
}

try {
    # 1. Mechanical UTF-8 BOM check across source files
    Write-Host "`n==> Checking source files for UTF-8 BOMs" -ForegroundColor Cyan
    $sourceFiles = Get-ChildItem -Path "src", "src-tauri\src", "src-tauri\tests", "e2e", "scripts" -Recurse -File -Include *.ts,*.svelte,*.rs,*.css,*.ps1,*.json -ErrorAction SilentlyContinue
    $bomFiles = @()
    foreach ($file in $sourceFiles) {
        $bytes = [System.IO.File]::ReadAllBytes($file.FullName)
        if ($bytes.Length -ge 3 -and $bytes[0] -eq 0xEF -and $bytes[1] -eq 0xBB -and $bytes[2] -eq 0xBF) {
            $bomFiles += $file.FullName.Replace("$repoRoot\", "")
        }
    }
    if ($bomFiles.Count -gt 0) {
        throw "UTF-8 BOM detected in source files (re-save as UTF-8 without BOM):`n - $($bomFiles -join "`n - ")"
    }
    Write-Host "OK: No UTF-8 BOMs found ($($sourceFiles.Count) files checked)."

    # 2. Mechanical glossary check for banned UI strings (see GLOSSARY.md)
    Write-Host "`n==> Checking UI copy against GLOSSARY.md banned terms" -ForegroundColor Cyan
    $uiFiles = Get-ChildItem -Path "src", "src-tauri\src" -Recurse -File -Include *.svelte,*.ts,*.rs -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -notlike "*.test.ts" }
    $bannedPatterns = @(
        @{ Pattern = '(?i)\bOpen File\b'; Replace = 'Open Document' },
        @{ Pattern = '(?i)\bFile copied\b'; Replace = 'Document copied' },
        @{ Pattern = '(?i)\bSticky note\b'; Replace = 'Note' },
        @{ Pattern = '(?i)\braw (?:Markdown )?split pane\b'; Replace = 'Split View' },
        @{ Pattern = '(?i)\bmarkup tools\b'; Replace = 'annotation tools' },
        @{ Pattern = '(?i)\bAttach File\b'; Replace = 'Attach Document' }
    )
    $glossaryHits = @()
    foreach ($file in $uiFiles) {
        $content = [System.IO.File]::ReadAllText($file.FullName, [System.Text.Encoding]::UTF8)
        foreach ($rule in $bannedPatterns) {
            if ([regex]::IsMatch($content, $rule.Pattern)) {
                $rel = $file.FullName.Replace("$repoRoot\", "")
                $glossaryHits += "$rel matches banned term '$($rule.Pattern)' (use '$($rule.Replace)')"
            }
        }
    }
    if ($glossaryHits.Count -gt 0) {
        throw "GLOSSARY.md violations found:`n - $($glossaryHits -join "`n - ")"
    }
    Write-Host "OK: Glossary UI copy check passed."

    Write-Host "`n==> Checking that all files name the same version" -ForegroundColor Cyan
    . (Join-Path $PSScriptRoot "versions.ps1")
    Write-Host "OK: v$(Get-SharedVersion $repoRoot)"

    # 3. Frontend typecheck + unit/UI seam tests
    if (-not $SkipFrontend) {
        Invoke-Step "Frontend typecheck (npm run check)" { npm run check }
        Invoke-Step "Frontend unit & seam tests (npm test)" { npm test }
    }

    # 4. Rust clippy (correctness, suspicious, compiler warnings) + seam tests
    if (-not $SkipRust) {
        Invoke-Step "Rust clippy (src-tauri)" {
            Invoke-CargoWithMsvc "clippy --manifest-path src-tauri\Cargo.toml --workspace --all-targets -- -A clippy::style -A clippy::complexity -A clippy::perf -D warnings"
        }
        Invoke-Step "Rust seam tests (cargo test)" {
            Invoke-CargoWithMsvc "test --manifest-path src-tauri\Cargo.toml --workspace"
        }
    }

    Write-Host "`nAll verification checks passed." -ForegroundColor Green
} finally {
    Pop-Location
}
