---
title: "Export YouVersion Notes"
seoTitle: "Export YouVersion Highlights & Bible Notes to Plain Text (.leaf / Markdown)"
description: "Export YouVersion highlights, bookmarks, and Bible notes into one portable plain-text .leaf file, Markdown, HTML, CSV, or Git—with zero lock-in."
section: "Workflows"
order: 11.1
---

# Export YouVersion Notes to Plain Text

YouVersion holds decades of highlights and study notes behind an account login. Interleaf lets you pull those annotations into **one portable UTF-8 `.leaf` file**—preserving highlight colors, translation tags (`[tr <CODE>]`), bookmarks, and margin notes—and export to Markdown, archival HTML, CSV, JSON, or Git anytime.

## Option 1: Direct OAuth Import (Web & iOS)

1. Open [Interleaf](https://interleaf.bible) (or the native iOS app)—no Interleaf account required.
2. Open **Study Controls** or press `⌘K` and choose **Import from YouVersion**.
3. Sign in with YouVersion OAuth to pull your highlights, notes, and bookmarks locally into your `.leaf` file.
4. Choose **Merge into file** (deduplicated into one master archive) or **Mount as layer** (kept separate for review).

## Option 2: Clipboard or Export File via `interleaf` CLI

Install the offline CLI (`curl -fsSL https://raw.githubusercontent.com/dpshde/interleaf/main/scripts/install.sh | sh`), then pipe copied YouVersion notes or a YouVersion `.json`/`.txt` export directly into `study.leaf`:

```bash
# Paste copied YouVersion highlights/notes from your clipboard
pbpaste | interleaf import - --from youversion --tag #youversion --into study.leaf

# Or import a saved YouVersion JSON / text export file
interleaf import youversion-export.json --tag #youversion --into study.leaf

# Verify canonical chapter/verse bounds across all 85 books
interleaf check study.leaf
```

## What Gets Preserved

```interleaf
@ROM.8.28
  mark gold "all things work together for good" #youversion [tr BSB]
  note: #youversion
    Anchored to v. 29 — conformed to the image of His Son.
```

- **Colors:** Mapped cleanly to canonical styles (`gold`, `blue`, `green`, `pink`, `purple`, `orange`, `underline`).
- **Translations:** Phrase highlights retain `[tr <CODE>]` and degrade safely to verse-level marks in any other Bible translation.
- **Deduplication:** Re-importing later merges cleanly without duplicating existing highlights or notes.

## Export Anywhere

Once your notes are in `study.leaf`, generate static archival copies or keep them in Git:

```bash
interleaf export study.leaf --out study.md
interleaf export study.leaf --format html --out study.html
interleaf export study.leaf --format obsidian --out ~/Vault/Bible/
```

See [Importing Studies](/docs/workflows/importing) for all supported formats, or fork the [Interleaf Study Garden template](https://github.com/dpshde/interleaf-study-garden) to back up and publish `study.leaf` with GitHub Actions.
