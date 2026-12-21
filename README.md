# Interleaf

**An open-source, human-editable plain-text Bible study language, zero-dependency Rust core, and calm book-style web reader.**

An entire 50-year lifelong Bible study—highlights, multi-line outlines, cross-reference webs, topical chains, Strong's inductive layers, and strict provenance separating your own notes from historical sources and AI drafts—fits cleanly in **one readable, git-friendly UTF-8 text file** (~2–3 MB).

---

## Example (`.leaf`)

```text
title "Romans 8 — Life in the Spirit"
v11n eng
by human:dylan
date 2026-12-15

@ROM.8.1-2
  mark blue "no condemnation" #justification [tr BSB]
  xref -> ROM.5.1, JHN.3.18 [rel parallel, by source:tsk]
  xref -> ISA.53.5 [rel fulfills, by ai:gemini-4-neon]
  note: #justification
    - Forensic acquittal shifts Paul out of ch. 7's defeat into union with Christ.
    - "No condemnation" (G2631) answers [[ROM.5.16]].

@ISA.52.13-53.12
  note: #servant
    The Fourth Servant Song spans across the chapter break.

chain "Seed of the Woman" [rel fulfills]
  GEN.3.15 -> ISA.53.5 -> GAL.4.4 -> ROM.8.3 -> REV.12.9

rule "Spirit (G4151) in Romans 8" [by ai:gemini-4-neon]
  where ref in ROM.8 and strongs = G4151
  mark gold #pneuma
```

Notice the strict human–AI boundary: **`ai:*` artifacts are always `proposed`** until a human explicitly stamps `verified human:<id> YYYY-MM-DD`, which never erases the original `by ai:...` attribution.

---

## Repository Layout

Separated by change rate so the durable core stays small and finishable while bridges and clients evolve freely:

* **`SPEC.md`** — Formal specification split into **Part I (Core Data Format — `v1.0-rc1` freeze candidate)** and **Part II (Optional Rules, Query & Authoring Extensions)**, plus all 25 diagnostic codes (`E001`–`E019`, `W001`–`W007`) and conformance rules. See [`STABILITY.md`](./STABILITY.md) for the `v1.0.0` freeze gate and 30-year archival guarantee.
* **`vectors/v0.1.json`** — Self-contained, language-agnostic conformance test suite (`refs`, `documents`, `phraseMatches`, `queries`, and `queryFixture` covering every diagnostic code), verified across Rust (`cargo test`), TypeScript (`bun run test:vectors`), npm (`bun run test:pkg`), Go (`bun run test:go`), Python (`mise run check:python`), and SwiftPM (`mise run check:swift`).
* **`crates/`** — **Zero-external-crate (`std`-only) Rust workspace:**
  * **`crates/interleaf-core/`** — Pure format engine (`v11n: eng` 85-book table, canonical refs, parser, strict blame, formatter, canonicalizer, 3-way sync merge, 2-way mutators, and query engine). Zero external crates.
  * **`crates/interleaf-import/`** — Consumable third-party bridges: multi-format importers (`route.bible` Selah Vault v2 `.jsonl` + `/v2/bootstrap`, Markdown/Obsidian, HTML for Logos/AndBible, Olive Tree & Readwise CSV/TSV, YouVersion, TSK/OpenBible, JSON, and `stdin`/clipboard text) and zero-dependency Markdown, Obsidian vault, self-contained printable HTML, RFC 4180 CSV, and JSON exporters.
  * **`crates/interleaf-wasm/`** — Internal WASM bridge running the **single-source-of-truth Rust engine** in the browser, the Cloudflare Worker / SQLite Durable Object, the `interleaf` npm package, and the `leaf` Go CLI/library.
  * **`crates/interleaf-ffi/`** — C ABI static library (`include/interleaf_ffi.h`) exposing the exact same Rust core to native Swift/iOS/macOS and C FFI hosts.
* **`packages/interleaf/`** — **Standalone zero-dependency npm/WASM package** (`index.js`, `index.d.ts`, `interleaf_wasm.wasm`, plus `interleaf/wasm` export for Cloudflare Workers and bundlers; also mirrored at `/interleaf-core.mjs` and `/interleaf-core.d.ts`).
* **`packages/interleaf-embed/`** — **Thin consumer Web Component (`interleaf-embed`)** shipping `<interleaf-passage>` backed by `interleaf` (Rust/WASM) and `@faith-tools/bible-sdk` as peer dependencies—drop plain `.leaf` syntax into any web page with light-DOM fallback, inline marks, lazy cross-reference previews, and opt-in `editable` mode.
* **`worker/`** — Cloudflare Worker + **SQLite Durable Object (`UserLeafDO`)** running `interleaf_wasm.wasm` + donated optional `route.bible` auth layer (`DB`: `selah-vault-auth`) exposing the minimal public **`/v1/leaf`** API (`GET`/`PATCH`/`PUT`, `ETag`/`304`, `?q=` queries, `interleaf-poke-v1` Hibernatable WebSocket pokes), **OpenAPI 3.1 (`/openapi.json`)**, **Streamable HTTP MCP (`/mcp`)**, Personal Access Tokens, RFC 9728 / stateless RFC 7591 OAuth 2.1 + PKCE, and strict `leaf:propose` provenance enforcement.
* **`cli/`** — **The single zero-CGo Interleaf CLI, Bubbletea TUI, stdio MCP server (`leaf`), and importable Go library (`github.com/dpshde/interleaf/cli/leaf`)**, embedding `interleaf_wasm.wasm` via `wazero`. Works **100% offline with local `.leaf` files** (`check`, `info`, `fmt`, `query`, `merge`, `import`, `export`, `sync`, `bench`, `mark`, `note`, `log`, `xref`, `verify`, `edit`, `passage`, `leaf mcp`) and syncs seamlessly over `/v1/leaf` with browser OAuth 2.1 PKCE or Personal Access Tokens.
* **`editors/`** — Shared TextMate grammar (`interleaf.tmLanguage.json`), thin VS Code extension (`vscode/`), thin Obsidian plugin (`obsidian/`), and GitHub Linguist readiness kit (`linguist/`).
* **`src/`** — **Interleaf Web Reader** (replaceable client built on **Effect UI**, consuming `interleaf-wasm`):
  * Flowing USFM book paragraphs + optional Verse-by-Verse (`VBV`) view
  * Traditional inline paper-book highlights & wide-margin Tufte sidenotes
  * Drag-to-select contiguous verse ranges + Bear-style floating Selection Dock (true 2-way highlight toggle/replace, inline WYSIWYG composer, 1-click AI `Verify` & delete, chain hops, Strong's lookup)
  * Full offline 66-book, 1,189-chapter BSB & KJV corpus with continuous chapter scroll, Strong's lexicon & interlinear alignment, and deterministic `v6-Det` Scripture search
  * `⌘K` Omnibox with `grab-bcv` instant jumper, natural shorthand lift (`grace in romans`, `unverified ai`), single-line active-clause token bar, searchable `+ Filter` picker, 1-click **Highlight as Rule**, and **Save view** to pin any query as a reusable 2-way editable Raw scope
  * **Zero-account read-only share links (`/s#...`):** Share your full `.leaf` file or any query-filtered subsection (chapter, book, `#tag`, Strong's, or verse text search) via a self-contained compressed URL fragment — zero server storage, zero query clutter for the recipient, and an instant **Pretty / Raw `.leaf`** toggle.
  * **Zero-account migration wedge:** Drop a Logos, YouVersion, `route.bible` (`.jsonl`), Obsidian/Markdown, CSV, TSK, or `.leaf` file anywhere onto the reader to start reading locally in seconds—no login or DSL syntax required.
  * **Always-live personal `.leaf` sync (`route.bible` + Interleaf):** Sign in once with `route.bible` (OAuth 2.1 + PKCE) and your personal `.leaf` file in `UserLeafDO` stays live automatically across `route.bible` highlights, notes, reading schedules, and Interleaf over Hibernatable WebSockets—zero rooms to start or join.
  * Syntax-highlighted raw `.leaf` editor with **Chapter**, **Book**, **All**, and **Saved Query View** 2-way scopes (stored in workspace preferences without mutating `.leaf`), autocomplete, `Format`, auto-ordering (`canonical`, `chronological`, `recent`), reading font picker (`Newsreader`, `Literata`, `Sans`, `Mono`), multi-format import with choice to **merge into one file with `#tags`** or **mount as toggleable overlay layers**, **local-first `IndexedDB` storage** out of the box, **one-click export** (`.leaf`, clean Markdown `.md`, Obsidian `.md` with `[[wikilinks]]`, and portable Git `.bundle`), **zero-account Obsidian / local folder sync** (File System Access API), read-only **history log**, and **automatic one-way GitHub backup**.

### Automatic GitHub Backup (One-Way, Backup-Only)

`UserLeafDO` (via `route.bible`) is the primary source of truth for cross-device live sync. Readers who also want an automatic Git archive in their own GitHub account simply authorize with GitHub OAuth and pick a repository—Interleaf incrementally commits canonical `.leaf` changes in the background via Durable Object alarms, with zero manual sync management, pull buttons, or conflict dialogs. Versions are presented as a read-only history log. To enable GitHub OAuth on your deployed Cloudflare Worker, register a GitHub App with **only** repository permission **`Contents: Read and write`** (with *"Request user authorization (OAuth) during installation"* enabled and Callback URL set to `https://<your-domain>/`) and set these Cloudflare Worker secrets:

```bash
bunx cf workers secrets update GITHUB_CLIENT_ID --worker interleaf --type secret_text --text "<client-id>"
bunx cf workers secrets update GITHUB_CLIENT_SECRET --worker interleaf --type secret_text --text "<client-secret>"
bunx cf workers secrets update GITHUB_APP_SLUG --worker interleaf --type secret_text --text "<app-slug>"
bunx cf workers secrets update BACKUP_ENCRYPTION_KEY --worker interleaf --type secret_text --text "<random-secret>"
```

---

## Libraries & Embedding

Every platform embeds the same zero-dependency Rust core rather than duplicating parser or versification logic:

- **JavaScript / TypeScript (`npm i interleaf`):** Zero-dependency ESM + TypeScript definitions wrapping `interleaf_wasm.wasm` for Node 18+, Bun, Deno, browsers, Obsidian plugins, VS Code extensions, and Cloudflare Workers (`loadInterleaf()` or `createInterleafSync(wasmModule)` via `interleaf/wasm`).
- **Embeddable Web Component (`npm i interleaf-embed`):** Thin consumer package (`<interleaf-passage>`) rendering plain `.leaf` syntax over live Scripture via `interleaf` + `@faith-tools/bible-sdk` ([docs](https://interleaf.bible/docs/automate/embed)).
- **Swift / Apple (SwiftPM `InterleafCore`):** `.package(url: "https://github.com/dpshde/interleaf", from: "0.2.2")` — prebuilt universal 5-slice Apple XCFramework (`ios-arm64`, fat Simulator, fat macOS) with zero Cargo install.
- **Python (`interleaf-core`):** Zero-dependency universal `py3-none-*` `ctypes` wheels (macOS arm64, Linux x86_64/aarch64, Windows x64; Python 3.9+ & PyPy) attached to [GitHub Releases](https://github.com/dpshde/interleaf/releases).
- **Android / Kotlin (`bible.interleaf:interleaf-android`):** Zero-dependency 16 KB page-aligned 3-ABI AAR (`arm64-v8a`, `armeabi-v7a`, `x86_64`) + UTF-8 `ByteArray` JNI shim attached to [GitHub Releases](https://github.com/dpshde/interleaf/releases).
- **Go (`github.com/dpshde/interleaf/cli/leaf`):** Pure Go (`CGO_ENABLED=0`) wrapper over embedded `interleaf_wasm.wasm` via `wazero`, decoupled from the CLI's offline BSB corpus.
- **Rust (`crates/interleaf-core`, `crates/interleaf-import`):** `std`-only crates with zero external dependencies (`interleaf-core` ships Part I core by default; opt into `features = ["full"]` for Part II queries, mutators, IntelliSense, and search).
- **C ABI (`crates/interleaf-ffi`):** Zero-dependency C header (`crates/interleaf-ffi/include/interleaf_ffi.h`) backing SwiftPM, Python, Android JNI, and any custom FFI host.

---

## Install CLI & Bubbletea TUI (`leaf`)

`leaf` works offline with any local `.leaf` file (no account required) and optionally syncs with a remote `/v1/leaf` server.

### With `mise`

```bash
mise use -g go:github.com/dpshde/interleaf/cli/cmd/leaf@latest
```

### With `curl`

```bash
curl -fsSL https://raw.githubusercontent.com/dpshde/interleaf/main/scripts/install-leaf.sh | sh
```

### Usage (local or remote)

```bash
# Open a local .leaf file in the Bubbletea TUI (100% offline, no login needed)
leaf study.leaf

# Add marks, margin notes, reading logs, and queries from your shell
leaf -f study.leaf mark ROM.8.28 gold "all things work together for good" --tag providence
leaf -f study.leaf note ROM.8.28 "Anchored in God's eternal purpose." --tag suffering
leaf -f study.leaf log GEN.1 GEN.2 --plan "Bible in a Year"
leaf -f study.leaf query "notes where ref in ROM.8"
leaf -f study.leaf verify ROM.8.28

# Optional: sign in for live remote /v1/leaf sync (OAuth 2.1 PKCE or PAT)
leaf login
leaf --remote
leaf pull study.leaf
leaf push study.leaf --patch
```

---

## OpenAPI & MCP Access

Interleaf exposes its full study surface over both **OpenAPI 3.1** and the **Model Context Protocol (MCP)**—hosted over Streamable HTTP or 100% offline over stdio:

- **OpenAPI 3.1.0 schema:** `https://account.route.bible/openapi.json` (also served at `/docs/openapi.json`, bound to active origin, CORS `*`)
- **Hosted Streamable HTTP MCP:** `https://account.route.bible/mcp` (automatic OAuth 2.1 + PKCE discovery via `/.well-known/oauth-protected-resource` and stateless `POST /oauth/register`, or Bearer PAT)
- **Offline / Local Stdio MCP:** `leaf -f study.leaf mcp` (zero account required; pass `--remote` to proxy your synced `/v1/leaf` study)

Both MCP transports expose the same 7 tools (`leaf_summary`, `leaf_read`, `leaf_query`, `leaf_validate`, `leaf_propose`, `leaf_patch`, `leaf_put`), 3 resources (`leaf://me/study.leaf`, `leaf://me/study.json`, `leaf://me/study.md`), and 2 study prompts (`study_passage`, `review_proposals`). `leaf_propose` structurally enforces `by ai:<id>` / `by source:<id>` attribution and blocks human verification stamps even when authenticated with `leaf:write`.

```json
{
  "mcpServers": {
    "interleaf": {
      "url": "https://account.route.bible/mcp"
    },
    "interleaf-local": {
      "command": "leaf",
      "args": ["-f", "/path/to/study.leaf", "mcp"]
    }
  }
}
```

---

## Install Agent Skill

Install the official Interleaf skill into your global `~/.agents/skills/` directory with one command:

```bash
mkdir -p ~/.agents/skills/interleaf && curl -fsSL https://raw.githubusercontent.com/dpshde/interleaf/main/skills/interleaf/SKILL.md -o ~/.agents/skills/interleaf/SKILL.md
```

---

## Quickstart

```bash
# Install & run the Effect UI reader app
bun install
bun run dev

# Verify only the zero-dependency Rust core & conformance vectors (no Node/Vite/Cloudflare)
cargo test --manifest-path crates/Cargo.toml -p interleaf-core

# Run full verification across Web, Rust, WASM, /v1/leaf API, and Go CLI/TUI
mise run check:all

# Or individual mise tasks (`mise tasks` to list all)
mise run check        # TypeScript, conformance vectors, npm package, Rust tests, build, agentic checks
mise run check:all    # Full gate: Web, Rust, WASM, npm package, /v1/leaf + /mcp API, and Go CLI/library
mise run check:crates # Rust doctests + crates.io workspace dry-run (interleaf-core & interleaf-import)
mise run sync         # Keep WASM, packages/interleaf, cli/leaf, LICENSE, versions, /docs, and PWA in sync
mise run pkg:version -- 0.2.0 # Bump version in lockstep across Cargo, Cargo.lock, npm, and root workspace
mise run publish:packages     # Publish interleaf-core, interleaf-import (crates.io), and interleaf (npm)
mise run check:api    # UserLeafDO + /v1/leaf, /openapi.json, /mcp, RFC 9728/7591, PATs, WASM
mise run tui:test     # Go vet + unit tests for local .leaf engine, /v1/leaf client, MCP, and TUI
mise run mcp          # Run local/remote stdio MCP server (`mise run mcp -- ../examples/romans-8-study.leaf`)
mise run tui:install  # Install local `leaf` CLI/TUI binary into ~/.local/bin
mise run tui:cross    # Cross-compile static darwin/linux release tarballs into cli/dist/
mise run sync:agentic # Build WASM, /docs, /openapi.json, llms.txt, and standalone /interleaf-core.mjs

# Build & run the single `leaf` CLI (single-file OR multi-file/directory, powered by embedded Rust WASM)
bun run build:cli
./cli/bin/leaf check examples/romans-8-study.leaf
./cli/bin/leaf query examples/ 'artifacts where by = ai:* and verified = none group by file'

# Import from route.bible (.jsonl), Logos (.html/.txt), Olive Tree/Readwise (.csv), YouVersion, Obsidian/Markdown, TSK, JSON, or stdin (-)
# Merge directly into ONE master file with a #tag:
./cli/bin/leaf import route-bible-vault-2026-12-15.jsonl --into study.leaf
./cli/bin/leaf import logos-notes.html --tag #logos --into study.leaf
pbpaste | ./cli/bin/leaf import - --tag #youversion --into study.leaf
# Or emit a standalone overlay layer:
./cli/bin/leaf import cross_references.txt --from tsk --min-votes 20 --out tsk.leaf
# Or collapse multiple .leaf files into one canonical file tagged by filename:
./cli/bin/leaf merge examples/ --tag-from-file --out all-in-one.leaf

# Export Markdown (.md), printable heirloom HTML (.html), CSV (.csv), JSON (.json), Obsidian vault, or two-way local sync:
./cli/bin/leaf export examples/romans-8-study.leaf --out study.md
./cli/bin/leaf export examples/romans-8-study.leaf --format html --out study.html
./cli/bin/leaf export examples/romans-8-study.leaf --format csv --out study.csv
./cli/bin/leaf export examples/romans-8-study.leaf --format json --out study.json
./cli/bin/leaf export examples/romans-8-study.leaf --format obsidian --out ./obsidian-vault
./cli/bin/leaf sync study.leaf ./obsidian-vault

./cli/bin/leaf bench
```

## License

MIT
