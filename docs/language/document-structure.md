---
title: "Document Structure"
seoTitle: ".leaf File Syntax & Document Structure — Headers, Blocks & Formatting"
description: "Syntax reference for .leaf plain-text Bible study files: required by headers, @REF passage blocks, indentation, ::: draft containers, idempotent fmt, and sorting."
section: "Language"
order: 4
---

# Document Structure

A `.leaf` file is UTF-8 plain text made of column-0 headers, `@REF` passage blocks, `chain` blocks, `rule` blocks, and optional `::: ... :::` draft containers.

## Header Directives

Headers sit at column 0 at the top of the file. **`by` is required** (`E001`).

```interleaf
title "Romans 8 — Life in the Spirit"
v11n eng
by human:dylan
date 2026-12-16
```

| Directive | Required | Values |
| --- | --- | --- |
| `by` | Yes (`E001`) | `human:<id>`, `source:<id>`, `group:<id>` (quote names with spaces), `ai:<slug>`, `tool:<slug>` |
| `title` | No | Double-quoted string |
| `v11n` | No | `eng` (default, canonical 85-book wire space; `E007` otherwise) |
| `date` | No | `YYYY-MM-DD` |

> Omit file-level `translation` (`W002`; use local `[tr BSB]` per statement) and `status` (`W005` / `E003`; trust is derived from `by` + `via` + `verified`).

## Indentation & Comments

- Column 0: headers, `@REF`, `chain`, `rule`, `:::`.
- 2 spaces: statements inside a block (`mark`, `xref`, `note:`, `read`, `where`, `tag`).
- 4 spaces (or deeper than `note:`): prose/bullets inside `note:`.
- `#` lines (outside `note:`) are comments and preserved verbatim by `interleaf fmt`.

## Draft Containers (`::: ... :::`)

Stage rough notes without verse numbers inside column-0 `:::` (or `::::`) fences; quotes, `#` headings, and Markdown inside are never flagged as syntax errors:

```interleaf
::: Prov 16 #sermon
Plans are good, but ultimately it's God who establishes our steps.
cf. Rom 8:28
:::
```

Click **Convert** in Web/iOS Raw or run `interleaf convert --write` to ground lines offline into proposed `@REF` entries (`[via tool:convert]`). Non-Scripture lines stay inside `:::`. Preserved verbatim by `fmt` (`W007`; unclosed fence emits `E017`). See [Capture & Convert](/docs/workflows/capture).

## Formatting & Auto-Ordering

`interleaf fmt` normalizes headers, canonical USFM references (`Rom 8:1` → `ROM.8.1`), `[tr <CODE>]`, and 2/4-space indentation idempotently (`fmt(fmt(x)) == fmt(x)`).

Sort `@REF` blocks anytime via `interleaf fmt --order <mode>` or the Raw toolbar:

| Mode | Order |
| --- | --- |
| `canonical` | Genesis 1:1 → Revelation 22:21 |
| `chronological` | Oldest dated passage first |
| `recent` | Most recently dated passage at the bottom |
| `date-added` | Earliest artifact date on the block |
| `date-modified` | Latest artifact date on the block |
