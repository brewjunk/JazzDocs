---
name: Epic Breakdown
category: Specs & Planning
description: Goal, constraints, and dependency table separating shared-contract tasks from parallelizable lanes.
default_filename: epic-breakdown.md
---
# {{title}}

- **Date:** {{date}}
- **Goal:** One-sentence definition of what "done" looks like for this epic.

## Constraints & Guardrails

- Performance, compatibility, or architectural constraints that every task must respect.

## Dependency & Execution Table

| ID | Task | Lane | Depends On | Owner | Status |
| --- | --- | --- | --- | --- | --- |
| T1 | Define shared types & IPC contract | Shared Contract | — | — | Todo |
| T2 | Backend persistence & seam tests | Lane A (Backend) | T1 | — | Todo |
| T3 | Frontend UI & component tests | Lane B (Frontend) | T1 | — | Todo |
| T4 | End-to-end integration & polish | Integration | T2, T3 | — | Todo |

## Risks & Mitigations

- Risk 1 → Mitigation
