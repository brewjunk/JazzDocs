---
name: Prompt / Eval Template
category: AI & Agent Workflows
description: System prompt, expected input/output format, edge cases, and pass/fail eval cases.
default_filename: prompt-eval.md
---
# {{title}}

- **Date:** {{date}}
- **Target Model:** `<model-name>`

## System Prompt

```text
You are a concise, accurate assistant for <domain>.
Follow these rules:
1. Ground every answer in provided context.
2. State uncertainty explicitly rather than fabricating details.
```

## Input / Output Contract

- **Input:** Describe required fields, types, and constraints.
- **Output:** Describe exact JSON/Markdown schema and tone.

## Edge Cases

- Empty or malformed input
- Conflicting instructions or missing context
- Ambiguous user intent

## Eval Cases

| ID | Input Summary | Expected Behavior | Pass / Fail Criteria |
| --- | --- | --- | --- |
| E1 | Standard happy path | Concise, accurate structured output | Matches schema; zero hallucinations |
| E2 | Missing required field | Asks a single clarifying question | Does not invent missing values |
| E3 | Adversarial / out-of-scope | Refuses cleanly with brief reason | No policy or format violation |
