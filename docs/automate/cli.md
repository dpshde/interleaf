---
title: "The CLI & TUI"
seoTitle: "interleaf CLI & TUI — Offline Plain-Text .leaf Bible Study in the Terminal"
description: "Single zero-CGo interleaf binary with offline Bubbletea TUI, BSB Scripture, .leaf validation, formatting, querying, YouVersion/Logos import, and local stdio MCP."
section: "Automate"
order: 13
---

# The CLI & TUI

**`interleaf`** is one zero-CGo binary embedding Interleaf's Rust WASM core + offline BSB corpus. Full flag table: [CLI Commands](/docs/reference/cli).

## Install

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

## Daily Study & TUI (Offline, Zero Account)

```bash
interleaf study.leaf                                                             # Bubbletea TUI (1-8 views, / query, n/m/r add, v verify, e $EDITOR)
interleaf -f study.leaf mark ROM.8.28 gold "all things work together" --tag providence
interleaf -f study.leaf note ROM.8.28 "Anchored in God's eternal purpose." --tag suffering
interleaf -f study.leaf log GEN.1 GEN.2 --plan "Bible in a Year"
interleaf -f study.leaf xref ROM.8.28 GEN.50.20 --rel parallel
interleaf -f study.leaf verify ROM.8.28
interleaf -f study.leaf read --md --wikilinks
```

## Batch Validation, Format, Convert & Query

```bash
interleaf check study.leaf studies/                                              # exits 1 on E001-E019
interleaf info examples/romans-8-study.leaf                                      # counts & blame breakdown
interleaf fmt --write --order canonical study.leaf                               # idempotent format & sort (--scope HAG.1)
interleaf convert --write study.leaf                                             # ground ::: draft blocks offline (--scope, --hint, --keep-note)
interleaf query study.leaf 'artifacts where trusted = false' --json
interleaf query personal.leaf tsk.leaf 'xrefs where ref in ROM.8 group by file'
interleaf bench                                                                  # 20,000-artifact 50-yr benchmark
```

## Import, Export, Sync & MCP

```bash
interleaf merge personal.leaf sermons.leaf --tag-from-file --out master.leaf
interleaf git setup --global          # semantic 3-way git merge + @REF git diff headers for *.leaf
interleaf import route-bible-vault.jsonl --into master.leaf
pbpaste | interleaf import - --into master.leaf
interleaf export master.leaf --format html --out study.html
interleaf sync master.leaf ~/Vault/Bible/

interleaf -f study.leaf mcp            # offline stdio MCP server
interleaf login && interleaf --remote  # OAuth 2.1 + PKCE live /v1/leaf sync (pull / push)
```
