---
name: Runbook / Troubleshooting Guide
category: Repo & Engineering Docs
description: Symptoms, diagnostic commands, resolution steps, and rollback procedure.
default_filename: runbook.md
---
# {{title}}

- **Last Verified:** {{date}}
- **Owner / On-Call:** `<team-or-name>`

## Symptoms

- Alert name, error message, or user-visible failure mode.

## Diagnostic Commands

```bash
# Check service health and recent logs
<diagnostic-command-1>
<diagnostic-command-2>
```

## Resolution Steps

1. Confirm the root symptom matches this runbook.
2. Apply remediation step 1 and verify metrics recover.
3. Confirm error rates and latency return to baseline.

## Rollback Procedure

1. Revert to the last known-good version or configuration.
2. Verify service stability and notify stakeholders.
