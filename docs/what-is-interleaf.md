---
title: "What's Interleaf"
seoTitle: "The .leaf File Format & Interleaf | Plain-Text Bible Study Specification"
description: "What is a .leaf file? Technical overview of Interleaf's open-source plain-text Bible study format for Bible apps and lifelong readers: UTF-8 syntax, 85-book USFM versification, strict human/AI provenance, and Rust/WASM SDKs."
section: ""
order: 2
---

# What's Interleaf

Named after historic **interleaved Bibles**—Scripture bound with blank leaves for lifelong notes—Interleaf is an open plain-text interchange format (`.leaf`) that lets **any Bible app import and export** 50 years of Bible study (~20,000 annotations, ~1.5–2.5 MB) in one human-readable UTF-8 text file.

```interleaf
title "Romans 8 — Life in the Spirit"
v11n eng
by human:dylan
date 2026-12-15

@ROM.8
  read 2024-03-14, 2026-12-15 [plan "Church 2026"]

@ROM.8.1-2
  mark blue "no condemnation" #justification [tr BSB]
  xref -> ROM.5.1, JHN.3.18 [rel parallel, by source:tsk]
  xref -> ISA.53.5 [rel fulfills, by ai:gemini-4-neon]
  note: #justification
    - Forensic acquittal shifts Paul out of ch. 7 into union with Christ.
    - "No condemnation" (G2631) answers [[ROM.5.16]].

chain "Seed of the Woman" [rel fulfills]
  GEN.3.15 -> ISA.53.5 -> GAL.4.4 -> ROM.8.3 -> REV.12.9

rule "Spirit (G4151) in Romans 8" [by ai:gemini-4-neon]
  where ref in ROM.8 and strongs = G4151
  mark gold #pneuma
```

## Format Facts

| Property | Value |
| --- | --- |
| **Extension & media type** | `.leaf` · `text/plain; charset=utf-8` (LF, 2-space indent) |
| **Versification & scope** | Canonical USFM 3.0 `v11n: eng` (85 books offline), translation-agnostic |
| **Specification & license** | **Part I** core (`v1.0-rc1`) + optional **Part II** queries/rules ([`/SPEC.md`](/SPEC.md) · [Constitution](/docs/constitution)) · MIT |
| **Opening & editing** | Any text editor, VS Code, Obsidian, [Web Reader](/), [Overview](/landing), or `interleaf` CLI/TUI |

## Core Guarantees

| Guarantee | How It Works |
| --- | --- |
| **Plain text forever** | UTF-8 lines cleanly diffable in Git and readable in any editor decades from now. |
| **Translation-agnostic** | Anchors to canonical USFM `v11n: eng` coordinates (`ROM.8.1-2`); optional `[tr BSB]` degrades cleanly across translations. |
| **Strict human–AI boundary** | `ai:*` and `tool:*` entries stay `proposed` until a human stamps `verified human:<id> YYYY-MM-DD`, preserving origin forever. |
| **Split by change rate** | **Part I** (core data format) needs no Bible corpus and can be parsed in a weekend; **Part II** (`rule` + `where` queries) is optional and never invalidates Part I files ([`/SPEC.md`](/SPEC.md)). |

## Where Interleaf Fits

Interleaf does not try to replace general note-taking workspaces or commercial commentary libraries. Think of `.leaf` the way academics use BibTeX (`.bib`) or engineers use plain-text accounting: **Markdown (`.md`) is for sermons, essays, and synthesis; `.leaf` is the plain-text ledger for Scripture.**

| Dimension | YouVersion | Logos | Obsidian (`.md` Bible kit) | Interleaf (`.leaf`) |
| --- | --- | --- | --- | --- |
| **Best at** | Social reading plans, publisher audio & translations | Licensed commentaries, paid lexicons, syntax search | Sermons, essays, topical synthesis, life wiki | Lifelong Scripture ledger & calm interleaved reader |
| **Where notes live** | Proprietary cloud account | Proprietary local/cloud DB | 1,189–31,102 `.md` files | 1 plain-text UTF-8 `.leaf` file (~1–3 MB) |
| **Translation independence** | Tied to selected version | Cross-version inside Logos | Baked into whichever `.md` text was imported | Canonical `v11n: eng` anchors (`@ROM.8.1-2`) across any text |
| **Cross-chapter pericopes** | Limited | Supported inside Logos | Splits across files (`@ISA.52.13-53.12`) | First-class coordinate validated across 85 books |
| **Human / AI / family blame** | Single user | Single user | Manual conventions only | Structural (`by human:*`, `by source:*`, `by ai:*` → `verified`) |
| **Query across decades** | Basic search | Powerful (proprietary) | YAML frontmatter + Dataview scripts | Built-in `where` (`has no read`, `has question`, `NT -> OT`) |
| **Readable in 2086 without app** | No | No | Yes (plain `.md`) | Yes (plain UTF-8 `.leaf`) |
| **Pairs cleanly via** | [Export guide](/docs/workflows/export-youversion) | [Backup guide](/docs/workflows/export-logos) | [Obsidian guide](/docs/workflows/obsidian) + plugin | Web, iOS, CLI/TUI, VS Code, Obsidian, Git |

## Architecture

| Piece | Role |
| --- | --- |
| `interleaf-core` | Zero-dependency (`std`-only) Rust engine: 85-book `v11n: eng` bounds, parser, provenance, formatter, 3-way sync merge, mutators, and query engine. |
| `interleaf-import` | Importers (YouVersion, Logos, Obsidian, `route.bible`, Olive Tree, Readwise, TSK, HTML/CSV/JSON) and exporters. |
| `interleaf` (WASM / C-FFI) | Identical engine compiled to WASM (`packages/interleaf` on npm) and C ABI (`interleaf-core` on PyPI, `InterleafCore` on SwiftPM, `bible.interleaf:interleaf-android` on Maven Central). |
| `packages/blood` (`dpshde/leaf-blood`) | Pure-Blood (`caps: []`, `0 std.Unsafe`) Part I (`v1.0-rc1`) library (native + `wasm32`), differential-verified byte-for-byte against Rust `interleaf-core`. |
| `interleaf` CLI / TUI / MCP | Single zero-CGo Go binary embedding `interleaf_wasm.wasm` via `wazero` (`interleaf mcp`, `interleaf check`, `interleaf query`). |
| **Open `.leaf` Library** | 49 validated commentaries, Church Fathers, creeds, and 341k TSK cross-references ([GitHub](https://github.com/dpshde/interleaf-library) · [Hugging Face Parquet](https://huggingface.co/datasets/dpshade22/open-bible-commentaries) · [`/library/catalog.json`](/library/catalog.json)). |
| `/v1/leaf` & `/mcp` Worker | Optional per-user SQLite Durable Object (`UserLeafDO`), OpenAPI 3.1 ([`/openapi.json`](/openapi.json)), and preview OAuth 2.1 + API-key sync ([Live Sync Preview](/docs/automate/live-sync)). |
| Web, iOS & `<interleaf-passage>` | MIT open-source reference readers and drop-in web component proving the Rust core end-to-end. |
