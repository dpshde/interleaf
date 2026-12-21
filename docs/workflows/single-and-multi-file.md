---
title: "Single-File & Layers"
description: "Keep one .leaf file with #tags, mount read-only multi-file layers, merge directories, and archive in Git."
section: "Workflows"
order: 10
---

# Single-File & Layers

## One File Default

A single `study.leaf` holding 20,000 annotations (~50 years of daily study) is ~1.5–2.5 MB and parses in tens of milliseconds. Organize topics with `#tags`, sort with [Auto-Ordering](/docs/language/document-structure#formatting-auto-ordering), or edit focused slices via [Saved Query Views](/docs/query/queries#saved-query-views):

```interleaf
@ROM.8.28
  mark gold "all things work together for good" #providence #sermon-romans
  note: #providence
    Anchored directly to v. 29 (conformed to the image of His Son).
```

## Multi-File Layers & `merge`

Keep reference sets (`source:tsk`) or group studies as separate read-only layers when desired:

```bash
leaf check studies/
leaf query personal.leaf tsk.leaf 'xrefs where ref in ROM.8 group by file'
leaf merge studies/ --tag-from-file --order canonical --out master.leaf
```

In the Web Reader, importing a file lets you **Merge into file** (deduplicated) or **Mount as layer** (toggleable overlay).

## Git Backup & Offline `.bundle`

- **Automatic 1-way GitHub backup:** Connect a private repo in **Sync & History** to commit canonical `.leaf` changes incrementally in the background (`UserLeafDO` remains the live sync primary; files > 1 MB stream via Git Blobs API).
- **Offline Git v2 bundle:** Export `interleaf-study.bundle` from the browser (`IndexedDB` history, zero server) and clone anywhere:

```bash
git clone interleaf-study.bundle my-study && cd my-study && git log --stat
```
