# ADR 0014: Zero-Copy WASM Sizing, Rust Core Hot-Path Hardening, and Blood (`v0.0.19`) Incremental Evaluation

- **Status:** Accepted
- **Date:** 2026-12-22
- **Related:** Extends [ADR 0003](./0003-single-source-rust-core-and-bridge-invariants.md), [ADR 0007](./0007-zero-unsafe-core-and-verification-funnel.md), and [ADR 0009](./0009-bounded-execution-and-wasm-artifact-contract.md)
- **Scope:** `crates/Cargo.toml`, `crates/interleaf-core/src/{json.rs,refs.rs,parser.rs,lib.rs}`, `crates/interleaf-wasm/src/lib.rs`, `src/core/wasm-bridge.ts`, `worker/wasm.ts`, `packages/interleaf/index.js`, `cli/leaf/interleaf_wasm.wasm.gz` (shipped in `v0.11.2`), and external sideline canary `../interleaf-blood`

## Context

By `v0.11.1`, Interleaf's shipping single-source engine (`crates/interleaf-core` + `crates/interleaf-import`, compiled to `interleaf_wasm.wasm` across Web, Cloudflare Workers, npm, editors, and the Go `wazero` CLI, plus `InterleafCore.xcframework` / JNI / Python C-FFI) faced two growing structural pressures:

1. **WASM size ceiling pressure:** Under workspace `[profile.release] opt-level = 2`, `src/core/interleaf_wasm.wasm` had grown to `3,536.6 KB` raw (`1,161,145 B` / `1,133.9 KB` gzipped in `cli/leaf/interleaf_wasm.wasm.gz`) — leaving only `38.9 KB` of headroom under [ADR 0009](./0009-bounded-execution-and-wasm-artifact-contract.md)'s `1,200,000 B` gzipped gate.
2. **Multi-language & boundary overhead:** The repository spans Rust (`57.9K` code LoC across `crates/`), Go (`13.5K` code LoC in `cli/`, invoking Rust WASM through `wazero` at `12.7 MB/s` / `41 ms` warm `check`), TypeScript, and Swift. Meanwhile, every `interleaf-wasm` call allocated a second output buffer and `memcpy`'d the full JSON/formatted payload (`write_output`), followed by a JS `.slice()` copy before `TextDecoder.decode`.

To test whether the newly public **Blood (`v0.0.19`)** systems language — which offers 23-byte inline SSO `str`, refinement niche packing (`BookIdx = u8 where self < 85`), safe portable SIMD (`std.simd.u8x32`), zero-`unsafe` C/WASM slice exports (`@export`), built-in `blood profile --alloc`, coverage-guided shrinking property tests (`std.Tape`), and first-party `pkg/tui` — could eventually consolidate Rust + Go into a single smaller, faster, zero-`unsafe` language, we ran a disciplined sideline experiment outside this repo (`../interleaf-blood`):

1. **100% parity Part I engine (`6,882` code LoC vs. `7,205` Rust Part I):** Verified with `0` divergences across `10,700+` differential checks (`8,887` Paratext `eng.vrs`/canon assertions, `31/31` refs, `52/52` docs, `9/9` phraseMatches + `8` Unicode red-team cases, `136` `where` clauses, `168/168` strict-blame states, `1,000` differential fuzz docs, `600` Blood VM property fuzz cases, and SHA-256 byte-exact `20k`/`100k` archives).
2. **100% pure-Blood offline CLI + `pkg/tui` Interleaved Reader + Stdio MCP (`2,795` code LoC, `0 std.Unsafe`):** Decompressed Interleaf's real 31,086-verse `bsb.dat.gz` via `std.compress.gzip.decompress`, rendered the Uncut Washi Sheet 2-pane reader in `pkg/tui` (verified via headless `tui.TestApp`), and ran newline-delimited JSON-RPC 2.0 MCP (`2025-06-18`) over stdio.

Running Blood side-by-side against Rust acted as both a **live differential fuzzer** (uncovering a real strict-blame inconsistency in `crates/interleaf-core/src/parser.rs`) and a **profiling X-ray** exposing immediate, zero-risk wins backportable into Rust today.

## Decision

### 1. Backport Blood-Derived Zero-Copy, Hot-Path, and Hybrid-Sizing Optimizations into Rust (`v0.11.2`)
Keep `#![forbid(unsafe_code)]`, zero external crates in `interleaf-core`, and 100% backwards-compatible public APIs across all 7 distribution channels:

- **Safe 8-byte SWAR JSON escaping & `DEC_PAIRS` formatting (`crates/interleaf-core/src/json.rs`):** Replace byte-at-a-time escape scanning with a safe `u64` SWAR detector (`has_json_escape_u64`, exhaustively unit-tested across all 256 bytes × 8 lanes) and a 200-byte `DEC_PAIRS` table eliminating divisions and `from_utf8` re-validation for `0..9,999`.
- **Canonical BCV fast path (`crates/interleaf-core/src/refs.rs`):** Add `parse_canonical_fast` for dot-separated canonical refs (`BOOK.CH`, `BOOK.CH.V`, `BOOK.CH.V1-V2`) bypassing alias/dash/trim scans, and share `DEC_PAIRS` in `push_u16`.
- **Zero-allocation formatter & parser hot paths (`crates/interleaf-core/src/parser.rs`):**
  - Borrow `Meta::plan` via `Cow<'_, str>` and stream directly via `push_leaf_quoted` (eliminating `8,000` `String` allocations on a 20k `format_document`).
  - Fast `#` comment pre-check in `strip_comment`, quote-free tail `rposition('[')` in `split_trailing_bracket`, first-byte dispatch in `normalize_ref_statement_body` / `push_canonical_statement_tags`, and short-circuiting `contains_chain_arrow`.
  - Reuse a single `note_lines` buffer across `note:` blocks (`-4,000` `Vec` alloc/free cycles), pass cached `header_actor_kind` into `resolve_blame`, skip throwaway `header.date.clone()` on `read`, and move `blame`/`plan`/`tr` on the final item of comma-separated `xref`/`read` statements.
- **Strict-blame consistency fix (`crates/interleaf-core/src/parser.rs`, pinned in `lib.rs`):** Track `header_actor_valid` in `parse_document` so the `meta.is_none()` fast path matches `resolve_blame`: an invalid header actor (e.g., `by dylan`) always yields `status: "proposed"` regardless of whether a statement carries `[meta]`.
- **Zero-copy WASM return & JS decode (`crates/interleaf-wasm/src/lib.rs`, `src/core/wasm-bridge.ts`, `worker/wasm.ts`, `packages/interleaf/index.js`):** Add `write_output_owned(String)` transferring `Box<[u8]>` (`Layout::from_size_align(len, 1)` matching `dealloc`) without a second WASM allocation or `memcpy`, and decode directly from `WebAssembly.Memory` inside `try/finally ex.dealloc(...)` without `.slice()`.
- **Hybrid size/speed Cargo release profile (`crates/Cargo.toml`):** Switch workspace `[profile.release]` to `opt-level = "s"` and set `[profile.release.package.interleaf-import] opt-level = "z"` so cold importer/exporter code shrinks aggressively while `interleaf-core` stays fast.

### 2. Keep Rust as the Single Production Core Through `v1.0.0`
Do **not** ship Blood code inside `dpshde/interleaf` yet. Keep `../interleaf-blood` cleanly outside this repository as a live differential oracle and incremental replacement canary — preserving [ADR 0003](./0003-single-source-rust-core-and-bridge-invariants.md)'s single-source invariant while we let Blood mature across releases.

### 3. Adopt Explicit Incremental Replacement & Graduation Gates for Blood
We remain open to replacing Go and/or Rust incrementally with Blood **if and only if** Blood proves **smaller, faster, and operationally sensible in the repo** across all shipping targets. The preferred incremental sequence — starting with the CLI/TUI beachhead (`cli/`) before touching the 7-registry core — is governed by the hard gates in the Revisit Triggers section below.

## Alternatives Considered

- **Replace Go `cli/` with 100% pure Blood in production immediately:** Rejected today on three concrete blockers:
  1. **Unaudited TLS & crypto (`blood guide packages`):** Blood's own documentation explicitly warns that `std.crypto`, `tls`, and anything built on them are early pre-alpha and unaudited and *"Don't use them in production."* Interleaf's CLI runs OAuth 2.1 PKCE S256 (`login`) and sends live `sv2.*` auth tokens over HTTPS and WSS (`pull`, `push`, `--remote`, remote `mcp`).
  2. **50,000 LoC engine scope (`cli/leaf/doc.go`):** The shipping CLI calls `33` distinct engine APIs (`10` Part I + `23` Part II queries, mutations, 3-way sync merge, `route.bible` v6-Det search, draft convert + INT8 extract, and 8 importers/exporters + PNG/PDF container embedding). Duplicating those in Blood for the CLI alone would violate [ADR 0003](./0003-single-source-rust-core-and-bridge-invariants.md).
  3. **Multi-OS CI packaging:** Go produces all 4 static tarballs (`darwin`/`linux` × `arm64`/`amd64`) from one `ubuntu-latest` job (`CGO_ENABLED=0`). Blood requires native OS/arch sysroots and linkers per target and is pre-`0.1` (`v0.0.19`) without frozen ABI/release runners.
- **Keep `opt-level = 2` globally on `interleaf_wasm.wasm`:** Rejected; left only `38.9 KB` of gzipped headroom under the `1.2 MB` gate while running `9%–24%` slower than our optimized `opt-level = "s"` + `interleaf-import = "z"` build.
- **Introduce a custom `SmallStr` in `interleaf-core` public AST structs:** Deferred; changing public `String` fields on `ParsedRef`, `Blame`, and `Artifact` would break published `crates.io` (`interleaf-core`) callers and require `unsafe` or external dependencies (`compact_str`), violating `#![forbid(unsafe_code)]` for an imperceptible `~4 ms` gain on a 55-year archive.

## Consequences

### 1. Production Full `interleaf_wasm.wasm` (Part I + II + Search + Convert + Extract + Importers)

Measured on Apple Silicon (macOS arm64, Bun / JavaScriptCore via `src/core/wasm-bridge.ts`):

| Metric | Before (`v0.11.1`, `opt=2`) | After (`v0.11.2`, `opt="s"` + `import="z"` + opts) | Delta |
|---|---:|---:|---:|
| **Raw WASM size** (`src/core/interleaf_wasm.wasm`) | 3,536.6 KB | **2,446.9 KB** | **-1,089.7 KB (-30.8%)** |
| **Gzipped WASM size** (`cli/leaf/interleaf_wasm.wasm.gz`) | 1,133.9 KB (`1,161,145 B`) | **847.1 KB (`867,480 B`)** | **-286.8 KB (-25.3%)** |
| **Headroom under ADR 0009 `1.2 MB` gz gate** | 38.9 KB | **332.5 KB** | **+293.7 KB restored** |
| **`wasm_parse_document` (20k archive, 1.40 MB)** | 19.64 ms (71.2 MB/s) | **17.97 ms (77.8 MB/s)** | **+9.3% faster** |
| **`wasm_format_document` (20k archive, 1.40 MB)** | 8.79 ms (158.9 MB/s) | **7.57 ms (184.5 MB/s)** | **+16.1% faster** |
| **`wasm_parse_ref` (50,000 calls)** | 23.88 ms (2.09 M/s) | **19.29 ms (2.59 M/s)** | **+23.8% faster** |
| **`v6-Det` search / offline Convert / INT8 Extract** | — | `p50` `0.28 ms` / `1.04 ms` / `17.80 ms` | 100% golden parity |

### 2. Sideline Canary: Optimized Rust (`v0.11.2`) vs. Blood `0.0.19` (Part I Apples-to-Apples)

| Workload / Metric | Rust Before | Rust After (`v0.11.2`) | Blood `0.0.19` (`0 std.Unsafe`) | Ratio (`Rust After / Blood`) |
|---|---:|---:|---:|---:|
| **Native 20k `parse -> JSON`** (`opt=3 lto=fat`) | 13.98 ms | 12.24 ms (+14%) | **9.03 ms (154.9 MB/s)** | **1.35x** |
| **Native 100k `parse -> JSON`** (`opt=3 lto=fat`) | 72.10 ms | 65.30 ms (+10%) | **46.67 ms (150.2 MB/s)** | **1.40x** |
| **Native 20k `format_document`** (`opt=3 lto=fat`) | 6.27 ms | 5.19 ms (+21%) | **4.37 ms (320.1 MB/s)** | **1.19x** |
| **Native 1M `parse_ref`** | 92.86 ms | 81.03 ms (+15%) | **79.63 ms (12.56 M/s)** | **1.02x** |
| **WASM `--opt 3` 20k `parse` / `fmt`** | 17.83 / 8.39 ms | 15.78 / 6.84 ms | **11.62 / 4.78 ms** | **1.36x / 1.43x** |
| **WASM `--opt z` 20k `parse` / `fmt`** | 40.57 / 22.46 ms | 37.55 / 19.51 ms | **17.17 / 6.86 ms** | **2.19x / 2.84x** |
| **Part I Native CLI (`--opt z` / `--opt 3`)** | 410 / 538 KB | 410 / 538 KB | **278 / 390 KB** | **-32% / -28% smaller** |
| **Part I 0-Import WASM (`--opt z` / `--opt 3` gz)** | **71.9 / 110.3 KB** | **73.8 / 111.6 KB** | 100.6 / 120.8 KB (`--lto thin`) | +26.8 / +9.2 KB gz |
| **Part I Source LoC (6 core + FFI + CLI)** | — | 7,205 code lines | **6,882 code lines** | -323 (-4.5%) |

### 3. Sideline Canary: Go CLI (`cli/`, `wazero` + Bubbletea) vs. Pure Blood CLI (`pkg/tui` + `std.compress` + MCP)

| Metric / Command | Go CLI (`cli/`, `CGO_ENABLED=0`) | Pure Blood CLI (`interleaf_cli`, `0 std.Unsafe`) | Ratio (`Go / Blood`) |
|---|---:|---:|---:|
| **Executable size (`--opt 3` / `--opt z` gz)** | 7.31 MB (14.07 MB raw, incl. BSB + search + WASM) | **732 KB / 576 KB** (+ 1.26 MB `bsb.dat.gz` = 1.82–1.97 MB gz) | **~3.7–4.0x smaller gz** |
| **`check` / `fmt` / `read --json` (`romans-8`)** | 41.4 / 40.7 / 41.6 ms (warm `wazero` cache) | **1.78 / 1.73 / 1.77 ms** | **23.2–23.5x faster** |
| **`passage "Romans 8:28-30"`** (BSB gzip) | 65.60 ms | **10.34 ms** | **6.35x faster** |
| **`bench`** (20,000 artifacts, 50-year archive) | 92.76 ms (12.7 MB/s) | **8.95–9.42 ms (148–156 MB/s)** | **~10x faster** |
| **CLI / TUI / MCP LoC** | 13,490 code lines (incl. remote sync & `webedit`) | **2,795 code lines** (offline CLI + `pkg/tui` + MCP + BSB + pretty/md) | 0 `std.Unsafe` |

## Revisit Triggers & Blood Graduation Gates

Re-run `../interleaf-blood/run-versus.sh` on each major Blood release (`>= 0.1.0`). Promote Blood into `dpshde/interleaf` incrementally only when the corresponding gate clears:

1. **Gate A — CLI/TUI Beachhead (replacing Go `cli/`):**
   - Audited TLS/crypto in Blood (or a clean zero-`unsafe` system TLS binding) safe for OAuth 2.1 PKCE and `sv2.*` auth tokens.
   - Reproducible signed Blood compiler installs on GitHub Actions (`macos-15` arm64/x86_64 + `ubuntu` x86_64/arm64) producing all 4 release tarballs cleanly.
   - Full feature parity across all 33 engine calls (either via Blood `extern service` linking `libinterleaf_ffi.a` as a zero-drift Strangler Fig bridge, or after Gate B clears).
2. **Gate B — Single-Source Core Consolidation (replacing `crates/`):**
   - Blood language & C-ABI freeze (`>= 0.1` stability policy) and `wasm32-unknown-unknown --lto full` closing the `--opt z` WASM size floor (`<=` Rust `interleaf_wasm.wasm.gz`).
   - Apple `ld`-compatible `--emit staticlib` for `ios-arm64` / `ios-sim-arm64` / `macos-arm64` XCFrameworks, plus Android NDK (`arm64-v8a`, `armeabi-v7a`, `x86_64`) staticlib/JNI support (currently unsupported in Blood `0.0.19`).
   - Verified zero-regression parity across all 7 live channels (Web/Workers WASM, npm, PyPI, SwiftPM, Maven Central, GitHub CLI releases, and `crates.io` transition plan).

## Amendment (2026-12-25): Zero-Drift Pure-Blood Part I Client Package (`packages/blood/` + `dpshde/leaf-blood`)

While all production Interleaf host runtimes (Web, Cloudflare Workers, iOS, Go CLI/TUI, npm, PyPI, SwiftPM, Android JNI) remain 100% single-source Rust (`adr/0003`) until Gate A / Gate B clear, the verified zero-capability (`caps: []`, `0 std.Unsafe`, zero external deps) Part I Blood library is promoted as an independent published client package under `packages/blood/` (mirrored automatically to `dpshde/leaf-blood` via `scripts/sync-blood-repo.mjs` on every release):

- **Zero-drift mechanical enforcement (`mise run check:blood`, `mise run check:drift`, `mise run check:registries`):** `scripts/verify-blood-pkg.mjs` runs on CI and every release (`--require-compiler` in GitHub Actions with SHA-256-verified Blood `v0.0.23`), enforcing `caps: []`, `0 std.Unsafe`, `LICENSE` & lockstep `package.blood` version parity, full `vectors/v0.1.json` coverage, `blood check` / `blood test` / `600`-case VM property fuzz / `blood lint` (`0` findings), **live byte-for-byte Rust-vs-Blood differential JSON + `formatDocument` parity** across all document vectors and `examples/*.leaf`, and an isolated external `.Git` + `wasm32` consumer build.
- **Counts toward `STABILITY.md` `v1.0.0` freeze gate:** Serves as a real, mechanically audited independent Part I (`v1.0-rc1`) parser implementation without adding any runtime dependency to Rust or host platforms.
