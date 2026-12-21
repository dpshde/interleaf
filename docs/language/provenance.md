---
title: "Human–AI Provenance"
description: "Actor namespaces (by), mediation (via), structural proposed vs. verified rules, and audit queries."
section: "Language"
order: 7
---

# Human–AI Provenance

Interleaf enforces human vs. AI authorship structurally in the parser—illegal blame states fail validation (`E001`–`E003`, `E005`).

## Actor Namespaces (`by` & `via`)

| Prefix | Example | Default State | Meaning |
| --- | --- | --- | --- |
| `human:` | `human:dylan`, `human:"Dylan Shade"` | Trusted | Person (quote names containing spaces/punctuation) |
| `source:` | `source:tsk`, `source:"C. S. Lewis"` | Trusted | Reference work, commentary, or curated export |
| `group:` | `group:men-thursday`, `group:"Men's Study"` | Trusted | Study group or church team |
| `ai:` | `ai:claude-sonnet-4`, `ai:gemini-4-neon` | **Proposed** | AI model (bare slug) |
| `tool:` | `tool:capture`, `tool:convert` | **Proposed** | Automated OCR / grounding tool (bare slug) |

Computed `rule` marks emit `by rule:<slug>`, inheriting the rule's trust state.

## Mediation (`via`) & Verification (`verified`)

`by` records who authored the words; `via` records what tool, model, or export placed or transcribed them:

```interleaf
by human:dylan

@PRO.16.9
  # Human words transcribed/placed by a tool — starts proposed
  note: [via tool:capture, date 2026-12-20]
    Plans are good, but ultimately it's God who establishes our steps.

@ROM.8.3
  # AI draft verified by a human — original by/via attribution stays intact forever
  note: [by ai:gemini-4-neon, verified human:dylan 2026-12-16]
    The sin offering (peri hamartias) echoes LXX Leviticus 4.

@ROM.8.1
  # Curated external export of human notes — trusted immediately
  note: [via source:youversion, date 2026-12-20]
    Anchor verse from Sunday.
```

### Hard Invariants

1. **`ai:*` and `tool:*` (in `by` or `via`) always resolve to `proposed`** until a `human:*` stamps `verified human:<id> YYYY-MM-DD`.
2. **Verification never erases `by` or `via`.**
3. **No self-verification:** `status verified` on an unverified `ai:`/`tool:` fails (`E003`), non-human `verified` actors fail (`E005`), and redundant `status` keywords warn and are stripped by `fmt` (`W005`).

## Audit Queries

```query
artifacts where trusted = false
artifacts where by = ai:* and verified = none
artifacts where via = tool:* and verified = none
notes where trusted = true order by ref asc
```
