# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

- **Primary users:** Serious Bible readers who mark, annotate, and cross-reference Scripture over years and decades—and want a digital Bible study they actually own and can pass on to their children, family, or another tool without losing it to a shut-down app or subscription.
- **Secondary users:** Plain-text, Obsidian/PKM, and technical readers (plus AI study agents) who want a durable, git-friendly, queryable format for lifelong Scripture study.

## Product Purpose

Interleaf is an open-source plain-text Bible study format (`.leaf`), zero-dependency Rust core (`interleaf-core`), CLI, and book-style web reader. It lets a person store an entire 50-year Bible study—highlights (`mark`), margin notes and outlines (`note` / `note:`), cross-references (`xref`), reading logs (`read`), topical chains (`chain`), and Strong's inductive rules (`rule`)—in **one readable UTF-8 text file** (~2–3 MB) that outlives every app and can be handed down like a worn paper Bible.

Success on the landing page means a first-time visitor immediately grasps *why* a single plain-text file changes digital Bible study, sees how approachable the `.leaf` syntax is even for non-programmers, feels the power of querying decades of notes, and takes action (trying/inspecting a `.leaf` file & query, importing existing notes from another app, or opening the web reader).

## Positioning

A digital Bible you can actually pass on:
- **No lock-in:** Your study never lives behind a proprietary database, account wall, or cloud subscription. Move freely between Interleaf, Obsidian, Markdown, Git, other Bible apps, or plain text. Import from YouVersion, Logos, `route.bible` (`.jsonl`), Obsidian/Markdown, CSV/Readwise, TSK/OpenBible, and JSON; export to `.leaf`, clean Markdown, Obsidian vaults, or Git `.bundle`.
- **One readable file:** 50 years of notes, highlights, reading logs, and cross-reference chains live in a single UTF-8 `.leaf` file that any text editor can open decades from now.
- **Simple, human-readable syntax:** Designed to be immediately legible even to everyday readers, not just developers—the `.leaf` file itself is the hero artifact, more distinctive than any reader UI alone.
- **Powerful query language:** Sort through decades of notes, highlights, Strong's numbers, tags, reading dates, and authors instantly without a database (`where ref in ...`, `strongs = G4151`, `by = human:...`, `group by ...`).
- **Strict human–AI provenance (supporting trust pillar):** Every file declares `by <actor>` (with optional `via <actor>` mediation). AI- or tool-authored and mediated artifacts (`by ai:*`, `by tool:*`, `via ai:*`, `via tool:*`) remain `proposed` until a human stamps `verified human:<id> YYYY-MM-DD`, never erasing original attribution—so children and future readers always know what was written by a parent versus drafted or transcribed by software.

## Operating Context

- Daily and lifelong Scripture study across translations (anchored to canonical Book–Chapter–Verse coordinates under `v11n eng`, all 85 books: 66 Protestant / 1,189 chapters + 19 Deuterocanonical / 217 chapters—never locked to one Bible translation).
- Passing down a personal study archive to children, family members, small groups, or migrating into future apps.
- Local-first by default in the web reader (`IndexedDB`, zero account required), with optional `route.bible` live sync (`UserLeafDO` as primary sync), local folder/Obsidian sync, and optional one-way automatic GitHub backup.
- Standalone `interleaf` Go CLI, Bubbletea TUI, and stdio MCP server for checking, formatting, querying, merging, importing, syncing, and exporting `.leaf` files.

## Capabilities and Constraints

- **Confirmed capabilities:**
  - Formal two-part spec (`SPEC.md`): Part I Core Data Format (`v1.0-rc1`: `mark`, `xref`, `note:`, `read`, `chain`, `#tags`, `[metadata]`, `by`/`via`/`verified`) and Part II Optional Rules, Query & Authoring Extensions (`rule`, `where` queries, `::: ... :::` draft containers & offline `convert`).
  - Zero-dependency Rust core (`interleaf-core`) compiled to WASM (`interleaf-wasm`) and C-FFI (`interleaf-ffi`) across Web, Cloudflare Worker, npm, Go, Python, SwiftPM, and Android—plus a clean-room pure-Blood Part I library (`packages/blood` / `dpshde/leaf-blood`); parses 20,000 annotations (~1.2 MB, a 50-year study archive) in ~100 ms in WASM; 85-book Paratext `v11n: eng` verse bounds (66 Protestant / 1,189 chapters + 19 Deuterocanonical / 217 chapters) validated offline.
  - Self-contained conformance test suite (`vectors/v0.1.json`) verified across Rust, TypeScript, npm, Go, Python, SwiftPM, Android, and Blood.
  - Multi-format importers (`route.bible`, YouVersion, Logos, Obsidian/Markdown, CSV/Readwise, TSK/OpenBible, JSON) and exporters (`.leaf`, Markdown, Obsidian vault, Git `.bundle`).
  - Live web reader at `/` paired with the Uncut Washi Sheet landing page at `/landing` and native SwiftUI iOS app (`ios/`).
- **Licensing & pricing:** 100% free and open-source (MIT license). No paid tier or commercial plans.
- **Terminology (from `brand/voice.md`):** Use `artifact` (not "item"/"record"), `proposed` / `verified` for AI provenance, `margin note` or `sidenote` (not "comment"/"card"), `.leaf file` (not "project"/"database").

## Brand Commitments

- **Permanent name:** Interleaf (`.leaf` file extension), named after historic interleaved Bibles bound with blank study pages between printed Scripture leaves.
- **Maintainer:** Dylan Shade (DPS Labs), MIT licensed.
- **Voice:** Calm, concrete, and durable—warm, scholarly, and direct. Respect Scripture without being stuffy, cute, gamified, or preachy. Prefer real `.leaf` artifacts and measured numbers over SaaS slogans. No decorative emojis.
- **Visual system:** Binding visual, color, typography, and component specification lives in `DESIGN.md` (`Uncut Washi Sheet` for Landing, `Paper` & `Ink` for Reader, Omnibox, Graph View, Docs, and iOS).

## Evidence on Hand

- Working `.leaf` sample files: `examples/romans-8-study.leaf`
- Specification & conformance suite: `SPEC.md`, `vectors/v0.1.json`
- Measured metrics from `README.md` / `docs/what-is-interleaf.md`: `85` validated books (`1,189` Protestant + `217` Deuterocanonical chapters under `v11n eng`), `~1–2 MB` for a 50-year study file, `20,000` annotations parsed in `~100 ms` in WASM
- Working web reader & WASM engine in `src/` and `crates/`
- Documentation in `docs/` (`quickstart.md`, `what-is-interleaf.md`, language, query, workflows, automate)
- **Absences (do not fabricate):** No customer testimonials, user counts, press quotes, reviews, or commercial pricing tiers. Any multi-decade family `.leaf` study excerpts shown for demonstration must be clearly framed/labeled as illustrative examples.

## Product Principles

1. **The file is the heirloom, not the app.** Every surface should make the `.leaf` file feel tangible, readable, and permanently owned by the reader.
2. **Syntax for everyone.** Show real `.leaf` lines and real queries cleanly enough that both an everyday Bible reader and a developer immediately grasp how simple and durable it is.
3. **Zero lock-in by proof, not promise.** Demonstrate import/export portability across apps and plain text directly.
4. **Honest provenance.** Keep human study unmistakably distinct from AI suggestions—never blur authorship.
5. **Reverent clarity over SaaS noise.** Let Scripture, real study artifacts, and quiet craft carry persuasion—never hype, gamification, or synthetic social proof.

## Accessibility & Inclusion

- WCAG AA contrast minimum (`>= 4.5:1` body text, `>= 3:1` large text) across light/dark surfaces.
- Full keyboard navigation, visible focus states, and `prefers-reduced-motion` support.
- Readable typography and comfortable measure suitable for long-form Scripture reading and older eyes as well as younger readers.
