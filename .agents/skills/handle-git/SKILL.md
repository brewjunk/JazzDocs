---
name: handle-git
description: Inspects repo status, commits and pushes changes based on context, checks for GitHub releases (prompting before publishing), and outputs a concise repo and activity summary.
---

# Handle Git

Follow these steps in order when invoked. Never force-push, never commit secrets (`.env`, keys, credentials), and never publish a release without explicit user confirmation.

## 1. Inspect Repo State
Run read-only commands first to gather context:

```bash
git status -sb
git diff --stat
git log -n 5 --oneline
git tag --sort=-v:refname | head -n 5
```

If GitHub CLI (`gh`) is installed, also check recent releases:

```bash
gh release list --limit 3
```

## 2. Commit & Push Changes
- **If there are unstaged or staged changes:**
  1. Review `git diff` to verify no secrets, temporary files, or unintended edits are included.
  2. Draft a concise Conventional Commit message (`feat:`, `fix:`, `chore:`, `docs:`, etc.) grounded in the actual diff and recent conversation context.
  3. Stage, commit, and push to the current branch:

```bash
git add -A
git commit -m "<type>: <concise summary>"
git push
```

- **If the working tree is clean:** Skip committing. If the local branch is ahead of origin, run `git push`.

## 3. Check Releases & Prompt
- Inspect whether the repository uses Git tags or GitHub Releases (from Step 1).
- **If releases or tags exist** (or if a version file was bumped in this commit):
  - Identify the latest tag/release and suggest the next logical version (e.g., patch/minor bump based on the commit type).
  - **Stop and ask the user:** *"This repo has existing releases (latest: `<tag>`). Do you want me to create and publish a new GitHub release (e.g., `<next-tag>`)?"*
  - Only if the user confirms, create the release with auto-generated notes:

```bash
gh release create <next-tag> --generate-notes
```

- **If no releases or tags exist:** Do not prompt to create one unless the user explicitly asked for a release.

## 4. Repo & Activity Summary
Always end with a brief, scannable summary:

- **Branch & Sync:** Current branch and whether it is up to date with `origin`.
- **Action Taken:** Commit hash + message pushed (or "Working tree clean").
- **Latest Release:** Most recent tag/GitHub release (or "None").
- **Recent Activity:** Bullet list of the last 3 to 5 commits.