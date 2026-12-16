---
title: "References & Versification"
description: "Canonical USFM Book-Chapter-Verse coordinates, cross-chapter pericopes, offline 1,189-chapter bounds validation, and translation safety."
section: "Language"
order: 4
---

# References & Versification

Every Interleaf artifact anchors to a canonical Book–Chapter–Verse address rather than a byte offset or a specific translation's word index. That keeps a single `.leaf` file valid whether you read BSB, ESV, KJV, NIV, CSB, or the Greek and Hebrew text.

## Canonical Reference Forms

Canonical references use standard 3-letter USFM book codes separated by dots:

| Form | Canonical Example | Accepted Human Aliases |
| --- | --- | --- |
| Book | `ROM` | `Romans`, `Rom` |
| Chapter | `PSA.51` | `Ps 51`, `Psalms 51`, `Psalm 51` |
| Chapter range | `ROM.5-8` | `Rom 5-8`, `Romans 5-8` |
| Single verse | `ROM.8.15` | `Rom 8:15`, `rom8:15`, `ps 51 1` |
| Same-chapter range | `ROM.8.1-4` | `Rom 8:1-4`, `Romans 8:1-4` |
| Cross-chapter pericope | `ISA.52.13-53.12` | `Isa 52:13-53:12`, `GEN.1.1-2.3` |

When you type a human alias like `@Rom 8:1-4`, the parser accepts it, emits a non-fatal `W003` warning, and `interleaf fmt` normalizes it to `@ROM.8.1-4`.

## Cross-Chapter Pericopes

Many literary units in Scripture cross chapter boundaries—the Creation prologue (`GEN.1.1-2.3`), the Fourth Servant Song (`ISA.52.13-53.12`), or the New Creation vision (`REV.21.1-22.5`). Interleaf treats cross-chapter spans as first-class references:

```interleaf
@ISA.52.13-53.12
  note "The Fourth Servant Song begins in 52:13, three verses before the chapter break." #servant
  xref -> ROM.8.32, 1PE.2.24 [rel fulfills]
```

Range queries (`where ref in ISA.53`) detect overlaps across chapter boundaries automatically, so an annotation anchored at `@ISA.52.13-53.12` surfaces when you read or query either Isaiah 52 or Isaiah 53.

## Offline 1,189-Chapter Bounds Validation

Every conformant Interleaf parser embeds the complete 66-book, 1,189-chapter `v11n: eng` Protestant verse-count table directly in code. Validation never needs a Bible text file, SQLite database, or network call.

- `ROM.13.14` passes validation (Romans 13 has 14 verses).
- `ROM.13.15` fails with `E004` (verse out of bounds).
- `JUD.1.25` passes; `JUD.2.1` fails with `E004` (Jude has 1 chapter).
- Reversed ranges (`ROM.8.10-2`) fail with `E004`.

The header directive `v11n` defaults to `eng` and also reserves `org` (Masoretic / original-language versification) and `lxx` (Septuagint) so future versification tables can map coordinates without changing the syntax. Unknown identifiers fail with `E007`.

## Translation Safety (`[tr <CODE>]`)

A lifelong Bible study outlives any single translation. Interleaf enforces translation independence by design:

- **Never lock a file to one translation.** File-level `translation` headers emit `W002`.
- **Attach `[tr <CODE>]` locally when wording matters.** When you highlight a quoted phrase or log a chapter read, you may add an open-ended translation code matching `[A-Z0-9_-]{2,12}` (such as `BSB`, `ESV`, `KJV`, `NIV`, `NASB95`, `CSB`, `NET`):

```interleaf
@ROM.8.1
  mark blue "no condemnation" #justification [tr BSB]
  mark gold "walk not after the flesh" [tr KJV]
  read 2026-12-16 [tr ESV]
```

When a reader displays a phrase-quoted `mark` in another translation where the exact quote does not appear verbatim, the mark degrades gracefully to a verse-level highlight rather than breaking or disappearing.

## Common USFM Book Codes

```text
Old Testament:
GEN EXO LEV NUM DEU JOS JDG RUT 1SA 2SA 1KI 2KI 1CH 2CH EZR NEH EST
JOB PSA PRO ECC SNG ISA JER LAM EZK DAN HOS JOL AMO OBA JON MIC NAM
HAB ZEP HAG ZEC MAL

New Testament:
MAT MRK LUK JHN ACT ROM 1CO 2CO GAL EPH PHP COL 1TH 2TH 1TI 2TI TIT
PHM HEB JAS 1PE 2PE 1JN 2JN 3JN JUD REV
```
