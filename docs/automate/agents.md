---
title: "Agents & MCP"
description: "Install the Interleaf Agent Skill (SKILL.md), consume docs as Markdown or llms-full.txt, and run a deterministic validate-and-repair loop."
section: "Automate"
order: 12
---

# Agents & MCP

Interleaf is built to be **agent-first without weakening human ownership**. Coding agents and Bible study assistants can read, draft, query, and validate `.leaf` files deterministically while the grammar guarantees every AI contribution remains `proposed` until a human verifies it.

## Install the Agent Skill

Install the official [Interleaf Agent Skill](/skills/interleaf/SKILL.md) into your global `~/.agents/skills/` directory so Claude Code, Codex, Antigravity, and other agents follow v0.1 syntax and strict blame rules on the first try:

```bash
mkdir -p ~/.agents/skills/interleaf && curl -fsSL https://raw.githubusercontent.com/dpshde/interleaf/main/skills/interleaf/SKILL.md -o ~/.agents/skills/interleaf/SKILL.md
```

Automated discovery clients can also fetch the RFC / `agentskills.io` 0.2.0 manifest with a verified SHA-256 digest at [`/.well-known/agent-skills/index.json`](/.well-known/agent-skills/index.json).

## Reading These Docs as an Agent

Every page in Interleaf Docs is published in clean, token-efficient Markdown alongside HTML:

- **Append `.md`** to any docs URL (for example, [`/docs/query/queries.md`](/docs/query/queries.md)) or send an `Accept: text/markdown` HTTP header to receive the raw Markdown mirror.
- **Full documentation in one file:** Fetch [`/docs/llms-full.txt`](/docs/llms-full.txt) for every documentation page concatenated with canonical URLs, or [`/llms.txt`](/llms.txt) for the curated site index.
- **Structured search endpoint:** Query `/docs/search.json?q=<terms>` to get ranked matching sections with both HTML and `.md` URLs.
- **Formal specification & vectors:** Read [`/SPEC.md`](/SPEC.md) and [`/vectors/v0.1.json`](/vectors/v0.1.json) directly.

## The Validate-and-Repair Loop

Because `interleaf check` catches invalid chapter/verse bounds (`E004`), stray trailing tokens (`E018`), invalid queries (`E016`), and forged AI verification (`E003`, `E005`) offline in milliseconds, agents should always run a tight validate-and-repair loop before delivering edits:

```bash
# 1. Draft proposed annotations tagged [by ai:<model>]
# 2. Validate strictly against v0.1 grammar and 1,189-chapter bounds
interleaf check study.leaf

# 3. Inspect newly proposed AI items as JSON
interleaf query study.leaf 'artifacts where by = ai:* and verified = none' --json

# 4. Format canonically (idempotent)
interleaf fmt --write study.leaf
```

## Non-Negotiable Agent Rules

1. **Always attribute AI lines:** When adding suggestions into a human-owned file (`by human:<id>`), attach `[by ai:<model>]` to every AI-authored `mark`, `xref`, `note`, `chain`, or `rule`.
2. **Never self-verify:** Never write `verified human:<id>` unless the human explicitly told you to verify a specific artifact, and never write `status verified` on an `ai:*` actor (`E003`).
3. **Never fabricate unread `read` entries:** `read` statements record completed reading touches only—never pre-populate future schedule dates.
4. **Never lock a file to one translation:** Omit top-level `translation` (`W002`); use local `[tr <CODE>]` only on phrase-quoted marks or reads where translation wording matters.
