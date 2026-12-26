---
title: "Diagnostics"
seoTitle: ".leaf Diagnostic Codes Reference (E001–E019, W001–W007) — Interleaf"
description: "Complete reference for all 25 Interleaf (.leaf) parser error codes (E001–E019) and non-fatal warnings (W001–W007) in Part I v1.0-rc1 and Part II."
section: "Reference"
order: 17
reference: "diagnostics"
---

# Diagnostics

Errors (`E001`–`E019`; `E008` is reserved) fail validation with an exact line number; warnings (`W001`–`W007`) are non-fatal and normalized or preserved by `interleaf fmt`.

## Errors (`E001`–`E019`)

| Code | Cause | Fix |
| --- | --- | --- |
| `E001` | Missing top-level `by <actor>` | Add `by human:<id>`, `source:<id>`, `group:<id>`, `ai:<slug>`, or `tool:<slug>` |
| `E002` | Invalid actor syntax in `by` or `via` | Quote names with spaces (`human:"Dylan Shade"`); keep `ai:`/`tool:` bare slugs |
| `E003` | Unverified `ai:*`/`tool:*` actor or `via` mediator claimed `status verified` | Remove `status verified`; keep `proposed` until `verified human:<id> YYYY-MM-DD` |
| `E004` | Invalid ref, reversed range, or chapter/verse out of `v11n: eng` bounds | Fix USFM book code or out-of-bounds coordinate (e.g. `ROM.13.15` > 14) |
| `E005` | Non-human actor in `verified` | Only `human:<id\|"<name>">` may verify |
| `E006` | Incomplete `rule` block | Require `where <expr>` plus `mark` and/or `tag` |
| `E007` | Unsupported `v11n` identifier | Use `v11n eng` (single canonical 85-book wire coordinate space) |
| `E009` | Unexpected or unrecognized top-level line | Start passage blocks with `@REF`, headers with `title`/`v11n`/`by`/`date`, or `chain`/`rule` |
| `E010` | Indented line outside a block | Place statements under an `@REF`, `chain`, or `rule` header |
| `E011` | Unknown `mark` style | Use `gold`, `blue`, `green`, `pink`, `purple`, `orange`, or `underline` |
| `E012` | Malformed `rule` body | Use `where <expr>`, `mark <style> [#tag...]`, or `tag <#tag...>` inside a `rule` |
| `E013` | Malformed `xref` | Include `->` or `<->` arrow (`xref -> ROM.5.1 [rel parallel]`) |
| `E014` | Malformed inline shorthand `note "..."` string | Use canonical `note:` with indented body lines (or quote the inline string cleanly) |
| `E015` | Unknown statement inside `@REF` | Use `mark`, `xref`, `note:`, or `read` (or wrap rough notes in `::: ... :::`) |
| `E016` | Invalid `where` query in `rule` | Check field, operator, and value types ([Query Language](/docs/query/queries)) |
| `E017` | Unclosed `"..."`, `[...]`, or `:::` draft fence (top-level or `@REF`-owned) | Close string, metadata bracket, or matching `:::` fence |
| `E018` | Stray trailing token | Only `#tags` and `[meta]` may trail a statement |
| `E019` | Invalid or missing ISO date on `read` | Use `YYYY-MM-DD` (`read 2026-12-16`) |

## Warnings (`W001`–`W007`)

| Code | Cause | `interleaf fmt` / `convert` Behavior |
| --- | --- | --- |
| `W001` | `chain` block has fewer than 2 valid references | Add a second `-> <REF>` hop so the chain connects at least two passages |
| `W002` | Top-level `translation` header | Stripped by `fmt`; use per-line `[tr BSB]` |
| `W003` | Human ref alias (`Rom 8:1-4`) | Normalized to canonical `ROM.8.1-4` |
| `W004` | Unknown `[key val]` metadata | Preserved losslessly (rejected by `--strict` / `leaf:propose`) |
| `W005` | Redundant `status` metadata | Stripped by `fmt` (derived from `by` + `via` + `verified`) |
| `W006` | Empty `note:` block with no body lines | Add deeper-indented body lines beneath `note:` or delete the empty line |
| `W007` | Non-empty `::: ... :::` draft block (top-level or `@REF`-owned) | Preserved verbatim by `fmt`; convert via `interleaf convert` (rejected by `--strict` / `leaf:propose`) |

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
