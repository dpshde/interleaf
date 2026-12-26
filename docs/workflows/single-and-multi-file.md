---
title: "Single-File & Layers"
seoTitle: "Single-File .leaf Bible Study, Commentary Layers & Git Version Control"
description: "Keep 50 years of Bible notes in one plain-text .leaf file, mount read-only commentary overlay layers, merge directories, and version your study archive in Git."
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
interleaf check studies/
interleaf query personal.leaf tsk.leaf 'xrefs where ref in ROM.8 group by file'
interleaf merge studies/ --tag-from-file --order canonical --out master.leaf
```

In the Web Reader, importing a file lets you **Merge into file** (deduplicated) or **Mount as layer** (toggleable overlay).

## Open `.leaf` Library (24 Ready-Made Spaces)

Browse or mount 24 validated open-licensed commentaries, Church Fathers, historic creeds, and the 66-book Treasury of Scripture Knowledge (`301,454` notes, `346,406` xrefs, `1,550` chains, `0` errors) without polluting `study.leaf`:

- **In Web & iOS Reader:** Open **Spaces → Library** (`⌘L`), or link straight to any pack and passage via `/?library=<id>&ref=<REF>` (e.g. [Romans 8 + Matthew Henry](/?library=matthew-henry&ref=ROM.8), [Psalms 23 + Spurgeon](/?library=treasury-of-david&ref=PSA.23), [Mark 1 + Aquinas](/?library=catena&ref=MRK.1), [Romans 8 + TSK](/?library=tsk&ref=ROM.8)). Pass `&mode=overlay` to layer beside **My notes**.
- **For CLI, Git & AI pipelines:** Clone [`dpshde/interleaf-library`](https://github.com/dpshde/interleaf-library), fetch [`/library/catalog.json`](/library/catalog.json) (Brotli-11), or query Parquet tables on Hugging Face ([`dpshade22/open-bible-commentaries`](https://huggingface.co/datasets/dpshade22/open-bible-commentaries)).

## Git Backup, Study Garden, Semantic Merge & Offline `.bundle`

- **1-click public Study Garden template:** Start from [`dpshde/interleaf-study-garden`](https://github.com/dpshde/interleaf-study-garden) to validate `study.leaf` with `interleaf check` on every push and publish an archival HTML reader + raw `.leaf` file to GitHub Pages automatically.
- **Automatic 1-way GitHub backup:** Connect a private repo in **Sync & History** to commit canonical `.leaf` changes incrementally in the background (`UserLeafDO` remains the live sync primary; files > 1 MB stream via Git Blobs API).
- **Semantic Git merge & `@REF` diff headers:** Enable artifact-level 3-way `.leaf` merges (so multi-device or family branches never hit spurious `<<<<<<<` conflicts) and passage headers (`@@ ... @@ @ROM.8.1-2`) in `git diff`:

```bash
interleaf git setup           # current repo (.git/config + .gitattributes)
interleaf git setup --global  # all repos on this machine
```

- **Offline Git v2 bundle:** Export `interleaf-study.bundle` from the browser (`IndexedDB` history, zero server) and clone anywhere:

```bash
git clone interleaf-study.bundle my-study && cd my-study && git log --stat
```
