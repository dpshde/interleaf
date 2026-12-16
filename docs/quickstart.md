---
title: "Quickstart"
description: "Create, validate, format, and query your first .leaf Bible study file in two minutes."
section: ""
order: 2
---

# Quickstart

You can start writing `.leaf` files in any plain-text editor, inspect them in the [Interleaf Web Reader](/), or validate and query them with the zero-dependency `interleaf` CLI.

## Build the CLI

Interleaf's Rust workspace has zero external crate dependencies. Clone the repository and build the release binary with Cargo or Bun:

```bash
git clone https://github.com/dpshde/interleaf.git
cd interleaf
bun run build:cli
```

This builds `./crates/target/release/interleaf` (~537 KB standalone binary). You can copy it anywhere on your `PATH`, such as `~/.local/bin/interleaf`.

## Write Your First `.leaf` File

Create `study.leaf`. Every file begins with a required `by <actor>` header followed by `@REF` passage blocks:

```interleaf
title "Gospel of John — Opening Study"
v11n eng
by human:dylan
date 2026-12-16

@JHN.1.1-5
  mark gold "the Word was God" #christology [tr BSB]
  xref -> GEN.1.1-3 [rel alludes]
  note: #christology
    - John intentionally echoes Genesis 1:1 ("In the beginning").
    - Light and darkness frame the entire Gospel; compare [[JHN.3.19-21]].

@JHN.1
  read 2026-12-16 [plan "Gospels in 30 Days"]
```

## Validate and Format

Run `interleaf check` to verify canonical chapter/verse bounds against the embedded 1,189-chapter `v11n: eng` table, actor syntax, and strict blame rules:

```bash
interleaf check study.leaf
```

Format and canonically normalize human reference aliases (`John 1:1-5` -> `@JHN.1.1-5`) with `interleaf fmt`. Formatting is guaranteed idempotent: `fmt(fmt(x)) == fmt(x)`.

```bash
interleaf fmt --write study.leaf
```

You can also auto-order a `.leaf` file canonically, chronologically, or by recency:

```bash
interleaf fmt --write --order canonical study.leaf
```

## Query Your Study

Query artifacts directly from the terminal—no Bible text database required:

```bash
interleaf query study.leaf 'notes where tag = #christology'
interleaf query study.leaf 'artifacts where ref in JHN.1 group by kind'
interleaf query study.leaf 'reads where date >= 2026-01-01 order by date desc' --json
```

## Open in the Web Reader

Open the [Interleaf Web Reader](/) (or run `bun run dev` locally on port `4179`), press the code icon in the top-right corner, and import your `.leaf` file—or import existing notes from `route.bible`, Obsidian, YouVersion, Logos, CSV, or TSK.

Everything stays in your browser's `localStorage` and can be exported back to a plain-text `.leaf` file or a standard Git repository bundle (`.bundle`) at any time.

## Next Steps

- Learn the full syntax in [Document Structure](/docs/language/document-structure) and [Marks, Notes, Xrefs & Reads](/docs/language/annotations).
- Understand how AI drafts stay isolated in [Human–AI Provenance](/docs/language/provenance).
- Write inductive layers in [Declarative Rules](/docs/query/rules) and [Query Language](/docs/query/queries).
- Give your coding agent the official skill in [Agents & MCP](/docs/automate/agents).
