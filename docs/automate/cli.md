---
title: "The CLI & TUI"
description: "Terminal Bubbletea TUI, daily study commands, batch check/fmt/convert/query/import/export, and stdio MCP in one zero-CGo leaf binary."
section: "Automate"
order: 13
---

# The CLI & TUI

**`leaf`** is one zero-CGo binary embedding Interleaf's Rust WASM core + offline BSB corpus. Full flag table: [CLI Commands](/docs/reference/cli).

## Install

Prebuilt binary via **mise** (macOS / Linux, Sigstore-signed via `packslip`, or `github:dpshde/interleaf@latest`):

```bash
mise use -g packslip:dpshde/interleaf@latest
```

Via **Nix** or **jdix** (flake):

```bash
nix profile install github:dpshde/interleaf
```

```bash
jdix run github:dpshde/interleaf -- study.leaf
```

Via **shell installer** (SHA-256 verified):

```bash
curl -fsSL https://raw.githubusercontent.com/dpshde/interleaf/main/scripts/install-leaf.sh | sh
```

## Daily Study & TUI (Offline, Zero Account)

```bash
leaf study.leaf                                                             # Bubbletea TUI (1-8 views, / query, n/m/r add, v verify, e $EDITOR)
leaf -f study.leaf mark ROM.8.28 gold "all things work together" --tag providence
leaf -f study.leaf note ROM.8.28 "Anchored in God's eternal purpose." --tag suffering
leaf -f study.leaf log GEN.1 GEN.2 --plan "Bible in a Year"
leaf -f study.leaf xref ROM.8.28 GEN.50.20 --rel parallel
leaf -f study.leaf verify ROM.8.28
leaf -f study.leaf read --md --wikilinks
```

## Batch Validation, Format, Convert & Query

```bash
leaf check study.leaf studies/                                              # exits 1 on E001-E019
leaf info examples/romans-8-study.leaf                                      # counts & blame breakdown
leaf fmt --write --order canonical study.leaf                               # idempotent format & sort (--scope HAG.1)
leaf convert --write study.leaf                                             # ground ::: draft blocks offline (--scope, --hint, --keep-note)
leaf query study.leaf 'artifacts where trusted = false' --json
leaf query personal.leaf tsk.leaf 'xrefs where ref in ROM.8 group by file'
leaf bench                                                                  # 20,000-artifact 50-yr benchmark
```

## Import, Export, Sync & MCP

```bash
leaf merge personal.leaf sermons.leaf --tag-from-file --out master.leaf
leaf import route-bible-vault.jsonl --into master.leaf
pbpaste | leaf import - --into master.leaf
leaf export master.leaf --format html --out study.html
leaf sync master.leaf ~/Vault/Bible/

leaf -f study.leaf mcp       # offline stdio MCP server
leaf login && leaf --remote  # OAuth 2.1 + PKCE live /v1/leaf sync (pull / push)
```
