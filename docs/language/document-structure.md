---
title: "Document Structure"
description: "File headers, indentation, comments, formatting idempotence, and auto-ordering modes in .leaf files."
section: "Language"
order: 3
---

# Document Structure

A `.leaf` file is a UTF-8 plain-text document made of four top-level constructs: header directives, passage blocks (`@REF`), topical chains (`chain`), and declarative rules (`rule`).

## Document Header

Header directives appear at column 0 at the top of the file. **`by` is required** in every conformant `.leaf` file (`E001`).

```interleaf
title "Romans 8 — Life in the Spirit"
v11n eng
by human:dylan
date 2026-12-16
```

| Directive | Required | Values | Purpose |
| --- | --- | --- | --- |
| `by` | Yes (`E001`) | `human:<id>` / `human:"<name>"`, `source:<id>` / `source:"<name>"`, `group:<id>` / `group:"<name>"`, `ai:<model>`, `tool:<id>` | Default author for every artifact in the file unless overridden per line |
| `title` | No | Double-quoted string | Human-readable title for the study file |
| `v11n` | No | `eng` (default) | Canonical Paratext `eng` versification covering all 85 books (66 Protestant + 19 USFM 3.0 Deuterocanonical); translate other versifications at the display edge (`E007`) |
| `date` | No | ISO-8601 `YYYY-MM-DD` | Document date or default timestamp |

Two legacy directives are intentionally excluded from canonical v0.1 syntax:

- **`translation` at top level** emits warning `W002` and is removed by `leaf fmt`. A `.leaf` file is translation-agnostic across a lifetime; record translation wording per statement with `[tr BSB]` instead.
- **`status` at top level or per line** emits warning `W005`, and writing `status verified` on an unverified `ai:*`/`tool:*` actor or `via ai:*`/`via tool:*` mediator fails with `E003`. Trust is derived strictly from `by`, `via`, and `verified`. See [Human–AI Provenance](/docs/language/provenance).

## Indentation and Comments

Top-level directives (`title`, `v11n`, `by`, `date`, `@REF`, `chain`, `rule`) begin at column 0. Statements inside a block are indented by 2 spaces. Multi-line `note:` bodies are indented deeper than `note:` (canonically 4 spaces).

Lines beginning with `#` (outside a `note:` body) are comments and are preserved by the formatter:

```interleaf
# Inductive study started Fall 2026
@ROM.8.1
  mark gold "no condemnation" #justification
```

> Inline `#tags` follow a statement after whitespace and are distinct from `#` comments at the start of a line.

## Draft Containers (`::: ... :::`)

When jotting rough sermon notes or pasting thoughts without exact verse numbers yet, wrap any freeform text in a column-0 fenced draft container. Typing `:::` at column 0 in the Web or iOS Raw `.leaf` editor automatically inserts the matching closing fence so you can start typing or pasting immediately:

```interleaf
::: Prov 16 #sermon
Plans are good, but ultimately it's God who establishes our steps.
cf. Rom 8:28
:::
```

- **Any text is safe inside:** quotes, brackets, `#` headings, `@` mentions, and Markdown code blocks are never flagged as syntax errors or auto-stamped on Enter. Open with four colons (`::::`) if your draft contains literal column-0 `:::` lines; indented `:::` inside a `note:` body remains ordinary note prose.
- **Offline Convert Preview (`[via tool:convert]`):** When a closed draft block has text inside, the Raw `.leaf` toolbar's Format slot shifts to the violet **Convert** button (or run `leaf convert --write` in the CLI). Clicking **Convert**—or dragging and dropping rough note files (`.txt`, `.md`, Supernote `.note`/`.mark`, reMarkable `.rmdoc`) directly onto the Raw `.leaf` editor—runs Interleaf's deterministic `v6-Det` engine 100% offline and opens a **Convert Preview** sheet showing the exact proposed `.leaf` syntax (with an optional passage/`#tag` hint field that re-grounds live) before you click **Apply** (or **Stage in `:::`**). Non-Scripture lines stay safely inside a draft block rather than guessing a verse.
- **Idempotent formatting & sync:** `leaf fmt` and 3-way sync preserve closed draft blocks verbatim until you convert or delete them.

See [Capture & Convert](/docs/workflows/capture) for the full offline Convert workflow, CLI usage, and [Interleaf Capture](https://capture.interleaf.bible) (voice, handwritten margins, Supernote, and reMarkable).

## Canonical Formatting

`leaf fmt` normalizes every valid `.leaf` file into canonical form:

1. Header directives are emitted in canonical order (`title`, `v11n`, `by`, `date`), stripping deprecated `translation` headers (`W002`).
2. Human reference aliases (`Rom 8:1-2`, `Isa 52:13-53:12`) are rewritten to canonical USFM coordinates (`ROM.8.1-2`, `ISA.52.13-53.12`).
3. Legacy `[translation ESV]` metadata keys are normalized to `[tr ESV]`.
4. Blocks and nested statements use consistent 2-space / 4-space indentation.

For every valid document `x`, formatting is guaranteed idempotent: `fmt(fmt(x)) == fmt(x)`.

## Auto-Ordering Modes

As a single `.leaf` file grows over months or years, you can reorder its `@REF` passage blocks deterministically from either the CLI (`leaf fmt --order <mode>`) or the Web Reader's Script Drawer:

| Mode | Sort Order | Best For |
| --- | --- | --- |
| `canonical` | Genesis 1:1 through Revelation 22:21 | Master study archives and clean diffs |
| `chronological` | Oldest dated passage first (`date` / `read` / `verified`) | Tracing how your understanding grew over time |
| `recent` | Most recently dated passage at the bottom | Appending active study notes naturally at the end of the file |
| `date-added` | Earliest date present on any artifact in the block | Preserving first-study order |
| `date-modified` | Latest date present on any artifact in the block | Surfacing recently revisited passages at the bottom |

In `recent` mode, `chain` and `rule` blocks are grouped above passage blocks so the most recent note always sits at the very bottom; in `canonical` and `chronological` modes they remain cleanly grouped at the end of the file.
