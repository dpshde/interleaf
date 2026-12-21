---
title: "Conformance & Architecture"
description: "Workspace architecture, multi-client conformance test vectors (vectors/v0.1.json), WASM bridge, Worker API/MCP, Go CLI/TUI, and TextMate syntax grammar."
section: "Reference"
order: 17
---

# Conformance & Architecture

Interleaf is organized by **change rate** so the durable Part I format remains small, stable, and easy to re-implement across languages while importers, editors, and UI clients evolve independently.

## Workspace Layout

| Path | Role | Dependencies |
| --- | --- | --- |
| [`SPEC.md`](/SPEC.md) | Formal v0.1 specification (Part I Core, Part II Rules & Queries, Part III Diagnostics) | None |
| [`vectors/v0.1.json`](/vectors/v0.1.json) | Self-contained multi-client conformance suite (refs, blame, diagnostics, queries) | None |
| `crates/interleaf-core/` | Pure Rust format engine (`v11n: eng` 85-book table, parser, provenance, formatter, canonicalizer, 3-way sync merge, mutations, query engine) | Zero (`std`-only) |
| `crates/interleaf-import/` | Non-normative importers (`route.bible`, Obsidian/Markdown, YouVersion, Logos, CSV, TSK, JSON) and Markdown/Obsidian/HTML/CSV/JSON exporters | `interleaf-core` only |
| `crates/interleaf-wasm/` | Internal WASM bridge exposing the single-source-of-truth Rust engine to JS/TS, Worker, and `wazero` hosts | `interleaf-core`, `interleaf-import` |
| `crates/interleaf-ffi/` | C ABI static library (`include/interleaf_ffi.h`) for native Swift/iOS/macOS and C FFI hosts | `interleaf-core`, `interleaf-import` |
| `packages/interleaf/` | Standalone zero-dependency npm/WASM package (`index.js`, `index.d.ts`, `interleaf_wasm.wasm`) also mirrored at [`/interleaf-core.mjs`](/interleaf-core.mjs) and [`/interleaf-core.d.ts`](/interleaf-core.d.ts) | None |
| `worker/` | Cloudflare Worker + `UserLeafDO` SQLite Durable Object (`/v1/leaf`, `/openapi.json`, `/mcp`, OAuth 2.1 + PKCE, RFC 9728/7591) | `interleaf-wasm` |
| `cli/` | Zero-CGo Go CLI, Bubbletea TUI, stdio MCP server (`leaf`), and importable Go library (`github.com/dpshde/interleaf/cli/leaf`) embedding `interleaf_wasm.wasm` via `wazero` | Pure Go (`CGO_ENABLED=0`), `interleaf-wasm` |
| [`editors/interleaf.tmLanguage.json`](/editors/interleaf.tmLanguage.json) | TextMate grammar for VS Code, Shiki, Obsidian, and editors | None |
| `src/` & `ios/` | Replaceable Web (Effect UI) and native SwiftUI iOS readers consuming the Rust core | Effect/Vite (Web), SwiftUI/FFI (iOS) |

## Embedding Interleaf in Your App

Rather than re-implementing the parser or `v11n` tables, embed the single-source-of-truth engine directly:

- **JavaScript / TypeScript (Node, Bun, Deno, Browser, Obsidian, VS Code, Cloudflare Workers):** Use the zero-dependency `packages/interleaf` package (`loadInterleaf()` or `createInterleafSync(wasmModule)` with `interleaf/wasm`), or load [`/interleaf-core.mjs`](/interleaf-core.mjs) + [`/interleaf_wasm.wasm`](/interleaf_wasm.wasm) directly.
- **Rust:** Depend on `interleaf-core` (`std`-only, zero external crates) and optionally `interleaf-import`.
- **Go:** Import `github.com/dpshde/interleaf/cli/leaf` (pure Go + `wazero`, zero CGo, no embedded Bible corpus bloat).
- **C / Swift / native mobile:** Link `crates/interleaf-ffi` (`include/interleaf_ffi.h`, or build `InterleafCore.xcframework` via `mise run ios:core`).
- **Any other language:** Shell out to `leaf check` / `leaf fmt` / `leaf query --json`, connect via `leaf mcp`, or implement **Part I** from [`/SPEC.md`](/SPEC.md) against [`/vectors/v0.1.json`](/vectors/v0.1.json).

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

For the complete client implementation playbook across offline/local `.leaf` files, Remote Sync (`/v1/leaf`), and Git-backed repositories, see **[Build a Client](/docs/automate/build-a-client)**.

If you are building a custom parser or integrating directly at the spec layer (with [`route.bible`](https://route.bible) as Consumer #1):

1. Start with **Part I** in [`/SPEC.md`](/SPEC.md)—or embed `interleaf-core` via FFI / `interleaf-wasm` directly.
2. Run your parser, formatter, and query engine against [`/vectors/v0.1.json`](/vectors/v0.1.json).
3. Verify formatter idempotence (`fmt(fmt(x)) == fmt(x)`) across every valid vector.
4. For syntax highlighting in editors or websites, reuse [`/editors/interleaf.tmLanguage.json`](/editors/interleaf.tmLanguage.json).
5. If you uncover an ambiguity between clients, open an issue at [github.com/dpshde/interleaf](https://github.com/dpshde/interleaf/issues) so the edge case can be locked into `vectors/v0.1.json`.
