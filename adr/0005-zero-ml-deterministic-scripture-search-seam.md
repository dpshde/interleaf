# ADR 0005: Offline Zero-ML Deterministic Scripture Search (`route.bible` `v6-Det` Seam)

- **Status:** Accepted
- **Date:** 2026-12-19
- **Commits:** `ebf5fbb`, `b7fc363`
- **Scope:** `crates/interleaf-core/src/search.rs`, `src/data/search-pack.json.br`, `public/data/search-pack.json.br`, `vectors/search-v6-det.json`, `scripts/sync-search-pack.mjs`, `scripts/verify-search.ts`, `src/core/search-client.ts`, `ios/Interleaf/`

## Context

When a reader types a natural-language phrase or half-remembered verse into the Omnibox (for example, `"valley of the shadow"`, `"no condemnation"`, or a typoed thematic query), exact substring matching over BSB/KJV misses synonyms, paraphrases, and spelling variations.

At the same time, Interleaf is designed to work offline, privately, and at zero per-query cost across Web and native iOS:
- Calling a hosted embedding or LLM API on every Omnibox keystroke adds network latency, recurring inference cost, vendor lock-in, and offline failure.
- Shipping a client-side ONNX/neural embedding model adds tens of megabytes to downloads and drains mobile battery.
- Sibling project `route.bible` already maintains a vetted, zero-ML deterministic Scripture search engine (`v6-Det`, `SearchPackV3`) covering all `31,086` verses.

## Decision

Port `route.bible`'s deterministic 0-ML `v6-Det` (`SearchPackV3`) engine directly into `crates/interleaf-core/src/search.rs` and maintain a single-command upstream sync and golden-parity seam:

1. **In-core Rust execution across Web and iOS (`crates/interleaf-core/src/search.rs`):**
   - Implement the complete `v6-Det` tokenization, synonym expansion, book-hint extraction, typo tolerance, Context-Guard disambiguation, and BM25/phrase scoring inside zero-dependency Rust (`search.rs`, ~4,025 LOC).
   - Serve the compact Brotli-11 `SearchPackV3` data pack (`src/data/search-pack.json.br`, `~1.11 MB` compressed across `31,086` verses) lazily at `/pack/search-pack.json` on Web (loaded inside a Web Worker via `src/core/search-client.ts`) and bundled offline on iOS.
   - Default unquoted Omnibox search runs `v6-Det`; quoted strings and explicit `where` clauses continue to run exact `.leaf` query semantics.

2. **One-command upstream sync & drift detection (`mise run sync:search` / `scripts/sync-search-pack.mjs`):**
   - Pull the latest `SearchPackV3` (`v=3, n=31,086`) from `../route-bible` (supporting `--local`, `--ref=<sha>`, and `--remote`), verify 100% 31,086-verse alignment against `src/data/corpus.json`, and compress to Brotli-11.
   - Execute `route.bible`'s live engine over the canonical golden probe suite (all 37 Vibe Exam queries plus typo, book-hint, and Context-Guard probes) to regenerate `vectors/search-v6-det.json`.
   - Record `engineSha256` of `route.bible`'s upstream scoring sources (`static/src/search/{v55-engine,text,synonyms}.ts`) so any upstream scoring change prints the exact `git diff` command to port cleanly into `search.rs`.

3. **Strict golden parity gate (`mise run check:search` / `scripts/verify-search.ts`):**
   - Run on every `bun run check` and CI build, requiring **100% Top-1 and Top-5 exact parity** against `vectors/search-v6-det.json`, plus out-of-order corpus seed invariance and KJV verification.

## Alternatives Considered

- **Exact substring / inverted-index search only:** Fast and tiny, but fails on paraphrases, archaic vs. modern vocabulary (`KJV` vs. `BSB`), and minor typos that readers routinely type into an Omnibox.
- **Hosted vector search / Cloudflare Workers AI embeddings:** Breaks offline-first Web/iOS parity, adds network RTT to every keystroke, sends user study queries to a remote service, and introduces ongoing compute billing.
- **Calling `route.bible`'s TypeScript engine directly on Web and re-implementing in Swift for iOS:** Violates Interleaf's single-source-of-truth Rust boundary (`ADR 0003`) and would force maintaining two diverging search implementations.

## Consequences

### Measured Outcomes
- **Parity (`scripts/verify-search.ts`, verified on every `bun run check`):** **`56/56` Top-1 exact** and **`56/56` Top-5 exact** against `route.bible`'s `v6-Det` golden suite, with out-of-order corpus seed and KJV parity verified.
- **Latency & footprint (WASM in Node/Bun):**
  - Pack size: `~1.11 MB` Brotli-11 (`src/data/search-pack.json.br`), lazy-loaded once.
  - Cold pack parse: **`~17–18 ms`**; inverted index build: **`~158–166 ms`**.
  - Query latency: **`p50 = 0.27–0.30 ms`**, **`p95 = 0.95–1.24 ms`** (sub-millisecond keystroke response, 100% offline).

### Trade-offs & Revisit Triggers
- Porting upstream `route.bible` scoring changes into Rust `search.rs` is manual when `engineSha256` changes; `sync-search-pack.mjs` makes that drift explicit and immediately testable via `vectors/search-v6-det.json`.
- **Revisit trigger:** If `route.bible` moves its canonical search engine into a shared Rust crate (`route-bible-search`), replace the manual `search.rs` port with a direct Cargo path/version dependency while keeping zero external runtime services and `vectors/search-v6-det.json` parity checks.
