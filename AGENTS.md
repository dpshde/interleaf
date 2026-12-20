# Interleaf Agent Guide

## Single-Source-of-Truth Core (Rust → WASM / C-FFI)
- `crates/interleaf-core` (zero external dependencies) and `crates/interleaf-import` are the **only** places permitted to implement `.leaf` language, canon, query, mutation, merge, or import/export logic:
  - Canonical 85-book catalog, aliases, sections, and Paratext `v11n` verse bounds
  - Scripture reference parsing, normalization, expansion, scope containment, canonical ordering, range building, and human labels
  - `.leaf` lexing, parsing, diagnostics, formatting, canonicalization, ordering, and semantic 3-way merge
  - Query parsing, validation, shorthand lifting, `where` AST evaluation, `rule` mark/tag evaluation (including corpus-backed Strong's, translation, and entity queries)
  - 2-way GUI-to-`.leaf` document mutations (`mark`, phrase mark, `xref`, `read`, note updates, line deletion, `verify`, `rule` upsert, `chain` append, diagnostic fixes) and chapter, book, and query scoped script extract/splice (powering Saved Query Views stored in client workspace preferences rather than inside `.leaf`)
  - Importers and exporters
- **Never duplicate or re-implement any of the above in TypeScript (`src/`, `worker/`), Swift (`ios/`), or Go (`cli/`).** Host clients are thin UI, storage, and transport shells calling `interleaf_wasm.wasm` (Web, Worker, Go `wazero`) or `InterleafCore.xcframework` (iOS C-FFI).
- When any platform needs a new or changed engine capability:
  1. Implement and unit-test it once in `crates/interleaf-core` (and add conformance vectors in `vectors/v0.1.json` when normative).
  2. Export it symmetrically in `crates/interleaf-wasm` and `crates/interleaf-ffi` (`include/interleaf_ffi.h`), keeping shared JSON serialization helpers inside `crates/interleaf-core`.
  3. Rebuild the bridges (`mise run wasm` and `mise run ios:core`) and call them through thin wrappers (`src/core/wasm-bridge.ts`, `ios/Interleaf/Core/InterleafFFI.swift`).
- **Deterministic Scripture search seam (`route.bible` → Interleaf):** Default unquoted Omnibox search runs `route.bible`'s 0-ML `v6-Det` (`SearchPackV3`) engine inside `crates/interleaf-core/src/search.rs` (tracked as `src/data/search-pack.json.br`, published at `/pack/search-pack.json` across Web & iOS). Whenever `../route-bible` updates its search pack or engine, run `mise run sync:search` (supports `-- --fetch`, `-- --local`, `-- --ref=<sha>`, `-- --remote`) to pull the latest pack, refresh golden vectors (`vectors/search-v6-det.json`), detect upstream engine code drift, and verify 100% parity (`mise run check:search`).
- This boundary is mechanically enforced by `mise run check:v11n` (included in `bun run check`), `tsconfig.json` (`noUnusedLocals` / `noUnusedParameters` across `src/` and `worker/`), and `mise run check:rust` (`-D dead_code -D unused_imports`), which fail if duplicate book tables, reference parsers, `where` AST evaluators, `.leaf` mutators, ABI JSON marshaling, third-party font CDNs, or dead Elm `Model`/`Msg` entries reappear, or if embedded WASM binaries drift out of sync. See `adr/0003-single-source-rust-core-and-bridge-invariants.md`, `adr/0007-zero-unsafe-core-and-verification-funnel.md`, `adr/0008-zero-dead-code-hygiene-and-mechanical-anti-drift-guards.md`, and `adr/0009-bounded-execution-and-wasm-artifact-contract.md`.

## Brand & Design Decisions
- Before changing UI, CSS, layout, or visual components, read `DESIGN.md` — its tokens, contrast, accessibility, and component rules are mandatory across Landing, Reader, Omnibox, Graph View, Docs, and the native iOS app (`ios/`).
- Before writing copy, docs, UI, or visuals, read `brand/INDEX.md` and open only the files whose `for` line matches your task.
- **Icons over text; zero verbose chrome:** Across Web and iOS modals, sheets, toolbars, and action bars, use clean icons alone for universal window/nav controls (`×`, `↺`, `↗`, `‹`, with `aria-label` + `title` shortcut hints) and icon + 1 crisp word when a domain action would otherwise be ambiguous (`Dismiss`, `Skip`, `Verify`). Cut redundant kickers/headers, repeated context labels, `RAW .LEAF` code-pane title bars, and explanatory footer sentences — let Scripture, the study artifact, and the material ground (Paper vs. Matte Sumi Ink) speak for themselves (`DESIGN.md` §1).

## Cross-Platform UI/UX Parity (Web & Native iOS)
- Every time you make a Web Reader, Omnibox, Raw `.leaf`, or Study Controls UI/UX change (`src/`), explicitly evaluate whether the same design improvement, feature, or interaction should also be ported to the native SwiftUI iOS app (`ios/Interleaf/`) — and vice versa.
- Adapt patterns idiomatically for mobile rather than blindly mirroring desktop chrome (e.g., native bottom sheets instead of cramped floating popovers, `InterleafHaptics` for tactile feedback, keyboard-open state handling across all inputs, and iOS Liquid Glass).
- When `crates/interleaf-core/`, `crates/interleaf-ffi/`, or `ios/Interleaf/` is modified, verify with `mise run ios:test` (and run `mise run ios:proj` if Swift files were added or removed).

## Verification
Run `bun run check` to verify TypeScript, conformance vectors, single-source-of-truth guards, Rust tests, production build, and agentic checks.

## Shipping & Trunk-Based Development
- Prefer trunk-based development on `main`.
- **Single production deploy path (Cloudflare Workers Builds on `origin/main`):** Pushing to `origin/main` automatically builds and deploys the Cloudflare Worker (`interleaf.bible`) and queues the non-blocking background iOS Ad-Hoc OTA build to Cloudflare R2 (`https://interleaf.bible/ios/` via `.githooks/pre-push`). **Do NOT run manual `cf deploy` after `git push`** — concurrent manual deploys race with Cloudflare Workers Builds, overwrite newer deploys out-of-order, and rotate `/assets/*` chunk hashes twice.
- **Emergency manual deploy only:** `mise run deploy:manual` / `bun run deploy:manual` runs `scripts/check-deploy-safe.mjs` and mechanically refuses to deploy unless the working tree is completely clean and `HEAD === origin/main`. Use only if Cloudflare Workers Builds is down.
- If the primary checkout has dirty files from another active session, always isolate your changes in a sibling worktree (`mise run g:wt -- add <name>`), run `bun run check` (and `mise run ios:test` if Rust/FFI/iOS changed), rebase onto `origin/main`, and push to `origin/main`.

## Public Releases & npm Packages (`interleaf`, `interleaf-embed`, CLI)
- **Single release command:** Always cut public releases from a clean checkout synced to `origin/main` with `mise run release -- patch` (or `minor` / `major` / `X.Y.Z`; preview safely with `--dry-run`). It enforces clean trunk (`HEAD === origin/main`), rejects reused tags, bumps all manifests + `ios/Interleaf.xcodeproj` in lockstep, rebuilds & verifies WASM + packages (`sync:packages`, `check:v11n`, `check:pkg`, `check:embed`), pushes `main` first, then pushes annotated tag `vX.Y.Z` and watches `.github/workflows/release.yml`.
- **Never hand-bump individual `package.json` or `Cargo.toml` versions, never manually run `npm publish` for routine releases, and never store long-lived `NPM_TOKEN` secrets:** Tag `v*` triggers `.github/workflows/release.yml` (`vars.PUBLISH_NPM == 'true'`), which builds GitHub CLI release tarballs and publishes `packages/interleaf` then `packages/interleaf-embed` via **npm Trusted Publishing (OIDC, `id-token: write`, `--provenance`)**.
- **Thin embed package invariants (`packages/interleaf-embed`):** Obeys the single-source Rust/WASM rule — never duplicate `.leaf` parsing or `v11n` tables, never import `"interleaf"` directly from `core.js` (hosts like `/landing` inject the shared engine to avoid duplicate `.wasm` bundles), keep `peerDependencies.interleaf` locked to `^<version>` and `peerDependencies["@faith-tools/bible-sdk"]` matched to root `package.json`. Enforced mechanically by `mise run check:embed` (`scripts/verify-embed-pkg.ts`).
- **Multi-task `mise` syntax:** Separate multiple tasks with `:::` (e.g. `mise run check:pkg ::: check:embed`); space-separated words after the first task are passed as CLI arguments. Quote `run:` strings containing `:::` in GitHub Actions YAML.
