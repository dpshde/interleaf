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
  note: #providence
    Not abstract optimism—anchored directly to v. 29 (conformed to the image of His Son).
```

Use [Auto-Ordering](/docs/language/document-structure#auto-ordering-modes) (`canonical`, `chronological`, `recent`, `date-added`, `date-modified`) whenever you want the file reorganized cleanly, or save any query (such as `#sermon-romans`) as a [Saved Query View](/docs/query/queries#saved-query-views-2-way-raw-editor) in the Raw editor to edit that focused slice in 2-way sync without splitting files.

## Opt-In Multi-File Composition

When you do want separate files—for instance, keeping `source:tsk` cross-references out of your personal margin notes, or keeping a church study group file separate—pass multiple files or a directory directly to the CLI:

```bash
leaf check studies/
leaf query personal.leaf tsk.leaf 'xrefs where ref in ROM.8 group by file'
leaf query studies/ 'notes where file = sermons.leaf and tag = #grace'
```

In the Web Reader, importing a second file lets you choose between:

- **Merge into my file** — folds everything into your single master `.leaf` file with an optional `#tag` and automatic deduplication.
- **Mount as layer** — keeps the imported study as a toggleable overlay layer that you can show or hide at any time without cluttering your primary file.

## Collapsing Multiple Files into One (`merge`)

If you later decide you want a single master file after all, `leaf merge` collapses any number of `.leaf` files or directories into one canonical document—deduplicating identical entries and optionally turning each source filename into a `#tag`:

```bash
leaf merge studies/ --tag-from-file --order canonical --out all-in-one.leaf
```

For example, notes from `romans-sermons.leaf` automatically gain `#romans-sermons` in the merged file.

## Version History, Automatic GitHub Backup & Portable Git Bundles

Because `.leaf` is line-oriented plain text, standard Git works out of the box—every highlight, edit, and human `verified` stamp produces a readable `git diff`.

### Automatic One-Way GitHub Backup

Live cross-device sync is handled automatically by `UserLeafDO` (when signed in with `route.bible`). If you also want a durable Git archive in your own GitHub account, open **Sync & History** in the Web Reader, authorize via GitHub OAuth, and pick a private repository (for example, `you/bible-study`):

- **Set and forget (backup-only):** Interleaf commits canonical `.leaf` changes incrementally in the background via Durable Object alarms—you never have to pull, push, or resolve sync conflicts. `UserLeafDO` always remains the primary source of truth for sync.
- **Read-only history log:** Each incremental backup commit summarizes the real study changes (marks, margin notes, cross-references, and reading logs) and appears as a calm, read-only history log with links to inspect commits on GitHub.
- **50-year file scale:** Files larger than GitHub's 1 MB Contents API inline limit automatically stream via the Git Blobs API.

### Portable Offline Git Bundles (`.bundle`)

Even without connecting GitHub, Interleaf records a local history log in `IndexedDB` and lets you export a standard **Git v2 Bundle** (`interleaf-study.bundle`) anytime and clone it anywhere:

```bash
git clone interleaf-study.bundle my-study
cd my-study
git log --stat
```

The bundle is a genuine Git repository built natively in-browser with zero server dependencies, so you can push it to GitHub, GitLab, Codeberg, a private NAS, or keep it on an offline drive.
