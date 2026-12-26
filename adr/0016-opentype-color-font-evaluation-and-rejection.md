# ADR 0016: Deterministic OpenType Color Font (`Interleaf Mono`) Evaluation and Rejection

- **Status:** Accepted
- **Date:** 2026-12-25
- **Related:** Reinforces [ADR 0003](./0003-single-source-rust-core-and-bridge-invariants.md), [ADR 0008](./0008-zero-dead-code-hygiene-and-mechanical-anti-drift-guards.md), and [ADR 0012](./0012-public-repo-config-boundary-and-supply-chain-hygiene.md)
- **Scope:** Evaluated in isolated worktree (`wt/leaf-font`, dropped); no font compiler or binary artifacts retained in `dpshde/interleaf`

## Context

Inspired by zero-JavaScript OpenType syntax-highlighting and scripture fonts (Geist Mono Highlight, `bible-font`), we evaluated building **`Interleaf Mono`** — a deterministic OpenType `COLR v0` + `CPAL v1` + `GSUB` color font for `.leaf`, compiled from our bundled `HelixMono-{Regular,Medium,SemiBold}.ttf` outlines (SIL Open Font License 1.1) and Interleaf's single-source WASM 85-book Paratext `v11n:eng` catalog (`packages/interleaf/index.js`).

To measure real limits instead of guessing, we built and verified two complete prototypes end-to-end across HarfBuzz (`uharfbuzz`), macOS CoreText, Safari/WebKit, and live keystroke-by-keystroke Chromium/Blink (Helium CDP):

1. **Strict 1-to-1 `.leaf` syntax + `v11n:eng` + live diagnostics prototype:** Every input codepoint mapped 1-to-1 to a visible monospace cell — Part I/II syntax coloring across dual light/dark `CPAL v1` palettes (`DESIGN.md` §3 WCAG AA+ tokens), full 85-book Paratext `v11n:eng` chapter/verse/range `E004` crimson underlines, live `E005` (`verified ai/tool/source/group/rule:*`), `E011` (invalid `mark` style), and `E019` (invalid calendar dates) diagnostics, plus Chromium `<textarea>` live-typing fixes.
2. **Full fuzzy auto-capture prototype:** Layered a minimized zero-width traveling-cursor `GSUB` DAG over `53,138` repeat-squeezed Bible book spellings (`2,966` DAG states, `6,930` edges) and `GDEF` Mark (`IgnoreMarks`) repeat-stutter collapsing so inputs like `philllipppians 4 11-13`, `1st corrrrinthians 13:4`, and `@GEN 13 12` visually snapped to `PHP.4.11-13`, `1CO.13.4`, and `@GEN.13.12` with live `E004` verse-bounds checking and zero JavaScript.

## Decision

1. **Do not ship or maintain `Interleaf Mono` (strict 1-to-1 or fuzzy) inside `dpshde/interleaf`.** Drop the Python OpenType compiler, verification harness, generated `.ttf`/`.woff2` binaries, and prototype branch completely.
2. **Keep `.leaf` syntax highlighting, validation, canonicalization, and authoring ergonomics in single-source `crates/interleaf-core` ([ADR 0003](./0003-single-source-rust-core-and-bridge-invariants.md)) and native host editors** (Web, native iOS, CLI, VS Code, Obsidian), continuing to ship plain `Helix Mono` as the monospace typeface.
3. **Never perform fuzzy reference snapping in a read-only font shaper.** Any forgiving reference resolution must rewrite real buffer bytes and position the editor caret inside the editor/IntelliSense layer.

## Why OpenType Color Fonts Fail for Production `.leaf`

1. **Hard read-only shaper boundary:** OpenType `GSUB`/`GPOS`/`COLR` is strictly a read-only visual shaper. It cannot mutate the underlying text buffer, insert missing `@` anchor sigils, canonicalize saved bytes, intercept `Enter`/`Tab`, or place the OS/browser caret at the next IntelliSense action slot (e.g., `@PHP.4.11-13\n  |`, `mark gold "|"`).
2. **Plain-text honesty and caret-stepping contradiction (fuzzy build):** Hiding characters to display `philllipppians 4 11-13` as `PHP.4.11-13` makes invalid `.leaf` bytes on disk look canonical on screen. Collapsing 14 typed characters into 3 visible cells leaves 11 invisible zero-width glyphs in the backspace and arrow-key path, degrading editing ergonomics.
3. **Zero reach across real `.leaf` hosts vs. permanent cross-shaper upkeep:** Every real `.leaf` editing surface (Web Reader, native iOS app, VS Code, Obsidian, CLI) already has native syntax highlighting, diagnostics, and completion backed by `interleaf-core` or TextMate grammars. Plain apps with no plugin system (TextEdit, Apple Notes) are not meaningful `.leaf` authoring targets, and many terminal emulators ignore `COLR v0` palettes on ordinary ASCII glyphs. Paying `+65.0–122.5 KB` WOFF2, `1,873–2,616` LoC of Python `fontTools`/`uharfbuzz` compiler tooling, and perpetual Blink/WebKit/HarfBuzz shaper maintenance solely to decorate small plain inputs fails the cost/value bar and introduces a second canon/grammar compilation surface outside Rust ([ADR 0003](./0003-single-source-rust-core-and-bridge-invariants.md), [ADR 0008](./0008-zero-dead-code-hygiene-and-mechanical-anti-drift-guards.md)).

## Measured Prototype Metrics & Technical Findings

### 1. Prototype Size, Table Complexity, and Verification Coverage

| Metric | Strict 1-to-1 Build (`5f6a087`, dropped) | Fuzzy 53k-Spelling Build (`514a72c`, dropped) |
|---|---:|---:|
| **Compiled TTF size** | `258,424 B` (`252.4 KB`) | `550,520 B` (`537.6 KB`) |
| **Compiled WOFF2 size** | `66,572 B` (`65.0 KB`) | `125,452 B` (`122.5 KB`) |
| **Glyph count** | `3,382` | `6,246` |
| **`GSUB` lookups** | `538` | `3,776` |
| **`GPOS` table bytes** | `0 B` | `110 B` (`hidden_space` `-600` kern) |
| **Color tables** | `COLR v0` + `CPAL v1` (`2` palettes, `13` slots) | `COLR v0` + `CPAL v1` (`2` palettes, `13` slots) |
| **Fuzzy DAG size** | — | `53,138` spellings, `2,966` states, `6,930` edges |
| **Python compiler + verifier LoC** | `1,445` + `428` (`1,873` total) | `2,142` + `474` (`2,616` total) |
| **Verified coverage** | `7,880/7,880` `v11n:eng` bounds, `160` valid `vectors/v0.1.json` lines, `41/41` CoreText parity | `55/55` fuzzy/diag cases, `7,880/7,880` `v11n:eng` bounds, `160` valid vectors, `41/41` CoreText parity, live Helium CDP |

### 2. Cross-Engine Shaper Constraints Discovered

Recording these directly so future font experiments never spend time rediscovering them:

- **Chromium/Blink `LayoutNG` `ShapeResult` incremental re-shape stall:** Partial prefixes typed live (`@G`, `@GEN.`) carried `HB_GLYPH_FLAG_UNSAFE_TO_BREAK == 0`, causing Blink `<textarea>` to reuse cached `@` shapes and leave `@GEN ` or `.12` uncolored until Enter or blur. Fixing this required a line-scoped self-identity contextual pass (`pass7_live_reshape`) matching every non-`.notdef` glyph so HarfBuzz marks `UNSAFE_TO_BREAK = 1` within the active line while `\n → .notdef` preserves caching across other lines.
- **Chromium `<textarea>` `white-space: pre-wrap` indent split and shadow-DOM `U+00A0` (`NBSP`):** Unlike `<pre>`, Blink splits leading indentation spaces in `<textarea>` into a separate shaping run from the following token and emits `U+00A0` (`uni00A0`) on consecutive typed spaces. Live-typed indented statements (`  mark gold`, `  read 2026-13-45`) stayed uncolored until adding `pass0_norm_nbsp` (`sub uni00A0 by space`) plus start-of-run guards in `pass3_pos_keywords` (narrowed to avoid false `E011` underlines on soft-wrapped prose like `mark the date.`).
- **WebKit/Safari `spaceWidth` cluster padding and `GDEF` Mark zeroing:** Attaching zero-width glyphs to `U+0020` via `MultipleSubst` causes WebKit to inject `+600` advance padding. Collapsing spaces inside snapped multi-word books required a `600`-unit `hidden_space` glyph paired with a `GPOS` `kern` lookup (`pos hidden_zero' -600 hidden_space`), while repeat-stutter collapsing relied on HarfBuzz zeroing `GDEF` Mark glyph advances under `IgnoreMarks`.

### 3. English Prose Collision Boundary (235k-Word Dictionary Audit)

Auditing Damerau-Levenshtein `<= 1` Bible book typo generation against a 235k-word English dictionary established concrete safety bounds applicable to any future fuzzy reference matcher:

- Allowing substitutions, deletions, or insertions on 4-letter book names produces severe prose collisions (`like → LUK`, `june → JUD`, `mary → MRK`, `sons → SNG`, `join → JHN`, `1 the → 1TH`, `1 per → 1PE`).
- Safe prose-free matching required: (1) restricting 4-letter books to adjacent transpositions only (`jhon → JHN`), (2) allowing deletions/substitutions/insertions only on `len >= 5` (`tail >= 4`) with word-initial characters and numeric ordinals fixed, (3) accepting only unique single-book winners, (4) excluding ambiguous 2-letter bare words (`is`, `am`, `so`, `he`), and (5) blocking 16 remaining English collisions (`either`, `guest`, `relation`, `palm`, `hose`, `hosed`, `mica`, `ether`, `duet`, `dank`, `dang`, `gest`, `snog`, `susan`, `1 per`, `2 per`).

### 4. Core Rust IntelliSense Sizing Comparison (Also Dropped)

For comparison, implementing repeat-tolerant fuzzy book resolution directly in safe zero-dependency Rust (`crates/interleaf-core/src/refs.rs` + `intellisense/`) measured `+248` lines in `refs.rs` and `+2,066 B` gzipped WASM (`877,943 B` → `880,009 B`) while rewriting honest bytes and placing the caret for actions across every platform. That prototype commit (`a37d54c`) was also dropped with the experiment branch to keep trunk minimal, confirming that if forgiving fuzzy snapping is ever wanted, the single-source Rust core is an order of magnitude smaller and cleaner than an OpenType font.

## Alternatives Considered

- **Ship the `122.5 KB` fuzzy `Interleaf Mono` font in production:** Rejected. Visually hides invalid bytes on disk, degrades backspace/arrow caret movement, and requires `2,616` LoC of Python OpenType tooling plus cross-browser shaper maintenance.
- **Ship only the `65.0 KB` strict 1-to-1 `Interleaf Mono` font for Landing / docs inputs:** Rejected. Paying `+65.0 KB` WOFF2, `1,873` LoC of Python compiler/verifier code, OFL font mirroring, and ongoing Blink/WebKit shaper upkeep solely for two small inputs already handled by `highlightLeaf` and plain `Helix Mono` fails the cost/value bar.
- **Keep `Interleaf Mono` as an optional package inside this monorepo:** Rejected. Adds a Python `fontTools`/`uharfbuzz` build surface and drift checks to CI for an artifact with no production host need.

## Consequences

- **Zero added weight or upkeep:** No font binaries, Python OpenType build dependencies, or browser shaper workarounds enter `dpshde/interleaf` or its CI/release surface.
- **Single-source clarity preserved:** [ADR 0003](./0003-single-source-rust-core-and-bridge-invariants.md) and [ADR 0008](./0008-zero-dead-code-hygiene-and-mechanical-anti-drift-guards.md) stay strict; `Helix Mono` remains the sole bundled monospace typeface.

## Revisit Triggers

1. **Zero-JS third-party editable embeds:** Reconsider an OpenType `.leaf` color font only if Interleaf ever needs live syntax highlighting inside third-party editable `<textarea>` surfaces where JavaScript is strictly forbidden. If triggered, build **only** a strict 1-to-1 font (`0 B` `GPOS`, never character-hiding fuzzy substitution) and include the Chromium `pass0_norm_nbsp` and `pass7_live_reshape` barriers documented above.
2. **Standalone typography demo:** If we ever want to publish the zero-JS 53k-spelling fuzzy OpenType proof-of-concept as an external article or showcase, build it in a separate frozen standalone repository completely outside `dpshde/interleaf`.
3. **Forgiving fuzzy reference authoring:** If users request stutter- and typo-tolerant reference completion (`philllipppians 4 11-13` → `@PHP.4.11-13\n  |`), implement it once inside `crates/interleaf-core/src/{refs.rs,intellisense/}` using the 235k-dictionary prose-collision rules above so every client rewrites honest bytes and positions the caret natively.
