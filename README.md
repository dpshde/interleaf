# Interleaf

**Digital notes you can pass on.** An open-source, human-editable plain-text Bible study format (`.leaf`), zero-dependency Rust core, offline CLI/TUI, and book-style web reader.

**[Try Interleaf](https://interleaf.bible)** · **[Overview](https://interleaf.bible/landing)** · **[`.leaf` Format](https://interleaf.bible/docs/what-is-interleaf)** · **[Docs](https://interleaf.bible/docs)** · **[Spec](./SPEC.md)** · **[Constitution](./SPEC.md#constitution)** · **[Stability](./STABILITY.md)** · **[Vectors](./vectors/v0.1.json)**

![Interleaf — Digital notes you can pass on](./assets/pwa/og.png)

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

## Install CLI & Bubbletea TUI (`interleaf`)

`interleaf` works **100% offline** with any local `.leaf` file (zero account required) and optionally syncs with a remote `/v1/leaf` server.

Prebuilt binary via **[mise](https://mise.jdx.dev)** (macOS / Linux, SHA-256 verified, zero Go required):

```bash
mise use -g github:dpshde/interleaf@latest
```

Via **shell installer** (macOS / Linux, SHA-256 verified):

```bash
curl -fsSL https://raw.githubusercontent.com/dpshde/interleaf/main/scripts/install.sh | sh
```

Or build from source with Go (`CGO_ENABLED=0`):

```bash
CGO_ENABLED=0 go install github.com/dpshde/interleaf/cli/cmd/interleaf@latest
```

```bash
# Open a local .leaf file in the Bubbletea TUI (100% offline, no login needed)
interleaf study.leaf

# Add marks, margin notes, reading logs, and queries from your shell
interleaf -f study.leaf mark ROM.8.28 gold "all things work together for good" --tag providence
interleaf -f study.leaf note ROM.8.28 "Anchored in God's eternal purpose." --tag suffering
interleaf -f study.leaf log GEN.1 GEN.2 --plan "Bible in a Year"
interleaf -f study.leaf query "notes where ref in ROM.8"
interleaf -f study.leaf verify ROM.8.28

# Optional: sign in for live remote /v1/leaf sync (OAuth 2.1 PKCE or PAT)
interleaf login
interleaf --remote
interleaf pull study.leaf
interleaf push study.leaf --patch
```

---

## Libraries & Embedding

Every platform embeds the same zero-dependency Rust core rather than duplicating parser or versification logic:

| Platform | Install / Coordinate | Notes |
| --- | --- | --- |
| **Rust** | `cargo add interleaf-core` / `interleaf-import` | `std`-only, zero external crates for Part I core by default; opt into `features = ["full"]` for Part II queries, mutators, IntelliSense, and `urim-search` (`v10-Det`, zero-dep). |
| **JS / TS / WASM** | `npm i interleaf` | Zero-dependency ESM + `.d.ts` over `interleaf_wasm.wasm` for Node 18+, Bun, Deno, browsers, and Cloudflare Workers (`interleaf/wasm`). |
| **Web Component** | `npm i interleaf-embed` | `<interleaf-passage>` rendering `.leaf` over live Scripture via `interleaf` + `@faith-tools/bible-sdk` ([docs](https://interleaf.bible/docs/automate/embed)). |
| **Python** | `pip install interleaf-core` | Zero-dependency universal `py3-none-*` `ctypes` wheels (macOS arm64, Linux x86_64/aarch64, Windows x64; Python 3.9+ & PyPy). |
| **Swift / Apple** | `.package(url: "https://github.com/dpshde/interleaf", from: "0.21.1")` | Prebuilt 5-slice Apple XCFramework (`ios-arm64`, Simulator, macOS) — zero Cargo install required. |
| **Android / Kotlin** | `implementation("bible.interleaf:interleaf-android:0.21.1")` | 16 KB page-aligned 3-ABI AAR (`arm64-v8a`, `armeabi-v7a`, `x86_64`) + UTF-8 `ByteArray` JNI on Maven Central & [GitHub Releases](https://github.com/dpshde/interleaf/releases). |
| **Go** | `github.com/dpshde/interleaf/cli/leaf` | Pure Go (`CGO_ENABLED=0`) wrapper over embedded `interleaf_wasm.wasm` via `wazero`. |
| **Blood** | `blood pkg add github:dpshde/leaf-blood@v0.21.1 --name interleaf` *(or `github:dpshde/interleaf@v0.21.1 --path packages/blood --name interleaf`)* | Pure-Blood `caps: []`, `0 std.Unsafe` Part I (`v1.0-rc1`) library (native + `wasm32`), differential-verified byte-for-byte against Rust `interleaf-core`. |
| **C ABI** | `crates/interleaf-ffi/include/interleaf_ffi.h` | Zero-dependency C header backing SwiftPM, Python, Android JNI, and custom FFI hosts. |

---

## Open `.leaf` Library & Datasets

Forty-nine validated, open-licensed Bible commentaries, Church Fathers, study notes, classic hymns, historic creeds & catechisms, and the complete 66-book Treasury of Scripture Knowledge cross-reference graph (`325,305` notes, `406,610` xrefs, `8,526` chains, `0` parse errors, `0` warnings):

- **GitHub & Release Tarballs (includes 41-pack Public Domain / CC0 subset):** [`dpshde/interleaf-library`](https://github.com/dpshde/interleaf-library)
- **Hugging Face Datasets (Parquet `notes` / `xrefs` / `chains` + raw `.leaf`):** [`dpshade22/open-bible-commentaries`](https://huggingface.co/datasets/dpshade22/open-bible-commentaries)
- **Live Edge Catalog (Brotli-11 / Gzip-9):** `https://interleaf.bible/library/catalog.json`

---

## OpenAPI & MCP Access

Interleaf exposes its study surface over both **OpenAPI 3.1** and the **Model Context Protocol (MCP)**—hosted over Streamable HTTP or 100% offline over stdio:

- **OpenAPI 3.1.0 schema:** `https://account.route.bible/openapi.json` (also served at `/docs/openapi.json`)
- **Hosted Streamable HTTP MCP:** `https://account.route.bible/mcp` (OAuth 2.1 + PKCE discovery via `/.well-known/oauth-protected-resource` or Bearer PAT)
- **Offline / Local Stdio MCP:** `interleaf -f study.leaf mcp` (zero account required; pass `--remote` to proxy synced `/v1/leaf`)

Both MCP transports expose 7 tools (`leaf_summary`, `leaf_read`, `leaf_query`, `leaf_validate`, `leaf_propose`, `leaf_patch`, `leaf_put`), 3 resources (`leaf://me/study.leaf`, `leaf://me/study.json`, `leaf://me/study.md`), and 2 prompts (`study_passage`, `review_proposals`). `leaf_propose` structurally enforces `by ai:<id>` / `by tool:<id>` / `by source:<id>` or mediated `[via tool:<id>]` / `[via ai:<id>]` attribution and blocks human verification stamps.

```json
{
  "mcpServers": {
    "interleaf": {
      "url": "https://account.route.bible/mcp"
    },
    "interleaf-local": {
      "command": "interleaf",
      "args": ["-f", "/path/to/study.leaf", "mcp"]
    }
  }
}
```

### Install Agent Skill

```bash
mkdir -p ~/.agents/skills/interleaf && curl -fsSL https://raw.githubusercontent.com/dpshde/interleaf/main/skills/interleaf/SKILL.md -o ~/.agents/skills/interleaf/SKILL.md
```

---

## Repository Layout

Separated by change rate so the durable core stays small and finishable while bridges and clients evolve freely:

* **`SPEC.md` & `STABILITY.md`** — Formal two-part specification (**Part I `v1.0-rc1`** durable format + **Part II** optional rules, query & authoring extensions), all 25 diagnostic codes (`E001`–`E019`, `W001`–`W007`), and `v1.0.0` 30-year archival freeze criteria.
* **`vectors/v0.1.json`** — Self-contained, language-agnostic conformance test suite verified across Rust, TypeScript, npm, Go, Python, SwiftPM, Android, and Blood.
* **`crates/`** — Zero-external-crate (`std`-only) Rust workspace: `interleaf-core` (format, canon, parser, formatter, 3-way merge, queries, mutators), `interleaf-import` (importers & exporters), `interleaf-wasm` (WASM bridge), and `interleaf-ffi` (C ABI).
* **`packages/`** — Published SDK wrappers (`interleaf`, `interleaf-embed`, `python/`, `swift/`, `android/`, `blood/`).
* **`cli/`** — Zero-CGo Go CLI, Bubbletea TUI, stdio MCP server (`interleaf`), and importable Go package (`cli/leaf`).
* **`editors/`** — Shared TextMate grammar (`interleaf.tmLanguage.json`), VS Code extension (`vscode/`), Obsidian plugin (`obsidian/`), and GitHub Linguist kit (`linguist/`).
* **`src/`** — Local-first Web Reader (`interleaf.bible`): flowing USFM & verse-by-verse views, inline highlights, wide-margin sidenotes, offline BSB & KJV corpus, Strong's lookup, `⌘K` Omnibox, zero-server `/s#...` share links, raw `.leaf` editor, local folder/Obsidian sync, and optional live sync & GitHub backup.
* **`ios/`** — Native SwiftUI iOS reader consuming `InterleafCore.xcframework` directly via C-FFI.
* **`worker/` & `migrations/`** — Cloudflare Worker + SQLite Durable Object (`UserLeafDO`) serving `/v1/leaf`, `/openapi.json`, `/mcp`, OAuth 2.1 + PKCE, and optional one-way GitHub backup (see [`docs/workflows/self-hosting.md`](./docs/workflows/self-hosting.md)).
* **`capture/`** — Isolated stateless Cloudflare Worker (`capture.interleaf.bible`) converting voice reflections, pasted notes, Supernote `.note`, and reMarkable `.rmdoc` into verbatim `.leaf` proposals.
* **`docs/`, `examples/`, `adr/`** — Site documentation, sample `.leaf` study files, and Architecture Decision Records.

---

## Development Quickstart

### Prerequisites

- **Rust core only:** Rust `>= 1.85` (Edition 2024)
- **Web reader & full verification:** Rust `>= 1.85` with `rustup target add wasm32-unknown-unknown`, Bun, Node.js 22+, Go 1.21+, and `gzip` (optional: [`mise`](https://mise.jdx.dev/) for unified task orchestration)

```bash
# Verify only the zero-dependency Rust core & conformance vectors (no JS/WASM/Go needed)
cargo test --manifest-path crates/Cargo.toml -p interleaf-core --all-features

# Install JS dependencies & run the local web reader (builds WASM first)
bun install
bun run dev

# Build & run the `interleaf` CLI locally
bun run build:cli
./cli/bin/interleaf check examples/romans-8-study.leaf
./cli/bin/interleaf query examples/ 'artifacts where by = ai:* and verified = none group by file'

# Run the full verification suite across Web, Rust, WASM, API, Go, Python, Android JNI, Blood & editors
mise run check:all

# Preview deterministic SemVer release classification (read-only)
mise run release -- plan
```

### Importing & Exporting via `interleaf`

```bash
# Merge external exports directly into one master .leaf file with a #tag
./cli/bin/interleaf import route-bible-vault-2026-12-15.jsonl --into study.leaf
./cli/bin/interleaf import logos-notes.html --tag #logos --into study.leaf
pbpaste | ./cli/bin/interleaf import - --tag #youversion --into study.leaf

# Or emit a standalone overlay layer / collapse multiple .leaf files
./cli/bin/interleaf import cross_references.txt --from tsk --min-votes 20 --out tsk.leaf
./cli/bin/interleaf merge examples/ --tag-from-file --out all-in-one.leaf

# Export Markdown, archival HTML, CSV, JSON, Obsidian vault, or two-way local sync
./cli/bin/interleaf export examples/romans-8-study.leaf --out study.md
./cli/bin/interleaf export examples/romans-8-study.leaf --format html --out study.html
./cli/bin/interleaf export examples/romans-8-study.leaf --format csv --out study.csv
./cli/bin/interleaf export examples/romans-8-study.leaf --format json --out study.json
./cli/bin/interleaf export examples/romans-8-study.leaf --format obsidian --out ./obsidian-vault
./cli/bin/interleaf sync study.leaf ./obsidian-vault
```

---

## Contributing & Security

- **Format & language rules:** All `.leaf` parsing, `v11n: eng` canon bounds, queries, mutators, and importers live exclusively in `crates/interleaf-core` and `crates/interleaf-import` (enforced by `mise run check:v11n`).
- **Before opening a PR:** Run `bun run check` (or `cargo test --manifest-path crates/Cargo.toml --all-features` for core-only patches). Tracked git hooks are strictly opt-in (`mise run hooks:install`).
- **Security reports:** Report vulnerabilities privately via [GitHub Private Vulnerability Reporting](https://github.com/dpshde/interleaf/security/advisories/new) instead of public issues.

## License

All original Interleaf source code, specifications, crates, SDKs, and CLI are licensed under the **[MIT License](./LICENSE)**.

Optional bundled Scripture study datasets (`src/data/*`, `cli/internal/bible/bsb.dat.gz`) and fonts (`src/assets/fonts/*`, `ios/Interleaf/Resources/Fonts/*`) retain their respective upstream licenses (CC0, CC-BY, CC-BY-SA, and SIL OFL 1.1) — see **[`THIRD_PARTY_NOTICES.md`](./THIRD_PARTY_NOTICES.md)** for full attributions and license texts.
