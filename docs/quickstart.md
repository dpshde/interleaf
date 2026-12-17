---
title: "Quickstart"
description: "Create, validate, format, and query your first .leaf Bible study file in two minutes."
section: ""
order: 2
---

# Quickstart

You can start writing `.leaf` files in any plain-text editor, open them in the interactive terminal TUI (`leaf`), inspect them in the [Interleaf Web Reader](/), or validate and query them with the zero-dependency `interleaf` Rust CLI.

## Install `leaf` (CLI, Bubbletea TUI & Stdio MCP)

`leaf` is a standalone, zero-CGo Go binary that works 100% offline with any local `.leaf` file (zero account required) and optionally syncs with a remote `/v1/leaf` server.

With `mise`:

```bash
mise use -g go:github.com/dpshde/interleaf/cli/cmd/leaf@latest
```

Or with `curl`:

```bash
curl -fsSL https://raw.githubusercontent.com/dpshde/interleaf/main/scripts/install-leaf.sh | sh
```

Open any local `.leaf` file in the interactive TUI or add annotations from your shell:

```bash
leaf study.leaf
leaf -f study.leaf mark JHN.1.1-5 gold "the Word was God" --tag christology
leaf -f study.leaf note JHN.1.1 "Echoes Genesis 1:1." --tag christology
leaf -f study.leaf log JHN.1 --plan "Gospels in 30 Days"
leaf -f study.leaf query "notes where tag = #christology"
```

## Build the Rust `interleaf` CLI (Optional)

For batch multi-file validation, merging, third-party imports, Obsidian vault sync, and the 50-year benchmark, Interleaf's Rust workspace builds with zero external crate dependencies:

```bash
git clone https://github.com/dpshde/interleaf.git
cd interleaf
mise run cli   # or: bun run build:cli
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

Open the [Interleaf Web Reader](/) (or run `mise run dev` locally on port `4179`), open the Script Drawer in the top-right corner, and import your `.leaf` file—or drop existing notes from `route.bible`, Obsidian, YouVersion, Logos, CSV, or TSK directly onto the reader.

Everything stays in your browser's content-addressed `IndexedDB` vault (`interleaf-vault`) by default and can be exported back to a plain-text `.leaf` file, Markdown, an Obsidian folder, or a standard Git repository bundle (`.bundle`) at any time—or kept live across devices with an optional `route.bible` account or your own private GitHub repository.

## Connect an AI Assistant via MCP

Point any MCP-compatible client at your local file with zero accounts:

```bash
leaf -f study.leaf mcp
```

Or connect to the hosted Streamable HTTP MCP server at `https://account.route.bible/mcp` (automatic RFC 9728 OAuth 2.1 + PKCE discovery or Bearer PAT). See [Agents & MCP](/docs/automate/agents) for ready-to-paste client configs and the [OpenAPI 3.1 schema](/openapi.json).

## Next Steps

- Learn the full syntax in [Document Structure](/docs/language/document-structure) and [Marks, Notes, Xrefs & Reads](/docs/language/annotations).
- Understand how AI drafts stay isolated in [Human–AI Provenance](/docs/language/provenance).
- Write inductive layers in [Declarative Rules](/docs/query/rules) and [Query Language](/docs/query/queries).
- Connect coding or study assistants via MCP and `SKILL.md` in [Agents & MCP](/docs/automate/agents).
