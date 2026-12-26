---
title: "Backup Logos Notes"
seoTitle: "Export & Backup Logos Bible Software Notes to Plain Text (.leaf / Markdown)"
description: "Export Logos Bible Software notes and highlights into a readable plain-text .leaf archive, Markdown, HTML, or Git repository you own forever."
section: "Workflows"
order: 11.2
---

# Backup Logos Bible Notes to Plain Text

Logos excels at deep reference libraries, but your own margin notes and highlights live inside a proprietary database and subscription tier. Exporting your notebooks into **one plain-text `.leaf` file** gives you an offline, human-readable backup you can keep in Git and pass on decades from now.

## Step 1: Export from Logos

1. Open the **Notes** tool in Logos and select the notebook (or filter) you want to back up.
2. Open the panel menu (`⋮`) and choose **Print/Export** (`⌘P` / `Ctrl+P`).
3. Under **Save as file**, choose **Web Page (HTML)** (`.html`) — this preserves `ref.ly` Scripture anchors, highlight colors, and multi-paragraph note structure cleanly. Plain text (`.txt`) and `.csv` exports are also supported.

## Step 2: Import into `study.leaf`

Drop the exported `.html` file straight onto [interleaf.bible](https://interleaf.bible) (processed 100% locally in WASM), or run the offline `interleaf` CLI:

```bash
# Merge a Logos HTML export into one master .leaf file with a #logos tag
interleaf import logos-romans.html --tag #logos --into study.leaf

# Or import a folder of exported Logos notebooks and tag each by filename
interleaf import ./logos-exports/ --tag-from-file --into study.leaf

# Canonicalize, sort in Bible order, and verify every Scripture reference
interleaf fmt study.leaf
interleaf check study.leaf
```

## What `interleaf-import` Preserves

```interleaf
@ISA.52.13-53.12
  mark blue #logos
  note: #logos
    The Fourth Servant Song spans across the chapter break.
    See [[ACT.8.32-33]] and [[1PE.2.22-25]].
```

- **`ref.ly` & OSIS anchors:** Resolved through Interleaf's embedded Paratext `v11n: eng` table (all 66 Protestant + 19 Deuterocanonical books, including cross-chapter pericopes like `ISA.52.13-53.12`).
- **AndBible Study Pads & HTML notes:** Parsed automatically by the same `--from logos` / `--from auto` importer.
- **Zero database dependency:** Query across decades of imported notes locally (`interleaf query study.leaf 'notes where tag = #logos and ref in ROM'`).

## Export to Markdown, HTML, or Obsidian

```bash
interleaf export study.leaf --out study.md
interleaf export study.leaf --format html --out study.html
interleaf export study.leaf --format obsidian --out ~/Vault/Bible/
```

See [Importing Studies](/docs/workflows/importing) for Olive Tree, Readwise, TSK, and CSV imports.
