---
title: "References & Versification"
seoTitle: "Bible References & 85-Book USFM Versification (v11n: eng) in .leaf"
description: "Translation-agnostic USFM Bible references in .leaf: cross-chapter pericopes, offline 85-book Paratext v11n: eng bounds validation, and local [tr <CODE>] tags."
section: "Language"
order: 5
---

# References & Versification

Artifacts anchor to Book–Chapter–Verse coordinates rather than translation word offsets, so one `.leaf` file works across BSB, ESV, KJV, NIV, or Greek/Hebrew.

## Reference Forms

| Form | Canonical | Accepted Human Aliases (`W003` → normalized by `fmt`) |
| --- | --- | --- |
| Book | `ROM` | `Romans`, `Rom` |
| Chapter | `PSA.51` | `Ps 51`, `Psalm 51` |
| Chapter range | `ROM.5-8` | `Rom 5-8`, `Romans 5-8` |
| Single verse | `ROM.8.15` | `Rom 8:15`, `rom8:15`, `ps 51 1` |
| Verse range | `ROM.8.1-4` | `Rom 8:1-4`, `Romans 8:1-4` |
| Cross-chapter pericope | `ISA.52.13-53.12` | `Isa 52:13-53:12`, `GEN.1.1-2.3` |

Cross-chapter spans match overlap queries on any touched chapter (`where ref in ISA.53` matches `@ISA.52.13-53.12`).

## Offline Bounds (`E004`)

`interleaf-core` embeds the Paratext `eng.vrs` table for all **85 USFM books** (66 Protestant / 1,189 chapters + 19 Deuterocanonical / 217 chapters)—zero database or network needed:

- Out-of-bounds chapters/verses (`ROM.13.15`, `JUD.2.1`, `WIS.1.17`) and reversed ranges (`ROM.8.10-2`) fail with `E004`.
- `v11n` accepts only `eng` (default; `E007` otherwise) so files across Protestant, Catholic, and Orthodox traditions share one canonical 85-book wire coordinate space (alternate verse numbering maps at the display edge); scope Deuterocanonical books anytime via `ref in DC`.

## Translation Tags (`[tr <CODE>]`)

Attach `[tr <CODE>]` (`[A-Z0-9_-]{2,12}`) locally when exact wording matters; if a phrase quote is absent in another active translation, readers degrade gracefully to a verse highlight:

```interleaf
@ROM.8.1
  mark blue "no condemnation" #justification [tr BSB]
  mark gold "walk not after the flesh" [tr KJV]
  read 2026-12-16 [tr ESV]
```

## USFM Book Codes (85)

```text
OT (39): GEN EXO LEV NUM DEU JOS JDG RUT 1SA 2SA 1KI 2KI 1CH 2CH EZR NEH EST
         JOB PSA PRO ECC SNG ISA JER LAM EZK DAN HOS JOL AMO OBA JON MIC NAM
         HAB ZEP HAG ZEC MAL
NT (27): MAT MRK LUK JHN ACT ROM 1CO 2CO GAL EPH PHP COL 1TH 2TH 1TI 2TI TIT
         PHM HEB JAS 1PE 2PE 1JN 2JN 3JN JUD REV
DC (19): TOB JDT ESG WIS SIR BAR LJE S3Y SUS BEL 1MA 2MA 1ES MAN PS2 3MA 2ES
         4MA DAG
```
