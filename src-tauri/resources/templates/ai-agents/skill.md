---
template_name: SKILL.md (Agent Skill)
category: AI & Agent Workflows
template_description: Agent skill with YAML frontmatter, concise imperative steps, examples, and anti-patterns.
default_filename: SKILL.md
keep_frontmatter: true
name: {{title}}
description: One-sentence description of what this skill does and when to use it.
license: MIT
compatibility: General coding agents
allowed-tools: read_file edit_file run_command
---
# {{title}}

Created {{date}}.

## When to Use

- Trigger condition 1.
- Trigger condition 2.
- **Do not use when:** Explicitly list out-of-scope cases.

## Procedure

1. Inspect the relevant files and verify preconditions before making changes.
2. Execute the core transformation in small, verifiable steps.
3. Run the project's verification command and confirm zero regressions.

## Example

```text
Input:  <describe typical user request>
Output: <describe concrete expected result>
```

## Anti-Patterns

- Do not guess file paths or API signatures without checking the source first.
- Do not skip verification or leave temporary debug instrumentation behind.
