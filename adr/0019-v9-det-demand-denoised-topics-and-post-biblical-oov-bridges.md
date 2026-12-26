# ADR 0019: `v9-Det` Unified MIT/CC0/CC-BY Search Pack — Demand-Denoised Topics & Post-Biblical OOV Bridges

- **Status:** Accepted
- **Date:** 2026-12-26
- **Extends:** [`adr/0018`](./0018-v8-det-gemini-decision-2-context-guard-and-importance-weighted-distillation.md), [`adr/0017`](./0017-v7-det-zero-ml-search-and-offline-splade-distillation.md)

## Context

Empirical ablations on `v8-Det` (`adr/0018`) revealed three first-principles findings:
1. **Zero engine code changes needed (`search.rs` is at CORE):** Six further engine heuristics (`P1a` pure-deity label gating, `P1b` Jesus subject weighting, `P2` inline pericope `+1..+2` seeding, `P3` `"I AM"` phrase injection, `P4` rare-term neighbor diffusion guards, and `P5` skipping typo-snap for `pack.sp` tokens) all measured flat or regressive on `Blind-280` and `GQ-Blind-154`.
2. **Demand-weighted denoising of OpenBible's existing `pack.topics` beats maintaining a separate non-commercial Q&A pack:** OpenBible's `topic-scores.txt` column 3 normalizes percentages to `100` per topic, giving trivial topics equal weight to foundational concepts while leaving noisy crowd upvotes in top slots. Abstracting real-world Bible Q&A corpora into a pure **topic demand histogram** and using Google `gemini-decision-2` offline to prune `2,371` noisy/trap crowd postings across the top `750` highest-demand OpenBible topics improved `Blind-280` Non-Biblical Abstention AUROC (`0.817 -> 0.824`, beating `1.2 GB` `Harrier-OSS-v1-0.6B`'s `0.818`), lifted `TPR@5%FPR` (`60.0% -> 62.0%`), and dropped peak RAM (`-2.8 MB`) while staying 100% `MIT / CC0 / CC-BY 4.0` clean.
3. **Post-biblical theological & modern-ethics OOV vocabulary cliff:** Single-word modern/theological concepts absent from BSB (`misogyny`, `cessationism`, `poker`, `cloning`, `exclusivism`, `complementarianism`, `theodicy`) previously returned empty results (`[]`) or triggered false Damerau-Levenshtein typo-snapping (`poker -> power`, `cloning -> closing`), because zero-shot dense retrieval missed their canonical biblical proof-texts before `gemini-decision-2` could judge them.

## Decision

We freeze `crates/interleaf-core/src/search.rs` at `v8-Det` (`CORE`) and upgrade `src/data/search-pack.json.br` to **one single universal `MIT / CC0 / CC-BY 4.0` `v9-Det` pack** (`1,450.1 KB` brotli-11, shared identically across Interleaf Web, iOS, CLI, SDKs, and `route.bible`, eliminating the need for any separate non-commercial pack fork):

1. **Demand-Weighted OpenBible Topic Denoising (`H1`):** Reranked the top `714` highest-demand existing OpenBible topics with `gemini-decision-2` (`0.52` OpenBible anchor preservation + `0.48` demand-weighted `Decision-2` score, capping newly added verses at `130`), pruning `2,371` noisy or trap crowd postings.
2. **Principle-Expanded Post-Biblical OOV Concept Bridges (`161` of `167` concepts verified by `gemini-decision-2`, `$0.0474`):** Paired each post-biblical theological, apologetic, and ethical concept with plain biblical expansion terms during offline candidate pooling (`Harrier-0.6B ∪ v8-Det`), graded every candidate verse with `gemini-decision-2`, and compiled verified bridges into `topics`, `sp`, and OOV `gold` (`+85` topics, `+388` OOV `gold` entries protecting terms from false typo-snapping).
3. **Cross-Translation Hebrew *kûn* (`H3559`) Synonym Bridge (`pack.syn`):** Added `["establish", "establishes", "established", "determine", "determines", "determined", "direct", "directs", "directeth"]` so ESV/NIV paraphrases (`"establishes his steps"`, `PRO.16.9`, `PSA.37.23`) match BSB (`"determines"`) and KJV (`"directeth"`) directly without relying on noisy crowd-topic bleed (`38/38` `100.0%` offline `convert` ref & xref recall).

## Measured Results (`[measured]`)

- **Artifact & Runtime:** `1,450.1 KB` brotli-11 (`+9.4 KB` vs `v8-Det`), `0.158–0.207 ms` native / `0.515 ms` WASM p50, `72.6 MB` WASM peak linear memory, `0` runtime ML dependencies, `0` Rust code changes.
- **Sealed `Blind-280` (`sha256=7ffd4b34e2745031`):** `85.5%` Top-1, **`93.7%` Top-5** (#1 across all 100+ strategies), `0.888` MRR@10, **`0.0%` Bad-Speaker Trap Top-1**, **`0.824` Abstention AUROC** (beating `1.2 GB` `Harrier-0.6B` `0.818`), **`62.0%` TPR@5%FPR** (`+2.0` pts).
- **Sealed `GQ-Blind-154` (`sha256=85dbb4d6101950fb`):** **`67.5%` GQ-D2 Top-5** (`+2.6` pts vs `v8-Det`, `+7.8` pts vs `v7-Det`, `+23.3` pts vs `Harrier-0.6B`), **`80.5%` Pooled Top-5** (`+2.6` pts vs `v8-Det`, new #1 record), **`57.8%` Good-Answer (`>=2.0`) Top-1**, **`2.6%` Trap Top-1**.
- **Unbiased Complete-Pool `gemini-decision-2` Strategy Benchmark (`0` unjudged Top-5 across all strategy families):**
  - `GQ-Blind-154` (`13` families): **`#1` on every metric** — `0.697` NDCG@5, `1.856/3` Mean Top-1, `44.8%` Primary (`>=2.4`) T1 / `56.5%` T5, `59.1%` Good (`>=2.0`) T1 / `71.4%` T5, `2.6%` Trap T1. Head-to-head Top-1 (`|Δ|>=0.25`): beats `1.2 GB` `Harrier-0.6B` **`46.1%W / 40.3%T / 13.6%L`**, `1.2 GB` `hybrid_v6_harrier` **`27.3%W / 59.7%T / 13.0%L`**, and `2.3 GB` GPU `rerank_v6_harrier_bge_base` **`55.2%W / 27.3%T / 17.5%L`**.
  - `Blind-280` (`15` families): `0.809` NDCG@5, `2.486/3` Mean Top-1, `1.6%` Trap T1 (lowest, tied with `v8`), beating `1.2 GB` `Harrier-0.6B` (`27.8%W / 60.4%T / 11.8%L`) and `2.3 GB` GPU cross-encoder (`21.2%W / 68.6%T / 10.2%L`).
- **Offline `convert` & `extract` Suites:** `38/38` cases (`100.0%` ref recall, `100.0%` xref recall, `0` noise FP, `0` errand leaks); `13/13` golden + `10/10` ML extract suite.
- **Post-Biblical OOV Probes (`10/10` canonical hits, `0` empty results, `0` false typo-snaps):**
  - `"Is there misogyny in the Bible?"` -> `GAL.3.28, 1PE.3.7, EPH.5.25` (was `[]`)
  - `"What does the Bible say about poker?"` -> `1TI.6.10, PRO.13.11, 1TI.6.9` (was `poker -> power`)
  - `"What does the Bible say about cloning?"` -> `GEN.1.27, PSA.139.13, PSA.139.14` (was `cloning -> closing`)
  - `"What does the Bible say about cessationism?"` -> `1CO.13.8` (was `[]`)
  - `"What does the Bible say about inclusivism vs exclusivism?"` -> `JHN.14.6, ACT.4.12, GAL.3.8` (was `MAT.7.21, ROM.6.23`)
