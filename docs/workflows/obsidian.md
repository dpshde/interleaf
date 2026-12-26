---
title: "Obsidian Bible Study"
seoTitle: "Obsidian Bible Study Without 31,102 Files — One Plain-Text .leaf Vault File"
description: "Keep lifelong Bible notes in one plain-text .leaf file instead of 31,102 Markdown verse stubs—with the native Obsidian plugin, Rust WASM queries, and two-way folder sync."
section: "Workflows"
order: 11.3
---

# Bible Study in Obsidian Without 31,102 Files

**Keep Obsidian for sermons, essays, and topical synthesis. Keep your lifelong Scripture ledger in one `.leaf` file.**

Most Obsidian Bible study kits create **1,189 chapter `.md` files**—or **31,102 verse-stub `.md` files**—so `[[wikilinks]]` can target individual verses. Over time, 31,102 tiny files pollute Quick Switcher (`⌘O`), bloat Graph View, slow down mobile/Git sync, and lock your notes to whichever single Bible translation you pasted into Markdown.

Like BibTeX (`.bib`) for citations or Beancount for plain-text accounting, Interleaf stores highlights, margin notes, cross-references, chains, and reading logs in **one plain-text UTF-8 `.leaf` file** that opens natively inside Obsidian and syncs two-way with Markdown folders when you want them.

## Measured Benchmark (12,595 Artifacts Across 66 Books)

Measured on macOS Apple Silicon (APFS, Bun 1.2.1) for the exact same illustrative multi-decade study (`12,595` highlights, notes, cross-references, and reading logs across all `1,189` chapters / `31,102` verses):

| Metric | 1 `.leaf` File | 1,189 Chapter `.md` | 31,102 Verse `.md` | `.leaf` vs. 31k Vault |
| --- | ---: | ---: | ---: | ---: |
| **Files (inodes)** | **1** | 1,189 | 31,102 | **31,102x fewer** |
| **Logical size** | **553 KiB** | 605 KiB | 2.95 MiB | **5.5x smaller** |
| **Actual disk space (`du -sk`)** | **556 KiB** | 4.64 MiB | **121.5 MiB** | **223.8x smaller** |
| **Query unverified AI from disk** | **13.4 ms** (AST) | 21.4 ms (regex) | 716.7 ms (scan) | **53.5x faster** |
| **`git add . && git commit`** | **44.9 ms** | 806.6 ms | **20.4 s** | **454x faster** |
| **`git status --porcelain`** | **14.2 ms** | 16.6 ms | 134.7 ms | **9.5x faster** |

## What Markdown Kits Can't Easily Solve

| Study Need | 1,189 / 31,102 `.md` Files | One `study.leaf` Inside Your Vault |
| --- | --- | --- |
| **Switch Bible translations** | Highlights baked into one pasted text | Canonical `@ROM.8.1-2` anchors stay translation-agnostic |
| **Cross-chapter pericopes** | Split across `Isaiah 52.md` & `53.md` | Native `@ISA.52.13-53.12` validated across 85 books (`v11n: eng`) |
| **Query without YAML boilerplate** | Frontmatter + DataviewJS scripts | `chapters where ref in ROM and has no read`, `notes where has question` |
| **Separate your words from AI & commentaries** | Flat Markdown blurs origin over time | Structural `by human:*`, `by source:*`, and `by ai:*` (stays `proposed` until `verified`) |

See [Where Interleaf Fits](/docs/what-is-interleaf#where-interleaf-fits) for the full tradeoff matrix across YouVersion, Logos, Obsidian, and Interleaf.

## Three Ways to Use Interleaf with Obsidian

### 1. Native Obsidian Plugin (`.leaf` Directly in Your Vault)

Install **[Interleaf for Obsidian](https://github.com/dpshde/obsidian-interleaf)** (Community Plugins / BRAT, MIT, offline WASM, zero telemetry):

- **Canon Reading View:** Book -> Chapter -> Verse margin ledger with clickable `#tags` wired into Obsidian search, Strong's links, and 1-click `Verify` on `ai:*` proposals.
- **CodeMirror 6 Source Mode:** Syntax-highlighted raw `.leaf` editing with inline diagnostics, color washes, and Rust IntelliSense.
- **Inline Fenced Blocks:** Embed ```` ```leaf ```` or ```` ```interleaf ```` blocks inside regular `.md` sermon or research notes.
- **Open Commentaries in Vault:** Drop any `.leaf` file from [`dpshde/interleaf-library`](https://github.com/dpshde/interleaf-library) directly into your vault to browse it offline.

### 2. Import an Existing Obsidian Bible Folder into One `.leaf` File

```bash
interleaf import ~/Vault/Bible/ --from obsidian --tag-from-file --into study.leaf
interleaf check study.leaf
```

Headings, blockquotes, `#tags`, `[[wikilinks]]`, and bullet outlines normalize cleanly into canonical `@REF` blocks.

### 3. Keep Two-Way Markdown Sync (Best of Both Worlds)

If you still want per-book `.md` notes in your vault for `[[wikilinks]]` and Dataview, materialize or sync them on demand (generating 67 book `.md` files from all 12,595 benchmark artifacts takes **36.7 ms** in WASM):

```bash
# Export per-book Obsidian Markdown notes
interleaf export study.leaf --format obsidian --out ~/Vault/Bible/

# Two-way sync between study.leaf and your Obsidian folder
interleaf sync study.leaf ~/Vault/Bible/
```

See [Single-File & Layers](/docs/workflows/single-and-multi-file) and [Importing Studies](/docs/workflows/importing) for Git backup and multi-layer workflows.
