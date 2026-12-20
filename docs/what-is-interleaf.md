---
title: "What's Interleaf"
description: "Interleaf is an open-source, human-editable plain-text Bible study language (.leaf), zero-dependency Rust core, and calm book-style web reader."
section: ""
order: 1
---

# What's Interleaf

Interleaf is an open-source, plain-text Bible study language (`.leaf`), a zero-dependency Rust core (`interleaf-core`), and a calm book-style web reader.

It takes its name from historic **interleaved Bibles**—printed Scripture bound with blank study pages between every printed leaf. With Interleaf, an entire 50-year Bible study—highlights, margin notes, outlines, cross-reference chains, completed reading logs, and Strong's rules—lives in one readable, git-friendly UTF-8 text file (~2–3 MB).

Read the [Quickstart](/docs/quickstart) to write and validate your first `.leaf` file, or try `.leaf` live in two minutes with [Learn Interleaf in Y Minutes](/docs/learn-in-y-minutes).

## What Interleaf Does

**Plain text that outlives every app.** Your study never hides behind a proprietary database or a cloud subscription. Every highlight (`mark`), margin note (`note`), cross-reference (`xref`), reading log (`read`), chain (`chain`), and rule (`rule`) stays legible in any text editor decades from now.

**Strict human–AI provenance.** Every `.leaf` file declares `by <actor>`. AI-authored artifacts (`ai:*`) are always `proposed` until a human explicitly stamps `verified human:<id> YYYY-MM-DD`, which preserves the original `by ai:...` attribution forever. See [Human–AI Provenance](/docs/language/provenance).

**One file across every translation.** Coordinates anchor to canonical Book–Chapter–Verse references (`ROM.8.1-4`, `ISA.52.13-53.12`) under a file-level versification (`v11n eng` by default). Translation is never a file-level lock: phrase-quoted highlights carry an optional `[tr <CODE>]` tag and fall back cleanly to verse-level in other translations. See [References & Versification](/docs/language/references).

**Declarative Strong's layers and queries.** Write deterministic `rule` blocks to highlight Strong's words (`strongs = G4151`), match text patterns, or auto-tag existing notes and highlights—and run structured `where` queries across one file or a directory without needing a database. See [Declarative Rules](/docs/query/rules) and [Query Language](/docs/query/queries).

**Agents can author and audit safely.** Interleaf exposes both a hosted Streamable HTTP MCP server (`/mcp`), an offline local stdio MCP server (`leaf mcp`), an OpenAPI 3.1 schema (`/openapi.json`), an [Agent Skill](/docs/automate/agents) (`SKILL.md`), strict diagnostics (`E001`–`E019`), and Markdown mirrors of every page in these docs so coding and study agents can validate and repair `.leaf` files deterministically.

## A `.leaf` File at a Glance

```interleaf
title "Romans 8 — Life in the Spirit"
v11n eng
by human:dylan
date 2026-12-15

@ROM.8
  read 2024-03-14, 2025-09-02
  read 2026-12-15 [plan "Church 2026"]

@ROM.8.1-2
  mark blue "no condemnation" #justification [tr BSB]
  xref -> ROM.5.1, JHN.3.18 [rel parallel, by source:tsk]
  xref -> ISA.53.5 [rel fulfills, by ai:gemini-4-neon]
  note: #justification
    - Forensic acquittal shifts Paul out of ch. 7's defeat into union with Christ.
    - "No condemnation" (G2631) answers [[ROM.5.16]].

chain "Seed of the Woman" [rel fulfills]
  GEN.3.15 -> ISA.53.5 -> GAL.4.4 -> ROM.8.3 -> REV.12.9

rule "Spirit (G4151) in Romans 8" [by ai:gemini-4-neon]
  where ref in ROM.8 and strongs = G4151
  mark gold #pneuma
```

## Two Parts, One Contract

The [Interleaf specification](/SPEC.md) separates the language by change rate so your archive remains finishable and durable:

- **Part I — Core Data Format.** Headers, canonical references, `@REF` passage blocks (`mark`, `xref`, `note`, `note:`, `read`), `#tags`, trailing `[metadata]`, and `chain`. Part I is small enough to re-implement from scratch in a weekend decades from now and requires no Bible text corpus or external service.
- **Part II — Optional Rules & Query Layer.** Declarative `rule` blocks (`mark` and `tag`) and the `where` query grammar. Clients that only read, edit, or archive `.leaf` files do not need to implement Part II, and future query additions never invalidate Part I files.

## The Core, the Libraries, the CLI, the API, and the Reader

Interleaf ships in six focused pieces built around one zero-dependency Rust engine:

- **`interleaf-core`** is a zero-dependency (`std`-only) Rust crate embedding the canonical Paratext `eng.vrs` verse-bound table (66 Protestant books / 1,189 chapters + 19 USFM 3.0 Deuterocanonical books), parser, strict provenance checker, idempotent formatter, canonicalizer, 3-way sync merger, 2-way mutators, and query engine. It parses 20,000 annotations (~1.2 MB, a 50-year study archive) in ~100 ms in WASM.
- **`interleaf-import`** is a zero-external-dependency Rust crate converting studies from `route.bible` (Selah Vault v2 `.jsonl`), Obsidian/Markdown, YouVersion, Logos, CSV/Readwise, TSK/OpenBible, and JSON into valid Part I `.leaf` files—and exporting back to Markdown, Obsidian vaults, archival HTML, CSV, and JSON.
- **`packages/interleaf` (`interleaf` npm/WASM package)** ships the compiled Rust engine (`interleaf_wasm.wasm`) with a zero-dependency ESM wrapper and full TypeScript definitions for Node, Bun, Deno, browsers, Obsidian plugins, VS Code extensions, and Cloudflare Workers.
- **The `leaf` CLI, Bubbletea TUI, stdio MCP server & `cli/leaf` Go package** (zero-CGo Go embedding `interleaf_wasm.wasm` via `wazero`) gives you an interactive terminal reader, shell commands (`check`, `fmt`, `query`, `merge`, `import`, `export`, `mark`, `note`, `log`, `xref`, `verify`, `bench`), a local stdio MCP server (`leaf mcp`), and an importable Go library (`github.com/dpshde/interleaf/cli/leaf`). See [The CLI & TUI](/docs/automate/cli).
- **The Public API & Hosted MCP (`worker/`)** runs the exact same `interleaf-wasm` engine inside a per-user SQLite Durable Object (`UserLeafDO`), exposing one canonical `/v1/leaf` resource (HTTP + Hibernatable WebSockets), an origin-bound OpenAPI 3.1 schema (`/openapi.json`), and a Streamable HTTP MCP endpoint (`/mcp`) with automatic RFC 9728 / stateless RFC 7591 OAuth 2.1 + PKCE discovery. See [Live Sync & Self-Hosting](/docs/workflows/self-hosting) and [Agents & MCP](/docs/automate/agents).
- **The Interleaf Web & Native iOS Readers** (`src/` on Web via WASM and `ios/` on iOS via `interleaf-ffi` C ABI) provide local-first Paper and Ink book-style reading, wide-margin sidenotes, Strong's rules and search, local `IndexedDB` history, Obsidian folder sync, and standard Git `.bundle` export.
