# Interleaf *(tentative name)*

**An agent-first, human-editable plain-text Bible study language, zero-dependency Rust core, and calm book-style Effect UI reader.**

> **Note:** `Interleaf` (`.leaf`) is a tentative working name while the v0.1 spec matures.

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
  note "The Fourth Servant Song spans across the chapter break." #servant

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

* **`SPEC.md`** — Formal v0.1 specification split into **Part I (Core Data Format)** and **Part II (Optional Rules & Query Layer)**, plus diagnostic codes and conformance rules.
* **`vectors/v0.1.json`** — Self-contained, language-agnostic conformance test suite (62 vectors + `queryFixture` across refs, cross-chapter spans, strict blame, multi-line `note:`, read logs, per-statement `[tr]`, and positive + negative queries), verified by both Rust (`cargo test`) and TypeScript (`bun run test:vectors`).
* **`crates/`** — **Zero-external-crate (`std`-only) Rust workspace:**
  * **`crates/interleaf-core/`** — Pure format engine (`v11n: eng` 1,189-chapter table, canonical refs, parser, strict blame, formatter, workspace merge/order, and corpus-free query engine). Zero external crates.
  * **`crates/interleaf-import/`** — Consumable third-party bridges (`route.bible` Selah Vault v2 `.jsonl` + `/v2/bootstrap`, Markdown/Obsidian, CSV/TSV/Readwise, YouVersion, Logos, TSK/OpenBible, JSON) emitting Part I `.leaf` files.
  * **`crates/interleaf-cli/`** — Thin standalone `interleaf` binary (`check`, `fmt`, `info`, `query`, `merge`, `import`, `bench`).
  * **`crates/interleaf-wasm/`** — Zero-dep WASM bridge exposing the Rust formatter and importers directly to browser and JS hosts (single source of truth).
* **`editors/interleaf.tmLanguage.json`** — TextMate syntax grammar for VS Code, Shiki, Obsidian, and docs sites.
* **`src/`** — **Interleaf Web Reader** (replaceable client built on **Effect UI**, consuming `interleaf-wasm`):
  * Flowing USFM book paragraphs + optional Verse-by-Verse (`VBV`) view
  * Traditional inline paper-book highlights & wide-margin Tufte sidenotes
  * Drag-to-select contiguous verse ranges + Bear-style floating Selection Dock (true 2-way highlight toggle/replace, inline WYSIWYG composer, 1-click AI `Verify` & delete, chain hops, Strong's lookup)
  * Infinite scroll across 32 consecutive BSB & KJV chapters (`Romans 1–16`, `Genesis 1–3`, `Psalms 23 & 50–52`, `Isaiah 52–54`, `John 1–3`, `Galatians 4–5`, `Revelation 12`)
  * `⌘K` Omnibox with `grab-bcv` instant jumper, natural shorthand lift (`grace in romans`, `unverified ai`), single-line active-clause token bar, searchable `+ Filter` picker, and 1-click **Highlight as Rule**
  * Syntax-highlighted raw `.leaf` drawer with autocomplete, `Format`, auto-ordering (`canonical`, `chronological`, `recent`, `date-added`, `date-modified`), reading font picker (`Newsreader`, `Literata`, `Sans`, `Mono`), multi-format import (`route.bible` `.jsonl`, `.leaf`, Obsidian/Markdown, YouVersion, Logos, CSV, TSK, JSON) with choice to **merge into one file with `#tags`** or **mount as toggleable overlay layers**, `.leaf` export, **Single-Repo GitHub Sync** (browser-direct `api.github.com` sync + `IndexedDB` offline cache + automatic 3-way semantic `.leaf` merge + stateless Worker OAuth), local **Git commit history + restore**, and zero-dependency **full Git repository export (`.bundle`)** (`git clone interleaf-study.bundle my-study`)

### Optional 1-Click GitHub App OAuth (Zero Database)

Fine-grained single-repo GitHub tokens (`Contents: Read & Write`) work out of the box with zero server configuration. To enable 1-click **Connect GitHub** installation on your deployed Cloudflare Worker, register a GitHub App with **only** repository permission **`Contents: Read and write`** (with *"Request user authorization (OAuth) during installation"* enabled and Callback URL set to `https://<your-domain>/`) and set three Cloudflare Worker secrets:

```bash
bunx cf workers secrets update GITHUB_CLIENT_ID --worker interleaf --type secret_text --text "<client-id>"
bunx cf workers secrets update GITHUB_CLIENT_SECRET --worker interleaf --type secret_text --text "<client-secret>"
bunx cf workers secrets update GITHUB_APP_SLUG --worker interleaf --type secret_text --text "<app-slug>"
```

Interleaf's Worker remains 100% stateless—it only exchanges and refreshes GitHub OAuth codes, while every `.leaf` read and commit goes directly from the reader's browser to their own private repository.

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

# Run full verification (TypeScript + WASM + conformance vectors + Rust workspace + production build + agentic checks)
bun run check

# Build & run the zero-dependency Rust CLI (single-file OR multi-file/directory)
bun run build:cli
./crates/target/release/interleaf check examples/romans-8-study.leaf
./crates/target/release/interleaf query examples/ 'artifacts where by = ai:* and verified = none group by file'

# Import from route.bible (.jsonl), YouVersion, Logos, Obsidian/Markdown, CSV/Readwise, TSK/OpenBible, or JSON
# Merge directly into ONE master file with a #tag:
./crates/target/release/interleaf import route-bible-vault-2026-12-15.jsonl --into study.leaf
./crates/target/release/interleaf import export.json --tag #youversion --into study.leaf
# Or emit a standalone overlay layer:
./crates/target/release/interleaf import cross_references.txt --from tsk --min-votes 20 --out tsk.leaf
# Or collapse multiple .leaf files into one canonical file tagged by filename:
./crates/target/release/interleaf merge examples/ --tag-from-file --out all-in-one.leaf

./crates/target/release/interleaf bench
```

## License

MIT
