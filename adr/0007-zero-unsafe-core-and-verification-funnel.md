# ADR 0007: Zero-Unsafe Core and 4-Layer Zero-Dependency Verification Funnel

- **Status:** Accepted
- **Date:** 2026-12-19
- **Related:** Extends [ADR 0003](0003-single-source-rust-core-and-bridge-invariants.md) (`56bd7c5`, `5fe9285`)
- **Scope:** `crates/interleaf-core/src/{lib.rs,invariants.rs,json.rs,refs.rs,parser.rs,query.rs,mutations.rs,intellisense/{query.rs,script.rs}}`, `cli/leaf/interleaf_wasm.wasm.gz`

## Context

`crates/interleaf-core` is Interleaf's single zero-dependency (`std`-only) engine shared across all five runtime targets: browser WebAssembly, Cloudflare Worker (`/v1/leaf`, `/mcp`), standalone npm package (`packages/interleaf`), pure-Go `wazero` CLI/TUI/MCP (`cli/leaf`), and native Swift iOS (`InterleafCore.xcframework` via `interleaf-ffi`).

Two recurring architectural questions arose as the engine grew past ~1 MB of Rust source:

1. **Performance ceiling:** Could a lower-level engine (e.g., Rattle or hand-written bare-metal AArch64 NEON assembly) deliver a meaningful speedup worth maintaining alongside or instead of Rust?
2. **Correctness & AI-edit guardrails:** Could an external proof/verification language (e.g., Bend 2 `LAWS.bend`/`PROOF.bend`, Lean, Verus, Kani, or Miri) back up the Rust compiler so AI or human edits can never silently ship provenance leaks, UTF-8 panics, or formatter/merge regressions?

To decide with measured evidence rather than speculation, we ran time-boxed sandbox trials across four approaches on an Apple M2 Pro (`arm64`, 16 GiB RAM) against Interleaf's full conformance vectors, 85-book Paratext `eng.vrs` table (1,406 chapters), and 20k/100k-annotation archives (`1.40 MB` / `7.01 MB` `.leaf`).

## Decision

1. **Keep `crates/interleaf-core` as the sole production engine — safe, `std`-only Rust with `#![forbid(unsafe_code)]`:**
   - Ported the algorithmic wins uncovered during the bare-metal assembly ceiling study back into safe Rust (`56bd7c5`): O(1) `book.order`-indexed `ENG_BOOK_VERSE_COUNTS`, compile-time `FIRST_BYTE_BOOK_MASK` derived directly from `BOOKS`, bare-book short-circuiting, single-pass streaming `FmtWriter` in `format_document`, streaming `LineIter` in `parse_document`, chunked byte-slice JSON escaping in `json.rs`, and zero-`format!()` JSON ID/outline emission.
   - Removed the crate's only two `unsafe` lines (`from_utf8_unchecked` on ASCII digit buffers in `json.rs` and `refs.rs`) and enforced `#![forbid(unsafe_code)]` at the crate root in `crates/interleaf-core/src/lib.rs`, eliminating undefined-behavior verification surface permanently with zero measured throughput loss.

2. **Enforce core invariants via a 4-layer zero-dependency verification funnel directly on the shipping Rust code:**
   - **Layer 1 — Type-Seal (`rustc`, 0 upkeep):** Enforce `#![forbid(unsafe_code)]` and byte-safe prefix checks (`.as_bytes()`) rather than panicking UTF-8 prefix slices.
   - **Layer 2 — Exhaust (`invariants.rs`, `<1 ms`, 100% finite proof):** Exhaustively enumerate every finite state machine in `#[cfg(test)]`:
     - All `120` strict-blame states (`5 ActorKinds × 6 verifiers × 2 deprecated status claims × header/inline`), proving `E003`, `E005`, and unverified `ai:* -> "proposed"` universally on the real parser.
     - All `85` books, `264` aliases, `1,406` chapters (`v = 0` and `max_v + 1` rejected, `ch = 0` and `chapters + 1` rejected), and all `22` mark style aliases across casings.
   - **Layer 3 — Law-Fuzz (`invariants.rs`, `~0.3 s`, 0 external deps):** A seeded deterministic `xorshift64` generator checking five rewrite-proof, black-box laws on every `cargo test` / `mise run check:all`:
     1. **Totality (no panic / bounded execution)** across 14 public entry points on 1,000 adversarial multi-byte UTF-8 inputs (Hebrew, Greek, smart quotes, emoji, control bytes next to every grammar delimiter, plus arbitrary/mid-surrogate UTF-16 carets in IntelliSense).
     2. **Idempotence:** `format_document(format_document(x)) == format_document(x)` and canonical ref round-tripping.
     3. **Serializer soundness:** `parse_json(&parse_document(x).to_json())` always succeeds and round-trips through `parsed_document_from_json`.
     4. **Order & scope algebra:** reflexivity, antisymmetry, and transitivity of `compare_canonical_ref`, self-scope reflexivity, and `ref_overlaps` symmetry.
     5. **Merge & splice conservation:** identical 3-way sync merges are no-ops, tombstones stay deleted, and untouched `extract_scoped_script` + `splice_scoped_script` produces zero semantic diff.
   - **Layer 4 — Vector-Pin (`vectors/v0.1.json` + pinned assertions in `invariants.rs`):** Every real counterexample discovered by Law-Fuzz or occasional local `cargo-fuzz` pulses graduates into a permanent regression vector across Rust, WASM, TS, Go CLI, and Swift iOS.

## Alternatives Considered

- **Rattle (`anthropics/rattle`):** Targets x86-64 Linux with AVX2 only and requires ~4–6 hours and 32 GiB RAM to bootstrap. Cannot serve Apple Silicon, `wasm32`, or iOS targets.
- **Bare-Metal AArch64 NEON Assembly (`interleaf-baremetal` trial):** Built a freestanding `52.7 KiB` (`13,144` LOC) NEON `.leaf` engine with 0 external symbols and 100% byte-for-byte parity across 1,000 differential-fuzzed docs. Valuable strictly as a performance ceiling lab: once its algorithmic wins were ported back into safe Rust, portable Rust **beat** hand-written NEON ASM on both `format_document` and `parse_ref` and closed `parse_document -> JSON` to `1.16×` while serving all 5 targets instead of 1.
- **Bend 2 (`bendlang/bend` `2.0.41`) as a separate validator (`interleaf-bend` trial):** Built an `853`-LOC Bend 2 core with `11` universal mathematical laws in `LAWS.bend`/`PROOF.bend` (`ALL PROOFS CHECK` in `0.18s`) plus a compiled Apple Metal GPU kernel (`16.78M` BCV validations in `4 ms` on 10 CPU cores vs `31 ms` warm Metal GPU). Rejected as a Rust validator for three structural reasons:
  1. **Specification-to-implementation gap:** `bend PROOF.bend` proves properties of `interleaf.bend`, not `crates/interleaf-core/src/*.rs`. A bug edited into `parser.rs` still passes `bend PROOF.bend`.
  2. **Single-source violation:** Bridging the gap via differential testing downgrades universal proofs back to sampled testing while introducing a second `.leaf` implementation that drifts on every grammar addition (contradicting `check:v11n`).
  3. **Toolchain churn & ergonomics:** Bend 2's checker is young and unverified without Lean `v4.34.0` (`--verdict`), represents strings as linked lists, lacks WASM/iOS FFI pipelines, and had already undergone a breaking Bend 1 -> Bend 2 transition.
- **Kani / Verus / Lean / Miri:**
  - **Miri** has zero remaining surface once `#![forbid(unsafe_code)]` is enabled.
  - **Kani** (Rust bounded model checking) avoids cross-language drift but adds heavy CBMC/nightly CI overhead and struggles with unbounded heap-allocating `String`/`Vec` parsers compared to fast deterministic Law-Fuzz + exhaustive finite tests.
  - **Verus / Lean** require dedicated proof-engineering upkeep disproportionate to a single-repo text/study engine.

## Consequences

### Measured Outcomes (Apple M2 Pro, `--release`)

| Workload | Pre-opt Rust (`65e18e7`) | Optimized Safe Rust (`#![forbid(unsafe_code)]`) | Bare-Metal AArch64 NEON ASM | Rust vs ASM |
|---|---:|---:|---:|---|
| **20k annotations (`1.40 MB`) `parse_document -> JSON`** | `29.47 ms` (`47.5 MB/s`) | **`14.24 ms`** (`98.3 MB/s`) | `11.75 ms` (`119.1 MB/s`) | Within `1.21×` (builds full typed AST) |
| **20k annotations (`1.40 MB`) `format_document`** | `17.62 ms` (`79.4 MB/s`) | **`5.13 ms`** (`272.8 MB/s`) | `5.89 ms` (`237.6 MB/s`) | **Beats ASM by `13%` (`0.87×`)** |
| **100k annotations (`7.01 MB`) `parse_document -> JSON`** | `152.99 ms` (`45.8 MB/s`) | **`73.39 ms`** (`95.5 MB/s`) | `62.25 ms` (`112.6 MB/s`) | Within `1.18×` (`34.46 MB` identical JSON) |
| **100k annotations (`7.01 MB`) `format_document`** | `91.31 ms` (`76.8 MB/s`) | **`26.18 ms`** (`267.9 MB/s`) | `28.13 ms` (`249.3 MB/s`) | **Beats ASM by `7%` (`0.93×`)** |
| **`parse_ref` (1,000,000 mixed calls)** | `708.97 ms` (`1.4M/s`) | **`89.39 ms`** (`11.2M/s`) | `124.25 ms` (`8.0M/s`) | **Beats ASM by `28%` (`0.72×`)** |

- **Immediate bugs caught on run #1 of `invariants.rs` (`0.31s`):**
  1. **6 unguarded UTF-8 char-boundary panics** when multi-byte characters (e.g., smart quotes `”`) landed across ASCII prefix slice boundaries in `query.rs` (`match_keyword_ci`), `mutations.rs` (3 sites), `intellisense/query.rs`, and `intellisense/script.rs`.
  2. **Formatter idempotence & quote-corruption bug** in `parser.rs` where `contains_chain_arrow` split arrows inside `mark gold "from death->life"` and non-space `xref↔...` lines.
- **Verification cost:** Adds `0` external dependencies, `0` new `mise` tasks, and `~0.31s` to `mise run check:core` / `mise run check:all`.

### Trade-offs & Revisit Triggers
- Deterministic Law-Fuzzing explores thousands of structured and adversarial inputs per test run rather than providing an unbounded formal proof over infinite `String` inputs; for deep crash-hunting before major new parsers or binary decoders, pulse coverage-guided `cargo-fuzz` locally and pin any counterexample in `vectors/`.
- **Revisit trigger (verification):** If `interleaf-core` begins decoding untrusted binary wire formats with complex bit-packing or requires third-party formal security certification, trial a targeted **Kani** harness strictly on that isolated byte-level Rust module (never on the full text parser, and never via a second-language mirror).
- **Revisit trigger (language):** Only reconsider a formal-first language if it can replace `crates/interleaf-core` as a single source of truth across all five targets (browser WASM, Cloudflare Worker, Go CLI, native iOS FFI, and crates/npm) with flat UTF-8 slice performance and stable tooling.
