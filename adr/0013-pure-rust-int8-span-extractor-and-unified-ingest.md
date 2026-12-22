# ADR 0013: Pure-Rust `int8` Span Extractor (`il-bert-q8-v1`) and Unified Ingest Consolidation

- **Status:** Accepted
- **Date:** 2026-12-22
- **Related:** Extends [ADR 0003](./0003-single-source-rust-core-and-bridge-invariants.md), [ADR 0005](./0005-zero-ml-deterministic-scripture-search-seam.md), [ADR 0007](./0007-zero-unsafe-core-and-verification-funnel.md), [ADR 0009](./0009-bounded-execution-and-wasm-artifact-contract.md), [ADR 0010](./0010-provenance-mediation-via-and-tool-actors.md), and [ADR 0011](./0011-fenced-draft-blocks-and-offline-convert.md)
- **Scope:** `crates/interleaf-core/src/extract.rs`, `crates/interleaf-core/src/convert.rs`, `crates/interleaf-core/src/bridge.rs`, `crates/interleaf-wasm/src/lib.rs`, `crates/interleaf-ffi/src/lib.rs`, `crates/interleaf-ffi/include/interleaf_ffi.h`, `src/data/extract-pack.json.br`, `src/core/wasm-bridge.ts`, `src/demo-provider.ts`, `packages/{interleaf,python,swift,android}/`, `ios/Interleaf/Core/InterleafFFI.swift`, `cli/leaf/doc.go`, `capture/src/core/{bsb-grounding.ts,offline-search.ts,verbatim.ts}`, `capture/src/ui/main.ts`, `capture/worker/{index.ts,email-ingest.ts,pipeline.ts}`, `capture/scripts/try-email.ts`, `worker/user-leaf.ts`, `worker/auth/clients.ts`, `scripts/verify-convert.ts`

## Context

By December 2026, three parallel ingest paths had grown inside Interleaf to turn messy study notes (reMarkable exports, Supernote ink, voice transcripts, forwarded emails, and raw `:::` blocks) into structured `.leaf` syntax without rewriting the user's words:

1. **Reader offline `:::` Convert (`crates/interleaf-core/src/convert.rs`, ADR 0011):** Pure-Rust heuristic splitting + 31k-verse `v6-Det` search. Great for zero-cost offline conversion, but rule-only heuristics struggled on two real-world failure modes:
   - **Non-Scripture clutter under an active reference** (e.g., `"Buy coffee filters after church"` or `"Sent from my reMarkable"` sitting directly under `Romans 8:1`) silently attached as Bible notes.
   - **Unmarked paraphrases and unpunctuated voice run-ons** lacked structural clause/thought boundaries and role discrimination (when a user paraphrases a verse without writing `cf.`, they almost always mean a cross-reference `xref`, not a duplicated note).
2. **Capture offline + AI routing (`capture/src/core/{bsb-grounding.ts,offline-search.ts,verbatim.ts}` + `capture/worker/ai-router.ts`):** Re-implemented `~584` lines of TypeScript routing heuristics (IDF + synonym BM25 BSB grounding, chapter-scoped `v6-Det` refinement, paraphrase-as-xref detection, inline allusion splitting, and fallback state machine) alongside Cloudflare Workers AI (`Gemma 4 26B` zero-prose JSON routing) — drifting from `crates/interleaf-core/src/convert.rs` and violating ADR 0003's single-source Rust invariant.
3. **Stateless Email-to-.leaf ingest (`capture/worker/email-ingest.ts`, `worker/user-leaf.ts`):** Introduced per-user Base32 capability addresses (`in1.<uid>.<secret>@in.<domain>`) with `postal-mime`, shared `routeAndCompileCapture`, and `UserLeafDO` `applyLeafFragmentPatch` (`Idempotency-Key` dedup + Rust `validateProposalWasm` rejecting forged `verified` lines). Without an on-device extractor, text-only offline emails still depended on either cloud Gemma 4 26B or a dumb fallback that kept `"Buy coffee filters after church"` attached to `Romans 8:1`.

Meanwhile, sending every plain-text note to a 26B cloud LLM was massive overkill for a bounded sequence-labeling problem: we do **not** want a model to rewrite prose — only to tag verbatim byte spans (`commentary | paraphrase | ref_cue | date_meta | noise`), detect clause/thought/topic borders on unpunctuated transcripts, and classify cross-reference relations (`see | quotes | alludes | fulfills | parallel | contrasts`), letting `v6-Det` resolve exact verses and Rust stitch untouched source bytes into `.leaf`.

## Decision

Consolidate all four text-ingest surfaces (**Reader `:::`**, **Browser Capture**, **Worker `/api/capture/*`**, and **Email-to-.leaf**) onto **one single-source Rust extraction & routing core** built from two complementary layers — keeping cloud AI strictly separated for multimodal perception (handwriting Vision OCR, Whisper STT) and opt-in LLM refinement:

### 1. Tiny Pure-Rust `int8` Span Extractor (`il-bert-q8-v1`, `v2.1`)
- **Architecture:** 4-layer bidirectional Transformer encoder (`d_model=160`, `4` heads, `d_ff=448`, `1.89M` parameters, `8,192` WordPiece-style vocab with explicit `[NL]` newline token, `128`-token sliding windows with `24`-token overlap stride) with four lightweight token-level heads:
  1. `role` (5 classes): `commentary`, `paraphrase`, `ref_cue`, `date_meta`, `noise`
  2. `border` (4 classes): `none`, `clause`, `thought`, `topic`
  3. `continues_prev` (binary continuation logit across line wraps / clauses)
  4. `xref_rel` (6 classes): `see`, `quotes`, `alludes`, `fulfills`, `parallel`, `contrasts`
- **Zero-dependency, zero-`unsafe` Rust runtime (`crates/interleaf-core/src/extract.rs`, `1,220` lines):** Implements tokenization, symmetric per-row `int8` quantized MatMul, LayerNorm, GELU, RoPE/positional attention, sliding-window overlap merging (including exact end-token border averaging and real `xref_rel_logits` pooling), temperature-calibrated softmax (`T_role=1.05`, `T_border=0.95`), and strict UTF-8 byte-offset span projection inside `crates/interleaf-core` with `0` external crates and `#![forbid(unsafe_code)]`.
- **Zero-mutation guarantee:** `extract_spans` returns **only byte offsets and discrete labels** (`byteStart`, `byteEnd`, `role`, `roleConf`, `borderAfter`, `continuesPrev`, `xrefRel`). It is structurally incapable of generating or altering user prose.
- **Frozen artifact & distribution:** Quantized weights are tracked once at `src/data/extract-pack.json.br` (`2,012,579 B` / `1.92 MiB` Brotli-11 from `2,799,081 B` raw JSON), published at `/pack/extract-pack.json` with `encodeBody: "manual"` Brotli passthrough (`worker/index.ts`), and loaded lazily via `loadExtractPack` across Web, iOS (`InterleafCore.xcframework`), CLI, and SDKs (`packages/{interleaf,python,swift,android}`).
- **Text-only modality boundary:** `il-bert-q8-v1` is strictly text-only (`extract_spans(text)`). PDFs, scans, handwriting images, and audio stay cleanly upstream of the text boundary (browser PP-OCRv6 / Supernote RTR / reMarkable text / Whisper STT / Gemma 4 26B Vision OCR).

### 2. Red-Team Hardening & Training Data Hygiene (`v1` → `v2.1`)
Before freezing `il-bert-q8-v1`, an adversarial red-team audit of the `v1` Colab T4 training pipeline uncovered and fixed **7 ML/data bugs and 2 Rust inference bugs**:
1. **`[NL]` shortcut leakage:** In `v1`, every `[NL]` token had `border > 0` (`100%` shortcut). Fixed via `12%` mid-sentence hard-wrap injection (`(is_nl=True, border=0): 1,143` verified in smoke check).
2. **Commentary dataset contamination:** `open-bible-commentaries` contained verbatim KJV/BSB verse quotations and `unfoldingword` translation notes. Fixed by excluding `unfoldingword`, filtering archaic/ref-bearing sentences, and scrubbing `5,119` inline 5-gram verse overlaps against all `31,086` BSB+KJV verses.
3. **Casual 1st-person reflection drop (`go_emotions` poisoning):** `v1` sourced negative `noise` examples from Reddit `go_emotions`, causing `v1` to drop casual personal Bible reflections (`"Wait, I never realized Paul is quoting Genesis here..."`) as `noise`. Fixed by removing `go_emotions` from `noise`, adding `48` train / `16` val casual 1st-person study reflections to `commentary`, adding a `standalone_commentary` synthetic family, rebalancing loss weights (`role=[1.10, 1.0, 1.15, 1.20, 1.00]`, `border=[1.0, 3.0, 3.6, 4.0]`, `rel=[1.0, 1.4, 0.70, 2.4, 1.2, 1.6]`, plus `0.25 * loss_false_drop` penalty on `commentary → noise`), and adding a corpus-backed `line_echoes_active_scope` guard in Rust `convert.rs`.
4. **Template/split hygiene & disjoint calibration:** Split `sections`, `NOTEBOOK_TITLES`, `SUBJECTS`, and `STUDY_OPENERS` cleanly between train and val (`0 / 1,074` line overlap), fit temperature scaling (`T_role=1.05`, `T_border=0.95`) strictly on `val[:1000]`, and evaluated on untouched `val[1000:]` (`5,000` docs) plus a blind 48-case real-world stress suite (`OOD-32` + `Blind-16` written after training).
5. **Rust sliding-window & conversion parity fixes:** Fixed window-boundary end-token border averaging and `xref_rel_logits` pooling in `extract.rs`; fixed multi-line note indentation, `extract_date_from_meta_text`, and `Commentary` non-elision in `convert.rs`.

### 3. Single-Source Rust `plan_capture` Collapsing Convert, Capture, and Email
- Added `plan_capture` (`crates/interleaf-core/src/convert.rs`) + `SearchEngineCache::plan_capture_json` (`bridge.rs`), symmetrically exported across **all 8 host targets**:
  - WASM: `wasm_plan_capture` (`crates/interleaf-wasm`)
  - C-FFI & header: `interleaf_plan_capture` (`crates/interleaf-ffi`, `include/interleaf_ffi.h`)
  - Web: `planCaptureWasm` (`src/core/wasm-bridge.ts`)
  - npm: `engine.planCapture(...)` (`packages/interleaf/{index.js,index.d.ts}`)
  - Python: `plan_capture` (`packages/python/interleaf_core/__init__.py`)
  - SwiftPM & iOS: `planCaptureJSON` (`packages/swift/Sources/InterleafCore/InterleafCore.swift`, `ios/Interleaf/Core/InterleafFFI.swift`)
  - Android JNI: `planCapture` / `planCaptureJson` (`packages/android/jni/interleaf_jni.c`, `InterleafCore.kt`)
  - Go CLI: `PlanCaptureJSON` (`cli/leaf/doc.go`)
- **Why `plan_capture` exists alongside `convert_draft_blocks`:** Reader `convert_draft_blocks` leaves unmatched clutter inside `:::` fences (`W007` warnings) so users can rescue text inline inside a `.leaf` editor. Capture & Email require strictly zero-prose per-span routing decisions (`header | note | xref | filter`, passing `assertZeroProsePlan`) with **zero `:::` fences** so `compileAndVerifyCapture` can cryptographically verify SHA-256 0-byte identity and `UserLeafDO`'s `validateProposalWasm` accepts the resulting `.leaf` fragment directly. Both functions live in `crates/interleaf-core/src/convert.rs` and share the exact same `il-bert-q8-v1`, `v6-Det`, `split_inline_allusion`, `line_echoes_active_scope`, and `extract_date_from_meta_text` primitives.
- **Capture TypeScript collapse (`−584` net lines across 3 core files):**
  - `capture/src/core/bsb-grounding.ts` (`447 → 167` lines, `−280`): deleted duplicate TS IDF/synonym BM25 grounder (`groundSpanOfflineToBsbVerse`, `STOPWORDS`, `SYNONYM_GROUPS`, `buildVerseIndex`, `scoreTokensAgainstVerses`); retains only BSB chapter target expansion & `/data/bsb/<BOOK>.json` fetching.
  - `capture/src/core/offline-search.ts` (`527 → 311` lines, `−216`): deleted duplicate TS `applyOfflineSearchToPlan` heuristics; delegates directly to `searchEngine.planCapture(...)`, and accepts a pre-compiled `WebAssembly.Module` in `createOfflineSearchEngine` for Cloudflare Workers `workerd` compatibility.
  - `capture/src/core/verbatim.ts` (`542 → 454` lines, `−88`): replaced the 140-line `buildDeterministicFallbackPlan` router with a thin `engine.planCapture(...)` wrapper sharing `buildCapturePlanSpans`.
  - `capture/src/ui/main.ts`: updated `needsFullBibleSearch` so any unreferenced note span triggers the client-side `il-bert-q8-v1` + `v6-Det` pass (ensuring clutter under explicit verses like `Romans 8:1` is filtered in Browser Capture too).

### 4. Stateless Email-to-.leaf & Edge Memory Boundary
- **Email-to-.leaf (`capture/worker/email-ingest.ts`, `worker/user-leaf.ts`, `worker/auth/clients.ts`):**
  - Per-user revocable Base32 RFC 5321 capability tokens (`in1.<uid>.<secret>@in.<domain>`, 56 chars `<= 64`, case-insensitive, supports `+tag` subaddressing and `#subject` tags).
  - `postal-mime` parses plain text, HTML (cleaned of signatures, reply tails, Outlook dividers, inline signature logos), PNG/JPEG attachments (Gemma 4 26B Vision OCR), and audio attachments (Whisper STT), while honestly returning `unsupported` for PDFs.
  - All email notes route through the single shared `routeAndCompileCapture` pipeline (`capture/worker/pipeline.ts`) and merge into `UserLeafDO` via `applyLeafFragmentPatch` (`Idempotency-Key` dedup, strictly `proposed` `via` mediation, Rust `validateProposalWasm` blocking forged `verified` lines with `403`).
- **Cloudflare Worker memory boundary (`128 MB` isolate limit):**
  - Measurements (`bun` + `interleaf_wasm.wasm`) show `il-bert-q8-v1` alone uses `9.25 MB` WASM linear memory (`30.4 ms` cold load, `26.6 ms` per 5-span capture), whereas loading the full `31,086`-verse corpus + lazy `v6-Det` WAND inverted index grows WASM linear memory to `71.13 MB` (`26.4 ms` warm).
  - Therefore, **Browser Capture, Reader, iOS, CLI, and local `capture:email-try`** load all three packs (`corpus-web.ilpack` + `search-pack.json` + `extract-pack.json`) for `$0` 31k-verse offline routing + clutter filtering, while the **production Cloudflare Capture Worker** stays lean (`1.19 MB` base WASM + on-demand chapter BSB fetch + Workers AI for Vision OCR / Whisper STT / zero-prose routing, never loading the `71 MB` WAND index alongside up to `15 MB` inbound MIME payloads).

## Alternatives Considered

1. **Keep using Gemma 4 26B (Cloudflare Workers AI) for all text routing:** Rejected as default for text notes because it requires network connectivity, authentication, rate-limiting, and cloud inference cost for a bounded tagging task that `il-bert-q8-v1` + `v6-Det` handles offline in `~26 ms` at `$0` with zero prose generation risk. Kept strictly for handwriting Vision OCR, Whisper STT, and signed-in opt-in refinement.
2. **Train a small multimodal VLM (images/PDFs → `.leaf`):** Rejected under Old Growth analysis. A `2 MB` model cannot read cursive handwriting or multi-column scans; bundling a usable VLM requires `500 MB–4 GB` of weights, GPU inference, and continuous drift maintenance. Keeping `il-bert-q8-v1` strictly text-only preserves the `1.92 MiB` pack, `0`-dependency Rust core, and clean upstream OCR/STT seam.
3. **Run ONNX Runtime Web / `ort-wasm` (`14.8 MB` WASM) or candle/burn for `il-bert-q8-v1`:** Rejected because it would either violate `crates/interleaf-core`'s zero-dependency / `#![forbid(unsafe_code)]` / `< 2 MiB` gzipped WASM contract (ADR 0007, ADR 0009) or split inference across JS/Swift/Python runtimes. Hand-written `std`-only `int8` inference in `extract.rs` adds only `~20 KiB` gzipped WASM and runs identically across all 8 host targets.
4. **Route Capture & Email directly through `convert_draft_blocks`:** Rejected because `convert_draft_blocks` preserves unmatched text inside `:::` fences (`W007`), which `UserLeafDO`'s `validateProposalWasm` structurally rejects. Sharing Rust primitives via `plan_capture` preserves both the `:::` inline-rescue UX in Reader and the zero-fence SHA-256 proof contract in Capture/Email.

## Consequences

### Measured Outcomes
- **Training cost (Colab T4):** `0.42 CU` total across `v1`, `v2`, and `v2.1` (`2509.67 → 2509.25 CU`, `0` residual sessions); frozen artifact requires zero ongoing GPU spend or retraining loop.
- **Artifact footprint & parity:**
  - `src/data/extract-pack.json.br`: `2,012,579 B` (`1.92 MiB` Brotli-11 from `2,799,081 B` raw JSON), `1,887,120` params.
  - `src/core/interleaf_wasm.wasm`: `3,556,569 B` (`3.39 MiB` raw), `1,138,109 B` (`1.09 MiB` gzipped), `0` external crates, `#![forbid(unsafe_code)]`.
  - Numerical parity: `5e-6` max PyTorch-vs-NumPy logit diff; `3/3` bit-exact Rust-vs-reference parity vectors.
- **Accuracy (`v2.1` frozen):**
  - Untouched `5,000`-doc HF `val_eval`: `val_loss = 1.0082` (down from `1.1545`), `role_acc = 89.82%`, `comm_f1 = 89.30%`, `noise_f1 = 90.29%`, `comm_to_noise = 3.73%`, `split_f1 = 86.43%`.
  - Live WASM `1,000`-doc (`31,030`-word) cross-domain confusion matrix (`v1 → v2.1`): `commentary` F1 `81.9% → 92.4%` (`comm→noise` cut `6.2×` from `1,688 → 271`), `paraphrase` F1 `91.2% → 93.8%` (`para→noise` `77 → 2`), `noise` F1 `83.1% → 94.9%` (precision `71.7% → 94.0%`), `ref_cue` `99.8%`, `date_meta` `99.7%`, `thought` border F1 `82.8% → 86.7%`, `topic` border F1 `81.5% → 87.9%`.
  - Unseen 48-case real-world stress suite (`OOD-32` + `Blind-16` written after training): `0-ML` `27/48 (56.3%)`, `v1` `44/48 (91.7%)`, **`v2.1` `47/48 (97.9%)` including `16/16 (100%)` on `Blind-16`**.
- **Runtime latency & memory (WASM on Apple Silicon / Bun):**
  - `extract_spans` scaling: cold pack load `26.6 ms`; `20w = 16.3 ms`, `60w = 47.2 ms`, `120w = 100.6 ms`, `180w = 185.6 ms`, `300w = 339.1 ms` (sliding-window, zero truncation).
  - `plan_capture` (5-span mixed reMarkable note): `il-bert-q8-v1` only = `9.25 MB` WASM linear RAM / `26.6 ms`; full 31k-verse `corpus + v6-Det + il-bert-q8-v1` = `71.13 MB` WASM linear RAM / `26.4 ms` warm (`186.2 ms` first call including lazy WAND build).
- **Codebase consolidation:**
  - Deleted `584` net lines of duplicated TypeScript routing across `capture/src/core/{bsb-grounding.ts,offline-search.ts,verbatim.ts}` (`1,516 → 932` lines).
  - All `52/52` Capture tests (`461` assertions) and `mise run capture:email-try -- --once` pass end-to-end against live `UserLeafDO` with `100%` SHA-256 0-byte mutation proofs.

### Trade-offs & Revisit Triggers
- **Fixed English/Biblical vocabulary & frozen weights:** `il-bert-q8-v1` is English-primary (`8,192` vocab). Non-English study notes degrade gracefully to `v6-Det` / explicit-ref rules or optional cloud AI without mutating text.
- **Revisit trigger (Edge `il-bert-q8-v1` without full corpus):** Because `il-bert-q8-v1` alone fits in `9.25 MB` WASM linear RAM (`30.4 ms` load, `26.6 ms` inference), if text-only inbound email volume makes Workers AI routing cost or latency material, hydrate **only** `/pack/extract-pack.json` (skipping the `71 MB` 31k-verse WAND index) inside the Capture Worker so explicit-ref text emails filter clutter at `$0` on the edge while staying well inside the `128 MB` Worker isolate ceiling.
- **Revisit trigger (`v3` model refresh):** Only retrain if real-world user feedback surfaces a repeatable failure class (e.g., new e-ink export template noise or multilingual study notes) that cannot be solved cleanly by deterministic guards in `convert.rs`.
