---
name: Postmortem / Incident Report
category: Repo & Engineering Docs
description: Summary, timeline, root cause, impact, and follow-up action items.
default_filename: postmortem.md
---
# Incident Postmortem: {{title}}

- **Date:** {{date}}
- **Severity:** SEV-1 | SEV-2 | SEV-3
- **Duration:** `<start>` – `<end>`

## Summary

Concise, blameless overview of what happened and how it was resolved.

## Impact

- **Users affected:** `<scope>`
- **Degraded functionality:** `<details>`

## Timeline

| Time (UTC) | Event |
| --- | --- |
| `00:00` | Issue triggered / deployed |
| `00:05` | Alert fired and investigation began |
| `00:20` | Mitigation applied; service recovered |

## Root Cause

Technical explanation of the underlying cause and contributing factors.

## Follow-Up Action Items

- [ ] Preventive fix — Owner: `@name` — Due: `YYYY-MM-DD`
- [ ] Monitoring / alert gap — Owner: `@name` — Due: `YYYY-MM-DD`
