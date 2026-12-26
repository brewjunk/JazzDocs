---
name: Bugfix Spec
category: Specs & Planning
description: Repro steps, failing-first test requirement, root cause, fix outline, and regression test checklist.
default_filename: bugfix-spec.md
---
# {{title}}

- **Date:** {{date}}
- **Severity:** Low | Medium | High | Critical

## Reproduction Steps

1. Step 1
2. Step 2
3. **Observed:** What actually happens.
4. **Expected:** What should happen instead.

## Failing-First Test Requirement

- **Test file / seam:** `<path/to/test>`
- **Failing assertion:** Describe the exact assertion that goes red before the fix.

## Root Cause

Explain the underlying cause (file, function, invariant violated).

## Fix Outline

- Minimal, targeted change to resolve the root cause without side effects.

## Regression Test Checklist

- [ ] Failing test reproduced the exact user symptom before the fix
- [ ] Test passes after applying the fix
- [ ] Full verification suite passes with zero regressions
