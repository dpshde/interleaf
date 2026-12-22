# ADR 0015: Convert Pipeline Blood PoC, Single-WASM Convert Boundary, and Tiled/Streaming `il-bert-q8-v1` Rust Optimizations

- **Status:** Accepted
- **Date:** 2026-12-22
- **Commits:** `a6ac63b` (`v0.11.3`)
- **Related:** Extends [ADR 0003](./0003-single-source-rust-core-and-bridge-invariants.md), [ADR 0009](./0009-bounded-execution-and-wasm-artifact-contract.md), [ADR 0011](./0011-fenced-draft-blocks-and-offline-convert.md), [ADR 0013](./0013-pure-rust-int8-span-extractor-and-unified-ingest.md), and [ADR 0014](./0014-rust-zero-copy-wasm-sizing-and-blood-sideline-evaluation.md)
- **Scope:** `crates/interleaf-core/src/extract.rs`, `cli/leaf/interleaf_wasm.wasm.gz`, and external sideline PoC `../interleaf-blood/convert-poc/`

## Context

Following [ADR 0014](./0014-rust-zero-copy-wasm-sizing-and-blood-sideline-evaluation.md), we evaluated whether Interleaf's **convert pipeline** — which lives inside the single shipping `interleaf_wasm.wasm` binary (`convert.rs` `4,181` LoC, `search.rs` `4,025` LoC, `extract.rs` `1,220` LoC) alongside `capture/` TypeScript Web/Cloudflare orchestration (`5,726` LoC) and `scripts/ml/` offline PyTorch training (`2,400` LoC) — could or should be rewritten in [Blood `0.0.19`](https://github.com/anomalyco/blood).

Auditing the live convert pipeline exposed a crisp split:

1. **Rule + `v6-Det` draft conversion (`convert.rs` + `search.rs`):** Already runs at `p50 = 1.01–1.07 ms` (`p95 = 2.74–2.89 ms`) across all 31,086 verses (`38/38` cases, `100%` recall, `0` noise FP). `convert.rs` calls directly into 9 other `interleaf-core` modules (`parser`, `refs`, `workspace`, `mutations`, `query::CorpusIndex`, `bridge::SearchEngineCache`, `search`, `extract`, `json`), and `search.rs` tracks upstream `../route-bible` Rust code directly (`mise run sync:search`).
2. **Dense `int8` Transformer span extraction (`extract.rs`, `il-bert-q8-v1`, `1.89M` params):** Was the sole real compute hotspot in offline convert — `load = 20.3–29.4 ms`, `p50 = 17.9 ms` (`21.0 ms` on 20w, `60.9 ms` on 60w, `129.2 ms` on 120w, `440.7 ms` on 300w in production WASM; `16.5 ms` to `338.3 ms` on native ARM64) and `11.94 MB` WASM linear RAM. Crucially, `extract.rs` has near-zero coupling to the rest of `interleaf-core` (only JSON + base64 + math).
3. **Capture / Worker / Training shells:** Cloudflare `workerd` (`postal-mime`, Workers AI Vision OCR / Whisper STT, `UserLeafDO` RPC), browser PP-OCRv6, and offline Colab PyTorch training cannot move to Blood.

To measure Blood `0.0.19` on dense `int8`/`f32` inference rather than guessing, we built a **100% parity, zero-`std.Unsafe` Blood PoC** strictly outside this repository (`../interleaf-blood/convert-poc/`, `1,711` prod code LoC) compiling the real production `src/data/extract-pack.json.br` (`2.80 MB` JSON) into a single 16-byte-aligned flat binary buffer (`ILBX`, `2.27 MB`, zero global state) with dual portable SIMD modes:
- **Mode 0 (`f32x4` 4-token tiled):** Exact `f32` math via `std.simd.f32x4.add(mul(...))` — `13/13` byte-exact JSON parity on `vectors/extract-v1.json` (`287/287` word roles, `287/287` word borders, `max_logit_diff = 0.00005`) and `48/48` byte-exact spans on a `300w` multi-window document.
- **Mode 1 (`i8x16.sdot`):** Dynamic per-token symmetric `i8` activation quantization + `std.simd.i8x16.sdot` (`287/287` roles, `286/287` borders, `12/13` golden spans, `max_logit_diff = 0.08564`).

## Decision

1. **Keep the entire offline convert pipeline inside single-source Rust (`crates/interleaf-core`) and the single `interleaf_wasm.wasm` binary:**
   - Do **not** rewrite convert in Blood or split `extract.rs` into a second Blood WASM sidecar.
   - Splitting convert out of `interleaf_wasm.wasm` adds a fifth production language instead of consolidating, violates [ADR 0003](./0003-single-source-rust-core-and-bridge-invariants.md), duplicates WASM runtime/Part I bytes (`+46–121 KB` gz), would duplicate the `71 MB` 31k-verse `CorpusIndex` + WAND index across two WASM linear memories, and hits Blood `0.0.19`'s existing [ADR 0014](./0014-rust-zero-copy-wasm-sizing-and-blood-sideline-evaluation.md) Gate B blockers (no Android `staticlib` for `packages/android`, Apple `ld` `--emit staticlib --lto full` bitcode rejection, no `wasm32 --lto full`, pre-`0.1` ABI churn, and ownership-checker gaps).
   - Keep `../interleaf-blood/convert-poc/` strictly on the sidelines as an ongoing dense-compute canary alongside `../interleaf-blood`.

2. **Backport the Blood PoC's zero-DOM streaming loader, flat vocab table, and 4-token tiled 4-lane GEMM into safe `#![forbid(unsafe_code)]` Rust (`crates/interleaf-core/src/extract.rs`, `a6ac63b` / `v0.11.3`):**
   - **Zero-DOM streaming JSON cursor (`PackJsonCursor`, bounded at `MAX_PACK_JSON_DEPTH = 128`) + single-pass LUT base64 decoders (`decode_base64_i8` / `decode_base64_f32`):** Streams `extract-pack.json` tensors directly from borrowed `&[u8]` slices into `Vec<i8>` / `Vec<f32>` without building a `2.8 MB` `JsonVal` DOM or intermediate `Vec<u8>` copies, preserving all ADR 0009 dimension bounds.
   - **Flat open-addressed FNV-1a vocab table (`FlatVocab`) + stack-buffered WordPiece tokenization (`word_to_pieces_into`) + `format!()`-free `push_f32_4dp`:** Eliminates `16,384` heap `String` allocations on load and all per-word heap allocations during tokenization.
   - **4-token tiled, 4-lane auto-vectorizable GEMM (`Q8Matrix::gemm_add`) + 4-lane attention & LayerNorm:** Loads and widens each `i8` weight chunk once across 4 tokens (`4×` less weight traffic) using 4 independent `[f32; 4]` accumulators to break scalar loop-carried `f32` dependency chains while keeping `#![forbid(unsafe_code)]` and `0` external crates.

## Alternatives Considered

- **Split only `extract.rs` into a standalone Blood WASM sidecar:** Rejected. Replacing `~20 KB` gz inside `interleaf_wasm.wasm` with a separate `46.6–54.4 KB` gz Blood WASM binary increases total shipped bundle size, adds a second toolchain, and breaks Android JNI parity for a `4.4 ms` delta on typical 20-word notes.
- **Enable `-C target-feature=+simd128` on `interleaf_wasm.wasm` for Rust `extract.rs`:** Measured on standalone Rust `extract` WASM (`opt=3 lto=fat`): `+simd128` regressed latency vs scalar (`8.78 ms` vs `8.13 ms` on 20w; `189.22 ms` vs `177.07 ms` on 300w) because LLVM emitted lane-extract overhead on safe `[f32; 4]` loops without explicit `core::arch::wasm32` intrinsics. Keeping `interleaf_wasm.wasm` scalar preserves both faster execution and universal WASM runtime compatibility ([ADR 0009](./0009-bounded-execution-and-wasm-artifact-contract.md)).
- **Adopt dynamic `i8` activation quantization (`i8x16.sdot`, Mode 1) by default:** Rejected for exact golden regression locking (`0.08564` max logit drift flipped 1 of 287 word borders in `vectors/extract-v1.json`, yielding `12/13` spans vs `13/13` byte-exact for Mode 0 `f32x4`).
- **Use `std.simd.f32x4.fma` in the Blood WASM canary:** Measured a `13.3×` WASM slowdown (`47.65 ms` vs `3.57 ms` on 20w) because baseline `wasm32` `simd128` has no fused-multiply-add instruction and lowers `simd_fma` to software `fmaf` calls. Using `f32x4.add(f32x4.mul(...))` emits native `f32x4` instructions and matches Rust's rounding.

## Consequences

### Measured Outcomes (Apple Silicon `arm64`, Uncontended Median, 13/13 Golden Parity)

#### 1. Time: Rust Before vs. Rust After (`a6ac63b`) vs. Blood `0.0.19`

| Workload | Rust Before | **Rust After (Safe, 0 Deps)** | **Blood `0.0.19` Exact `f32x4`** | Blood `i8x16.sdot` | Rust Gain (`Before → After`) | Remaining Gap (`Rust After / Blood f32x4`) |
|---|---:|---:|---:|---:|---:|---:|
| **WASM Pack load (`2.80 MB` JSON)** | `20.31 ms` | **`6.93 ms`** | `5.10 ms` | — | **`2.93×`** | `1.36×` |
| **WASM 20w note** | `20.95 ms` | **`7.97 ms`** | `3.57 ms` | `2.61 ms` | **`2.63×`** | `2.23×` |
| **WASM 60w note** | `60.88 ms` | **`23.90 ms`** | `11.92 ms` | `8.82 ms` | **`2.55×`** | `2.00×` |
| **WASM 120w note** | `129.23 ms` | **`51.41 ms`** | `28.10 ms` | `22.65 ms` | **`2.51×`** | `1.83×` |
| **WASM 180w sliding** | `231.24 ms` | **`92.51 ms`** | `47.81 ms` | `38.35 ms` | **`2.50×`** | `1.94×` |
| **WASM 300w sliding** | `440.69 ms` | **`173.43 ms`** | `93.35 ms` | `76.24 ms` | **`2.54×`** | `1.86×` |
| **WASM 13 golden batch** | `255.10 ms` | **`92.39 ms`** | `44.92 ms` | `30.27 ms` | **`2.76×`** | `2.06×` |
| **`verify-convert.ts` `mlSuite` load / p50** | `29.4 ms` / `17.92 ms` | **`12.3 ms` / `6.92 ms`** | — | — | **`2.39×` / `2.59×`** | — |
| **Native ARM64 Pack load** | `18.66 ms` | **`5.23 ms`** | `4.19 ms` | — | **`3.57×`** | `1.25×` |
| **Native ARM64 20w note** | `16.49 ms` | **`7.27 ms`** | `2.40 ms` | `1.27 ms` | **`2.27×`** | `3.03×` |
| **Native ARM64 300w sliding** | `338.27 ms` | **`157.87 ms`** | `65.29 ms` | `44.24 ms` | **`2.14×`** | `2.42×` |
| **Native ARM64 13 golden batch** | `201.23 ms` | **`85.50 ms`** | `29.28 ms` | `15.02 ms` | **`2.35×`** | `2.92×` |

#### 2. Space, Complexity, and LoC

| Metric | Rust Before | **Rust After (`a6ac63b`)** | **Blood `0.0.19` PoC** |
|---|---:|---:|---:|
| **Prod `interleaf_wasm.wasm` (`opt="s"` + `import="z"`)** | `2,446.9 KB` raw / `847.1 KB` gz (`v0.11.2`) | **`2,480.4 KB` raw / `857.4 KB` gz** (`878,005 B`, `322 KB` under `1.2 MB` gate) | *(N/A — single engine)* |
| **Standalone `extract` WASM (`opt=3` / `opt=z` gz)** | `51.6` / `46.3 KB` | **`40.4` / `34.3 KB`** (`−21.7%` / `−25.9%` gz) | `54.4` / `46.6 KB` (`--lto thin`) |
| **Peak WASM Linear RAM (`2.80 MB` pack loaded)** | `11.94 MB` (prod) / `11.81 MB` (standalone) | **`8.44 MB` (prod, `−29.3%`)** / **`8.31 MB`** | **`7.06 MB`** (`2.27 MB` flat `ILBX`) |
| **Prod Code LoC (excl. tests) / Branches / `unsafe`** | `987` / `154` / `0` core (`2` shim) | `1,853` (`1,914` + shim) / `302` / `0` core (`2` shim) | `1,711` (`~1,580` Mode-0) / `337` / **`0` `std.Unsafe`** |

### Trade-offs & Revisit Triggers
- **Zero-dep LoC trade-off in `extract.rs`:** Hand-rolling `PackJsonCursor`, LUT base64 decoders, and `FlatVocab` inside `extract.rs` added `+866` production code lines (while *shrinking* standalone `extract` WASM by `11–12 KB` gz because `parse_json` DOM and `HashMap` formatting dropped out) in exchange for `2.1×–3.6×` faster inference/loading and `−3.5 MB` RAM with `#![forbid(unsafe_code)]` and `0` external crates.
- **Revisit trigger (Rust portable SIMD):** When Rust stabilizes `std::simd` (`portable_simd`), replace the manual `[f32; 4]` unrolled loops in `extract.rs` with safe `Simd<f32, 4>` to close the remaining `1.8×–3.0×` safe-SIMD gap without relaxing `#![forbid(unsafe_code)]`.
- **Revisit trigger (Blood):** Governed by [ADR 0014](./0014-rust-zero-copy-wasm-sizing-and-blood-sideline-evaluation.md) Gate B — never split `convert`/`extract` out of `interleaf-core` into a second language runtime.
