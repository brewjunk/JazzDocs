---
name: Security Audit / Threat Model
category: Repo & Engineering Docs
description: Attack surface, trust boundaries, security checklist, and findings table.
default_filename: security-audit.md
---
# Security Audit: {{title}}

- **Date:** {{date}}
- **Scope:** `<components / services / version>`

## Attack Surface & Trust Boundaries

- **Untrusted inputs:** User files, IPC payloads, URLs, network responses.
- **Trust boundaries:** WebView ↔ Native backend, local filesystem, external APIs.

## Security Checklist

- [ ] **Authentication & Authorization:** Access controls enforced server/backend-side
- [ ] **Secrets & Credentials:** No hardcoded keys; sensitive data redacted in logs
- [ ] **Dependencies:** Known CVEs reviewed and patched
- [ ] **Injection / XSS / Path Traversal:** Inputs validated and paths normalized/confined

## Findings

| ID | Severity | Component | Finding | Remediation | Status |
| --- | --- | --- | --- | --- | --- |
| S1 | Medium | `<module>` | Describe vulnerability | Concrete fix | Open |
