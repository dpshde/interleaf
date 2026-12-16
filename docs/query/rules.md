---
title: "Declarative Rules"
description: "Compute deterministic highlight layers (mark) and auto-tags (tag) over Strong's numbers, Scripture scopes, and existing study artifacts."
section: "Rules & Queries"
order: 7
---

# Declarative Rules

A `rule` block turns a `where` filter into a live, deterministic study layer without duplicating hundreds of hand-written lines in your `.leaf` file.

Rules are part of **Part II (Optional Rules & Query Layer)**. They never mutate your hand-written Part I artifacts; instead, they compute virtual `mark` highlights or attach computed `#tags` to existing `note` and `mark` artifacts at evaluation time.

## Computed Highlights (`mark`)

Highlight every verse matching a Strong's lexicon entry, phrase regex, or book scope:

```interleaf
rule "Spirit (G4151) in Romans 8" [by ai:gemini-4-neon]
  where ref in ROM.8 and strongs = G4151
  mark gold #pneuma

rule "Hebrew Chesed (H2617)" [by human:dylan]
  where ref in OT and strongs = H2617
  mark pink #chesed
```

When evaluated against a Bible text or `StudyProvider`, each matching verse emits a deterministic computed `mark` stamped `by rule:<slug>` that inherits the rule's trust and verification state (`proposed` if authored by `ai:*` until human-verified).

Because Strong's numbers anchor to the original Greek (`G...`) and Hebrew (`H...`) lemmas, a single rule like `strongs = G4151` or `strongs = H2617` works identically across BSB, ESV, KJV, or any Strong's-tagged translation.

## Auto-Tagging Existing Artifacts (`tag`)

A `rule` can also attach deterministic `#tags` to your existing `note` and `mark` artifacts using `tag <#tag...>`:

```interleaf
rule "Auto-tag covenant notes" [by human:dylan]
  where kind = note and text ~ /covenant/i
  tag #covenant

rule "Tag Spirit marks in Romans" [by human:dylan]
  where kind = mark and ref in ROM and strongs = G4151
  tag #pneuma #romans-spirit
```

Important guarantees of `tag` rules:

- **Attached only to existing `note` and `mark` artifacts.** Interleaf does not create floating bare-verse tags—tags always depend on an actual highlight or margin note.
- **Deterministic declaration order.** Rules run in the order they appear in the file, so a later rule can match a `#tag` added by an earlier rule.
- **Non-destructive.** Computed tags are merged in memory during evaluation and query execution (`notes where tag = #covenant`) without rewriting your source file. In the Web Reader, auto-applied tags render with a subtle dotted outline and tooltip naming the rule that applied them.

## Combining `mark` and `tag`

A `rule` block MUST contain a `where <expr>` line plus at least one `mark` or `tag` action (`E006`), and its `where` expression is validated strictly at parse time (`E016`):

```interleaf
rule "Law & Grace contrast" [by human:dylan]
  where ref in ROM.6-8 and strongs in (G3551, G5485)
  mark orange #law-and-grace
  tag #soteriology
```

## Finding Strong's Codes Without Memorizing Them

Most readers do not memorize Strong's numbers like `G4151` (*pneuma*) or `H2617` (*chesed*). In the Interleaf Web Reader:

- Press `⌘K` and type an English gloss or transliteration—such as `spirit`, `agape`, `chesed`, or `peace`—to get instant **Strong's** autosuggest results (including scoped queries like `spirit in romans`).
- Inside the Script Editor or Omnibox query bar, typing `strongs = agape` or `strongs in (G4151, spirit` autocompletes directly to the canonical Strong's code with its lemma and gloss.
- Diacritics are folded automatically, so `agape` matches `agapē` (`G26`) and `shalom` matches `šālôm` (`H7965`).
