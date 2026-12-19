# ADR 0002: Open `.leaf` Library Architecture, Spaces Model, and Native CCEL ThML Ingestion

- **Status:** Accepted
- **Date:** 2026-12-19
- **Commits:** `65e18e7`, `aaf60e7`, `2a8145a`, `2fde2cd`, `60da52e`, `2798127`
- **Scope:** `crates/interleaf-import/src/thml.rs`, `crates/interleaf-import/src/commentary.rs`, `crates/interleaf-import/src/lib.rs`, `crates/interleaf-import/tests/importers.rs`, `scripts/pipe-commentaries.ts`, `scripts/publish-library-r2.ts`, `src/core/importers.ts`, `src/core/leaf-library.ts`, `ios/Interleaf/`

## Context

Interleaf's primary job is personal plain-text Bible study in `.leaf`. Alongside personal notes, publishing high-quality, open-licensed `.leaf` editions of classic commentaries, study notes, cross-references, and historic confessions creates durable leverage for readers, researchers, and tooling — provided external works remain strictly optional and meet the same structural standards as hand-written `.leaf` files.

Building and auditing the initial 15-pack Open `.leaf` Library exposed four architectural problems:

1. **Lossy plaintext upstreams forced recurring regex cleanup:** Initial packs for John Calvin, Aquinas's *Catena Aurea*, and Martin Luther came from HelloAO's flattened 1990s SWORD plaintext dumps. Because SWORD/HelloAO stripped the original XML markup and font encodings, those dumps suffered from permanent defects that regex heuristics could only partially patch:
   - `3,500+` leaked English and Latin Scripture verse blocks printed inside margin notes.
   - `2,058` ASCII Hebrew consonant-soup OCR tokens in Calvin (`chmsym`, `svph`, `srph`) where legacy Hebrew font spans had been flattened without Unicode conversion, plus `8,206` notes cluttered with 19th-century translator footnote numbers (`[411]`), `5` Excel-mangled headings (`Exodus 13:1, 2, 16-Nov`), and Gospel Harmony verse mismatches (`@MRK.1.9-11` expounding Matthew 3:14).
   - `130` OCR-glued inline Church Father attributions in *Catena Aurea* (`...Himself?Ambrose:`).
   - `92` dead `"No Commentary on these verses is yet included"` boilerplate stubs and `45 KB` full-sermon walls in Luther (`p50 = 9.3 KB`, `p95 = 45.6 KB`).
2. **Incomplete cross-referencing and duplicate `xref` edges:** Across the 15 packs, `22,483` SWORD suffix-digit citations (`Pe2 3:13`, `Co1 15:35`, `Kg2 7:2`), `2,542` chained same-book continuations (`[[PSA.19.1-6]]; 97:11`), and `38` Roman-numeral chapter citations went unlinked; `273` broken `[[...]]` wikilinks (`184` Luther editorial comments and `89` triple-bracket `[[[REF]]` collisions) existed; and `helloao/quotingpassages` emitted `1,115` duplicate `xref` edges (`34%` of `3,247`) plus `2` failed-parse notes (`1Pet 2:9c`, `Exekiel 36:35`).
3. **Mismatched note granularity:** Calvin packed multiple verse commentaries (`1.`, `2.`, `6.`, `7.`) inside single wide pericope blocks (`@ROM.1.1-7`, `@EXO.12.24`), forcing readers of verse 7 to scroll past verses 1–6 and hiding later verses entirely.
4. **Confusing "overlay vs. open" UX:** Exposing external commentaries as permanent layers/overlays alongside personal notes blurred note ownership and produced flat, unscalable pickers on Web and iOS.

## Decision

Keep personal note-taking as the default, zero-clutter workspace, and standardize external `.leaf` library ingestion, invariants, delivery, and UI on five rules:

1. **Single-source-of-truth Rust ingestion (`crates/interleaf-import`):**
   - Implement all parsing, Paratext `v11n` reference validation, inline wikilink resolution, `xref` coalescing/deduplication, verse-text scrubbing, and XML/JSON/TSV importers strictly inside zero-dependency Rust (`crates/interleaf-import`), compiled symmetrically to WASM (`interleaf_wasm.wasm`) and native iOS C-FFI (`InterleafCore.xcframework`).
   - Never duplicate reference parsing, cleaning, or `.leaf` formatting logic in TypeScript, Swift, or Go.

2. **Prefer natively structured upstreams via one zero-dependency CCEL ThML XML importer (`thml.rs`):**
   - Rather than adding hundreds of lines of pack-specific plaintext regex workarounds, ingest CCEL's native public-domain **ThML XML** directly (`ccel.org/ccel/<author>/<work>.xml`) through a single streaming zero-dependency parser (`crates/interleaf-import/src/thml.rs`, auto-detected as format `"thml"`).
   - Use XML structure directly:
     - Anchor passages from explicit `<scripCom osisRef="Bible:...">` tags (Calvin all 45 volumes `calcom01`–`calcom45`), `<p class="scripture">` headers (Aquinas *Catena Aurea* Matthew `catena1` & Mark `catena2`), and `<p class="text">Verse N.` clause headers (Luther on Galatians `luther/galatians.xml`).
     - Preserve real UTF-8 Unicode Hebrew (`<span lang="he">`) and Greek (`<span lang="el">`) verbatim.
     - Convert explicit `<scripRef osisRef="Bible:...">` elements directly to `[[CANON.REF]]`, cleanly absorbing single surrounding brackets (`[<scripRef>...</scripRef>]` → `[[CANON.REF]]`).
     - Skip `<table>` bilingual English/Latin Scripture headers, `<note place="foot">` / `<p class="Footnote">` 19th-century translator footnotes, and backmatter `<div1 title="Indexes">` subtrees by construction.
   - For *Catena Aurea* Luke & John (which CCEL does not publish as ThML XML), retain HelloAO ingestion paired with a shared `emit_catena_father_paragraphs` splitter that separates OCR-glued inline Father attributions (`?Ambrose:`, `rChrysostom:`).

3. **Enforce uniform `.leaf` content invariants across every pack:**
   - **Zero verse-text leaks:** Structural exclusion in ThML XML (`<table>`, `<p class="scripture">`, full-verse `<p class="text">`), plus corpus-backed KJV + BSB alignment scrubbing (`scrub_entries_with_reference_verses`) for plaintext sources while exempting textual-criticism apparatus (`source:spurious`) and confessions (`creeds`).
   - **Canonical cross-referencing:** Link SWORD suffix-digit book codes (`Sa1`..`Jo3`, `Jde`, `Sol`), chained same-book `chapter:verse` continuations, canonical Roman-numeral chapter citations, and Door43 multi-ref `.md` links; unwrap non-reference editorial `[[...]]` comments and forbid `[[[` / `]]]` triple brackets; deduplicate and coalesce `quotingpassages` `xref`s by relation specificity (`quotes` > `fulfills` > `alludes` > `contrasts` > `parallel` > `see`) and symmetric `<->` endpoint order.
   - **Granularity matched to source semantics:** Split multi-verse commentaries onto their own `@BOOK.CH.V` anchors (Calvin, Luther Galatians), while keeping same-verse 1-line margin glosses (Geneva), continuous prose paragraphs, and book/chapter outlines as single `note:` blocks.
   - **Strict verification gate:** Every exported `.leaf` file must pass `parseDocument` with `0` errors / `0` warnings (`--strict`) and byte-for-byte `formatDocument` idempotency before writing.

4. **Pre-compressed R2 edge delivery (`interleaf-library`):**
   - Publish per-book shards, assembled full-work `.leaf` files, precomputed Rust Graph Atlas JSON payloads, and `catalog.json` to Cloudflare R2 via `scripts/publish-library-r2.ts`, pre-compressed with Brotli-11 text mode (`LGWIN=24`) and deterministic Gzip-9 with round-trip byte verification and SHA-256 incremental uploads.
   - Preserve stable R2 object paths (`helloao/john-calvin/{BOOK}.leaf`, `helloao/catena/{BOOK}.leaf`, `helloao/luther.leaf`) across upstream upgrades so existing Web and iOS clients upgrade transparently without broken URLs.

5. **Optional Spaces UI centered on personal study:**
   - Present external packs strictly as optional **Spaces** rather than permanent merged overlays.
   - Provide a minimal bounded quick picker (`My notes` + up to 3 MRU spaces + `All Spaces…` / `Spaces & Library…`) using native Liquid Glass `Menu` on iOS and `.spaces-quick-picker` on Web, opening one unified, searchable, auto-grouped Spaces sheet.
   - Scope `Send to My Notes` strictly to external-space artifacts, carrying canonical `[by source:...]` provenance and tags cleanly into the user's personal `.leaf` file.

## Alternatives Considered

- **Continuing regex rescue on HelloAO SWORD plaintext:** Required `939+ LOC` of Calvin-specific heuristics alone (`16-Nov` dates, `l4.` OCR, Latin dictionaries, block-paired verse peeling) across three separate bug rounds, and still could not restore deleted Hebrew Unicode (`chmsym`) or fix Harmony Gospel verse anchors.
- **Dropping Calvin, Luther, and *Catena Aurea* from the library:** Would reduce size and code, but gives up the high-leverage value of publishing clean, canonical, Unicode-accurate open `.leaf` editions of foundational commentaries once native CCEL ThML XML made publication-grade extraction simpler than plaintext cleanup.
- **Blanket-splitting all numbered/lettered paragraphs into separate `note:` blocks under the same verse:** Adds card chrome and action buttons per paragraph, breaks reading flow on continuous prose and book outlines, triples chrome on 1-line Geneva margin glosses, and still leaves wide pericope anchors (`@ROM.1.1-7`) mis-anchored.
- **Keep CTS 19th-century translator footnotes inline in Calvin:** Adds `18,147` noisy `[N]` footnote markers and ~`7 MB` of secondary 1840s editorial apparatus that interrupts Calvin's own exposition. Omitting `<note place="foot">` cleanly yields pure Calvin prose.

## Consequences

### Measured Outcomes
- **Full 15-pack Open `.leaf` Library (`interleaf-library` R2):** `376` verified `.leaf` files (`0` parse errors, `100%` formatter idempotent), shrinking from `148.53 MB` raw (`28.44 MB` br11) to **`131.80 MB` raw → `25.58 MB` Brotli-11 (`-80.6%`)**, `catalog.json = 21.0 KB` br11.
- **`john-calvin` (45 CCEL ThML volumes, 48 books):**
  - `7,256` wide pericope walls → **`13,460` exact `<scripCom>` verse-anchored notes**.
  - `41.17 MB` raw (`8.83 MB` br11) → **`34.24 MB` raw (`7.64 MB` br11)**; full-work WASM parse time dropped `3,635ms` → **`2,226ms` (`-39%`)**.
  - `2,058` ASCII Hebrew OCR tokens → **`4,685` real UTF-8 Hebrew words** (`ברא`, `אלהים`, `תוהו`) and **`1,932` real UTF-8 Greek words** (`ἀπὸ τότε`).
  - `0` Latin leaks, `0` `[N]` footnote clutter, `0` XML residue, `0` bad wikilinks across `13,028` links.
- **`catena` (Aquinas *Catena Aurea*, 4 Gospels):** `12,070` per-Father `[by source:<father>]` notes (`1.32 MB` br11), `130` → **`0` glued Father attributions**, `995` → **`1,131` crisp `[[REF]]` links**, `0` bad wikilinks.
- **`luther` (Luther on Galatians):** `10.29 MB` raw (`1.81 MB` br11, `92` dead stubs, `45 KB` sermon walls) → **`447.7 KB` raw (`121.5 KB` br11, `-93.3%`)**, `229` focused clause-anchored Galatians notes, `0` verse leaks.
- **Cross-reference corpus hygiene (all 15 packs):**
  - `217,893+` WASM-validated canonical `[[BOOK.CH.V]]` wikilinks, **`0` invalid wikilinks**, **`0` triple brackets**, **`0` leftover `.md` links**, **`0` `rc://` URIs**.
  - `quotingpassages`: `3,247` xrefs (`1,115` duplicates) + `2` failed-parse notes → **`1,376` deduplicated/coalesced xrefs (`0` duplicates, `0` notes, `6.8 KB` br11)**.
  - Creeds (4 packs): `1,550` doctrinal `chain`s and `5,627` raw proof-texts (`0` skipped, `0` duplicate chain refs).
- **Platform leverage:** The single `thml.rs` importer immediately supports additional public-domain CCEL ThML works (such as Matthew Henry `mhc1`–`mhc6` and Schaff NPNF Chrysostom/Augustine volumes) with zero additional Rust parser code.

### Trade-offs & Revisit Triggers
- **Keil & Delitzsch (`helloao/keil-delitzsch`):** Remains on HelloAO (`0 LOC` pack-specific code) because CCEL does not host a ThML XML edition; it still carries occasional Masoretic Psalm verse offsets (`41` unlinked refs rejected cleanly by `eng` v11n) and long academic sections (`p95 = 11.4 KB`).
  - **Revisit trigger:** If a clean, public-domain Unicode-Hebrew OSIS/XML edition of Keil & Delitzsch becomes available, migrate it off HelloAO onto a structured XML importer.
- **Aquinas *Catena Aurea* Luke & John:** Remain on HelloAO because CCEL publishes only Matthew (`catena1.xml`) and Mark (`catena2.xml`) as downloadable ThML XML.
  - **Revisit trigger:** If structured public-domain XML for Luke & John becomes available, switch both shards to native XML in `runCcelPipe`.
- **Calvin CTS footnotes:** Omitted by default via `<note place="foot">` skipping for readability.
  - **Revisit trigger:** If scholarly users request 19th-century CTS translator notes (Hebrew/Latin philological glosses), expose an opt-in flag in `import_thml` to append per-verse footnotes without cluttering the default reader edition.
