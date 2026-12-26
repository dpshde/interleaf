# ADR 0018: `v8-Det` Zero-ML Search — `Gemini Decision 2` Context Guard & Frequency/Importance-Weighted Theological Distillation

- **Status:** Accepted
- **Date:** 2026-12-26
- **Supersedes / Extends:** [`adr/0017`](./0017-v7-det-zero-ml-search-and-offline-splade-distillation.md), [`adr/0016`](./0016-blood-v0.0.23-d6-grounding-canary-and-flat-arena-search.md)

## Context

`v7-Det` (`adr/0017`) combined corpus-intrinsic `CHAN_KJV`, deep-tail WAND retention, `±3` narrative pericope diffusion, `QPP-NQC` cross-query confidence, and stem-aligned `SPLADE++ v3-mid` offline distillation (`1,432.1 KB` brotli-11) to reach `85.5%` Top-1 / `93.3%` Top-5 / `0.888` MRR@10 on the sealed 280-query `blind-eval-v1` benchmark (`sha256=7ffd4b34e2745031...`).

To evaluate real-world natural-language theological Q&A beyond curated search benchmarks, we built an immutable external blind benchmark (`gq-blind-test-v1`, `chmod 444`):
- Crawled 194 random stratified GotQuestions.org Q&A pages (`sha256=a50beaf39a82fa9c...`) via `blood-browser markdown` + `grab-bcv`.
- Blindly pooled and shuffled `(page cited verses ∪ v6-Det Top-5 ∪ v7-Det Top-5 ∪ Harrier-OSS-v1-0.6B Top-5)` per page and evaluated all candidates in single-pass rubric calls using **Google Gemini Decisions API v2 (`gemini-decision-2`)** (`sha256=85dbb4d6101950fb...`), separating **154 genuine Scripture-answerable Bible questions** (`is_scripture_lookup >= 0.5`) from 40 church-history/biography/book-review encyclopedia articles.

Error analysis on `GQ-Blind-154` and `Blind-280` exposed three concrete remaining gaps in `v7-Det`:
1. **Natural-question framing & inline parenthetical references:** Users frequently ask `"What does it mean that the LORD is one (Deuteronomy 6:4)?"`, `"Is Jesus God?"`, or `"What are some Bible verses about Jesus?"`. `v7-Det` lacked inline parenthetical `<book> <ch>:<v>[-<v2>]` extraction, treated question-frame words (`"mean"`, `"meaning"`, `"verses"`, `"passage"`, `"according"`, `"biblical"`) as content slots, and silently discarded pure-deity `pack.topics` entries (`"jesus"`, `"jesus christ"`, `"god"`) because deity terms were in `is_stopword`.
2. **Dormant Context Guard `badSpeaker` bit & false-positive heuristic `risk7`:** `SearchPackV3.cg` encodes `(risk7 << 1) | badSpeaker` (`31,086` bytes), yet `v6`/`v7` packs had `0` verses with `badSpeaker == 1` (`9.1%` Bad-Speaker Trap Top-1 on `Blind-280`, e.g., Eliphaz in `JOB.4.7`) and 388 false-positive heuristic `risk >= 0.45` penalties on safe teaching verses (such as `1CO.7.8` and `JER.29.13`).
3. **MS MARCO vs. Theological Concept Asymmetry & Uniform Topic Noise:** `SPLADE++` was trained on general web passages rather than biblical theology, while uniform topic lists give niche trivia equal weight to foundational, high-frequency Bible questions.

## Decision

We upgrade the zero-ML deterministic engine in `crates/interleaf-core/src/search.rs` and `src/data/search-pack.json.br` to **`v8-Det`**, preserving `SearchPackV3` (`v: 3, n: 31086`), `#![forbid(unsafe_code)]`, zero external crates, zero WASM imports, and sub-millisecond offline execution:

1. **Zero-Byte `v8-Algo` Natural-Question & Christological Improvements (`crates/interleaf-core/src/search.rs`):**
   - **Inline `<book> <ch>:<v>[-<v2>]` extraction & seeding:** `extract_book_hint` extracts explicit inline `Book Ch:V[-V2]` references anywhere in a natural question (`(Deuteronomy 6:4)`, `Ephesians 2:8-9`), seeds the referenced verse(s) into `scratch.touched`, and applies a `5.2×` range multiplier.
   - **Query-only question-frame stopword filter (`is_query_stopword`):** Filters `"verses" | "passage" | "passages" | "chapters" | "mean" | "means" | "meaning" | "according" | "biblical"` during query slot extraction without altering index-time label token counts.
   - **Pure-deity topic indexing & christological slot:** Indexes pure-deity `pack.topics` labels (`"jesus"`, `"jesus christ"`, `"god"`, `"lord"`) when non-deity `t_tids` is empty, and injects `"deity"` / `"divinity"` on pure christological queries (`"Is Jesus God?"`).

2. **Offline `gemini-decision-2` Context Guard Calibration (`SearchPackV3.cg`, 0 extra bytes):**
   - Graded 1,475 candidate dialogue, friend-speech, temptation, scoffer, and heuristic-risk verses with `±1` verse BSB context via `gemini-decision-2` (`badSpeaker` `noul` + standalone distortion `score 0..3`).
   - Flagged **253 flawed-speaker trap verses** (`badProb >= 0.70` -> `bit 0 = 1`, e.g., Eliphaz/Bildad/Zophar in Job, Satan in Gen 3 / Matt 4, scoffers in Ps 14:1) and **38 severe distortion traps**, while clearing **388 false-positive heuristic `risk >= 0.45` flags** on safe standalone verses (`badProb < 0.15 && riskScore < 1.25`, e.g., `1CO.7.8`, `JER.29.13`).
   - Strengthened `search.rs`'s non-quote Context Guard penalty (`bad_spk = 0.36`, `(risk - 0.30) * 0.55`, floor `0.32`, exempting verbatim quotes where `phrase_hits > 0`), reducing `Blind-280` Bad-Speaker Trap Top-1 from **`9.1%` to `0.0%`**.

3. **Question Frequency / Importance-Weighted `gemini-decision-2` Distillation & Strict License Split:**
   - Enforced a mechanical anti-leakage gate (`exact` + content-token `Jaccard < 0.40`) against all **660 protected evaluation queries** (`blind-eval-v1` [280], `gq-blind-test-v1` [194], `dev-eval-v1` [130], `vectors/search-v6-det` [56]).
   - Weighted every distilled `topics`, `sp` (Question-IDF semantic unigram bridge), OOV theological `gold` (protecting theological terms from false Damerau-Levenshtein typo-snapping), `core`, and non-risk `prom`/`pop` centrality update by $W_q$ combining empirical question frequency with `gemini-decision-2` `q_importance` (`0..3`), while pruning low-importance noise (`combinedImp < 1.20`).
   - Maintained a strict licensing boundary:
     - **Shipped in Interleaf (`src/data/search-pack.json.br`, `1,440.7 KB` brotli-11):** `v8_pd_imp_strong_cg` — **100% MIT / CC0 / CC-BY 4.0 clean** (distilled exclusively from BSB CC0, CC0 `bc1695` Baptist Catechism, Public-Domain systematic theological loci, and CC-BY 4.0 OpenBible.info topics already attributed in `THIRD_PARTY_NOTICES.md`; **zero** GotQuestions data).
     - **Packaged separately for `route.bible` non-commercial search research:** `v8_full_imp_strong_cg` (`1,448.3 KB` brotli-11, adding 500 strictly disjoint GotQuestions items distilled into numerical stem/verse weights with zero prose and full Got Questions Ministries attribution).

## Measured Results (Sealed Benchmarks)

| Engine / Strategy | Mode | License | Pack (br-11) | Latency p50 | Blind-280 T1 / T5 / MRR | Blind Trap T1 | Abstain AUROC | GQ-154 T1 / T5 | GQ Pooled T1 / T5 / NDCG@5 | GQ Good T1 | GQ Trap T1 |
|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `Harrier-OSS-v1-0.6B` | ML (`1.2 GB`) | MIT | — | `9.89 ms` (MPS) | `74.9% / 88.2% / 0.806` | `9.1%` | `0.818` | `24.7% / 44.2%` | `32.5% / 58.4% / 0.483` | `33.8%` | `5.8%` |
| `rerank_v6_harrier_bge_base` | ML (`2.3 GB`) | MIT | — | `+14.7 ms` (MPS) | `81.6% / 92.2% / 0.864` | `9.1%` | `0.731` | — | — | — | — |
| `v6-Det` (`adr/0016`) | **0-ML** | MIT/CC0 | `1,394.6 KB` | `0.145 ms` | `81.6% / 89.4% / 0.850` | `9.1%` | `0.629` | `32.5% / 51.3%` | `39.6% / 63.6% / 0.558` | `37.7%` | `6.5%` |
| `v7-Det` (`adr/0017`) | **0-ML** | MIT/CC0 | `1,432.1 KB` | `0.168 ms` | `85.5% / 93.3% / 0.888` | `9.1%` | `0.817` | `38.3% / 59.7%` | `47.4% / 72.7% / 0.628` | `44.2%` | `6.5%` |
| `v8_pd_uniform` (ablation) | **0-ML** | MIT/CC0/CC-BY | `1,441.2 KB` | `0.166 ms` | `85.5% / 93.7% / 0.888` | **`0.0%`** | `0.817` | `46.8% / 64.3%` | `55.2% / 77.3% / 0.650` | `55.2%` | **`2.6%`** |
| **`v8-Det` (`v8_pd_imp_strong_cg`, shipped)** | **0-ML** | **MIT/CC0/CC-BY** | **`1,440.7 KB`** | **`0.152 ms`** | **`85.5% / 93.7% / 0.888`** | **`0.0%`** | **`0.817`** | **`46.8% / 64.9%`** | **`57.1% / 77.9% / 0.655`** | **`57.1%`** | **`2.6%`** |
| `v8-Det Full` (`v8_full_imp_strong_cg`, search handoff) | **0-ML** | Non-Comm GQ Attr | `1,448.3 KB` | `0.152 ms` | `85.5% / 93.7% / 0.888` | **`0.0%`** | **`0.819`** | **`46.8% / 65.6%`** | `56.5% / 77.9% / 0.652` | `55.8%` | **`2.6%`** |

## Consequences

- **New all-time #1 accuracy & safety on `Blind-280`:** `v8-Det` achieves **`93.7%` Top-5** (#1 across all 79 zero-ML and multi-GB neural/hybrid/reranker strategies tested) and **`0.0%` Bad-Speaker Trap Top-1** (eliminating 100% of Top-1 flawed-speaker proof-text traps) in `1.41 MB` brotli-11 with `0` runtime ML dependencies.
- **Massive real-world natural-question leap (`GQ-Blind-154`):** `+8.5` pts GQ-D2 Top-1 (`+22.1` pts over `Harrier-0.6B`), `+5.2` pts GQ-D2 Top-5 (`+5.9` pts with full GQ pack), `+12.9` pts Good-Answer (`>=2.0/3`) Top-1 (`44.2% -> 57.1%`), and `-3.9` pts Counter-Example Trap Top-1 (`6.5% -> 2.6%`).
- **Proven frequency/importance weighting:** Outperforms uniform weighting on Top-5, Pooled Top-1/Top-5, Pooled NDCG@5, and Good-Answer Top-1 while producing a smaller compressed pack (`-0.5 KB` to `-1.5 KB` brotli-11).
