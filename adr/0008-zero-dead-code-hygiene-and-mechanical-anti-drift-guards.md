# ADR 0008: Zero-Dead-Code Hygiene, Same-Commit Deletion, and Mechanical Anti-Drift Gates

- **Status:** Accepted
- **Date:** 2026-12-19
- **Commits:** `018cb00`, `5fe9285`, `bd31b33`
- **Related:** [ADR 0003](./0003-single-source-rust-core-and-bridge-invariants.md), [ADR 0006](./0006-trunk-only-production-deploy-and-background-ios-ota.md), [ADR 0007](./0007-zero-unsafe-core-and-verification-funnel.md)
- **Scope:** `tsconfig.json`, `mise.toml`, `scripts/verify-v11n.ts`, `crates/interleaf-{wasm,ffi}/src/lib.rs`, `src/`, `worker/`, `cli/`, `packages/interleaf/`, `AGENTS.md`

## Context

[ADR 0003](./0003-single-source-rust-core-and-bridge-invariants.md) establishes Interleaf's single-source Rust core and bridge boundaries, and [ADR 0006](./0006-trunk-only-production-deploy-and-background-ios-ota.md) establishes the trunk-only deployment path. Even with those architectural rules written in `AGENTS.md`, rapid multi-agent iteration accumulated significant structural clutter that a full-repo audit (`018cb00`, `5fe9285`) had to remove across five distinct failure modes:

1. **Superseded modules left behind across layers:** When IntelliSense (`intellisense.rs`) replaced `legend.rs`, the superseded `2,074`-line module plus its WASM/FFI/TS/Swift/npm wrappers remained wired in the repo. Similarly, `~550` lines of replaced browser-direct 2-way GitHub sync, `405+` lines of dead CSS, and dead Effect UI state (`exportMenuOpen`, `ToggleExportMenu`, `CloseExportMenu`, `QuickAddXref`, `navElevated`) lingered — with dead `exportMenuOpen` breaking `⌘K` `"Export study…"` and silently swallowing `Escape`.
2. **Compiler blind spots:** `worker/` was excluded from `tsconfig.json`, TypeScript `noUnusedLocals` / `noUnusedParameters` were disabled, and `cargo test` allowed `dead_code` and `unused_imports` warnings to accumulate silently (`collect_leaf_paths`, `apply_gui_phrase_mark`, unused TS locals).
3. **Host-shell & ABI-layer creep outside guarded files:** Because `scripts/verify-v11n.ts` originally checked only `src/` and `ios/`, duplicate logic accumulated in `cli/` (`bible.go` 66-book table & regex parsers, `doc.go` `UnionMerge`, comment-stripping `VerifyArtifact`/`DeleteArtifact`, `NormalizeTag`), `worker/user-leaf-codec.ts` (`expandSameChapterVerseRange`, `normalizeTag`), and duplicated JSON marshaling inside `crates/interleaf-wasm/src/lib.rs` and `crates/interleaf-ffi/src/lib.rs` (~550 duplicated lines).
4. **Public contract & canonical output drift:** `packages/interleaf/index.d.ts` drifted out of sync with actual WASM exports (`applyDiagnosticFix`, `setGuiXrefDirection`, `Blame.extraMeta`, `QueryResultItem.line`/`file`), while CLI/MCP writers emitted legacy quoted `note "..."` lines and omitted `if_match` optimistic concurrency checks in stdio MCP.
5. **Asset, font CDN, and dependency drift:** Third-party Google Fonts URLs lingered in auxiliary surfaces (`study-tools-loader.ts`, `build-docs.mjs`, `sync-pwa.mjs`, `oauth-consent-html.ts`), iOS shipped `363 KB` PNG texture plates instead of `71 KB` `.webp`, `package.json` retained an orphan `"wrangler"` devDependency, and `package.json` `check` drifted behind `mise.toml`.

Prose rules alone are insufficient under high commit velocity: every recurring failure mode above must either be impossible by compiler configuration or fail fast in `mise run check:v11n` (pre-commit and CI).

## Decision

Adopt five hygiene invariants backed directly by compiler flags and `scripts/verify-v11n.ts` — with zero added third-party linter dependencies:

1. **Same-commit deletion rule (no silent "compat" leftovers):**
   - Whenever a subsystem, bridge export, UI control, CSS selector block, or static asset is superseded, delete the old implementation across **all** layers (`crates/`, `include/interleaf_ffi.h`, `src/`, `worker/`, `ios/`, `cli/`, `packages/interleaf/index.d.ts`, CSS, and tests) in the **same commit**.
   - Never keep unused compatibility shims unless backed by an active external caller and a documented removal trigger.

2. **Strict built-in compiler dead-code gates across Rust, TypeScript, and Go:**
   - **TypeScript (`tsconfig.json`):** Include both `src` and `worker` with `"strict": true`, `"noUnusedLocals": true`, and `"noUnusedParameters": true`. Any unused import, local, or parameter fails `mise run typecheck` and CI immediately.
   - **Rust (`mise.toml` `check:rust`):** Compile and test the full workspace with `RUSTFLAGS="-D dead_code -D unused_imports"`. Keep this in `mise.toml` rather than `#![deny(...)]` inside published crate roots so external `crates.io` consumers are never broken by future `rustc` lint changes.
   - **Go (`mise.toml` `tui:test`):** Keep `go vet ./...` mandatory alongside `go test -count=1 ./...`.

3. **Zero-dead-state, zero-dead-CSS, zero-dead-export & zero-ABI-duplication static guards (`scripts/verify-v11n.ts`):**
   - **Effect UI state reachability:** Verify every `Model` field and every `Msg` variant declared in `src/app/def.ts` has `>= 3` identifier occurrences inside `src/` (declaration + initialization/handler + at least one live reader or dispatcher). Orphaned state or unwired messages fail pre-commit immediately.
   - **Dead CSS class reachability (Section `5c2`, activated 2026-12-22):** Scan all 5 web stylesheets (`src/styles.css`, `src/landing/landing.css`, `src/extensions/graph-view.css`, `src/share/share-view.css`, `src/engrave/engraver.css`) against all `src/`, `worker/`, `editors/`, `packages/`, `scripts/`, and HTML/Vite sources (accounting for dynamic kebab prefixes and explicit library classes like `.pele-cluster`) so retiring a UI component without deleting its CSS fails pre-commit immediately.
   - **Strictly-dead TS value exports (Section `5c3`, activated 2026-12-22):** Flag any `export function|const|class|let` in `src/` or `worker/` with `<= 1` total identifier reference across the repo (catching dead exported helpers that `tsc --noUnusedLocals` cannot see).
   - **Zero JSON marshaling in ABI crates:** Forbid `parse_json(`, `push_json_escaped(`, `push_json_str_array(`, and `JsonVal` inside `crates/interleaf-wasm/src/lib.rs` and `crates/interleaf-ffi/src/lib.rs` so all JSON marshaling stays once in `crates/interleaf-core/src/bridge.rs` and `crates/interleaf-import/src/bridge.rs` (extending [ADR 0003](./0003-single-source-rust-core-and-bridge-invariants.md)).
   - **Full-host single-source coverage:** Guard `cli/leaf/doc.go`, `cli/internal/bible/bible.go`, `worker/user-leaf-codec.ts`, and `src/core/workspace.ts` alongside `src/` and `ios/` against duplicate book tables, passage regex parsers, tag normalizers, or AST deduplicators.

4. **Self-hosted assets, clean dependencies, and canonical `.leaf` writers:**
   - **Zero third-party font CDNs:** `scripts/verify-v11n.ts` scans all `.ts`/`.mjs` files under `src/`, `worker/`, `scripts/build-docs.mjs`, and `scripts/sync-pwa.mjs` and fails if `fonts.googleapis.com` or `fonts.gstatic.com` appears anywhere.
   - **Clean dependency manifest:** `scripts/verify-v11n.ts` forbids re-introducing the orphan `"wrangler"` package in `package.json` (`cf` CLI and Cloudflare Workers Builds are canonical per [ADR 0006](./0006-trunk-only-production-deploy-and-background-ios-ota.md)).
   - **Runtime asset parity:** Ship `.webp` texture plates at runtime across Web and iOS; retain `.png` provenance masters strictly under `assets/plates/` for metadata verification only.
   - **Public `.d.ts` and writer contract:** Every WASM export change updates `packages/interleaf/index.d.ts` and `scripts/verify-npm-pkg.ts` in the same commit; every CLI/MCP/Web/iOS writer emits canonical indented `note:` blocks, preserves user comments via line-level Rust mutations (`verifyLine`, `deleteLines`, `merge_leaf_for_sync`), and honors `if_match` concurrency checks.

5. **Single task DAG and worktree hygiene:**
   - **Single task DAG, unique ADR numbering, and worktree hygiene:**
     - `mise.toml` is the single source of verification tasks (`mise run check:all check:crates`, `mise run ios:test`), with `package.json` `check` staying in lockstep.
     - `scripts/verify-v11n.ts` asserts that every `adr/NNNN-*.md` prefix is unique so concurrent sessions cannot silently ship colliding ADR numbers.
     - Concurrent sessions isolate in sibling worktrees (`mise run g:wt -- add <name>`) and never touch dirty files in another checkout; prune merged worktrees via `mise run g:prune` once background OTA tasks finish.

## Alternatives Considered

- **Periodic manual cleanups without compiler/CI gates:** Allows silent regressions (`exportMenuOpen` swallowing `Escape`, Google Fonts leaking into OAuth consent pages, `cli/` diverging from 85-book `v11n`) to ship to users for weeks between audits.
- **Adding ESLint, Biome, Knip, or `golangci-lint`:** Introduces third-party dependency churn, parallel config maintenance, and slower CI runs when native compiler checks (`tsc --noUnusedLocals --noUnusedParameters`, `RUSTFLAGS="-D dead_code -D unused_imports"`, `go vet`) plus ~90 lines in `scripts/verify-v11n.ts` catch the actual observed failure classes with zero added dependencies.
- **Putting `#![deny(warnings)]` in `crates/interleaf-core/src/lib.rs`:** Breaks downstream `crates.io` builds whenever a newer Rust compiler adds an unrelated lint. Scoping `-D dead_code -D unused_imports` to `mise.toml` enforces repo hygiene without harming crate consumers.

## Consequences

### Measured Outcomes
- **Baseline cleanup (`018cb00` + `5fe9285`):** `111` files updated across two passes for a net reduction of **`-4,669` LOC** (`+1,863 / -6,532`), eliminating `legend.rs`, dead GitHub 2-way sync, `405+` lines of dead CSS, `~550` lines of duplicated WASM/FFI JSON code, `303` lines of duplicated Go book/ref parsing, and all 4 duplicate `normalizeTag` implementations, while fixing cross-chapter Worker mark splitting, CLI comment loss, `OpenExportMenu`, and `packages/interleaf/index.d.ts`.
- **Automated coverage (`scripts/verify-v11n.ts`):** Expanded from `56` to **`588` assertions** (covering all `172` `Model` fields, `254` `Msg` variants, ABI crates, Go CLI, Worker, Web, iOS, font CDNs, and WASM SHA-256 sync) completing in `< 0.5s` on every pre-commit and CI run, with `0` new dependencies.

### Trade-offs & Revisit Triggers
- The `src/app/def.ts` dead-state check uses static identifier matching in `src/`. If a future `Model` field or `Msg` variant is legitimately accessed only via dynamic string key reflection, add an explicit documented allowlist in `scripts/verify-v11n.ts` rather than disabling the guard.
- **Revisit trigger:** Dead CSS reachability (`5c2`) and strictly-dead TS export checks (`5c3`) were promoted into `scripts/verify-v11n.ts` on 2026-12-22 after a second `715`-line dead CSS pass (`e56d2af`). If dead Swift `ReaderStore` properties recur across two consecutive iOS cycles, add a sibling Swift unused-member check directly into `scripts/verify-v11n.ts`.
