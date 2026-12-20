---
title: "Marks, Notes, Xrefs & Reads"
description: "Every Part I study artifact in Interleaf: highlights (mark), margin notes and outlines (note:), cross-references (xref), reading logs (read), tags, metadata, and chains."
section: "Language"
order: 5
---

# Marks, Notes, Xrefs & Reads

An `@REF` passage block anchors every indented artifact beneath it until the next top-level directive. Part I defines four passage statements (`mark`, `note:`, `xref`, `read`) plus top-level `chain` blocks.

## Highlights (`mark`)

```interleaf
@ROM.8.1-2
  mark blue "no condemnation" #justification [tr BSB]
  mark gold #life-in-spirit
```

Syntax: `mark <style> ["phrase"] [#tag...] [meta]`

- **Allowed styles:** `gold`, `blue`, `green`, `pink`, `purple`, `orange`, `underline`.
- **Optional `"phrase"`:** Highlights a specific phrase inside the anchored verse or range (case-insensitive, smart-punctuation tolerant, and word-boundary-first so `"no"` highlights `no` rather than `now`). Omit the phrase to highlight the entire verse or passage. To target a specific occurrence when the same word repeats inside one verse, quote a neighboring word (for example, `"law of sin"` instead of `"law"`).
- **Optional `[tr <CODE>]`:** Records which translation the quoted phrase came from.

## Margin Notes & Outlines (`note:`)

All margin notes and outlines use one canonical `note:` block. It collects every line indented deeper than `note:`—whether a single line of prose, multiple paragraphs (blank lines followed by deeper-indented paragraphs), or `-` bullets—with no quote escaping required:

```interleaf
@ROM.8.15
  note: #adoption
    Abba (Aramaic) + Father (Greek) echoes [[MRK.14.36]] and [[GAL.4.6]].

@ROM.8.1-4
  note: #justification #trinity
    - Verse 1 states the verdict: "no condemnation" (G2631 katakrima).
    - Verse 3 grounds the verdict in the incarnation and sin offering.

    Compare the forensic language here with [[ROM.5.16]] and [[GAL.3.13]].
```

Every `[[REF]]` inside a `note:` block is indexed automatically, so backlinks and `links` queries find it alongside explicit `xref` statements. Note bodies are stored verbatim as plain UTF-8 text in Part I, while clients render lightweight `*italic*`, `**bold**`, and `***bold italic***` inline emphasis (keeping `*` delimiters visible in Raw editors). Study and discussion questions also live right inside `note:` as plain prose ending in `?` (no separate `question:` keyword needed)—pull them across any passage with `notes where has question` (or pin the query as a Saved View in Raw). Legacy single-line quoted `note "..."` entries from older files are automatically converted to `note:` by the parser and `leaf fmt`.

## Cross-References (`xref`)

```interleaf
@ROM.8.1-2
  xref -> ROM.5.1, JHN.3.18 [rel parallel, by source:tsk]
  xref <-> GAL.4.6 [rel parallel]
  xref -> ISA.53.5 [rel fulfills, by ai:gemini-4-neon]
```

Syntax: `xref (->|<->) <REF>[, <REF>...] [meta]`

- **`->`** creates a directed reference from the block's `@REF` to each target.
- **`<->`** creates a bidirectional link visible from both passages.
- **Allowed `rel` values:** `quotes`, `alludes`, `fulfills`, `parallel`, `contrasts`, `see` (default `see`).

## Reading Logs (`read`)

```interleaf
@ROM.8
  read 2024-03-14, 2025-09-02
  read 2026-12-16 [plan "Church 2026", tr BSB]
```

Syntax: `read <YYYY-MM-DD>[, <YYYY-MM-DD>...] [plan "<name>", meta]`

A `read` statement is an append-only touch log recording **only dates you actually read the passage**—never pre-filled future schedule rows. Reading plans live outside the `.leaf` file; completing a chapter simply appends a date with optional `[plan "<name>"]`. Invalid or missing ISO dates fail with `E019`.

## Tags (`#tag`) and Trailing Metadata (`[...]`)

Tags attach topical labels directly to `mark` and `note` artifacts:

```interleaf
@ROM.8.28
  mark green "work together for good" #providence #suffering [date 2026-12-16]
```

Trailing metadata brackets `[...]` are lexed strictly **outside** quoted strings and indented `note:` bodies, so prose like `Paul's argument [cf. 7:24]` inside a `note:` block never triggers metadata parsing.

| Metadata Key | Example | Applies To |
| --- | --- | --- |
| `by` | `by human:"Dylan Shade"`, `by source:"C. S. Lewis"`, `by ai:claude-sonnet-4` | Any statement, `chain`, `rule` |
| `via` | `via tool:capture`, `via ai:cf-gemma-4-26b`, `via source:youversion` | Any statement, `chain`, `rule` (records placement/OCR/import mediator without overwriting `by`) |
| `verified` | `verified human:dylan 2026-12-16`, `verified human:"Dylan Shade" 2026-12-20` | Any AI- or tool-authored or mediated artifact or `rule` |
| `rel` | `rel fulfills` | `xref`, `chain` |
| `plan` | `plan "Church 2026"` | `read` |
| `date` | `date 2026-12-16` | Any statement |
| `tr` | `tr BSB`, `tr ESV`, `tr KJV` | `mark`, `read` |

Unrecognized trailing tokens outside `#tags` and `[...]` fail validation with `E018` so agents catch syntax mistakes immediately.

## Chains (`chain`)

A `chain` traces an ordered progression of passages across Scripture (like Thompson Chain-Reference threads):

```interleaf
chain "Seed of the Woman" [rel fulfills, by human:dylan]
  GEN.3.15 -> ISA.53.5 -> GAL.4.4 -> ROM.8.3 -> REV.12.9
```

Chains default to `rel see` unless `[rel <type>]` is specified. Each hop in a chain participates in `chains` queries, `has chain`, and `links` graph queries.
