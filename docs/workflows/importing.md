---
title: "Importing Studies"
description: "Migrate highlights, notes, bookmarks, reading logs, and cross-references from route.bible, Obsidian, Logos, Olive Tree, YouVersion, Readwise, HTML, CSV, TSK, and JSON into .leaf."
section: "Workflows"
order: 10
---

# Importing Studies

Decades of Bible study shouldn't stay locked in older apps. Both the `interleaf` CLI and the Web Reader share the same Rust `interleaf-import` engine (compiled to `interleaf-wasm` in the browser) to convert common study exports into clean, valid Part I `.leaf` files.

Importers are intentionally **non-normative** relative to `SPEC.md`: they translate third-party schemas into standard Part I `.leaf` syntax so external app changes never alter the `.leaf` language.

> Looking to turn rough sermon notes (`::: ... :::`), voice recordings, handwritten Bible margins, Supernote `.note`/`.mark`, or reMarkable `.rmdoc` notebooks into `.leaf`? See [Capture & Convert](/docs/workflows/capture).

## Supported Formats

| Format (`--from`) | File Types | What Gets Imported |
| --- | --- | --- |
| `route-bible` | `.jsonl`, `.json` (`/v2/bootstrap`) | Selah Vault v2 highlights (contiguous verses merged into ranges like `JHN.3.16-18`), margin notes, and reading progress |
| `markdown` / `obsidian` | `.md`, `.markdown`, pasted text | Passage headings, verse quotes, `#tags`, `[[wikilinks]]`, and bullet outlines |
| `html` | `.html`, `.htm` | Logos Notes `Print/Export -> Web Page (.html)`, AndBible Study Pads, Interleaf archival HTML, and saved web pages (tags/scripts stripped; `ref.ly` and verse anchors preserved) |
| `logos` | `.html`, `.txt`, `.csv`, `.json` | Clippings, margin notes, highlights, and anchor references |
| `olive-tree` / `readwise` / `csv` | `.csv`, `.tsv` | Olive Tree exports (`Category` as `#tag`, `Bookmark` marks, `Date Created`), Readwise CSVs (extracts embedded Bible refs and translation codes), AndBible CSVs, and spreadsheets |
| `youversion` | `.json`, `.txt`, pasted text | Highlights, bookmarks, notes, colors, and translation tags |
| `tsk` | `.txt`, `.tsv` | OpenBible / Treasury of Scripture Knowledge cross-reference tables (with `--min-votes` filtering) |
| `json` | `.json` | Generic JSON arrays of study items or Interleaf IR JSON |
| `leaf` | `.leaf` | Existing `.leaf` files (re-formatted, tagged, or merged) |

By default, `--from auto` inspects the file extension and contents to pick the right parser automatically.

## CLI Import Examples

Merge a `route.bible` Selah Vault export directly into your single master `study.leaf` file:

```bash
leaf import route-bible-vault-2026-12-16.jsonl --into study.leaf
```

Import a Logos `Print/Export -> Web Page (.html)` notebook or an Olive Tree `.csv` export:

```bash
leaf import logos-romans.html --tag #logos --into study.leaf
leaf import olive-tree-notes.csv --from olive-tree --into study.leaf
```

Pipe text copied from YouVersion (`my.bible.com`), Bible Gateway, ESV.org, or Accordance directly from `stdin` using `-`:

```bash
pbpaste | leaf import - --tag #youversion --into study.leaf
```

Import an entire Obsidian folder of Bible notes, automatically tagging each file's notes by filename stem:

```bash
leaf import ~/Vault/Bible/ --from obsidian --tag-from-file --into study.leaf
```

Build a standalone OpenBible / TSK cross-reference overlay layer keeping only high-consensus links (`>= 20` votes):

```bash
leaf import cross_references.txt --from tsk --min-votes 20 --by source:tsk --out tsk.leaf
```

## Importing in the Web Reader

Open the Script Drawer in the [Interleaf Web Reader](/), then:

- Click **Import** (or drop any file anywhere on the page) to load `.leaf`, `route.bible`, Logos `.html`/`.txt`, Olive Tree `.csv`, Readwise `.csv`, Obsidian `.md`, TSK, or JSON.
- Press `⌘V` / `Ctrl+V` anywhere on the reading page (or run **Paste text to import** in `⌘K`) to paste notes and highlights copied from YouVersion, Bible Gateway, ESV.org, Accordance, Logos, or Apple Notes directly from your clipboard.

Both paths show a live preview of detected format, artifact counts, and tags, letting you **Merge into file**, **Mount layer**, or **Replace**.

## Exporting & Syncing Outward

Leave Interleaf anytime or pass your study down to family with zero accounts:

- **One-click Web Reader export (`Export` menu or `⌘K`):**
  - **Read-only share link (`/s#v1.<payload>`)** — zero-server compressed URL fragment sharing your full `.leaf` file or any query-filtered subsection (whole chapter, whole book, `#tag`, Strong's code, or verse text search). The recipient sees only the shared study — never the query — with an instant **Pretty / Raw `.leaf`** toggle.
  - **Interleaf study (`.leaf`)** — canonical plain-text archive
  - **Printable HTML (`.html`)** — self-contained book layout with zero external dependencies that opens in any browser and prints cleanly to paper or PDF (`Cmd+P` also prints the active reader chapter cleanly via `@media print`)
  - **Markdown (`.md`)** and **Obsidian Markdown (`[[md]]`)** — lossless semantic round-trip
  - **Spreadsheet CSV (`.csv`)** — RFC 4180 table for Excel, Numbers, Google Sheets, Airtable, and Anki
  - **Structured JSON (`.json`)** — parsed document IR for scripts and agents
  - **Git repository (`.bundle`)** — full offline commit history (`git clone`)
- **Browser Obsidian / Local Folder Sync:** Link any local folder or Obsidian vault in the History tab (via the File System Access API) to sync `study.leaf`, `Index.md`, `Books/<Book>.md`, and `Chains/<Chain>.md` directly on disk.
- **CLI export & two-way sync:**

```bash
leaf export study.leaf --out study.md
leaf export study.leaf --format html --out study.html
leaf export study.leaf --format csv --out study.csv
leaf export study.leaf --format json --out study.json
leaf export study.leaf --format obsidian --out ~/Vault/Bible/
leaf sync study.leaf ~/Vault/Bible/
```
