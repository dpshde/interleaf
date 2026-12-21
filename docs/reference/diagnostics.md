---
title: "Diagnostics"
description: "Error codes (E001–E019) and warnings (W002–W007) in Interleaf v0.1."
section: "Reference"
order: 17
reference: "diagnostics"
---

# Diagnostics

Errors (`E001`–`E019`) fail validation with an exact line number; warnings (`W002`–`W007`) are non-fatal and normalized or preserved by `leaf fmt`.

## Errors (`E001`–`E019`)

| Code | Cause | Fix |
| --- | --- | --- |
| `E001` | Missing top-level `by <actor>` | Add `by human:<id>`, `source:<id>`, `group:<id>`, `ai:<slug>`, or `tool:<slug>` |
| `E002` | Invalid actor syntax in `by` or `via` | Quote names with spaces (`human:"Dylan Shade"`); keep `ai:`/`tool:` bare slugs |
| `E003` | Unverified `ai:*`/`tool:*` actor or `via` mediator claimed `status verified` | Remove `status verified`; keep `proposed` until `verified human:<id> YYYY-MM-DD` |
| `E004` | Invalid ref, reversed range, or chapter/verse out of `v11n: eng` bounds | Fix USFM book code or out-of-bounds coordinate (e.g. `ROM.13.15` > 14) |
| `E005` | Non-human actor in `verified` | Only `human:<id>` may verify |
| `E006` | Incomplete `rule` block | Require `where <expr>` plus `mark` and/or `tag` |
| `E007` | Unknown `v11n` identifier | Use `eng` (default), `cath`, `org`, or `lxx` |
| `E011` | Malformed `mark` | `mark <gold\|blue\|green\|pink\|purple\|orange\|underline> ["phrase"] [#tag...] [meta]` |
| `E012` | Malformed `xref` | `xref (->\|<->) <REF>[, <REF>...] [meta]` |
| `E013` | Malformed `note:` | `note: [#tag...] [meta]` with deeper-indented body lines |
| `E014` | Malformed `chain` | `chain "Title" [meta]` with `REF -> REF` hops |
| `E015` | Unknown directive or statement | Check indentation (0 for blocks, 2 for statements) and keyword |
| `E016` | Invalid `where` query in `rule` | Check field, operator, and value types ([Query Language](/docs/query/queries)) |
| `E017` | Unclosed `"..."`, `[...]`, or column-0 `:::` fence | Close string, metadata bracket, or matching `:::` fence |
| `E018` | Stray trailing token | Only `#tags` and `[meta]` may trail a statement |
| `E019` | Invalid or missing ISO date on `read` | Use `YYYY-MM-DD` (`read 2026-12-16`) |

## Warnings (`W002`–`W007`)

| Code | Cause | `leaf fmt` / `convert` Behavior |
| --- | --- | --- |
| `W002` | Top-level `translation` header | Stripped by `fmt`; use per-line `[tr BSB]` |
| `W003` | Human ref alias (`Rom 8:1-4`) | Normalized to canonical `ROM.8.1-4` |
| `W004` | Unknown `[key val]` metadata | Preserved losslessly (rejected by `--strict` / `leaf:propose`) |
| `W005` | Redundant `status` metadata | Stripped by `fmt` (derived from `by` + `via` + `verified`) |
| `W007` | Non-empty `::: ... :::` draft block | Preserved verbatim by `fmt`; convert via `leaf convert` (rejected by `--strict` / `leaf:propose`) |

## Quick Repairs

```interleaf
# E003 (invalid) -> omit status; verify only with human:<id>
@ROM.8.1
  note: [by ai:claude-sonnet-4, verified human:dylan 2026-12-16]
    Forensic acquittal.

# E004 (ROM.13.15 out of bounds) & E018 (missing # on tag) -> fixed:
@ROM.13.14
  mark blue "put on the Lord Jesus Christ" #sanctification [tr BSB]
```
