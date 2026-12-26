---
title: "Declarative Rules"
seoTitle: "Declarative Strong's Rules in .leaf — Non-Destructive Bible Study Layers"
description: "Define declarative .leaf rules over Greek and Hebrew Strong's numbers, scopes, and regexes to compute non-destructive Bible highlights and auto-tags."
section: "Rules & Queries"
order: 8
---

# Declarative Rules

A Part II `rule` block evaluates a `where` expression (`E016` if invalid) and emits virtual `mark` highlights or attaches computed `#tags` to existing `note`/`mark` artifacts (`E006` if missing `where` or action)—never rewriting your Part I lines.

```interleaf
# Highlight a Greek or Hebrew lemma across any Strong's-aligned translation
rule "Spirit (G4151) in Romans 8" [by ai:gemini-4-neon]
  where ref in ROM.8 and strongs = G4151
  mark gold #pneuma

# Auto-tag existing notes or marks (runs in file order; never creates bare-verse tags)
rule "Auto-tag covenant notes" [by human:dylan]
  where kind = note and text ~ /covenant/i
  tag #covenant

# Combine mark + tag in one rule
rule "Law & Grace contrast" [by human:dylan]
  where ref in ROM.6-8 and strongs in (G3551, G5485)
  mark orange #law-and-grace
  tag #soteriology
```

## Evaluation Guarantees

- **`mark` rules** emit computed marks stamped `by rule:<slug>` inheriting the rule's trust state (`proposed` when `by ai:*` until verified).
- **`tag` rules** attach `#tags` in memory only to existing `note` and `mark` artifacts in declaration order (later rules can match tags added by earlier rules).
- **Reader shortcuts:** Select any English word in Scripture and click **`+ Rule`**, tap any Strong's pill in the Selection Dock, or search a gloss (`chesed`, `agape`) in `⌘K` to pin a rule without memorizing Strong's codes.
