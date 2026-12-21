# ADR 0006: Trunk-Only Production Deploys and Non-Blocking Pre-Push iOS OTA

- **Status:** Accepted (Amended by [ADR 0012](./0012-public-repo-config-boundary-and-supply-chain-hygiene.md))
- **Date:** 2026-12-19 (Amended 2026-12-21)
- **Commits:** `bb0938e`, `2e96d0f`, `8cab9df`, `709145a`, `eb22fc1`, `4aadd6a`, `571b9ee`
- **Scope:** `.githooks/pre-push`, `scripts/check-deploy-safe.mjs`, `scripts/ios-ota-bg.sh`, `scripts/ios-ship.sh`, `cloudflare.config.ts`, `package.json`, `mise.toml`, `AGENTS.md`

## Context

Interleaf is developed in trunk-based fashion on `main`, frequently with multiple parallel agent sessions operating in sibling git worktrees. Earlier workflows allowed running `cf deploy` directly from a local working directory right after (or before) `git push`, and treated iOS Ad-Hoc IPA builds as a manual, blocking step.

That setup caused three concrete production failures:
1. **Deploy race and stale chunk rotation:** Pushing to `origin/main` triggered Cloudflare Workers Builds automatically while a manual `cf deploy` ran concurrently, deploying commits out of order and rotating Vite `/assets/*` chunk hashes twice (breaking in-flight clients).
2. **Uncommitted local edits overwriting trunk:** A manual `cf deploy` from a dirty or behind worktree silently overwrote newer commits already live on `origin/main`.
3. **Stalled pushes or killed OTA builds:** Running a 2–3 minute Xcode Archive + Ad-Hoc signing + R2 upload synchronously blocked `git push`, while naive backgrounding inside a git hook died on `SIGHUP` when the parent shell exited.

When `dpshde/interleaf` opened for public contributors (`4aadd6a`, `571b9ee`), two additional boundary constraints surfaced: automatic git-hook installation via `package.json` `prepare` / `mise.toml` `[hooks] enter` silently hijacked contributor `core.hooksPath` and spawned macOS `xcodebuild` + R2 upload jobs on fork pushes, and hardcoded D1/domain/Apple Team IDs tied public configs to a single maintainer account.

## Decision

Establish a single automated production deploy path on `origin/main`, lock manual deploys behind a mechanical guard, keep deployment bindings env-driven, and gate detached iOS OTA behind explicit maintainer opt-in:

1. **Single production deploy path (`origin/main` → Cloudflare Workers Builds):**
   - Pushing to `origin/main` is the sole standard deploy path for `interleaf.bible`. Cloudflare Workers Builds injects production `INTERLEAF_*` environment variables (`INTERLEAF_DOMAINS`, `INTERLEAF_AUTH_D1_ID`, `INTERLEAF_AUTH_D1_NAME`, `INTERLEAF_OTA_R2_BUCKET`, `INTERLEAF_LIBRARY_R2_BUCKET`, `INTERLEAF_ROUTE_BIBLE_WORKER`) into env-driven `cloudflare.config.ts` and publishes the Worker and client assets automatically from trunk.
   - Manual `cf deploy` after `git push` is prohibited.

2. **Mechanical emergency-deploy guard (`scripts/check-deploy-safe.mjs`):**
   - `mise run deploy:manual` / `bun run deploy:manual` executes `scripts/check-deploy-safe.mjs` before and after asset sync and refuses to deploy unless:
     1. `git status --porcelain` is completely clean (zero modified or untracked files).
     2. `origin/main` is fetched live and `HEAD === origin/main` (neither behind, diverged, nor ahead with unpushed commits).
   - Emergency override requires an explicit human `INTERLEAF_ALLOW_UNSAFE_DEPLOY=1` flag.

3. **Opt-in git hooks & gated non-blocking iOS OTA (`.githooks/pre-push`, `scripts/ios-ota-bg.sh`):**
   - Tracked `.githooks/` installation is **strictly opt-in** via `mise run hooks:install` (never auto-installed by `bun install` or `mise` directory entry — enforced by `scripts/verify-v11n.ts`, [ADR 0012](./0012-public-repo-config-boundary-and-supply-chain-hygiene.md)).
   - When opted in, `.githooks/pre-push` runs `mise run sync:packages` and refuses the push if tracked generated artifacts (`cli/leaf/interleaf_wasm.wasm.gz`, `packages/interleaf/LICENSE`, `crates/Cargo.lock`) drifted out of date.
   - Background macOS iOS OTA triggers **only** when **all** of the following hold: (a) macOS non-CI push to `refs/heads/main`, (b) explicit opt-in `INTERLEAF_ENABLE_IOS_OTA=1` in env or gitignored `mise.local.toml`, (c) push remote URL matches `dpshde/interleaf`, (d) `INTERLEAF_SKIP_IOS_OTA != 1`, and (e) the pushed range touches iOS, Rust core, PWA icons, or iOS build scripts (`^(ios/|crates/|assets/pwa/|scripts/ios-|scripts/build-ios-|scripts/generate-ios-|scripts/version\.mjs$|package\.json$)`).
   - Signing & upload credentials (`IOS_TEAM_ID`, `IOS_BUNDLE_ID`, `IOS_PROFILE_SPECIFIER`, `IOS_OTA_R2_BUCKET`, `IOS_OTA_CF_URL`) live solely in gitignored `mise.local.toml` (copied into the detached OTA worktree by `scripts/ios-ota-bg.sh`), while tracked `ios/Interleaf.xcodeproj/project.pbxproj` stays neutral (`DEVELOPMENT_TEAM = ""`, `bible.interleaf.app`).
   - Separate data-plane publishes (`scripts/publish-library-r2.ts` → R2 bucket `interleaf-library`) upload static `.leaf` packs independently of Worker code deploys and do not race with Cloudflare Workers Builds.

## Alternatives Considered

- **Running `cf deploy` manually from every session after `git push`:** Races Cloudflare Workers Builds, doubles build work, and risks deploying dirty or behind worktrees.
- **Auto-installing `.githooks/` via `package.json` `prepare` and defaulting iOS OTA to on:** Caused silent `core.hooksPath` overrides on contributor machines and unintended background `xcodebuild` / R2 upload attempts on macOS forks. Replaced by explicit opt-in (`4aadd6a`).
- **Building iOS Ad-Hoc IPAs on GitHub Actions macOS runners:** Adds paid macOS runner minutes, Apple certificate/provisioning secret rotation in CI, and longer queue times compared to local detached builds using the maintainer's already-signed macOS toolchain and `asc`.
- **Synchronous iOS Archive inside `pre-push`:** Blocks every `git push` touching Rust/iOS for ~2–3 minutes and interrupts flow.

## Consequences

### Measured Outcomes
- **Zero manual-deploy chunk races:** `check-deploy-safe.mjs` mechanically blocks dirty/behind deploys; Cloudflare Workers Builds owns all Worker rollouts from `origin/main` using env-injected production bindings (`571b9ee`).
- **Zero contributor traps:** Cloning and running `bun install` / `bun run check` / `mise run ios:test` requires zero personal Cloudflare or Apple credentials and never modifies git hooks or spawns background Xcode builds.
- **Fast pushes with continuous maintainer iOS OTA:** `git push` returns immediately while detached `ios-ota-bg.sh` completes universal `InterleafCore.xcframework` + Ad-Hoc IPA upload in `~2–3 min`, and docs/web-only pushes skip iOS OTA in `<1s`.
- **Safe parallel worktrees:** Combined with sibling worktrees (`mise run g:wt -- add <name>`) and rebase-before-push, multiple concurrent sessions land cleanly onto `origin/main` without clobbering each other's files or deploys.

### Trade-offs & Revisit Triggers
- Detached local iOS OTA builds depend on the push originating from an opted-in, authenticated macOS workstation with Xcode and `asc` credentials; pushes from Linux/CI or web GitHub merges do not trigger an OTA upload until the next macOS push or manual `mise run ios:ota`.
- **Revisit trigger:** If contributors without local Xcode/signing access need to trigger iOS OTA builds directly from GitHub PR merges, move `mise run ios:ota` onto a macOS GitHub Actions workflow triggered by the same path filter while keeping `origin/main` as the single source of truth for both Web and iOS releases.
