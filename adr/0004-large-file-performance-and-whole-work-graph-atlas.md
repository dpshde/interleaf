# ADR 0004: Large-Scale `.leaf` Performance, Scoped Raw Editing, and Pre-Built Rust Graph Atlas

- **Status:** Accepted
- **Date:** 2026-12-19
- **Commits:** `c05c3c3`, `e4a15c0`, `0e2b984`, `5f2d0a2`, `8e6db4c`
- **Scope:** `crates/interleaf-core/src/atlas.rs`, `crates/interleaf-core/src/mutations.rs`, `crates/interleaf-wasm/src/lib.rs`, `src/core/parser.ts`, `src/extensions/graph-model.ts`, `src/extensions/graph-view.ts`, `scripts/publish-library-r2.ts`, `ios/Interleaf/`

## Context

Personal `.leaf` studies are typically `10 KB–2 MB`, but opening full Open `.leaf` Library works stresses every layer of the stack: `unfoldingword/en_tn.leaf` is `43.07 MB` (`111,206` notes), `john-calvin.leaf` is `34.24 MB` (`13,460` notes), and `keil-delitzsch.leaf` is `22.34 MB` with `81,121` inline cross-reference links.

Before these changes, opening a 30–40 MB `.leaf` file degraded both Web and iOS clients in three ways:
1. **Repeated full-document re-parsing across the WASM boundary:** Copying a 40 MB UTF-8 string across JS ↔ WASM memory on every chapter switch, scope extraction, or query stalled the UI thread.
2. **Whole-file Raw editor syntax highlighting:** Tokenizing and highlighting tens of thousands of lines upfront caused multi-second freezes or dropped highlighting completely on large commentaries.
3. **Live browser graph layout over 10k–80k links:** Running interactive force-directed layouts in JavaScript over whole-work commentaries froze the Graph View and could not render full-Bible library constellations quickly on mobile or desktop.

## Decision

Combine four complementary optimizations that keep large `.leaf` files responsive without adding external runtime dependencies or breaking plain-text `.leaf` semantics:

1. **Indexed WASM layer handles (`wasm_register_layer` / `wasm_query_layer`):**
   - For large `.leaf` sources, register the document once inside WASM linear memory keyed by content fingerprint (`ensureLayerIndexed` in `src/core/parser.ts`), keeping a bounded LRU cache of parsed layer indices in Rust.
   - Serve chapter/book/query scoped script extractions (`extractChapterScript`, `extractBookScript`, `extractScopedLeafDocument`, `extractChaptersForWorkspace`) directly from the registered Rust index without re-copying or re-parsing the 40 MB text on every chapter navigation.

2. **Windowed / lazy Raw syntax highlighting + 1-tap scoped Raw editing (`e4a15c0`, `c05c3c3`, `8e6db4c`):**
   - Highlight only the visible viewport window (plus small overscan) in the Raw `.leaf` editor on Web and iOS, restoring syntax highlighting on 35–43 MB files with constant-time scroll cost.
   - Default Raw editing to a focused scope with a **1-tap `Chapter / All` radio toggle** (`8e6db4c`) and **2-way editable saved query views** (`c05c3c3`) powered by Rust `extractScopedScript` / `spliceScopedScript`, so users edit a single chapter or query slice cleanly while edits splice losslessly back into the full `.leaf` document.

3. **Streaming single-pass Rust Graph Atlas (`crates/interleaf-core/src/atlas.rs`, `5f2d0a2`):**
   - Build multi-scale graphs (book-level, chapter-level, and bounded top-hotspot passage views capped at `DEFAULT_ATLAS_MAX_PASSAGES = 900`, `MAX_CHAPTER_EDGES = 12_000`, `MAX_PASSAGE_EDGES = 6_000`, `MAX_CHAINS_LISTED = 64`) in a single linear pass in Rust.
   - Compute deterministic, canonical-seeded 2D constellation coordinates directly in Rust (`atlas.rs`) with zero external dependencies and project them into an Obsidian-style Canvas view in `src/extensions/graph-view.ts` (including shareable links & OG previews via `e00e2eb`).

4. **Pre-built R2 Graph Atlas packs for the Open `.leaf` Library (`scripts/publish-library-r2.ts`):**
   - During `publish-library-r2.ts`, run the Rust Atlas builder over each full-work pack and publish pre-compressed Brotli-11 / Gzip-9 graph JSON alongside the `.leaf` shards on R2 (`interleaf-library`), so opening Graph View on `keil-delitzsch` (`81,121` links) or `unfoldingword` (`23,312` links) downloads a `50–85 KB` Brotli file instead of downloading and parsing `22–43 MB` of `.leaf` prose first.

## Alternatives Considered

- **Forcing users into book shards only (removing full-work `.leaf` downloads):** Breaks the portability promise of `.leaf` (users expect one downloadable `.leaf` file per commentary for offline study, CLI/MCP, and Obsidian). Keeping both per-book shards (for instant chapter mounting) and full-work `.leaf` + pre-built Atlas packs serves both workflows.
- **SQLite or IndexedDB relational mirroring of `.leaf` artifacts:** Breaks plain-text-first simplicity and creates dual-source sync bugs between database rows and `.leaf` source text. Ephemeral in-memory Rust layer indices preserve `.leaf` as the sole source of truth.
- **WebGL / GPU force simulation in browser JS for 80k edges:** Still requires downloading and parsing tens of megabytes of raw text before first frame and produces non-deterministic layouts across sessions.

## Consequences

### Measured Outcomes
- **Full-work WASM parse + Atlas build timings (from `publish-library-r2.ts`):**
  - `tyndale` (`5.11 MB`, `21,966` links): `92 ms` parse, `265 ms` Atlas build → **`79.8 KB` br11** graph pack.
  - `john-calvin` (`34.24 MB`, `13,028` links): `2,226 ms` parse, `1,079 ms` Atlas build → **`53.9 KB` br11** graph pack.
  - `keil-delitzsch` (`22.34 MB`, `81,121` links): `1,928 ms` parse, `1,003 ms` Atlas build → **`84.7 KB` br11** graph pack.
  - `unfoldingword` (`43.07 MB`, `23,312` links): `1,336 ms` parse, `1,417 ms` Atlas build → **`49.1 KB` br11** graph pack.
  - `jamieson-fausset-brown` (`9.86 MB`, `47,404` links): `587 ms` parse, `384 ms` Atlas build → **`83.5 KB` br11** graph pack.
- **Client responsiveness:** Graph View opens whole-work library constellations from a `3–85 KB` Brotli payload with zero client-side parsing of the underlying multi-megabyte `.leaf` files; Raw syntax highlighting stays active and smooth on `40+ MB` files.

### Trade-offs & Revisit Triggers
- Bounding passage-level Atlas views to `900` top hotspots (`6,000` passage edges) intentionally summarizes huge commentaries at the whole-work scale rather than plotting every verse node simultaneously; chapter- and book-scoped views still render exact local edges.
- **Revisit trigger:** If personal `.leaf` files routinely exceed ~`5 MB` (tens of thousands of personal notes) and browser WASM linear memory pressure becomes noticeable with multiple Spaces open simultaneously, reduce `MAX_INDEXED_LAYER_KEYS` or evict inactive Space layer handles on Space switch.
