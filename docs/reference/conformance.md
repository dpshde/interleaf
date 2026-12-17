---
title: "Conformance & Architecture"
description: "Workspace architecture, multi-client conformance test vectors (vectors/v0.1.json), WASM bridge, Worker API/MCP, Go CLI/TUI, and TextMate syntax grammar."
section: "Reference"
order: 15
---

# Conformance & Architecture

Interleaf is organized by **change rate** so the durable Part I format remains small, stable, and easy to re-implement across languages while importers, editors, and UI clients evolve independently.

## Workspace Layout

| Path | Role | Dependencies |
| --- | --- | --- |
| [`SPEC.md`](/SPEC.md) | Formal v0.1 specification (Part I Core, Part II Rules & Queries, Part III Diagnostics) | None |
| [`vectors/v0.1.json`](/vectors/v0.1.json) | Self-contained multi-client conformance suite (refs, blame, diagnostics, queries) | None |
| `crates/interleaf-core/` | Pure Rust format engine (`v11n: eng` table, parser, blame, formatter, orderer, query engine) | Zero (`std`-only) |
| `crates/interleaf-import/` | Non-normative importers (`route.bible`, Obsidian/Markdown, YouVersion, Logos, CSV, TSK, JSON) | `interleaf-core` only |
| `crates/interleaf-wasm/` | WASM bridge exposing the single-source-of-truth Rust parser, formatter, merge, query, and importers to browser and Worker hosts | `interleaf-core`, `interleaf-import` |
| `crates/interleaf-cli/` | Standalone Rust `interleaf` binary (~537 KB) | `interleaf-core`, `interleaf-import` |
| `worker/` | Cloudflare Worker + `UserLeafDO` SQLite Durable Object (`/v1/leaf`, `/openapi.json`, `/mcp`, OAuth 2.1 + PKCE, RFC 9728/7591) | `interleaf-wasm` |
| `cli/` | Zero-CGo Go CLI, Bubbletea TUI, and stdio MCP server (`leaf`) for offline local `.leaf` files and `/v1/leaf` sync | Pure Go (`CGO_ENABLED=0`) |
| [`scripts/interleaf-core.mjs`](/interleaf-core.mjs) | Zero-dependency standalone JS/TS client wrapper around [`interleaf_wasm.wasm`](/interleaf_wasm.wasm) | None |
| [`editors/interleaf.tmLanguage.json`](/editors/interleaf.tmLanguage.json) | TextMate grammar for VS Code, Shiki, Obsidian, and editors | None |
| `src/` | Replaceable Effect UI Web Reader consuming `interleaf-wasm` | Effect, Vite |

## Conformance Suite (`vectors/v0.1.json`)

Every compliant Interleaf implementation—whether written in Rust, TypeScript, Swift, Go, or Python—proves parity against a single self-contained JSON suite at [`/vectors/v0.1.json`](/vectors/v0.1.json):

- **Canonical reference vectors:** Book, chapter, verse, same-chapter range, cross-chapter pericopes, aliases, and out-of-bounds rejections (`E004`).
- **Document & diagnostic vectors:** Required headers (`E001`), actor validation (`E002`), strict AI blame (`E003`, `E005`), multi-line `note:`, `[tr <CODE>]` tags, `read` logs (`E019`), stray trailing tokens (`E018`), deterministic `tag` rules, and formatter idempotence (`fmt(fmt(x)) == fmt(x)`).
- **Query fixture & query vectors:** Positive and negative queries covering precedence, wildcards, `in`/`not in`, regex, date/ref inequalities, `links`, `has`, `group by`, `order by`, `limit`, and strict validation failures.

Run the entire cross-language verification suite locally:

```bash
# Verify only the zero-dependency Rust core & conformance vectors
mise run check:core

# Verify Web, Rust, WASM, /v1/leaf + /openapi.json + /mcp Worker/DO API, and Go CLI/TUI/MCP
mise run check:all

# Or without mise (TypeScript, vectors, Graph, Rust, build, agentic checks)
bun run check
```

## Implementing a New Client

If you are building a Bible reader, iOS app, Obsidian plugin, or MCP server that reads or writes `.leaf` files (with [`route.bible`](https://route.bible) as Consumer #1):

1. Start with **Part I** in [`/SPEC.md`](/SPEC.md)—or embed `interleaf-core` via FFI / `interleaf-wasm` directly.
2. Run your parser, formatter, and query engine against [`/vectors/v0.1.json`](/vectors/v0.1.json).
3. Verify formatter idempotence (`fmt(fmt(x)) == fmt(x)`) across every valid vector.
4. For syntax highlighting in editors or websites, reuse [`/editors/interleaf.tmLanguage.json`](/editors/interleaf.tmLanguage.json).
5. If you uncover an ambiguity between clients, open an issue at [github.com/dpshde/interleaf](https://github.com/dpshde/interleaf/issues) so the edge case can be locked into `vectors/v0.1.json`.
