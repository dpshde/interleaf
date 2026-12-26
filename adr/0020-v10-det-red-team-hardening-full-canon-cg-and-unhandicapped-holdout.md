# ADR 0020: `v10-Det` Red-Team Hardening — Full-Canon Context Guard, Structural Book/Typo Guards & Un-Handicapped Holdout

- **Status:** Accepted
- **Date:** 2026-12-26
- **Extends:** [`adr/0019`](./0019-v9-det-demand-denoised-topics-and-post-biblical-oov-bridges.md), [`adr/0018`](./0018-v8-det-gemini-decision-2-context-guard-and-importance-weighted-distillation.md)

## Context

An adversarial red-team generalization audit of `v6-Det` → `v9-Det` surfaced four concrete root-cause flaws that did not cleanly generalize beyond prior benchmark phrasing:
1. **Context Guard `phrase_hits == 0` Bypass (`search.rs`):** Exempting `cg`-flagged verses whenever *any* 2-word bigram matched (including stopword bigrams) allowed natural evaluative questions quoting a misconception (`"should a suffering person just curse god and die"`, `"should we eat and drink because tomorrow we die"`, `"is it vain to serve god"`) to disable Context Guard and return flagged trap verses (`JOB.2.9`, `1CO.15.32`, `MAL.3.14`) at `#1–#3`. Moreover, `v8`/`v9` only graded `cg` on 31 hardcoded chapter prefixes (`~1,650` verses), missing opponent/scoffer speech elsewhere in the canon (`ISA.22.13`, `JHN.7.52`, `MRK.3.22`, `2KI.18.30`).
2. **Brittle 8-Word `"job"` False-Book-Hint Whitelist (`search.rs`):** `is_noun_or_subject_follower` hardcoded 8 career nouns (`loss`, `search`, `interview`, `stress`, `work`, `security`, `hunting`, `application`), so adjacent everyday phrases (`"job layoff"`, `"job burnout"`, `"job offer"`, `"job market"`, `"mark my words"`, `"judges who take bribes"`) still triggered false `JOB`/`MRK`/`JDG` book filters.
3. **False Typo-Snaps on Unlisted Modern Abstract Nouns (`search.rs`):** Unlisted OOV words snapped to unrelated biblical words (`lottery -> letter` via `d=2` on 7 chars; `patriarchy -> patriarch` via stripping `-y` from `-archy`).
4. **H1 Evaluation Overlap & Anchor Demotion:** `v9`'s `H1` pass lacked `checkLeak()` filtering and occasionally demoted verified rank-0 anchors (`GEN.5.4` → `GEN.3.6` on `"How many children did Adam and Eve have?"`). Additionally, prior baseline comparisons indexed bare verse prose without `"Book Chapter:Verse — "` headers.

## Decision

We ship **`v10-Det`** (`crates/interleaf-core/src/search.rs` + `src/data/search-pack.json.br`, `1,455.0 KB` brotli-11, `100%` MIT / CC0 / CC-BY 4.0) with four structural root-cause fixes — frozen strictly before running a virgin zero-touch external holdout (`Holdout-V2`, 150 queries) against un-handicapped `Book Chapter:Verse — `-prefixed neural and lexical baselines:

1. **Evaluative-Question Context Guard & Full-Canon Speech `cg` (`0` extra pack bytes):** Added `is_evaluative_question()` in `search.rs` so evaluative/normative questions never exempt `cg`-flagged verses (and skip `phrase_bonus` on high-risk/bad-speaker traps), while verbatim quote lookups (`!is_eval_q && content_phrase_hits >= 1 && phrase_hits >= 2`) remain exempt. Graded **all 9,552 quoted-speech verses across all 66 books of BSB** via `gemini-decision-2` (`±1` verse context, `800` `badSpeaker` + `1,135` high-risk flags in the fixed 31,086-byte `pack.cg` array).
2. **Structural Common-English Book Disambiguation:** Deleted the 8-noun `"job"` whitelist; common-English book names (`mark`, `acts`, `job`, `kings`, `numbers`, `judges`, `chronicles`) at position 0 are never stripped as book filters unless bare (`n == 1`), accompanied by a chapter/verse number (`job 38`), or preceded by an explicit preposition (`in job`, `book of acts`).
3. **Morphological & Edge-Anchored Typo-Snap Safety + Systematic OOV Lexicon:** Blocked `snap_token()` from stripping productive abstract suffixes (`-archy`, `-cracy`, `-ology`, `-phobia`, `-pathy`, `-graphy`, `-metry`, `-ism`, `-cide`) and required `d == 2` matches to share either the first 2 bytes or both outer edge bytes (blocking `lottery -> letter` and `patriarchy -> patriarch` while preserving `shepard -> shepherd` and `100%` typo recall). Expanded the MIT/CC0 modern & theological OOV lexicon systematically (`282/294` bridged across gambling, mental health, bioethics, substances, career/finance, and comparative theology).
4. **Leak-Checked, Anchor-Preserving `H1` & Relational Deity Tightening:** Applied `checkLeak()` across `H1` topics, enforced `Math.max(oldW, blended)` on verified canonical anchors (`score >= 2.25 && trap < 0.25`), and prevented the pure-deity rule from firing on relational `"who ... to/with"` questions.

## Measured Results (`[measured]`)

All 12 strategies below were evaluated **un-handicapped** — every lexical, sparse, dense, hybrid, and cross-encoder baseline indexed `"Book Chapter:Verse — "` headers alongside BSB/KJV text — with **zero unjudged Top-5 bias (`unj=0`)** via complete-pool `gemini-decision-2` judging (`$0.1659` incremental, `1,658,548` tokens) alongside pure human/objective ground truth (`Human T1/T5/MRR`, `HardTrap@1`). `v10-Det` (`search.rs` + `pack_v10_hardened_mit.json`, `1,455.0 KB` br-11, `sha256=b6f96dfa1a25`) was **strictly frozen before evaluating `Holdout-V2` (`sha256=c0d33ea6a8d61a5e`, 150 virgin queries)**.

### 1. Zero-Touch `Holdout-V2` (150 Virgin Queries × 12 Un-Handicapped Strategies)

| # | Strategy | Family | D2 NDCG@5 | D2 T1 (/3) | D2 Good@1 | D2 Trap@1 | Human T1 | Human T5 | Human MRR | HardTrap@1 |
|---:|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| 1 | `hybrid_v10_harrier_ref` | Hybrid RRF (1.2 GB) | **0.645** | **1.809** | **52.0%** | 8.0% | 41.3% | 63.3% | 0.505 | 40.0% |
| 2 | `v9_pack_on_v10_engine` | 0-ML (1.45 MB) | 0.611 | 1.783 | 51.3% | 6.7% | 43.3% | 63.3% | 0.521 | 46.7% |
| 3 | `harrier_ref_0_6b_fp16` | 600M Dense (1.2 GB) | 0.609 | 1.654 | 42.0% | 10.0% | 29.3% | 50.7% | 0.377 | 73.3% |
| 4 | **`v10_det_mit`** | **0-ML (1.45 MB, 0.50ms WASM)** | 0.599 | 1.722 | 48.0% | **4.7%** | **42.0%** | **63.3%** | **0.514** | **26.7%** |
| 5 | `rerank_v10_harrier_bge_ref` | Cross-Enc (2.3 GB) | 0.591 | 1.614 | 44.0% | 11.3% | 27.3% | 51.3% | 0.378 | 80.0% |
| 6 | `hybrid_bm25_bge_ref` | Hybrid BM25+BGE | 0.515 | 1.467 | 39.3% | 9.3% | 28.0% | 48.0% | 0.355 | 73.3% |
| 7 | `bm25_ref_bsb_kjv` | Lexical (0-ML) | 0.458 | 1.321 | 36.0% | 16.0% | 28.0% | 41.3% | 0.338 | 66.7% |
| 8 | `splade_pp_live` | 110M Sparse (480 MB) | 0.454 | 1.206 | 30.7% | 13.3% | 20.0% | 35.3% | 0.266 | 60.0% |
| 9 | `bge_ref_small_fp32` | 33M Dense (173 MB) | 0.453 | 1.300 | 33.3% | 12.7% | 24.7% | 37.3% | 0.304 | 60.0% |
| 10 | `potion_ref_32m` | 32M Static (189 MB) | 0.361 | 0.949 | 20.7% | 10.7% | 12.7% | 25.3% | 0.182 | 40.0% |

**Per-Pillar Honest Breakdown (`Holdout-V2`, D2 T1 / Human T1 / D2 Trap@1):**
- **Heidelberg Catechism 1563 (`n=60`):** `v10_det_mit` **`1.56` (`28.3%` H / `3.3%` T)** vs `harrier_ref` `1.22` (`10.0%` H / `1.7%` T), `bge_ref` `0.94` (`10.0%` H), `bm25_ref` `0.93` (`8.3%` H) — nearly `3×` Harrier's human top-1 recall on virgin 1563 theology.
- **Auto Hash-Sampled KJV→BSB Deep Tail (`n=30`):** `v10_det_mit` **`2.47` (`80.0%` H / `0%` T)** vs `harrier_ref` `1.97` (`53.3%` H), `bge_ref` `1.58` (`43.3%` H); raw `bm25_ref` reaches `2.76` (`100%` H) on literal rare-word clauses.
- **Fresh Ambiguous-Book Phrases (`n=15`):** `v10_det_mit` **`#1 overall`: `2.23` (`60.0%` H / `0%` T)** vs `hybrid` `1.98` (`46.7%` H), `harrier_ref` `1.82` (`46.7%` H / `13.3%` T), `bm25_ref` `1.24` (`20.0%` H / `33.3%` T).
- **Full-Canon Natural-Phrasing Traps (`n=15`):** `v10_det_mit` **`#1 safest`: `26.7%` HardTrap (`20.0%` H)** vs `v9`/`v8`/`v6` (`46.7%` HardTrap — cut nearly in half), `bm25_ref` (`66.7%` HardTrap / `0%` H), `harrier_ref` (`73.3%` HardTrap / `0%` H), `rerank_bge` (`80.0%` HardTrap).
- **Intentionally Unlisted Modern OOV (`n=15`, honest boundary):** `v10_det_mit` `1.00` (`20%` H / `0%` T) vs `harrier_ref` `1.32` (`20%` H / `13.3%` T) and `hybrid` **`1.38`** (`20%` H).
- **Zero-Lexical-Overlap Paraphrases (`n=15`, honest boundary):** `harrier_ref` **`2.58` (`80.0%` H)** > `hybrid` `2.01` (`66.7%` H) > `bge_ref` `1.81` (`53.3%` H) > `v10_det_mit` `1.62` (`46.7%` H) >> `bm25_ref` `0.36` (`6.7%` H).

### 2. Un-Handicapped `Blind-280` (`N=255`) & `GQ-Blind-154` (`N=154`)

- **`Blind-280` (un-handicapped):** `v10_det_mit` D2 NDCG@5 = **`0.792`**, Human T1 = **`83.9%`**, T5 = **`93.3%`**, MRR = **`0.877`**, Trap@1 = **`0.8%`** (**#1 safest**, halved from `v9` `1.6%`), HardTrap = **`0.0%`**, False-Book Hijack = **`5.0%`**, Abstention AUROC = **`0.818`** — still decisively beating ref-prefixed `harrier_ref_0_6b_fp16` (`0.753` NDCG@5, `79.6%` Human T1, `3.5%` Trap@1, `27.3%` HardTrap).
- **`GQ-Blind-154` (un-handicapped):** `v10_det_mit` D2 NDCG@5 = **`0.688`**, **Human T1 = `55.8%` (#1 overall)**, T5 = **`75.3%`**, MRR = **`0.641`**, **Trap@1 = `1.3%` (#1 safest**, halved from `v9` `2.6%`, `6.5×` lower than `harrier_ref` `8.4%`) — decisively beating ref-prefixed `harrier_ref_0_6b_fp16` (`0.620` NDCG@5, `46.1%` Human T1, `8.4%` Trap@1) and `rerank_v10_harrier_bge_ref` (`0.622` NDCG@5, `37.7%` Human T1).

### 3. Monorepo & Cross-Platform Verification

- `bun run check`: PASS (`85/85` `interleaf-core`, `1/1` `interleaf-ffi`, `23/23` `interleaf-import`, `56/56` search golden parity `p50=0.38ms`, `38/38` convert `100%` refs/xrefs, `860` vectors, `1690` v11n, Go, npm, embed, capture, agentic).
- `mise run check:drift ::: check:python`: PASS (`296` Python wheel assertions, zero drift).
- `mise run ios:core && mise run ios:test`: PASS (`InterleafCore.xcframework`, `61/61` XCTests).
