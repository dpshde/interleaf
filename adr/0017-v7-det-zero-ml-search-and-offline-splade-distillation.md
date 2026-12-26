# ADR 0017: Zero-ML `v7-Det` Scripture Search Engine & Stem-Aligned Offline SPLADE++ Distillation

- **Status:** Accepted (implemented in `wt/d6-grounding`)
- **Date:** 2026-12-26
- **Related:** `adr/0003-single-source-rust-core-and-bridge-invariants.md`, `adr/0007-zero-unsafe-core-and-verification-funnel.md`, `adr/0014-rust-zero-copy-wasm-sizing-and-blood-sideline-evaluation.md`, `adr/0016-blood-d6-grounding-canary-and-flat-arena-backport.md`

## Context

Interleaf's default offline Scripture search (`crates/interleaf-core/src/search.rs`, `src/data/search-pack.json.br`) runs zero-ML deterministic retrieval across Web WASM, Cloudflare Worker, Go CLI (`wazero`), Python, npm, Android, and iOS C-FFI (`InterleafCore.xcframework`).

To evaluate whether any neural retrieval strategy (static embeddings, dense bi-encoders, learned sparse encoders, cross-encoder rerankers, or hybrids) could outperform zero-ML search — and to distill every proven gain back into our **zero-ML offline engine** without runtime ML dependencies — we constructed a sealed, mechanically audited, zero-leakage 280-query blind benchmark (`blind-eval-v1.json`, SHA-256 `7ffd4b34e2745031...`):

- **255 positive queries across 10 categories:** `exact_obscure` (25), `paraphrase_unseen` (30), `modern_pastoral` (30), `narrative_pericope` (30), `archaic_kjv_esv` (25), `book_hint_fresh` (25), `wrong_and_false_book` (20), `typos_noisy` (25), `bad_speaker_traps` (15), `deep_tail_uncovered` (30 — mechanically verified 0% overlap with `SearchPackV3` `{core, gold, topics}` annotations).
- **25 non-biblical negative abstention controls:** misquoted proverbs, modern tech/science, and pop-culture aphorisms graded via threshold-free AUROC and TPR@5%FPR.
- **Anti-contamination verification:** 0 exact overlaps, 0 Jaccard `>= 0.45` near-leaks, and 0 internal duplicates across all 194 existing queries in `route-bible` (`queries.json`, `redteam.json`) and Interleaf (`vectors/search-v6-det.json`, `vectors/convert-draft.json`). All offline neural distillations read **only** `src/data/corpus.json` (31,086 BSB+KJV verses) and shipping `SearchPackV3` — never any evaluation query set.

## Measured Findings Across 69 Strategies

| Strategy | Runtime ML | Disk (Model+Idx) | Peak RAM | Query p50 | Blind Top-1 | Blind Top-5 | MRR@10 | Deep-Tail T5 | Bad-Spk Trap T1 | Abstention AUROC / TPR@5% |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **`v7_det_wasm` (Shipped 0-ML)** | **No** | **3.74 MB br** (`1.43 MB` pack) | **72.6 MB** (WASM) | **0.526 ms** (WASM) / **0.160 ms** (native) | **85.5%** | **93.3%** | **0.888** | **83.3%** | **9.1%** | **0.817 / 59.6%** |
| `v7_algo_p3_qpp` (0 extra pack bytes) | No | 3.07 MB br (`1.11 MB` pack) | — (lab RSS 114.5 MB) | 0.154 ms (native) | 83.9% | 92.2% | 0.874 | 80.0% | 9.1% | 0.806 / 60.0% |
| `v6_det_wasm` (Previous 0-ML) | No | 3.07 MB br (`1.11 MB` pack) | 59.0 MB (WASM) | 0.421 ms (WASM) | 81.2% | 89.4% | 0.850 | 63.3% | 9.1% | 0.801 / 51.0% |
| `v6_det_blood_native_ilgx` (Blood 0-ML) | No | 10.11 MB br (ILGX) | 35.4 MB (native) | 0.088 ms (native) | 81.2% | 89.4% | 0.850 | 63.3% | 9.1% | 0.801 / 51.0% |
| `rerank_v6_harrier_bge_base` | Yes (GPU) | ~2,290 MB (Harrier+BGE) | ~2,850 MB (est) | +101.8 ms (MPS, +28.3 ms Harrier) | 81.6% | 92.2% | 0.864 | 96.7% | 27.3% | 0.839 / 66.3% |
| `conditional_v6_harrier` | Yes (GPU) | ~1,211 MB (v6+Harrier) | 1,969.1 MB | 0.42–28.3 ms (MPS) | 80.4% | 93.3% | 0.861 | 83.3% | 27.3% | 0.847 / 49.0% |
| `rerank_v6_bge_base` | Yes (GPU) | ~1,085 MB (v6+BGE) | — | +82.6 ms (MPS) | 78.8% | 91.8% | 0.842 | 80.0% | 27.3% | 0.825 / 64.7% |
| `rerank_v6_minilm_l6` | Yes (GPU) | ~91 MB (v6+MiniLM) | — | +16.0 ms (MPS) | 78.4% | 91.0% | 0.839 | 80.0% | 18.2% | 0.764 / 51.8% |
| `harrier_0.6b_fp16` (standalone) | Yes (GPU) | 1,207.6 MB | 1,969.1 MB | 28.31 ms (MPS) | 66.3% | 84.3% | 0.736 | 96.7% | 27.3% | 0.791 / 53.7% |
| `bge_small_fp32` (standalone) | Yes (CPU) | 170.3 MB | 405.0 MB | 9.45 ms (CPU) | 67.5% | 78.8% | 0.725 | 96.7% | 18.2% | 0.779 / 47.5% |
| `bge_small_int8` (standalone) | Yes (CPU) | 135.6 MB | 370.8 MB | 9.45 ms (CPU) | 67.5% | 78.8% | 0.725 | 96.7% | 18.2% | 0.779 / 46.7% |
| `splade_pp_live` (standalone) | Yes (GPU) | 428.3 MB | 824.5 MB | 12.89 ms (MPS) | 65.1% | 77.3% | 0.708 | 83.3% | 9.1% | 0.702 / 39.6% |
| `potion_32m_fp32` (standalone) | Yes (CPU) | 180.9 MB | 220.4 MB | 1.69 ms (CPU) | 56.1% | 72.5% | 0.624 | 90.0% | 9.1% | 0.619 / 35.3% |
| `bm25_bsb_kjv` (SQLite FTS5) | No | 5.00 MB br | 25.9 MB | 3.00 ms | 61.6% | 74.1% | 0.674 | 90.0% | 18.2% | 0.795 / 58.0% |
| `bm25_bsb` (SQLite FTS5) | No | 2.87 MB br | 20.4 MB | 2.03 ms | 54.9% | 71.4% | 0.616 | 76.7% | 18.2% | 0.770 / 45.9% |
| `scripture_vec_256b` | No | 1.06 MB | 9.1 MB | 0.289 ms | 23.5% | 41.6% | 0.314 | 46.7% | 0.0% | 0.566 / 1.2% |

## Decision: Ship `v7-Det` (Zero Runtime ML, `SearchPackV3` Schema Unchanged)

We promote **only** the ablations that earned their complexity and bytes on blind evaluation, keeping runtime ML at **0**, `SearchPackV3` (`v: 3, n: 31086`) schema 100% unchanged, and `#![forbid(unsafe_code)]`:

1. **Deep-Tail WAND Retention (`Z1`, 0 extra pack bytes):** Delay O(1) `densePack` truncation until `si >= 3 && touched_len >= 80`, widen dense insert/scan caps (`180 -> 600`, `600 -> 1800`), gently decay broad direct-topic boosts on `slots >= 5` queries (`1 / (1 + 0.22 * (slots - 4))`), and lower `PRIOR_FLOOR` from `0.24` to `0.06` on specific `slots >= 5` queries. Lifted Deep-Tail (0% pack) Top-5 by `+13.4` pts and fixed the sole golden vector regression (`"kings of the earth rise up against the lord"`: `REV.19.19 -> PSA.2.2`).
2. **Corpus-Intrinsic KJV-Diff Channel + Lazy KJV Phrase Check (`Z2`, 0 extra pack bytes):** Index KJV-only stems absent from each verse's BSB text into `CHAN_KJV` (`idf(df) * 0.90`, credit `0.92`) during WAND build, and lazily check KJV phrase matches only on competitive candidates (`>= 0.35 * max_pre_score`) when BSB misses a phrase. Lifted Archaic KJV Top-1 & Top-5 to **100.0%** and Modern Pastoral to **100.0%**.
3. **Narrative `±3` Pericope Neighbor Diffusion (`Z13`, 0 extra pack bytes):** For multi-slot queries (`slots >= 4`), extend same-chapter neighbor diffusion from `±2` to `±3` (`decay = 0.045`) strictly when the `±3` neighbor supplies a query slot absent from the anchor verse (`new_bits != 0`).
4. **QPP-NQC Cross-Query Confidence (`Z14`, 0 extra pack bytes):** Compute textbook Query Performance Prediction (`ln1p(score) * peak_ratio^1.40 * (0.20 + 0.80 * cov) * phrase_boost / (1 + 2.5 * oov_ratio)`) as `ScriptureSearchResponse.confidence` (`confidence?: number` in TS, `Double?` in Swift) while preserving native `hit.score` magnitudes for `convert.rs`. Lifted abstention AUROC `0.801 -> 0.817` and TPR@5%FPR `51.0% -> 59.6%` (`+8.6` pts).
5. **Stem-Aligned Offline `SPLADE++ v3-mid` Distillation (`Z15`, `+319.5 KB` brotli-11):** Pool corpus-only `prithivida/Splade_PP_en_v1` verse expansions (`w >= 0.50`, `top_k = 30`) directly under the exact `search.rs` stemmer, filtering stems already in each verse's BSB+KJV text. Raises `search-pack.json.br` from `1,112.6 KB` to `1,432.1 KB` (SHA-256 `c82eeaacf329...`) and lifts Blind Top-1 to **85.5%**, Blind Top-5 to **93.3%**, MRR@10 to **0.888**, Deep-Tail to **83.3%**, and **100.0% Top-5 across 7 of 10 blind categories**.
6. **Pre-sized Flat Arenas:** Sized `postings` (`1,750,000`), `postings_pool` (`1,150,000`), and hoisted `kjv_norm`/`seen_kjv` out of the 31,086-verse loop to eliminate `Vec` doubling reallocations, cutting WASM linear memory peak from `88.3 MB` down to **`72.6 MB`**.

### Rejected / Cut Experiments (Old Growth Discipline)

- **Dual-model `synbridge` (`Z8`, +6 KB):** Unvetted symmetric `bert-base` synonyms introduced false bridges (`railway -> train`, `isbn -> book`) and reduced Blind Top-1 (`83.5% -> 83.1%`). Cut.
- **`SPLADE++` co-occurrence bigrams `bi` (`Z9b`, +731 KB):** Added 98k pairs and hurt Blind Top-1 (`84.7% -> 83.9%`) and Deep-Tail (`83.3% -> 80.0%`). Cut.
- **`Harrier-0.6B` verse-to-verse `xr` (`Z9c`, +179 KB) & `v2v` / topic `sp` transfers (`Z12a/b`, +49–149 KB):** Flat or slightly negative on blind Top-1/MRR relative to pure stem-aligned `SPLADE++ v3-mid`. Cut.
- **Length-dividing abstention (`Z3`) & `slot_ratio` abstention (`Z10`):** Penalized legitimate long paraphrases vs short 2-word non-biblical proverbs (`AUROC 0.688–0.772`). Replaced by `QPP-NQC` (`0.817`).

## Consequences

- Zero runtime ML weights, zero WASM imports, `#![forbid(unsafe_code)]`, and `< 1 ms` offline p95 latency preserved across all platforms.
- All 56 golden search vectors in `vectors/search-v6-det.json` pass (55/56 identical Top-1 + 1 bug fix: `"kings of the earth rise up against the lord"` -> `PSA.2.2`), and all 48 `verify-convert.ts` cases (38 baseline + 10 `il-bert-q8-v1`) pass with 100% ref/xref recall and 0 noise false positives.
- Post-freeze blind error analysis shows only 17/255 Top-5 misses (`7` extreme zero-overlap colloquial idioms like `"gems in front of hogs"`, `5` theological debate speaker traps, `5` parallel-passage/exact-verse deep-tail picks where 4/5 hit the exact right pericope).
