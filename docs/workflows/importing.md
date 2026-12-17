---
title: "Importing Studies"
description: "Migrate highlights, notes, bookmarks, reading logs, and cross-references from route.bible, Obsidian, YouVersion, Logos, CSV, TSK, and JSON into .leaf."
section: "Workflows"
order: 10
---

# Importing Studies

Decades of Bible study shouldn't stay locked in older apps. Both the `interleaf` CLI and the Web Reader share the same Rust `interleaf-import` engine (compiled to `interleaf-wasm` in the browser) to convert common study exports into clean, valid Part I `.leaf` files.

Importers are intentionally **non-normative** relative to `SPEC.md`: they translate third-party schemas into standard Part I `.leaf` syntax so external app changes never alter the `.leaf` language.

## Supported Formats

| Format (`--from`) | File Types | What Gets Imported |
| --- | --- | --- |
| `route-bible` | `.jsonl`, `.json` (`/v2/bootstrap`) | Selah Vault v2 highlights (contiguous verses merged into ranges like `JHN.3.16-18`), margin notes, and reading progress |
| `markdown` / `obsidian` | `.md`, `.markdown` | Passage headings, verse quotes, `#tags`, `[[wikilinks]]`, and bullet outlines |
| `youversion` | `.json`, `.txt`, `.csv` | Highlights, bookmarks, notes, colors, and translation tags |
| `logos` | `.csv`, `.json`, `.txt` | Clippings, notes, highlights, and anchor references |
| `csv` / `tsv` | `.csv`, `.tsv` | Generic spreadsheets and Readwise exports (auto-detects ref, note, highlight, color, tag, date columns) |
| `tsk` | `.txt`, `.tsv` | OpenBible / Treasury of Scripture Knowledge cross-reference tables (with `--min-votes` filtering) |
| `json` | `.json` | Generic JSON arrays of study items or Interleaf IR JSON |
| `leaf` | `.leaf` | Existing `.leaf` files (re-formatted, tagged, or merged) |

By default, `--from auto` inspects the file extension and contents to pick the right parser automatically.

## CLI Import Examples

Merge a `route.bible` Selah Vault export directly into your single master `study.leaf` file:

```bash
interleaf import route-bible-vault-2026-12-16.jsonl --into study.leaf
```

Import a YouVersion export into your master file while tagging every imported artifact `#youversion`:

```bash
interleaf import youversion-export.json --tag #youversion --into study.leaf
```

Import an entire Obsidian folder of Bible notes, automatically tagging each file's notes by filename stem:

```bash
interleaf import ~/Vault/Bible/ --from obsidian --tag-from-file --into study.leaf
```

Build a standalone OpenBible / TSK cross-reference overlay layer keeping only high-consensus links (`>= 20` votes):

```bash
interleaf import cross_references.txt --from tsk --min-votes 20 --by source:tsk --out tsk.leaf
```

## Importing in the Web Reader

Open the Script Drawer in the [Interleaf Web Reader](/), click **Import**, and drop or choose one or more files. The importer shows a live preview of detected format, artifact counts, and warnings, and lets you either **Merge into file** (with an optional `#tag`) or **Mount as layer**.

## Exporting & Syncing with Markdown and Obsidian

You can also bridge outward to Markdown and Obsidian without leaving local-first plain text:

- **One-click Web Reader export:** Download your study as canonical `.leaf`, clean Markdown (`.md`), Obsidian Markdown with `[[wikilinks]]`, or a portable Git `.bundle` directly from Display (`Aa`), the Script Drawer, or `⌘K`.
- **Browser Obsidian / Local Folder Sync:** Link any local folder or Obsidian vault in the History tab (via the browser's File System Access API) to sync `study.leaf`, `Index.md`, `Books/<Book>.md`, and `Chains/<Chain>.md` directly on disk with zero accounts.
- **CLI export & two-way sync:**

```bash
interleaf export study.leaf --out study.md
interleaf export study.leaf --format obsidian --out ~/Vault/Bible/
interleaf sync study.leaf ~/Vault/Bible/
```
