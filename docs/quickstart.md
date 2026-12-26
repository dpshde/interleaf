---
title: "Quickstart"
seoTitle: "Interleaf (.leaf) Quickstart — Create, Validate & Query Bible Study Files"
description: "Install the interleaf CLI/TUI, write and validate your first plain-text .leaf Bible study file, run offline queries, and open it in the Web Reader or MCP."
section: ""
order: 2
---

# Quickstart

Write `.leaf` in any text editor, open it in the [Web Reader](/), or use **`interleaf`**—one zero-CGo binary containing the CLI, Bubbletea TUI, and stdio MCP server.

## 1. Install `interleaf`

Prebuilt binary via **mise** (macOS / Linux, SHA-256 verified):

```bash
mise use -g github:dpshde/interleaf@latest
```

Via **shell installer** (SHA-256 verified):

```bash
curl -fsSL https://raw.githubusercontent.com/dpshde/interleaf/main/scripts/install.sh | sh
```

Or build from source with Go (`CGO_ENABLED=0`):

```bash
CGO_ENABLED=0 go install github.com/dpshde/interleaf/cli/cmd/interleaf@latest
```

## 2. Create `study.leaf`

Every file starts with `by <actor>` followed by `@REF` blocks:

```interleaf
title "Gospel of John"
v11n eng
by human:dylan
date 2026-12-16

@JHN.1.1-5
  mark gold "the Word was God" #christology [tr BSB]
  xref -> GEN.1.1-3 [rel alludes]
  note: #christology
    - Echoes Genesis 1:1 ("In the beginning").
    - Light vs. darkness frames the Gospel; compare [[JHN.3.19-21]].

@JHN.1
  read 2026-12-16 [plan "Gospels in 30 Days"]
```

## 3. Validate, Format & Query

```bash
interleaf check study.leaf                                         # offline v11n & blame check
interleaf fmt --write --order canonical study.leaf                 # idempotent format & sort
interleaf query study.leaf 'notes where tag = #christology'        # query without a database
interleaf query study.leaf 'chapters where ref in JHN and has no read' --count
interleaf study.leaf                                               # launch interactive TUI
```

## 4. Open Anywhere

- **Web Reader:** Drop `study.leaf` (or exports from YouVersion, Logos, Obsidian, or `route.bible`) onto [interleaf.bible](/).
- **Open `.leaf` Library:** Mount 24 open commentaries & 341k TSK cross-references directly in the Reader (e.g. [Romans 8 + TSK](/?library=tsk&ref=ROM.8) or [Romans 8 + Calvin](/?library=john-calvin&ref=ROM.8)), or clone [`dpshde/interleaf-library`](https://github.com/dpshde/interleaf-library) locally.
- **Local AI / MCP:** Run `interleaf -f study.leaf mcp` (offline) or connect `https://account.route.bible/mcp` ([Agents & MCP](/docs/automate/agents)).
