---
title: "Conformance & Architecture"
seoTitle: ".leaf Conformance Suite & Single-Source Rust/WASM Architecture"
description: "Multi-client .leaf conformance test vectors (vectors/v0.1.json) and single-source zero-dependency Rust core architecture across WASM, C-FFI, Go, Python, Swift, Android, and Blood."
section: "Reference"
order: 18
---

# Conformance & Architecture

## Workspace Layout

| Path | Role | External Deps |
| --- | --- | --- |
| [`/SPEC.md`](/SPEC.md) · [`/vectors/v0.1.json`](/vectors/v0.1.json) | Normative Part I (`v1.0-rc1`) + Part II grammar & self-contained multi-client test vectors (all 25 diagnostics pinned) | None |
| `crates/interleaf-core/` | Single-source Rust engine: 85-book `v11n: eng`, parser, provenance, formatter, 3-way merge, mutators, queries | `0` (`std`-only) |
| `crates/interleaf-import/` | Third-party importers & Markdown/Obsidian/HTML/CSV/JSON exporters | `interleaf-core` |
| `crates/interleaf-wasm/` · `crates/interleaf-ffi/` | Thin WASM and C ABI (`include/interleaf_ffi.h`) bridges | `interleaf-core`, `interleaf-import` |
| `packages/interleaf/` | Zero-dep npm/WASM package (mirrored at [`/interleaf-core.mjs`](/interleaf-core.mjs) + [`/interleaf-core.d.ts`](/interleaf-core.d.ts)) | None |
| `packages/interleaf-embed/` | `<interleaf-passage>` custom element over `interleaf` + `@faith-tools/bible-sdk` | Peers only |
| `packages/{python,swift,android}/` | Native C-FFI bindings: PyPI `interleaf-core`, SwiftPM `InterleafCore` XCFramework, Maven `bible.interleaf:interleaf-android` AAR | `interleaf-ffi` |
| `packages/blood/` | Pure-Blood (`caps: []`, `0 std.Unsafe`) Part I (`v1.0-rc1`) library, mirrored at `dpshde/leaf-blood` and differential-verified byte-for-byte against Rust `interleaf-core` | None |
| `cli/` | Zero-CGo Go CLI, TUI, MCP (`interleaf`), and library (`github.com/dpshde/interleaf/cli/leaf`) via `wazero` | Pure Go |
| `worker/` · `capture/` | Cloudflare Workers (`UserLeafDO` `/v1/leaf` + `/mcp`, and stateless Capture Worker) | `interleaf-wasm` |
| `src/` · `ios/` | Replaceable Web and native SwiftUI iOS readers | TypeScript / SwiftUI |
| [`/editors/interleaf.tmLanguage.json`](/editors/interleaf.tmLanguage.json) | TextMate grammar for VS Code, Shiki, and Obsidian | None |
| `THIRD_PARTY_NOTICES.md` · `.env.example` | License separation for optional bundled datasets/OFL fonts & standalone deployment config template | None |

## Verification & Client Parity

Every client embeds `interleaf-core` (see [Build a Client](/docs/automate/build-a-client)) or proves parity against [`/vectors/v0.1.json`](/vectors/v0.1.json) + formatter idempotence (`fmt(fmt(x)) == fmt(x)`):

```bash
mise run check:core   # Rust core + conformance vectors only
mise run check:blood  # Blood package checks, 600 fuzz cases & byte-for-byte Rust parity
mise run check:drift  # Zero-drift check across all 15 manifests, binaries & mirrors
bun run check         # TypeScript, vectors, single-source guards, Rust, Go, Vite, agentic checks
```
