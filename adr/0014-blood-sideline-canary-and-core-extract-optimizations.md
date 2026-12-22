# ADR 0014: Blood (`anomalyco/blood`) Sideline Canary, Single-WASM Convert Boundary, and Safe-Rust Core/Extract Optimizations

- **Status:** Accepted
- **Date:** 2026-12-22
- **Commits:** `e3634bf` (`v0.11.2`), `dafeaf0` (`v0.11.3`)
- **Related:** Extends [ADR 0003](./0003-single-source-rust-core-and-bridge-invariants.md), [ADR 0007](./0007-zero-unsafe-core-and-verification-funnel.md), [ADR 0009](./0009-bounded-execution-and-wasm-artifact-contract.md), [ADR 0011](./0011-fenced-draft-blocks-and-offline-convert.md), and [ADR 0013](./0013-pure-rust-int8-span-extractor-and-unified-ingest.md)
- **Scope:** `crates/Cargo.toml`, `crates/interleaf-core/src/{extract.rs,json.rs,parser.rs,refs.rs}`, `crates/interleaf-wasm/src/lib.rs`, `src/core/wasm-bridge.ts`, `worker/wasm.ts`, `packages/interleaf/index.js`, `cli/leaf/interleaf_wasm.wasm.gz`

## Context

Following the public release of [Blood `0.0.19`](https://github.com/anomalyco/blood) (`anomalyco/blood`, MIT, lexical ownership with `0 std.Unsafe`, built-in 23-byte SSO `str`, portable `std.simd`, zero-copy `std.json.Cursor`, safe `@export` slice ABI, and `0`-import `wasm32-unknown-unknown` + native staticlib targets), two architectural questions arose for Interleaf:

1. **Core consolidation:** Could Blood replace Rust (`crates/`, `~57.9K` LoC) and/or Go (`cli/`, `~13.5K` LoC + `wazero`) as a smaller, faster, lower-complexity single-source core?
2. **Convert pipeline rewrite:** Could Interleaf's convert pipeline (`convert.rs` `4,181` LoC + `search.rs` `4,025` LoC + `extract.rs` `1,220` LoC — all compiled into the single `interleaf_wasm.wasm` binary) be rewritten in Blood, either standalone or as a separate WASM module?

Following [ADR 0007](./0007-zero-unsafe-core-and-verification-funnel.md)'s evidence-first discipline (which previously evaluated bare-metal AArch64 NEON assembly, Bend 2, Rattle, and `zerolang` in isolated sandboxes before backporting measured wins into safe Rust), we built **two 100% parity, zero-`std.Unsafe` Blood `0.0.19` sideline implementations** on Apple Silicon (`arm64`) against live `interleaf-core`:

1. **Part I `.leaf` engine (`~/Developer/interleaf-blood`, `6,882` code LoC, `0` divergences across `10,700+` differential checks):** `v11n` (`BookIdx = u8 where self < 85`), `refs`, `phrase`, `json`, `where_syntax`, `parser`, `format_document`, strict blame, `:::` draft fences, `0`-import WASM, native staticlib, and standalone CLI.
2. **Convert hotspot PoC (`~/Developer/interleaf-blood/convert-poc`, `1,711` prod code LoC, `0` divergences across `13/13` golden vectors + `300w` sliding window):** Pure-Blood `il-bert-q8-v1` `int8` Transformer span & virtual-border extractor (`extract.rs` twin) compiling `extract-pack.json` (`2.80 MB`) into a single 16-byte-aligned flat binary buffer (`ILBX`, `2.27 MB`, zero global state) with dual portable SIMD modes (`Mode 0`: exact 4-token tiled `std.simd.f32x4`; `Mode 1`: dynamic `i8` activation quantization + `std.simd.i8x16.sdot`).

## Decision

1. **Keep `#![forbid(unsafe_code)]`, zero-dependency Rust (`crates/interleaf-core`) as Interleaf's sole production engine — and keep the entire offline convert pipeline inside the single `interleaf_wasm.wasm` binary:**
   - Do **not** adopt Blood `0.0.19` in production and do **not** split `convert`/`extract`/`search` out of `interleaf_wasm.wasm` into a second WASM module.
   - Splitting convert into a separate Blood WASM runtime would violate [ADR 0003](./0003-single-source-rust-core-and-bridge-invariants.md), add a fifth compiled language instead of consolidating, duplicate Part I + runtime bytes (`+46–121 KB` gz), and duplicate the `71 MB` 31k-verse `CorpusIndex` + `v6-Det` WAND index across two WASM linear memories (threatening mobile WebView and Cloudflare Worker `128 MB` isolate budgets).
   - Meanwhile, Blood `0.0.19` fails Interleaf's production distribution gates across all 8 shipping targets: Blood's `staticlib` target explicitly omits Android (`packages/android` Maven JNI), Apple `ld` rejects Blood's `--emit staticlib --lto full` bitcode, `wasm32` lacks `--lto full`, and `.github/SECURITY.md` documents pre-`0.1` ABI churn and known ownership-checker soundness gaps.

2. **Keep `interleaf-blood` + `convert-poc` strictly on the sidelines as an active compiler canary:**
   - Zero Blood toolchain or source files live inside `interleaf`. Re-evaluate only against concrete graduation triggers below.

3. **Backport every safe algorithmic and structural win uncovered by the Blood trials straight into production Rust (`e3634bf` + `dafeaf0`):**
   - **Part I core, WASM bridge, and release profile (`e3634bf`, shipped in `v0.11.2`):**
     - 8-byte `u64` SWAR JSON escape scanner + 200-byte `DEC_PAIRS` integer formatter (`crates/interleaf-core/src/json.rs`).
     - Zero-scan canonical BCV fast path (`parse_canonical_fast`) in `crates/interleaf-core/src/refs.rs`.
     - Zero-alloc `Cow<'_, str>` `Meta::plan`, direct `push_leaf_quoted` streaming, reusable `note_lines` buffer, cached `header_actor_kind`, and invalid-header-actor blame consistency fix in `crates/interleaf-core/src/parser.rs`.
     - Zero-copy `write_output_owned` (`Box<[u8]>`) in `crates/interleaf-wasm/src/lib.rs` and direct-view decode in `src/core/wasm-bridge.ts`, `worker/wasm.ts`, and `packages/interleaf/index.js`.
     - Hybrid size/speed release profile in `crates/Cargo.toml`: `opt-level = "s"` workspace default + `opt-level = "z"` for `interleaf-import`.
   - **Convert `il-bert-q8-v1` span extractor (`dafeaf0`, shipped in `v0.11.3`):**
     - **4-token tiled, 4-lane auto-vectorizable GEMM (`Q8Matrix::gemm_add`)** + 4-lane attention dot/weighted-sum and LayerNorm in `crates/interleaf-core/src/extract.rs`: loads and widens each `i8` weight chunk once across 4 tokens (`4×` less weight traffic) with 4 independent `[f32; 4]` lane accumulators (breaking the scalar loop-carried `f32` dependency chain).
     - **Zero-DOM streaming JSON cursor (`PackJsonCursor`, bounded at `MAX_PACK_JSON_DEPTH = 128`) + single-pass LUT base64 decoders (`decode_base64_i8` / `decode_base64_f32`):** Eliminates allocating a `2.8 MB` `JsonVal` DOM tree and intermediate `Vec<u8>` tensor copies during `ExtractModel::from_json_str`.
     - **Flat open-addressed FNV-1a vocab table (`FlatVocab`) + stack-buffered WordPiece tokenization (`word_to_pieces_into`) + `format!()`-free `push_f32_4dp`:** Eliminates `16,384` `String` heap allocations at load time and all per-word heap allocations during tokenization.

## Alternatives Considered

1. **Rewrite only the convert pipeline (`convert.rs` + `search.rs` + `extract.rs`) in Blood:** Rejected. `convert.rs` (`p50 = 1.01 ms`, `p95 = 2.74 ms` across 31,086 verses) is not a latency bottleneck and calls directly into 9 other `interleaf-core` modules (`parser`, `refs`, `workspace`, `mutations`, `query::CorpusIndex`, `bridge::SearchEngineCache`, `search`, `extract`, `json`); `search.rs` also tracks upstream `../route-bible` Rust code directly (`mise run sync:search`). Rewriting convert alone increases repo language count, WASM size, and runtime RAM.
2. **Split only `extract.rs` (`il-bert-q8-v1`) into a separate Blood WASM sidecar:** Rejected. Although Blood `f32x4` runs `1.8×–2.2×` faster than optimized scalar Rust in WASM (`3.57 ms` vs `7.97 ms` on 20w), replacing `~20 KB` gz inside `interleaf_wasm.wasm` with a second `46.6–54.4 KB` gz Blood WASM module plus a second runtime/allocator increases total shipped payload and adds a second toolchain for a `4.4 ms` delta on typical notes while breaking single-source parity on Android JNI.
3. **Enable `-C target-feature=+simd128` on production `interleaf_wasm.wasm` for Rust `extract.rs`:** Measured on standalone Rust `extract` WASM (`opt=3 lto=fat`): `+simd128` actually *regressed* latency slightly vs scalar (`8.78 ms` vs `8.13 ms` on 20w; `189.22 ms` vs `177.07 ms` on 300w) because LLVM emitted lane-extract/insert overhead on safe scalar `[f32; 4]` loops without explicit `core::arch::wasm32` intrinsics. Keeping `interleaf_wasm.wasm` scalar preserves universal runtime compatibility ([ADR 0009](./0009-bounded-execution-and-wasm-artifact-contract.md)) and better performance.
4. **Ship dynamic `i8` activation quantization (`i8x16.sdot`, Mode 1) for `il-bert-q8-v1`:** Measured in Blood (`1.27 ms` native ARM64 / `2.61 ms` WASM on 20w), but introduced `0.08564` max logit drift (`286/287` word borders, `12/13` golden spans vs `13/13` byte-exact for Mode 0 `f32x4`). Rejected as default to preserve bit/logit fidelity against PyTorch QAT golden vectors (`vectors/extract-v1.json`).

## Consequences

### Measured Outcomes (Apple Silicon `arm64`, Uncontended Median)

#### 1. Full Production `interleaf_wasm.wasm` (Part I + II + Search + Convert + Extract + Importers)

| Metric | Pre-`v0.11.2` (`opt=2`) | After `v0.11.2` (`e3634bf`, `opt=s` + `import=z`) | After `v0.11.3` (`dafeaf0`, `+ extract.rs` opts) | Net Delta |
|---|---:|---:|---:|---|
| **Raw WASM (`src/core/interleaf_wasm.wasm`)** | `3,536.6 KB` | `2,446.9 KB` | **`2,480.4 KB`** (`2,539,890 B`) | **`−1,056.2 KB (−29.9%)`** |
| **Gzipped WASM (`cli/leaf/interleaf_wasm.wasm.gz`)** | `1,133.9 KB` | `847.1 KB` | **`857.4 KB`** (`878,005 B`) | **`−276.5 KB (−24.4%)`**, `322 KB` under `1.2 MB` gate |
| **Peak WASM RAM (with `2.80 MB` extract pack)** | `11.94 MB` | `11.94 MB` | **`8.44 MB`** | **`−3.50 MB (−29.3%)`** |
| **20k `.leaf` parse → JSON / format** | `19.64 ms` / `8.79 ms` | **`17.97 ms`** / **`7.57 ms`** | **`17.97 ms`** / **`7.57 ms`** | **`+9.3%` / `+16.1%` faster** |
| **`verify-convert.ts` `mlSuite` load / p50** | `29.4 ms` / `17.92 ms` | `29.4 ms` / `17.92 ms` | **`12.3 ms`** / **`6.92 ms`** | **`2.39×` / `2.59×` faster** |

#### 2. `il-bert-q8-v1` Extractor: Rust Before vs. Rust After vs. Blood `0.0.19` (13/13 Golden Parity)

| Workload / Metric | Rust Before | **Rust After (Safe, 0 Deps)** | **Blood `0.0.19` Exact `f32x4`** | Blood `i8x16.sdot` | Rust Gain (`Before → After`) | Remaining Gap (`Rust After / Blood f32x4`) |
|---|---:|---:|---:|---:|---:|---:|
| **WASM Pack load (`2.80 MB` JSON)** | `20.31 ms` | **`6.93 ms`** | `5.10 ms` | — | **`2.93×`** | `1.36×` |
| **WASM 20w note** | `20.95 ms` | **`7.97 ms`** | `3.57 ms` | `2.61 ms` | **`2.63×`** | `2.23×` |
| **WASM 60w note** | `60.88 ms` | **`23.90 ms`** | `11.92 ms` | `8.82 ms` | **`2.55×`** | `2.00×` |
| **WASM 120w note** | `129.23 ms` | **`51.41 ms`** | `28.10 ms` | `22.65 ms` | **`2.51×`** | `1.83×` |
| **WASM 300w sliding** | `440.69 ms` | **`173.43 ms`** | `93.35 ms` | `76.24 ms` | **`2.54×`** | `1.86×` |
| **WASM 13 golden batch** | `255.10 ms` | **`92.39 ms`** | `44.92 ms` | `30.27 ms` | **`2.76×`** | `2.06×` |
| **Native ARM64 Pack load** | `18.66 ms` | **`5.23 ms`** | `4.19 ms` | — | **`3.57×`** | `1.25×` |
| **Native ARM64 20w note** | `16.49 ms` | **`7.27 ms`** | `2.40 ms` | `1.27 ms` | **`2.27×`** | `3.03×` |
| **Native ARM64 300w sliding** | `338.27 ms` | **`157.87 ms`** | `65.29 ms` | `44.24 ms` | **`2.14×`** | `2.42×` |
| **Native ARM64 13 golden batch** | `201.23 ms` | **`85.50 ms`** | `29.28 ms` | `15.02 ms` | **`2.35×`** | `2.92×` |
| **Standalone WASM (`opt=3` / `opt=z` gz)** | `51.6` / `46.3 KB` | **`40.4` / `34.3 KB`** | `54.4` / `46.6 KB` | *(included)* | **`−21.7%` / `−25.9%` gz** | Rust **`−14.0` / `−12.3 KB` smaller** |
| **Standalone WASM Peak RAM** | `11.81 MB` | **`8.31 MB`** | **`7.06 MB`** | *(included)* | **`−29.6%` RAM** | Blood `−1.25 MB` |
| **Prod Code LoC (excl. tests) / `unsafe`** | `987` / `0` core | `1,853` (`1,914` + shim) / `0` core (`2` shim) | `1,711` (`~1,580` f32-only) / **`0`** | *(included)* | `+866` lines (zero-dep cursor/base64/vocab) | Blood `−203` to `−334` lines |

#### 3. Part I Engine Summary (`e3634bf`, `10,700+` Parity Checks: `0` Divergences)
- **Native ARM64 (`20k` parse / `20k` format):** Rust improved `13.98 → 12.24 ms` / `6.27 → 5.19 ms`; Blood `0.0.19` measured `9.03 ms` (`1.35×`) / `4.37 ms` (`1.19×`).
- **0-Import WASM (`--opt 3`, `20k` parse / format):** Rust improved `17.83 → 15.78 ms` / `8.39 → 6.84 ms`; Blood `0.0.19` measured `11.62 ms` (`1.36×`) / `4.78 ms` (`1.43×`).
- **Part I binary size:** Blood wins native ARM64 CLI (`278 KB` vs `410 KB` at `--opt z`, `−32%`); Rust wins absolute WASM floor (`73.8 KB` gz vs `100.6 KB` gz at `--opt z` due to `lto = "fat"`).

### Trade-offs & Revisit Triggers
- **Zero-dep LoC trade-off in `extract.rs`:** Replacing the shared `json.rs` DOM parser with a dedicated streaming `PackJsonCursor` and LUT base64 decoders added `+866` production code lines in `extract.rs`, justified by a `2.5×–3.6×` speedup, `−3.5 MB` WASM RAM, and `−11–12 KB` standalone gzipped size while keeping `#![forbid(unsafe_code)]` and `0` external crates.
- **Revisit trigger (Rust portable SIMD):** Once Rust stabilizes `std::simd` (`portable_simd`, currently nightly-only), replace the manual `[f32; 4]` unrolled loops in `extract.rs` with safe `Simd<f32, 4>` to close the remaining `1.8×–3.0×` safe-SIMD gap without relaxing `#![forbid(unsafe_code)]`.
- **Revisit trigger (Blood consolidation):** Re-evaluate Blood for production consolidation **only** when Blood ships all five gates: (1) `>= 0.1` versioned language/ABI freeze + resolved ownership-checker soundness gaps, (2) `wasm32` `--lto full`, (3) verified Apple `ios-arm64` + `ios-sim-arm64` staticlib/XCFramework linking (fixing the macOS `ld` `--lto full` bitcode failure), (4) Android NDK `aarch64-linux-android` native library support, and (5) reproducible signed CI toolchain releases. When those gates are met, the highest-leverage first consolidation step is replacing `cli/` (`13.5K` LoC Go + `wazero`) with a single sub-500 KB native Blood binary — never splitting `convert` away from `interleaf-core`.
