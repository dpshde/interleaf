---
title: "Marks, Notes, Xrefs & Reads"
seoTitle: ".leaf Annotations | Bible Highlights, Margin Notes, Cross-References & Read Logs"
description: "Core Part I .leaf statements for plain-text Bible study: highlights (mark), multi-line outlines (note:), cross-references (xref), chains, reading logs (read), and #tags."
section: "Format (Part I)"
order: 18
---

# Marks, Notes, Xrefs & Reads

An `@REF` block anchors every 2-space indented statement beneath it.

## Highlights & Passage Tags (`mark`)

`mark <style> ["phrase"] [#tag...] [meta]` — visual styles: `gold`, `blue`, `green`, `pink`, `purple`, `orange`, `underline`. Omit `<style>` with one or more `#tags` (`mark #bookmark #memory`) for a styleless passage tag or bookmark (`style: "none"`, zero highlight ink on the Scripture text).

```interleaf
@ROM.8.1-2
  mark blue "no condemnation" #justification [tr BSB]
  mark gold #life-in-spirit
  mark #memory #bookmark
```

Omit `"phrase"` for a whole-verse/range mark. Phrase matching is case-insensitive, punctuation-tolerant, and word-boundary-first (quote an adjacent word like `"law of sin"` to disambiguate repeats). Styleless marks (`mark #tag`) match `has mark`, `has tag`, and `marks where style = none`, while `has highlight` matches visual highlights/underlines only.

## Margin Notes (`note:`)

`note: [#tag...] [meta]` collects every deeper-indented line (prose, blank-line paragraphs, `-` bullets, `*italic*`/`**bold**`, unescaped quotes, and `?` study questions queryable via `notes where has question`). Inline `[[REF]]` links surface automatically as incoming backlinks on the target passage in the Reader, as edges in Graph View, and in `links` / `has = backlink` queries—no duplicate `xref` line needed.

```interleaf
@ROM.8.1-4
  note: #justification #trinity
    - Verse 1 states the verdict: "no condemnation" (G2631 katakrima).
    - Compare forensic language with [[ROM.5.16]] and [[GAL.3.13]].
```

## Cross-References (`xref`) & Chains (`chain`)

`xref (->|<->) <REF>[, <REF>...] [meta]` — `->` directed, `<->` bidirectional; `rel`: `quotes`, `alludes`, `fulfills`, `parallel`, `contrasts`, `see` (default).

```interleaf
@ROM.8.1-2
  xref -> ROM.5.1, JHN.3.18 [rel parallel, by source:tsk]
  xref <-> GAL.4.6 [rel parallel]

chain "Seed of the Woman" [rel fulfills]
  GEN.3.15 -> ISA.53.5 -> GAL.4.4 -> ROM.8.3 -> REV.12.9
```

## Inline Scripture Search

In Web and iOS Raw editors (and the Reader note composer), every passage-reference slot falls back to offline `urim-search` (`v10-Det`) Scripture search when you type remembered words or a paraphrase instead of a book code:

| Slot | Type | Inserts |
| --- | --- | --- |
| Note link | `[[valley of the shadow` | `[[PSA.23.4]]` |
| Cross-ref | `xref -> no condemnation` | `xref -> ROM.8.1` |
| Passage anchor | `@love your enemies` | `@MAT.5.44` |
| Chain hop | `JHN.10.11 -> valley` | `JHN.10.11 -> PSA.23.4` |

Add a book or chapter hint alongside prose (`[[romans 8 no condemnation`) to narrow results; valid ref prefixes (`[[Rom 8`) keep standard reference autocomplete. Each pick inserts only the single construct you typed, keeping `.leaf` single-source.

## Reading Logs (`read`)

`read <YYYY-MM-DD>[, <YYYY-MM-DD>...] [#tag...] [plan "<name>", meta]` — log completed reading dates only (never future unread schedule rows; invalid dates emit `E019`). Use optional `#tags` for informal contexts (like a small group or study series) and `[plan "<name>"]` for formal reading plans:

```interleaf
@ROM.8
  read 2024-03-14, 2026-12-16 #mens-bible-study [plan "Church 2026", tr BSB]
```

## Trailing Metadata (`[...]`)

Only `#tags` and trailing `[...]` may follow a statement (`E018`); `[...]` inside quotes or `note:` bodies stays literal prose.

| Key | Example | Applies To |
| --- | --- | --- |
| `by` | `by human:"Dylan Shade"`, `by source:tsk`, `by ai:claude-sonnet-4` | Any statement, `chain`, `rule` |
| `via` | `via tool:capture`, `via ai:gemma-4`, `via source:youversion` | Any statement, `chain`, `rule` |
| `verified` | `verified human:dylan 2026-12-16` | Any `ai:*` / `tool:*` / `via` item |
| `rel` | `rel fulfills` | `xref`, `chain` |
| `plan` | `plan "Church 2026"` | `read` |
| `date` | `date 2026-12-16` | Any statement |
| `tr` | `tr BSB`, `tr KJV` | `mark`, `read` |
