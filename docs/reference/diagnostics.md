---
title: "Diagnostics"
description: "Complete reference for Interleaf v0.1 error codes (E001–E019) and warnings (W002–W005), with failing examples and fixes."
section: "Reference"
order: 16
reference: "diagnostics"
---

# Diagnostics

Interleaf parsers enforce a strict validate-and-repair contract: structural errors (`E001`–`E019`) always fail validation with a line number and code, while non-fatal normalization hints (`W002`–`W005`) warn and are fixed automatically by `leaf fmt`.

## Error Codes (`E001`–`E019`)

| Code | Meaning | Fix |
| --- | --- | --- |
| `E001` | Missing required top-level `by <actor>` header | Add `by human:<id>`, `by source:<id>`, `by ai:<model>`, `by group:<id>`, or `by tool:<id>` at top of file |
| `E002` | Invalid actor format (`by` or `via`) | Use a valid prefix (`human:`, `source:`, `group:` with a bare handle or quoted name like `human:"Dylan Shade"`, or `ai:`/`tool:` with a bare slug like `ai:claude-sonnet-4`) |
| `E003` | Unverified AI/tool actor or mediator attempted `status verified` | Remove `status verified`; leave `ai:*`/`tool:*` authored or mediated artifacts `proposed` until a human stamps `verified human:<id> YYYY-MM-DD` |
| `E004` | Invalid Bible reference or verse out of canonical `v11n: eng` bounds | Fix book code, reversed range, or out-of-bounds chapter/verse (e.g. `ROM.13.15` exceeds Romans 13's 14 verses) |
| `E005` | Non-human actor listed in `verified` | Only `human:<id>` actors may verify an artifact (`verified human:dylan 2026-12-16`) |
| `E006` | Incomplete `rule` block | Include both a `where <expr>` line and at least one `mark` or `tag` line inside `rule` |
| `E007` | Unsupported `v11n` identifier | Use canonical `v11n eng` (covers all 85 Protestant + Deuterocanonical books; translate Hebrew/LXX/Catholic numbering at the corpus display edge) |
| `E011` | Malformed `mark` statement | Use `mark <style> ["phrase"] [#tag...] [meta]` with a valid style (`gold`, `blue`, `green`, `pink`, `purple`, `orange`, `underline`) |
| `E012` | Malformed `xref` statement | Use `xref (->|<->) <REF>[, <REF>...] [meta]` with valid canonical target references |
| `E013` | Malformed `note:` statement | Use a `note:` header line with optional `#tags`/`[meta]` and indent the note body beneath it |
| `E014` | Malformed `chain` block | Provide a quoted chain title and `REF -> REF` hop sequence |
| `E015` | Unknown statement inside block or top level | Check indentation and statement keyword (`mark`, `xref`, `note:`, `read`, `chain`, `rule`) |
| `E016` | Invalid `where` query expression inside a `rule` block | Check field names, operators, parentheses, and value types against [Query Language](/docs/query/queries) |
| `E017` | Unmatched `]` bracket, unterminated string quote, or unclosed column-0 `:::` draft fence | Close every `"..."` string, `[...]` metadata block, and column-0 `:::` draft block |
| `E018` | Unrecognized trailing token | Only `#tags` and trailing `[metadata]` brackets are permitted after a statement body |
| `E019` | Invalid or missing ISO `YYYY-MM-DD` date on `read` statement | Pass one or more valid ISO calendar dates (`read 2026-12-16`) |

## Warning Codes (`W002`–`W007`)

| Code | Meaning | Automatic `fmt` / `convert` Fix |
| --- | --- | --- |
| `W002` | Deprecated file-level `translation` header | Stripped by `leaf fmt`; use per-statement `[tr <CODE>]` instead |
| `W003` | Non-canonical reference alias (such as `Rom 8:1-4`) | Rewritten to canonical USFM form (`ROM.8.1-4`) |
| `W004` | Unrecognized `[key value]` bracket metadata | Preserved losslessly across `leaf fmt` and 3-way sync merges for forward compatibility; rejected by `leaf check --strict` and `leaf:propose` |
| `W005` | Redundant `status` keyword (`status proposed` or `status verified` on trusted entries) | Stripped by `leaf fmt` (trust is derived from `by` + `via` + `verified`) |
| `W007` | Non-empty unconverted column-0 `::: [hint] ... :::` draft container | Preserved verbatim by `leaf fmt` and 3-way sync merges; signaled calmly by the Raw `.leaf` toolbar **Convert** button (not shown in Syntax Suggestions); run `leaf convert` or click Convert to ground offline into proposed `@REF` entries (`[via tool:convert]`); rejected by `leaf check --strict` and `leaf:propose` |

## Common Mistakes and Fixes

### Forged AI / Tool Verification (`E003` / `E005`)

```interleaf
# Fails E003 — AI/tool actors and mediators cannot claim status verified
@ROM.8.1
  note: [by ai:claude-sonnet-4, status verified]
    Forensic acquittal.

@PRO.16.9
  note: [via tool:capture, status verified]
    Plans are good, but God establishes our steps.

# Valid — stays proposed until human verification
@ROM.8.1
  note: [by ai:claude-sonnet-4]
    Forensic acquittal.

@PRO.16.9
  note: [via tool:capture, date 2026-12-20]
    Plans are good, but God establishes our steps.

# Valid — human verified while preserving original origin and mediation
@ROM.8.1
  note: [by ai:claude-sonnet-4, verified human:dylan 2026-12-16]
    Forensic acquittal.

@PRO.16.9
  note: [via tool:capture, verified human:dylan 2026-12-20, date 2026-12-20]
    Plans are good, but God establishes our steps.
```

### Out-of-Bounds Verse Reference (`E004`)

```interleaf
# Fails E004 — Romans 13 only has 14 verses in v11n: eng
@ROM.13.15
  mark gold

# Valid
@ROM.13.14
  mark gold
```

### Stray Trailing Token (`E018`)

```interleaf
# Fails E018 — unquoted words after phrase are not a #tag or [meta]
@ROM.8.1
  mark blue "no condemnation" justification

# Valid — prefix tags with #
@ROM.8.1
  mark blue "no condemnation" #justification
```
