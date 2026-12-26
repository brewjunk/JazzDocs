---
name: Agent PR Description
category: AI & Agent Workflows
description: What & why, acceptance-criteria checklist, test evidence, and review notes.
default_filename: pr-description.md
---
# {{title}}

- **Date:** {{date}}
- **Issue / Ticket:** `#<number>`

## What & Why

Briefly explain the problem being solved and the high-level approach taken.

## Acceptance Criteria

- [ ] Criterion 1 implemented and verified
- [ ] Criterion 2 implemented and verified
- [ ] Edge cases and error paths handled cleanly

## Test Evidence

- `npm run check` — 0 errors, 0 warnings
- `npm test` — all unit & component tests passing
- Manual / E2E verification notes: `<describe what was exercised>`

## Review Notes

- Highlight any trade-offs, follow-up items, or areas needing extra reviewer attention.
