---
title: "Importing Studies"
seoTitle: "Export & Import Bible Notes (YouVersion, Logos, Obsidian → .leaf)"
description: "Convert and export highlights and notes from YouVersion, Logos Bible Software, Obsidian Markdown, Olive Tree, Readwise, route.bible, and TSK into plain-text .leaf."
section: "Workflows"
order: 11
---

# Importing Studies

Both `interleaf` and the Web/iOS Readers share the Rust `interleaf-import` crate (`--from auto` by default). For rough sermon notes (`:::`), voice, handwriting photos, Supernote, or reMarkable, see [Capture & Convert](/docs/workflows/capture).

## Supported Formats

| `--from` | Input | Imported Artifacts |
| --- | --- | --- |
| `route-bible` | `.jsonl`, `.json` | Highlights (contiguous verses merged), notes, reading logs |
| `bible-rs` | `.json`, `.md` | Highlights (6 colors + phrase quotes), notes, `#bookmark` labels, history, plans |
| `youversion` | OAuth sync, `.json`, `.txt`, clipboard | Highlights, bookmarks, notes, colors, `[tr <CODE>]` |
| `markdown` / `obsidian` | `.md`, folder, clipboard | Headings, quotes, `#tags`, `[[wikilinks]]`, outlines |
| `logos` / `html` | `.html`, `.txt`, `.csv`, `.json` | Logos `Print/Export -> Web Page`, AndBible Study Pads, `ref.ly` anchors |
| `olive-tree` / `readwise` / `csv` | `.csv`, `.tsv` | Categories → `#tags`, bookmarks, dates, embedded refs |
| `tsk` | `.txt`, `.tsv` | OpenBible / TSK cross-references (`--min-votes`) |
| `json` / `leaf` | `.json`, `.leaf` | Study item arrays, Interleaf JSON IR, or `.leaf` layers |

## CLI & Reader Import

```bash
interleaf import route-bible-vault.jsonl --into study.leaf
interleaf import logos-romans.html --tag #logos --into study.leaf
interleaf import ~/Vault/Bible/ --from obsidian --tag-from-file --into study.leaf
pbpaste | interleaf import - --tag #youversion --into study.leaf
interleaf import cross_references.txt --from tsk --min-votes 20 --by source:tsk --out tsk.leaf
```

In Web & iOS: connect **YouVersion** via OAuth in Study Controls / `⌘K`, drop any file onto the reader, or press `⌘V` to paste clipboard notes.

## Exporting & Two-Way Folder Sync

Export anytime from **Export** / `⌘K` (`.leaf`, `/s#v1.` zero-server share links, printable `.html`, `.md`, Obsidian `[[md]]`, `.csv`, `.json`, Git `.bundle`), link a local folder via File System Access API, or use `interleaf`:

```bash
interleaf export study.leaf --out study.md
interleaf export study.leaf --format html --out study.html
interleaf export study.leaf --format obsidian --out ~/Vault/Bible/
interleaf sync study.leaf ~/Vault/Bible/
```

## Dedicated Migration Guides

- [Export YouVersion Notes to Plain Text](/docs/workflows/export-youversion) — OAuth sync, clipboard, and `.json`/`.txt` backup
- [Backup Logos Bible Notes to Plain Text](/docs/workflows/export-logos) — `Print/Export -> Web Page (HTML)`, `ref.ly` anchors, and AndBible Study Pads
- [Obsidian Bible Study Without 31,102 Files](/docs/workflows/obsidian) — Native `.leaf` plugin, benchmark vs. 31k-file vaults, and two-way folder sync
