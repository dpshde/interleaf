# ADR 0012: Public-Repo Config Boundary, License Separation, and Supply-Chain Provenance

- **Status:** Accepted
- **Date:** 2026-12-21
- **Commits:** `4aadd6a`, `d12f627`, `571b9ee`
- **Related:** Extends [ADR 0003](./0003-single-source-rust-core-and-bridge-invariants.md), [ADR 0006](./0006-trunk-only-production-deploy-and-background-ios-ota.md), and [ADR 0008](./0008-zero-dead-code-hygiene-and-mechanical-anti-drift-guards.md)
- **Scope:** `cloudflare.config.ts`, `capture/cloudflare.config.ts`, `.env.example`, `THIRD_PARTY_NOTICES.md`, `src/assets/fonts/OFL.txt`, `ios/Interleaf/Resources/Fonts/OFL.txt`, `.githooks/pre-push`, `.github/workflows/*.yml`, `.github/actions/setup/action.yml`, `scripts/install-leaf.sh`, `scripts/release.mjs`, `scripts/sync-packages.mjs`, `scripts/verify-registries.ts`, `scripts/verify-v11n.ts`, `scripts/generate-ios-xcodeproj.py`, `scripts/ios-ship.sh`, `src/core/account-sync.ts`, `README.md`, `docs/workflows/self-hosting.md`

## Context

A pre-launch public-consumption and Old Growth audit of `dpshde/interleaf` surfaced six concrete blockers that made the repository read like a private single-author monorepo rather than a trustworthy public open-source project:

1. **License & attribution gaps:** Root `LICENSE` declared blanket MIT with no `THIRD_PARTY_NOTICES.md` or `OFL.txt`, while the repo directly tracked `21.3 MB` of OpenScriptures Strong's dictionaries (`CC-BY-SA`), OpenBible.info cross-references (`CC-BY`), BSB (`CC0`), and 5 SIL Open Font License 1.1 font families (`Helix Mono`, `Literata`, `Newsreader`, `Puritan`, `Source Sans 3`).
2. **Hostile contributor hooks:** `package.json` `"prepare"` and `mise.toml` `[hooks] enter` silently overwrote `git config core.hooksPath` on install/directory enter, blocking commits without `mise` and spawning a detached macOS `xcodebuild` + Cloudflare R2 upload daemon on `git push` to `main` (even on forks).
3. **Broken Go CLI resolution & fail-open installer:** Because `cli/go.mod` is a nested Go module (`module github.com/dpshde/interleaf/cli`), Go `@latest` requires `cli/vX.Y.Z` tags—which stopped at `cli/v0.2.0` while root tags reached `v0.3.2`. Meanwhile `scripts/install-leaf.sh` silently returned `0` when `checksums.txt` or SHA-256 tools were unavailable, and trunk-based GitHub releases shipped empty 1-line compare links.
4. **Unpinned GitHub Actions in privileged publishing workflows:** `.github/workflows/release.yml` (holding `id-token: write` OIDC publishing to npm/PyPI/crates.io, `contents: write`, and Maven GPG secrets) and `ci.yml` referenced mutable tags (`@v4`, `@v2`, `@stable`, `@release/v1`) instead of 40-char commit SHAs.
5. **Personal production infrastructure hardcoded in public defaults:** `cloudflare.config.ts`, `capture/cloudflare.config.ts`, `scripts/e2e-live-edge.ts`, `ios/Interleaf.xcodeproj/project.pbxproj`, `scripts/generate-ios-xcodeproj.py`, and `scripts/ios-ship.sh` hardcoded production D1 UUIDs, custom domains (`interleaf.bible`, `account.route.bible`, `vault.selah.tools`, `sync.selah.tools`), private `route-bible` bindings, and personal Apple Team/bundle IDs, while `src/core/account-sync.ts` forced self-hosted custom domains to authenticate against `https://account.route.bible`.
6. **Storefront & README drift:** GitHub metadata carried stale `(tentative name)` / `Agent-first` / `Effect UI` copy with blank homepage and zero topics; `README.md` lacked a visual preview and above-the-fold live link, dumped Cloudflare backup secrets inside Repository Layout, and pinned stale `0.2.2` SDK versions.

## Decision

Keep a **single repository** (`dpshde/interleaf`) for low-upkeep trunk development, draw a **strict, mechanically enforced 1-repo config, licensing, and supply-chain boundary** inside it, and lock every invariant into `scripts/verify-v11n.ts` Section `5f`:

1. **1-repo env-driven config boundary (zero hardcoded personal IDs):**
   - `cloudflare.config.ts`, `capture/cloudflare.config.ts`, and `scripts/e2e-live-edge.ts` read custom domains, D1 IDs/names, R2 buckets, and optional `ROUTE_BIBLE` / `VAULT` service bindings strictly from `INTERLEAF_*` environment variables (documented in `.env.example`, injected into production via Cloudflare Workers Builds env vars and locally via gitignored `mise.local.toml`). Leaving them unset yields a clean standalone `*.workers.dev` / `workerd` deployment.
   - `scripts/generate-ios-xcodeproj.py` generates neutral, deterministic Xcode settings (`DEVELOPMENT_TEAM = ""`, `PRODUCT_BUNDLE_IDENTIFIER = bible.interleaf.app`) so `mise run ios:test` passes with zero Apple Developer account; `scripts/ios-ship.sh` requires `IOS_TEAM_ID` / `IOS_OTA_*` from env or gitignored `mise.local.toml` and passes them via `xcodebuild` flags without mutating `project.pbxproj`.
   - `src/core/account-sync.ts` (`resolveAccountOrigin`, `isRouteBibleHosted`, `accountProviderLabel`) preserves `https://account.route.bible` on first-party `interleaf.bible` / `*.route.bible` hosts while defaulting any self-hosted custom domain or `localhost` to `window.location.origin` (overridable via `VITE_ACCOUNT_ORIGIN`) with neutral `"Sign in to sync"` UI copy.

2. **Explicit third-party license & SIL OFL 1.1 compliance:**
   - Root `LICENSE` remains pure MIT for all original Interleaf code, specs, crates, SDKs, and CLI (which bundle zero third-party datasets or fonts).
   - `THIRD_PARTY_NOTICES.md` explicitly attributes every bundled dataset (`BSB` CC0, `KJV` Public Domain, `OpenScriptures Strong's` CC-BY-SA, `OpenBible.info` CC-BY, `SearchPackV3`) and every bundled font family.
   - Both `src/assets/fonts/OFL.txt` and `ios/Interleaf/Resources/Fonts/OFL.txt` carry the verbatim SIL Open Font License Version 1.1 text and complete copyright / Reserved Font Name headers.

3. **Opt-in contributor hooks & gated maintainer OTA:**
   - Remove `"prepare"` from `package.json` and `[hooks] enter` from `mise.toml`; `mise run hooks:install` is strictly opt-in.
   - Gate `.githooks/pre-push` macOS iOS OTA behind explicit `INTERLEAF_ENABLE_IOS_OTA=1` (in env or gitignored `mise.local.toml`) **and** `origin` remote URL matching `dpshde/interleaf`.

4. **Go submodule tagging, fail-closed installer & rich release notes:**
   - `scripts/release.mjs` checks, tags, and pushes `cli/vX.Y.Z` alongside `vX.Y.Z` (backfilled at `cli/v0.3.2`), generates structured release notes with platform install links (`buildReleaseNotes` / `mise run release -- notes`), and `scripts/verify-registries.ts` verifies live `Go Module` `cli/vX.Y.Z` tag parity as a 7th release channel.
   - `scripts/install-leaf.sh` fails closed on missing `checksums.txt`, missing asset entry, missing SHA-256 tool, or hash mismatch (exiting `1` immediately rather than falling back to source build; opt-out requires explicit `INTERLEAF_ALLOW_UNVERIFIED=1`).

5. **40-char SHA-pinned GitHub Actions & README version lockstep:**
   - Pin every non-local `uses:` across `.github/workflows/*.yml` and `.github/actions/setup/action.yml` to a 40-char commit SHA (with `# <tag>` comment).
   - `scripts/sync-packages.mjs` syncs and verifies version snippets in `README.md`, `packages/swift/README.md`, and `packages/android/README.md` in lockstep with the 14 package manifests.

6. **Mechanical enforcement (`scripts/verify-v11n.ts` Section `5f`):**
   - On every `bun run check`, `mise run check:v11n`, CI run, and release gate, assert all six boundaries above (no hook hijack, `sh -n` on hooks/installer, `OFL.txt` + `THIRD_PARTY_NOTICES.md` coverage of every bundled font family and `CC-BY*` dataset, `cli/v*` tagging + fail-closed `verify_checksum`, 40-char SHA pins on all external GitHub Actions, clean `README.md`/`index.html` storefront, zero hardcoded personal Cloudflare/Apple IDs, complete `.env.example`, and runtime self-hosted `resolveAccountOrigin` tests).

## Alternatives Considered

- **Immediate 2-repo split (`dpshde/interleaf` pure MIT core vs. `dpshde/interleaf-app` hosted web/iOS/Capture + `25 MB` corpus packs):** Produces the leanest possible `< 5 MB` Rust-primary core repo with zero third-party data blobs in git, while keeping SwiftPM/Go/registry URLs intact. Rejected for now under Old Growth analysis because it adds permanent cross-repo bump lag on every engine change before external Rust/SDK adopters have actually bounced off the monorepo.
- **Adding full OSS governance boilerplate (`CODE_OF_CONDUCT.md`, `.github/ISSUE_TEMPLATE/`, `.github/PULL_REQUEST_TEMPLATE.md`, hand-kept `CHANGELOG.md`, badge walls):** Rejected as zero-reach ceremony at current contributor volume (`0` external PRs); GitHub Private Vulnerability Reporting + Discussions + concise `README.md` Contributing & Security section meet the floor with zero maintenance drag.

## Consequences

### Measured Outcomes
- **Automated coverage:** `scripts/verify-v11n.ts` expanded to **`1,481` assertions** covering contributor hook safety, SIL OFL 1.1 + `CC-BY-SA`/`CC-BY` notices, Go `cli/v*` parity, fail-closed installer verification, 40-char GitHub Action SHA pinning, README/storefront hygiene, and zero hardcoded personal Cloudflare/Apple IDs.
- **Clean-env verification:** Full `bun run check` and `mise run ios:test` (`55/55` `InterleafTests`) pass with all `INTERLEAF_*` and `IOS_*` env vars unset.
- **Zero-downtime production parity:** Cloudflare Workers Builds deploy `3e73cda7` (`571b9ee`) deployed cleanly with all 5 production domains, `DB`, `OTA_BUCKET`, `LIBRARY_BUCKET`, and `ROUTE_BIBLE` intact (`mise run health`: `0` errors).

### Trade-offs & Revisit Triggers
- Maintainer local manual deploys and iOS signing now require the gitignored `mise.local.toml` entries documented in `.env.example`, and bumping a GitHub Action version requires updating its 40-char SHA comment pair.
- **Revisit trigger (2-repo split):** If external Rust/SDK adopters or security auditors cite clone size (`~62 MB`), TypeScript-primary language ratio, or bundled `CC-BY-SA` reader datasets as an adoption blocker—or if `cli/leaf/interleaf_wasm.wasm.gz` history grows past `~100 MB`—extract `src/`, `worker/`, `capture/`, `ios/`, and `src/data/*` into `dpshde/interleaf-app` (consuming published `interleaf` / `InterleafCore` packages) while keeping `dpshde/interleaf` strictly as the pure MIT format, Rust core, CLI, and SDKs repo.
- **Revisit trigger (contributor governance):** Once `>= 2` external contributors open PRs, add `CONTRIBUTING.md` and enable `main` branch protection.
