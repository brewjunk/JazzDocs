---
name: handle-git
description: Inspects repo status, commits and pushes changes based on context, builds and publishes JazzDocs Windows installers on GitHub Releases (prompting before publishing), and outputs a concise repo and activity summary.
---

# Handle Git (JazzDocs)

Follow these steps in order when invoked. Never force-push, never commit secrets (`.env`, keys, credentials), and never publish a release without explicit user confirmation.

## 1. Inspect Repo State
Run read-only commands first to gather context (PowerShell-safe):

```powershell
git status -sb
git diff --stat
git log -n 5 --oneline
git tag --sort=-v:refname | Select-Object -First 5
```

If GitHub CLI (`gh`) is installed, also check recent releases:

```powershell
gh release list --limit 5
```

## 2. Verify, Commit & Push Changes
- **If there are unstaged or staged changes:**
  1. Review `git diff` to verify no secrets, temporary files, or unintended edits are included.
  2. Run `npm run verify` if code or config files changed and verification has not already passed on the current working tree.
  3. Draft a concise Conventional Commit message (`feat:`, `fix:`, `chore:`, `docs:`, etc.) grounded in the actual diff and recent conversation context.
  4. Stage, commit, and push to the current branch: ( IMPORTANT : Before committing or pushing, always run `.\scripts\verify.ps1` and fix any failures. Do not push if verification fails.)

```powershell
git add -A
git commit -m "<type>: <concise summary>"
git push
```

- **If the working tree is clean:** Skip committing. If the local branch is ahead of origin, run `git push`.

## 3. Check Releases & Prompt
- Inspect whether the repository uses Git tags or GitHub Releases (from Step 1).
- **If releases or tags exist** (or if a version file was bumped in this commit):
  - Identify the latest tag/release and suggest the next logical version (e.g. patch/minor bump `v0.1.x`).
  - **Stop and ask the user** unless they already explicitly asked to publish a release:
    *"This repo has existing releases (latest: `<tag>`). Do you want me to bump to `<next-tag>`, build the Windows NSIS + MSI installers, and publish a new GitHub release?"*
  - **When confirmed**, publish a complete JazzDocs release (never publish a bare tag without installers, because **Help → Check for Updates…** links directly to the release page for download):
    1. **Bump version** (if not already bumped) in all 5 files:
       - `package.json` (`"version"`)
       - `src-tauri/Cargo.toml` (`version`)
       - `src-tauri/Cargo.lock` (`name = "jazzdocs"` entry)
       - `src-tauri/tauri.conf.json` (`"version"`)
       - `src/App.svelte` (`APP_VERSION`)
       Commit and push the version bump if it wasn't part of Step 2.
    2. **Build Windows NSIS + MSI installers** with MSVC `vcvars64.bat` loaded:

```powershell
$vcvars = (Get-ChildItem -Path "C:\Program Files\Microsoft Visual Studio", "C:\Program Files (x86)\Microsoft Visual Studio" -Recurse -Filter "vcvars64.bat" -ErrorAction SilentlyContinue | Select-Object -First 1).FullName
cmd /c "call `"$vcvars`" >nul && npm run tauri build"
```

    3. **Verify installer artifacts exist** before publishing:
       - `src-tauri/target/release/bundle/nsis/JazzDocs_<ver>_x64-setup.exe`
       - `src-tauri/target/release/bundle/msi/JazzDocs_<ver>_x64_en-US.msi`
    4. **Create and publish the GitHub release** with both installers and a concise `### Highlights` body:

```powershell
gh release create v<ver> `
  "src-tauri/target/release/bundle/nsis/JazzDocs_<ver>_x64-setup.exe" `
  "src-tauri/target/release/bundle/msi/JazzDocs_<ver>_x64_en-US.msi" `
  --title "JazzDocs v<ver>" `
  --notes "### Highlights`n- ..."
```

- **If no releases or tags exist:** Do not prompt to create one unless the user explicitly asked for a release.

## 4. Repo & Activity Summary
Always end with a brief, scannable summary:

- **Branch & Sync:** Current branch and whether it is up to date with `origin`.
- **Action Taken:** Commit hash + message pushed (or "Working tree clean").
- **Latest Release:** Most recent tag/GitHub release + attached installer assets (or "None").
- **Recent Activity:** Bullet list of the last 3 to 5 commits.
