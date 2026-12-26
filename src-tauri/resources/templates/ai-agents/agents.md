---
name: AGENTS.md (Project Rules)
category: AI & Agent Workflows
description: Repo overview, tech stack, build/test commands, conventions, and do-not-touch boundaries.
default_filename: AGENTS.md
---
# {{title}}

> Project rules and operational guidance for coding agents. Updated {{date}}.

## Repo Overview

- **Purpose:** Brief one-sentence description of what this repository does.
- **Entry points:** `src/main.ts`, `src-tauri/src/lib.rs` (adjust for your repo).

## Tech Stack

- **Language / Runtime:** TypeScript, Rust, Node.js
- **Frameworks / Key Libraries:** List core frameworks and persistence layers.

## Build, Lint & Test Commands

- **Install:** `npm install`
- **Typecheck:** `npm run check`
- **Unit tests:** `npm test`
- **Full verification:** `npm run verify`

## Coding Conventions

- Keep pure domain logic in dedicated modules outside UI shell components.
- Prefer direct unit tests for pure logic and seam tests for persistence/IPC boundaries.
- Match existing domain terminology in `GLOSSARY.md` (if present).

## Do-Not-Touch Boundaries

- Do not modify generated lockfiles or vendor directories unless explicitly adding a dependency.
- Do not bypass auth, permission checks, or test harnesses.
- Ask before destructive git or database operations.
