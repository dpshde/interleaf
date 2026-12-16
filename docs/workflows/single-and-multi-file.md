---
title: "Single-File & Layers"
description: "Organize your entire study in one .leaf file with #tags, compose opt-in multi-file directories, merge layers, and back up full Git history."
section: "Workflows"
order: 9
---

# Single-File & Layers

Interleaf does not force one folder layout on every reader. Most people prefer **one single `.leaf` file** organized with `#tags`; others keep separate `.leaf` files for personal study, sermon prep, or third-party reference sets like the Treasury of Scripture Knowledge. Both workflows work with zero special syntax inside `.leaf` files.

## One File for Everything (Recommended Default)

A single `study.leaf` file holding 20,000 highlights, margin notes, cross-references, and reading logs—roughly 50 years of daily study—weighs ~1.3–2.5 MB and parses in tens of milliseconds.

Using one file with `#tags` keeps everything searchable in one editor tab, easy to grep, and effortless to version in Git:

```interleaf
@ROM.8.28
  mark gold "all things work together for good" #providence #sermon-romans
  note "Not abstract optimism—anchored directly to v. 29 (conformed to the image of His Son)." #providence
```

Use [Auto-Ordering](/docs/language/document-structure#auto-ordering-modes) (`canonical`, `chronological`, `recent`, `date-added`, `date-modified`) whenever you want the file reorganized cleanly.

## Opt-In Multi-File Composition

When you do want separate files—for instance, keeping `source:tsk` cross-references out of your personal margin notes, or keeping a church study group file separate—pass multiple files or a directory directly to the CLI:

```bash
interleaf check studies/
interleaf query personal.leaf tsk.leaf 'xrefs where ref in ROM.8 group by file'
interleaf query studies/ 'notes where file = sermons.leaf and tag = #grace'
```

In the Web Reader, importing a second file lets you choose between:

- **Merge into my file** — folds everything into your single master `.leaf` file with an optional `#tag` and automatic deduplication.
- **Mount as layer** — keeps the imported study as a toggleable overlay layer that you can show or hide at any time without cluttering your primary file.

## Collapsing Multiple Files into One (`merge`)

If you later decide you want a single master file after all, `interleaf merge` collapses any number of `.leaf` files or directories into one canonical document—deduplicating identical entries and optionally turning each source filename into a `#tag`:

```bash
interleaf merge studies/ --tag-from-file --order canonical --out all-in-one.leaf
```

For example, notes from `romans-sermons.leaf` automatically gain `#romans-sermons` in the merged file.

## Version Control & Portable Git Bundles

Because `.leaf` is line-oriented plain text, standard Git works out of the box—every highlight, edit, and human `verified` stamp produces a readable `git diff`.

In the Web Reader, the **History** tab records local snapshots and lets you restore any earlier commit in one click. Whenever you want your full version history outside the browser—with zero lock-in to the web app—export a standard **Git v2 Bundle** (`interleaf-study.bundle`) and clone it anywhere:

```bash
git clone interleaf-study.bundle my-study
cd my-study
git log --stat
```

The bundle is a genuine Git repository built natively in-browser with zero server dependencies, so you can push it to GitHub, GitLab, a private NAS, or keep it on an offline drive.
