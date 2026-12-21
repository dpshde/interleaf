---
title: "What's Interleaf"
description: "Plain-text Bible study language (.leaf), zero-dependency Rust core, strict human/AI provenance, and replaceable readers."
section: ""
order: 3
---

# What's Interleaf

Named after historic **interleaved Bibles**—Scripture bound with blank leaves for lifelong notes—Interleaf stores 50 years of Bible study (~20,000 annotations, ~1.5–2.5 MB) in one human-readable UTF-8 `.leaf` file.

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

## Core Guarantees

| Guarantee | How It Works |
| --- | --- |
| **Plain text forever** | UTF-8 lines cleanly diffable in Git and readable in any editor decades from now. |
| **Translation-agnostic** | Anchors to canonical USFM `v11n: eng` coordinates (`ROM.8.1-2`); optional `[tr BSB]` degrades cleanly across translations. |
| **Strict human–AI boundary** | `ai:*` and `tool:*` entries stay `proposed` until a human stamps `verified human:<id> YYYY-MM-DD`, preserving origin forever. |
| **Split by change rate** | **Part I** (core data format) needs no Bible corpus and can be parsed in a weekend; **Part II** (`rule` + `where` queries) is optional and never invalidates Part I files ([`/SPEC.md`](/SPEC.md)). |

## Architecture

| Piece | Role |
| --- | --- |
| `interleaf-core` | Zero-dependency (`std`-only) Rust engine: 85-book `v11n: eng` bounds, parser, provenance, formatter, 3-way sync merge, mutators, and query engine. |
| `interleaf-import` | Importers (YouVersion, Logos, Obsidian, `route.bible`, Olive Tree, Readwise, TSK, HTML/CSV/JSON) and exporters. |
| `interleaf` (WASM / C-FFI) | Identical engine compiled to WASM (`packages/interleaf`) and C ABI (`InterleafCore.xcframework`). |
| `interleaf` CLI / TUI / MCP | Single zero-CGo Go binary embedding `interleaf_wasm.wasm` via `wazero` (`interleaf mcp`, `interleaf check`, `interleaf query`). |
| **Open `.leaf` Library** | 24 validated commentaries, Church Fathers, creeds, and 341k TSK cross-references ([GitHub](https://github.com/dpshde/interleaf-library) · [Hugging Face Parquet](https://huggingface.co/datasets/dpshade22/open-bible-commentaries) · [`/library/catalog.json`](/library/catalog.json)). |
| `/v1/leaf` & `/mcp` Worker | Optional per-user SQLite Durable Object (`UserLeafDO`), OpenAPI 3.1 ([`/openapi.json`](/openapi.json)), and OAuth 2.1 + PKCE. |
| Web, iOS & `<interleaf-passage>` | Replaceable Paper & Ink readers and drop-in web component consuming the Rust core. |
