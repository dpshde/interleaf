# ADR 0009: Bounded Parser/WASM Execution, Counterexample Shrinking, and WASM Artifact Contract

- **Status:** Accepted
- **Date:** 2026-12-19
- **Related:** Extends [ADR 0003](./0003-single-source-rust-core-and-bridge-invariants.md), [ADR 0007](./0007-zero-unsafe-core-and-verification-funnel.md), and [ADR 0008](./0008-zero-dead-code-hygiene-and-mechanical-anti-drift-guards.md)
- **Scope:** `crates/interleaf-core/src/{json.rs,query.rs,invariants.rs}`, `scripts/verify-v11n.ts`, `cli/leaf/{wasm.go,interleaf_wasm.wasm.gz}`

## Context

[ADR 0007](./0007-zero-unsafe-core-and-verification-funnel.md) established `#![forbid(unsafe_code)]` and a 4-layer zero-dependency verification funnel in `crates/interleaf-core`, proving memory safety and black-box grammar laws across all five targets (browser WASM, Cloudflare Worker `/v1/leaf` & `/mcp`, npm package, Go `wazero` CLI/TUI/MCP, and native Swift iOS).

However, safe Rust (`#![forbid(unsafe_code)]`) does **not** automatically guarantee bounded call-stack depth, bounded AST allocation, or binary-level WebAssembly invariants on untrusted input. To test what lower-level WebAssembly verification tooling catches that Rust's type system does not, we ran a time-boxed hands-on trial with `vercel-labs/zerolang` (`v0.13.0`), hand-authoring and mechanically verifying two raw `wasm32` modules (`interleaf_blame.wasm` at `337 B` and a `v128` SIMD JSON escape scanner `interleaf_simd.wasm` at `453 B`) through `zero validate-wasm`, `zero verify-wasm-leaf`, `zero fuzz --wasm`, and `zero profile --wasm`, alongside an empirical `-C target-feature=+simd128` build of the full `interleaf_wasm.wasm`.

Applying `zerolang`'s core safety lens (bounded recursion/work, shrinking fuzz counterexamples, zero-import module contracts, and capped linear memory) back onto Interleaf's shipping `interleaf_wasm.wasm` immediately exposed **five real, reproducible crash/DoS vectors** on untrusted input:

1. **Unbounded JSON recursion (`json.rs`):** `JsonParser::parse_val` <-> `parse_arr`/`parse_obj` had no nesting limit. Feeding `[` × 20,000 into `wasm_apply_mutation` triggered a hard WASM trap (`RuntimeError: Out of bounds memory access` — shadow-stack overflow).
2. **Unbounded `where` recursion and clause spines (`query.rs`):** `parse_where_ast` had no depth limit on `(` or unary `not` and no AST clause cap. Feeding `(` × 5,000 or `not ` × 10,000 — including directly inside a 3-line `.leaf` `rule` block via `wasm_parse_document` — crashed with a WASM trap.
3. **Unbounded regex recursion & recursive NFA epsilon closure (`query.rs`):** `SimpleRegex::parse_alt`/`parse_atom` had no paren or postfix-quantifier depth limit (`(` × 15,000 triggered a WASM trap), and `SimpleRegex::add_state` traversed epsilon transitions recursively.
4. **Post-clone regex state-limit check (`query.rs`):** `SimpleRegex::compile` checked `MAX_REGEX_STATES = 4096` only *after* `parse_seq` expanded nested brace quantifiers via `atom.clone()`. A 23-byte pattern `/(((a{64}){64}){64})/` cloned `262,144` `ReNode` heap structs (`21.67 ms`) before failing, and a 32-byte pattern `/((((a{64}){64}){64}){64})/` attempted a `16.78M`-node OOM allocation.
5. **Uncapped WASM linear memory in Go `wazero` & unchecked WASM binary contract:** `cli/leaf/wasm.go` left `wazero` linear memory uncapped (4 GiB default), and `scripts/verify-v11n.ts` verified WASM SHA-256 sync across targets without asserting zero host imports (`imports.length === 0`), required ABI export kinds, or [ADR 0003](./0003-single-source-rust-core-and-bridge-invariants.md)'s `1.2 MB` gzipped size ceiling.

Crucially, on WebAssembly a shadow-stack overflow trap can corrupt a singleton instance's shadow stack pointer (`worker/wasm.ts`, `src/core/wasm-bridge.ts`, `cli/leaf/wasm.go`), poisoning subsequent requests in the same Worker isolate or CLI process.

## Decision

Adopt four zero-dependency bounded-execution and binary-contract invariants directly inside Interleaf's existing Rust core, verification script, and Go `wazero` host:

1. **Hard recursion-depth, AST-budget, and iterative-closure guards in `crates/interleaf-core`:**
   - **`json.rs`:** Enforce `MAX_JSON_DEPTH = 128` across `parse_arr` and `parse_obj`, returning a clean `Err` on deeper nesting.
   - **`query.rs` (`parse_where_ast`):** Enforce `MAX_WHERE_DEPTH = 64` (across `(` and unary `not`) and `MAX_WHERE_NODES = 512` (bounding `eval_ast`, all AST visitors, and recursive `Drop`), propagating cleanly to `E016` diagnostics inside `parse_document`.
   - **`query.rs` (`SimpleRegex`):** Enforce `MAX_REGEX_DEPTH = 64` (across `(` and chained postfix quantifiers), track exact NFA state cost *during* parsing so `MAX_REGEX_STATES = 4096` aborts **before** brace-quantifier cloning, and replace recursive `SimpleRegex::add_state` with an explicit iterative `Vec<usize>` worklist.
   - Pin all adversarial cases plus valid boundary cases in `crates/interleaf-core/src/invariants.rs` (`bounded_depth_and_complexity_guards_reject_adversarial_inputs`).

2. **Deterministic failure-path counterexample shrinking in `crates/interleaf-core/src/invariants.rs`:**
   - Add a zero-dependency delta-debugging shrinker (`shrink_str`, line-chunk + Unicode-scalar ddmin) invoked strictly inside Layer-3 Law-Fuzz panic paths (`0 ms` cost on passing runs) to automatically minimize any future counterexample for direct Layer-4 pinning in `vectors/v0.1.json`.

3. **Zero-dependency WASM binary contract & size-budget gate in `scripts/verify-v11n.ts`:**
   - Inspect `src/core/interleaf_wasm.wasm` with native `WebAssembly.Module.imports` / `exports` on every `mise run check:v11n` / `check:all`:
     - Assert **`imports.length === 0`** (prevents accidental WASI or host-glue imports from breaking Cloudflare Workers or `wazero`).
     - Assert core ABI exports (`memory: memory`, `alloc: function`, `dealloc: function`, `last_result_len: function`).
     - Assert `cli/leaf/interleaf_wasm.wasm.gz <= 1,200,000 B` (mechanically enforcing [ADR 0003](./0003-single-source-rust-core-and-bridge-invariants.md)'s `1.2 MB` gzipped revisit trigger).

4. **Bounded linear memory in the Go CLI/MCP `wazero` runtime (`cli/leaf/wasm.go`):**
   - Configure `wazero.NewRuntimeConfig().WithMemoryLimitPages(8192)` (`512 MiB` ceiling — ample for 100k+ annotation archives while protecting `leaf` CLI and `leaf mcp` hosts from runaway allocation on hostile inputs).

## Alternatives Considered

- **Authoring or patching production kernels in raw `zerolang` hex:** Demonstrated strong binary-level verification (`zero verify-wasm-leaf` caught both an out-of-loop memory read and a `u32` wraparound bug in hand-written `v128` SIMD hex), and its `v128` microkernel scanned pure ASCII at `15.32 GB/s` vs `1.19 GB/s` scalar (`12.84×`) in Bun JIT. Rejected for production because hand-maintained hex creates a second source of truth that cannot compile to native iOS ARM64 (`InterleafCore.xcframework`) or Rust `crates.io`.
- **Enabling `-C target-feature=+simd128` on `interleaf_wasm.wasm`:** Measured on a 20,000-annotation (`1.36 MB`) `.leaf` archive in Bun: `21.46 ms -> 20.65 ms` (`-3.8%`) on `parse_document -> JSON`, `7.98 ms -> 7.99 ms` (`0%`) on `format_document`, and `+2 KiB` gzipped. Rejected because a `< 4%` parse gain does not justify risking compatibility on older WebViews or constrained WASM runtimes.
- **Banning `memory.grow` inside `interleaf_wasm.wasm`:** Incompatible with Interleaf's arbitrary-size document model (40+ MB study archives and multi-file merges). Capping growth in the host (`WithMemoryLimitPages`) and bounding parser recursion/expansion in Rust preserves arbitrary valid archive support without DoS exposure.
- **Enforcing zero-error `parse_document` linting on docs ```` ```interleaf ```` code blocks (`zero lint` prose-vs-bytes analog):** Audited all `20` fenced ```` ```interleaf ```` blocks under `docs/`; `14` are intentional headerless fragments (`E001`) and `3` in `docs/reference/diagnostics.md` are deliberate error demonstrations (`E003`, `E004`, `E018`). Adding custom skip/expect annotation syntax would add maintenance drag for negligible drift value.

## Consequences

### Measured Outcomes (Apple M2 Pro, single persistent `interleaf_wasm.wasm` instance in Bun)

| Adversarial Probe | Before (`ea506bf`) | After (ADR 0009 guards) | Result |
|---|---|---|---|
| Deep JSON (`[` × 20,000) -> `wasm_apply_mutation` | **WASM TRAP** (`Out of bounds memory access`, `2.13 ms`) | **Clean reject** (`1.36 ms`) | Trap eliminated |
| Deep `where` parens (`(` × 5,000) -> `wasm_validate_where` | **WASM TRAP** (`Out of bounds memory access`, `6.67 ms`) | **Clean `Err`** (`1.39 ms`, depth 64) | Trap eliminated |
| Deep `where` `not` (`not ` × 10,000) -> `wasm_validate_where` | **WASM TRAP** (`Out of bounds memory access`, `2.44 ms`) | **Clean `Err`** (`1.14 ms`, depth 64) | Trap eliminated |
| Deep `.leaf` `rule` (`(` × 5,000) -> `wasm_parse_document` | **WASM TRAP** (`Out of bounds memory access`, `2.59 ms`) | **Clean `E016` diagnostic** (`0.75 ms`) | Trap eliminated |
| Deep regex parens (`(` × 15,000) -> `wasm_validate_where` | **WASM TRAP** (`Out of bounds memory access`, `6.14 ms`) | **Clean `Err`** (`0.20 ms`, depth 64) | Trap eliminated (`30.7×` faster) |
| Flat `where` AND chain (`× 20,000`) -> `wasm_validate_where` | Accepted 20k-node AST (`19.45 ms`) | **Clean `Err`** (`9.27 ms`, 512 clauses) | AST height bounded |
| Postfix regex chain (`a` + `?` × 4,000) -> `wasm_validate_where` | Accepted 4,000-deep `Box` AST (`0.92 ms`) | **Clean `Err`** (`0.06 ms`, depth 64) | `15.3×` faster + safe `Drop` |
| Nested brace bomb `/(((a{64}){64}){16})/` | Cloned 65,536 nodes before error (`11.44 ms`) | **Clean `Err`** (`0.16 ms`, pre-clone) | **`71.5×` faster** |
| Nested brace bomb `/(((a{64}){64}){64})/` | Cloned 262,144 nodes before error (`21.67 ms`) | **Clean `Err`** (`0.10 ms`, pre-clone) | **`216.7×` faster** |
| 32-byte bomb `/((((a{64}){64}){64}){64})/` | 16.78M-node clone / OOM bomb | **Clean `Err`** (`0.05 ms`, 4,096 states) | OOM bomb eliminated |
| Normal `.leaf` parse after all 10 probes (same instance) | Dead instance after first trap | **Clean parse** (`0.06 ms`) | Zero instance poisoning |

- **Artifact & test impact:**
  - `cli/leaf/interleaf_wasm.wasm.gz`: `884,312 B -> 885,518 B` (`+1,206 B` / `+0.14%`, `314 KiB` under the `1.2 MB` ceiling), `0` host imports, `50` exports.
  - `mise run bench`: `20,000` artifacts (`1.18 MB`) in `100.31 ms` (`11.7 MB/s`, `0` errors) through the `512 MiB`-capped Go `wazero` CLI.
  - `mise run check:rust`: `52` core tests in `0.31s` (unchanged); `mise run check:v11n`: `602` assertions; `mise run ios:test`: `46/46` `InterleafTests`.

### Trade-offs & Revisit Triggers
- Hard limits (`MAX_JSON_DEPTH = 128`, `MAX_WHERE_DEPTH = 64`, `MAX_WHERE_NODES = 512`, `MAX_REGEX_DEPTH = 64`, `MAX_REGEX_STATES = 4096`, `wazero` `512 MiB`) provide wide headroom above all real study documents and queries; if a legitimate future query syntax or archive format approaches any limit, raise the constant deliberately alongside a matching adversarial test rather than removing the bound.
- **Revisit trigger (WASM SIMD):** Re-evaluate `+simd128` only if a future `interleaf-core` streaming byte scanner demonstrates `>= 25%` end-to-end speedup on real 20k-annotation `.leaf` workloads across Safari/WebKit, Chrome, Cloudflare `workerd`, and `wazero`.
- **Revisit trigger (per-call execution fuel):** If `/v1/leaf` or `leaf mcp` begins executing arbitrary user-supplied batch queries across multi-tenant corpora without request-level CPU ceilings, add `wazero` context cancellation (`WithCloseOnContextDone`) and Worker input-size caps at the transport boundary.
