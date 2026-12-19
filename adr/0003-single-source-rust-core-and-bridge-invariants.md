# ADR 0003: Single-Source Zero-Dependency Rust Core, Unified Bridges, and Anti-Drift Invariants

- **Status:** Accepted
- **Date:** 2026-12-19
- **Commits:** `56bd7c5`, `a6de3d9`, `5fe9285`
- **Scope:** `crates/interleaf-core/`, `crates/interleaf-import/`, `crates/interleaf-wasm/`, `crates/interleaf-ffi/`, `src/core/wasm-bridge.ts`, `ios/Interleaf/Core/InterleafFFI.swift`, `cli/leaf/`, `scripts/verify-v11n.ts`, `scripts/build-ios-core.sh`

## Context

Interleaf runs the `.leaf` language across four distinct hosts:
1. Web Reader & Cloudflare Worker (`src/`, `worker/`, TypeScript).
2. Native SwiftUI iOS app (`ios/Interleaf/`, Swift).
3. Zero-CGo CLI, Bubbletea TUI, and stdio MCP server (`cli/`, Go).
4. Standalone npm package (`packages/interleaf/`, JS/TS) and Rust crates (`crates/`).

Historically, duplicating Scripture canon tables, verse-bound (`v11n`) checks, reference parsers, `where` AST evaluators, tag canonicalizers, `.leaf` mutators, or 3-way merge logic across TypeScript, Swift, and Go creates silent cross-platform divergence (for example, `MAT.12.50` parsed differently or tags sorted differently between iOS and Web) and multiplies every language fix by four. At the same time, pulling external crates (such as `serde`, `regex`, or XML libraries) into the core bloats WASM and iOS static libraries and introduces supply-chain churn.

## Decision

Enforce a single zero-dependency Rust core with symmetric, mechanically guarded host bridges:

1. **Zero external dependencies in `crates/interleaf-core` and `crates/interleaf-import`:**
   - All canonical `.leaf` logic lives strictly in std-only Rust (~24,800 LOC across `interleaf-core`: 85-book catalog & Paratext `v11n` bounds in `refs.rs`/`v11n_eng.rs`, streaming lexer/parser/formatter in `parser.rs`, query & rule engine in `query.rs`, 2-way GUI mutations & scoped extract/splice in `mutations.rs`, 3-way semantic merge & ordering in `workspace.rs`, semantic commit diffs in `commit_diff.rs`, Graph Atlas in `atlas.rs`, zero-ML search in `search.rs`, and hand-rolled JSON in `json.rs`).
   - Host clients (`src/`, `worker/`, `ios/`, `cli/`) are thin UI, storage, and transport shells.

2. **Unified JSON bridge (`crates/interleaf-core/src/bridge.rs`) across WASM and C-FFI:**
   - Shared JSON request/response parsing and serialization helpers live once inside `crates/interleaf-core/src/bridge.rs`.
   - `crates/interleaf-wasm` compiles to one `wasm32-unknown-unknown` binary shared by the browser, Cloudflare Worker, standalone npm package, and Go `wazero` CLI (`cli/leaf/interleaf_wasm.wasm.gz`, `~865 KB` gzipped).
   - `crates/interleaf-ffi` exports symmetric C symbols (`include/interleaf_ffi.h`) compiled into `ios/Frameworks/InterleafCore.xcframework`:
     - Release/OTA builds (`./scripts/build-ios-core.sh`) compile `aarch64-apple-ios` + `aarch64-apple-ios-sim` with nightly `-Z build-std=std,panic_abort`, `-Z build-std-features=panic_immediate_abort`, and `-C force-unwind-tables=no`.
     - Fast local test builds (`--sim-only`) update only the simulator slice in-place (`opt-level=1`, no debuginfo, `~2–8s`) without touching the device slice.

3. **Streamed, allocation-conscious core algorithms (`56bd7c5`):**
   - Index `eng.vrs` verse counts by `book.order` for `O(1)` lookup, use a compile-time `FIRST_BYTE_BOOK_MASK` and byte-level integer parsing in `refs.rs`, stream `parse_document` via `LineIter` with borrowed slices, stream `format_document` into one buffer with stack-sorted tags, and flush JSON strings in slices instead of char-by-char.

4. **Mechanical anti-drift and cross-OS CI verification (`scripts/verify-v11n.ts`, `a6de3d9`):**
   - `scripts/verify-v11n.ts` (run on pre-commit and in `bun run check`) fails immediately if duplicate book tables (`src/core/v11n-eng.ts`), regex-based reference parsers, `where` evaluators, or `.leaf` mutators reappear in TypeScript or Swift, or if embedded WASM binaries drift out of SHA-256 sync locally.
   - Because Rust WASM builds are not guaranteed byte-identical across macOS and Linux toolchains, CI tests the committed `cli/leaf/interleaf_wasm.wasm.gz` functionally against Go CLI/TUI/MCP tests before rebuilding rather than asserting cross-OS byte equality (`a6de3d9`).
   - Normative grammar, parser, query, and merge behavior is locked by `vectors/v0.1.json`.

## Alternatives Considered

- **Separate TypeScript, Swift, and Go implementations sharing only `vectors/v0.1.json`:** Triples maintenance effort on every language evolution (such as Part II queries, saved query scopes, or ThML import) and still permits subtle edge-case drift outside covered vectors.
- **`serde` + `regex` + `quick-xml` dependencies inside `interleaf-core`:** Simplifies boilerplate slightly, but expands WASM and iOS static binary sizes, adds transitive dependency churn, and risks catastrophic backtracking in user-supplied `where text ~ /.../` queries (instead of our bounded NFA in `query.rs`).
- **Running WASM (`WasmKit`/`JavaScriptCore`) inside native iOS instead of static C-FFI:** Adds runtime interpreter overhead and memory footprint on mobile compared to native ARM64 static linking via `InterleafCore.xcframework`.

## Consequences

### Measured Outcomes
- **Unified core refactor (`5fe9285`):** Moved remaining CLI/Worker canon, tag, merge, and mutation logic into `crates/interleaf-core/src/bridge.rs` with net `-151` lines across 20 files (`+1,418 / -1,569`).
- **Core throughput (`56bd7c5`, Apple M2 Pro `--release`, 100% vector parity):**
  - `parse_ref` (1M mixed refs): `709 ms` → **`83 ms` (`8.5×` faster)**.
  - `format_document` (20k / 100k artifacts): `17.6 ms` → **`4.9 ms`** / `91.3 ms` → **`25.3 ms` (`3.6×` faster)**.
  - `parse_document` → JSON (20k / 100k artifacts): `29.5 ms` → **`13.4 ms`** / `153.0 ms` → **`72.9 ms` (`2.1–2.2×` faster)**.
- **Zero drift:** `verify-v11n.ts` enforces 56 single-source assertions (85 books, `MAT 12 = 50`, zero TS/Swift engine drift, synced WASM SHA-256) on every pre-commit and CI run.

### Trade-offs & Revisit Triggers
- Every engine capability requires symmetrical wiring across `interleaf-core`, `interleaf-wasm`, `interleaf-ffi`, `wasm-bridge.ts`, and `InterleafFFI.swift` plus rebuilding bridges (`mise run wasm`, `mise run ios:core`). Unifying JSON helpers in `bridge.rs` minimizes this boilerplate.
- **Revisit trigger:** If binary size of `interleaf_wasm.wasm` exceeds ~`1.2 MB` gzipped (currently `~865 KB`), split optional build-time importers (`interleaf-import`) into a lazy-loaded secondary WASM module while keeping `interleaf-core` in the primary bundle.
