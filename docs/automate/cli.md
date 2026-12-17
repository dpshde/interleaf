---
title: "The CLI & TUI"
description: "Study in the terminal with the offline-capable Go CLI, Bubbletea TUI, and stdio MCP server (leaf), and automate batch validation, imports, and benchmarks with the Rust CLI (interleaf)."
section: "Automate"
order: 11
---

# The CLI & TUI

Interleaf ships two focused command-line tools so daily terminal study and batch automation each stay small and zero-friction:

- **`leaf` (Go CLI, Bubbletea TUI & stdio MCP server):** Interactive paper-toned terminal TUI, quick annotation commands (`mark`, `note`, `log`, `xref`, `verify`, `edit`), local offline `.leaf` editing OR live `/v1/leaf` sync (`login`, `pull`, `push`), and an embedded stdio MCP server (`leaf mcp`). Zero CGo, single static binary.
- **`interleaf` (Zero-Dependency Rust CLI):** Batch validation (`check`), canonical formatting and auto-ordering (`fmt`), multi-file/directory queries (`query`), merging (`merge`), third-party imports (`import`), Markdown/Obsidian export & two-way sync (`export`, `sync`), and the 50-year archive benchmark (`bench`).

Inspect every subcommand and flag in [CLI Commands](/docs/reference/cli).

## Interactive TUI & Daily Study (`leaf`)

Install `leaf` with `mise` or `curl`:

```bash
mise use -g go:github.com/dpshde/interleaf/cli/cmd/leaf@latest
# or:
curl -fsSL https://raw.githubusercontent.com/dpshde/interleaf/main/scripts/install-leaf.sh | sh
```

### Offline Local `.leaf` Workflow (Zero Account Required)

`leaf` operates directly on any local `.leaf` file with no login or network connection:

```bash
# Open interactive Bubbletea TUI (press 1-8 for views, / to query, n/m/r to add, v to verify, e for $EDITOR)
leaf study.leaf

# Add annotations and query straight from your shell
leaf -f study.leaf mark ROM.8.28 gold "all things work together for good" --tag providence
leaf -f study.leaf note ROM.8.28 "Anchored in God's eternal purpose." --tag suffering
leaf -f study.leaf log GEN.1 GEN.2 --plan "Bible in a Year"
leaf -f study.leaf xref ROM.8.28 GEN.50.20 --rel parallel
leaf -f study.leaf verify ROM.8.28
leaf -f study.leaf query "notes where ref in ROM.8"
leaf -f study.leaf read --md --wikilinks
```

### Optional Remote `/v1/leaf` Live Sync

Sign in once with browser OAuth 2.1 + PKCE (ephemeral `127.0.0.1` loopback) or save a Personal Access Token:

```bash
leaf login                                  # browser OAuth 2.1 + PKCE
leaf login --token sv2.<user>.<secret>      # headless / CI / agent PAT
leaf --remote                               # live-synced TUI (wss://.../v1/leaf pokes)
leaf pull study.leaf                        # download remote .leaf locally
leaf push study.leaf --patch                # additive union merge via PATCH /v1/leaf
leaf push study.leaf                        # full PUT /v1/leaf with If-Match concurrency
```

### Embedded Stdio MCP Server (`leaf mcp`)

Serve any local `.leaf` file (offline) or remote `/v1/leaf` study over MCP stdio with no separate server process:

```bash
leaf -f study.leaf mcp       # 100% offline local .leaf file
leaf --remote mcp            # synced remote /v1/leaf server
```

See [Agents & MCP](/docs/automate/agents) for Claude Desktop, Claude Code, and Cursor configs.

## Batch Validation, Imports & Benchmarks (`interleaf`)

The standalone Rust `interleaf` binary (~537 KB, zero external crates) embeds the full 1,189-chapter `v11n: eng` table and multi-format importers.

### Validate in CI or Pre-Commit Hooks

Pass one file, multiple files, or a directory. `interleaf check` exits `0` when all files have zero errors and exits `1` if any `E001`–`E019` diagnostic is found:

```bash
interleaf check study.leaf
interleaf check studies/
```

### Inspect Document Summary

Print author, versification, parse time, and counts of artifacts, chains, rules, and warnings:

```bash
interleaf info examples/romans-8-study.leaf
```

### Format and Auto-Order

Format to stdout by default, or pass `--write` (`-w`) to update files in place. Add `--order` to sort `@REF` blocks deterministically:

```bash
interleaf fmt study.leaf                         # print formatted .leaf to stdout
interleaf fmt --write study.leaf                 # format in place
interleaf fmt --write --order canonical studies/ # format & canonically sort a directory
```

### Query Single or Multiple Files

`interleaf query` supports human-readable grouped output, `--count`, and structured `--json` for scripts and agents:

```bash
interleaf query study.leaf 'artifacts where by = ai:* and verified = none'
interleaf query study.leaf 'notes where tag = #justification' --json
interleaf query personal.leaf tsk.leaf 'xrefs where ref in ROM.8 group by file'
interleaf query study.leaf 'reads where date = 2026-*' --count
```

### Merge Layers, Import, Export & Sync Obsidian

Collapse multiple `.leaf` files into one canonical file, import exports from `route.bible`, Obsidian, Logos `.html`/`.txt`, Olive Tree `.csv`, Readwise, YouVersion, or `stdin` (`-`), export to Markdown, Obsidian, printable HTML, CSV, or JSON, or run two-way Obsidian vault sync:

```bash
interleaf merge personal.leaf sermons.leaf --tag-from-file --out master.leaf
interleaf import route-bible-vault.jsonl --into master.leaf
pbpaste | interleaf import - --into master.leaf
interleaf export master.leaf --format html --out bible-study.html
interleaf export master.leaf --format csv --out bible-study.csv
interleaf sync master.leaf ~/Vault/Bible/
```

### Run the 50-Year Archive Benchmark

Measure parsing speed on a synthetic 20,000-artifact (~1.3 MB) lifelong study file:

```bash
interleaf bench   # or: mise run bench
```

On Apple Silicon, `interleaf-core` parses and validates all 20,000 artifacts with zero errors in ~15–20 ms (>65 MB/s).
