# Every place that names the version of JazzDocs. Dot-source this file.
# The first group of each pattern is what comes before the version.

$VersionPlaces = @(
    @{ Path = "package.json"; Pattern = '("version": ")\d+\.\d+\.\d+'; Count = 1 },
    @{ Path = "package-lock.json"; Pattern = '("name": "jazzdocs",\s+"version": ")\d+\.\d+\.\d+'; Count = 2 },
    @{ Path = "src-tauri\tauri.conf.json"; Pattern = '("version": ")\d+\.\d+\.\d+'; Count = 1 },
    @{ Path = "src-tauri\Cargo.toml"; Pattern = '(name = "jazzdocs"\s+version = ")\d+\.\d+\.\d+'; Count = 1 },
    @{ Path = "src-tauri\Cargo.lock"; Pattern = '(name = "jazzdocs"\s+version = ")\d+\.\d+\.\d+'; Count = 1 },
    @{ Path = "src\App.svelte"; Pattern = '(APP_VERSION = ")\d+\.\d+\.\d+'; Count = 1 },
    @{ Path = "README.md"; Pattern = '(currently at \*\*v)\d+\.\d+\.\d+'; Count = 1 }
)

function Get-VersionMatches {
    param([string]$RepoRoot, [hashtable]$Place)
    $text = [System.IO.File]::ReadAllText((Join-Path $RepoRoot $Place.Path))
    $found = [regex]::Matches($text, $Place.Pattern)
    if ($found.Count -ne $Place.Count) {
        throw "Expected the version $($Place.Count) time(s) in $($Place.Path), but found it $($found.Count) time(s). Update scripts\versions.ps1."
    }
    foreach ($match in $found) { $match.Value.Substring($match.Groups[1].Length) }
}

# Returns the version, or throws when the places do not agree.
function Get-SharedVersion {
    param([string]$RepoRoot)
    $found = foreach ($place in $VersionPlaces) {
        foreach ($version in (Get-VersionMatches $RepoRoot $place)) {
            [pscustomobject]@{ Path = $place.Path; Version = $version }
        }
    }
    $versions = @($found | Select-Object -ExpandProperty Version -Unique)
    if ($versions.Count -ne 1) {
        throw "The version differs between files:`n - $(($found | ForEach-Object { "$($_.Path): $($_.Version)" }) -join "`n - ")"
    }
    return $versions[0]
}

function Set-SharedVersion {
    param([string]$RepoRoot, [string]$Version)
    foreach ($place in $VersionPlaces) { $null = Get-VersionMatches $RepoRoot $place }
    foreach ($place in $VersionPlaces) {
        $path = Join-Path $RepoRoot $place.Path
        $text = [System.IO.File]::ReadAllText($path)
        $text = [regex]::Replace($text, $place.Pattern, ('${1}' + $Version))
        [System.IO.File]::WriteAllText($path, $text, [System.Text.UTF8Encoding]::new($false))
    }
}
