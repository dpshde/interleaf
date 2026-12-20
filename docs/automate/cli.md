---
title: "The CLI & TUI"
description: "Study, validate, format, query, import, export, sync, and serve MCP from the terminal with leaf — one zero-CGo binary powered by Interleaf's embedded Rust WASM core."
section: "Automate"
order: 12
---

# The CLI & TUI

Interleaf ships a single command-line binary — **`leaf`** — powered by the same embedded Rust WASM core (`interleaf-core` + `interleaf-import`) that runs in the Web Reader and Worker:

- **Interactive TUI & daily study:** Paper-toned Bubbletea reader with embedded offline BSB Scripture, quick annotation commands (`mark`, `note`, `log`, `xref`, `verify`, `edit`, `passage`), and optional live `/v1/leaf` sync (`login`, `pull`, `push`).
- **Batch automation & migration:** Strict validation (`check`), canonical formatting and auto-ordering (`fmt`), multi-file/directory Part II queries (`query`), merging (`merge`), third-party imports (`import`), Markdown/Obsidian/HTML/CSV/JSON export & two-way sync (`export`, `sync`), embedded stdio MCP (`mcp`), and the 50-year archive benchmark (`bench`).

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

## Batch Validation, Imports & Benchmarks

Every batch command runs offline inside `leaf` via the embedded Rust WASM engine (`interleaf-core` + `interleaf-import`), including the full 1,189-chapter `v11n: eng` table and all 12 third-party importers.

### Validate in CI or Pre-Commit Hooks

Pass one file, multiple files, or a directory. `leaf check` exits `0` when all files have zero errors and exits `1` if any `E001`–`E019` diagnostic is found:

```bash
leaf check study.leaf
leaf check studies/
```

### Inspect Document Summary

Print author, artifact counts, blame breakdown, and diagnostics:

```bash
leaf info examples/romans-8-study.leaf
```

### Format, Auto-Order & Convert Draft Fences

Format to stdout by default, or pass `--write` (`-w`) to update files in place. Add `--order` to sort `@REF` blocks deterministically, or run `leaf convert` to ground column-0 `::: ... :::` draft containers offline against the embedded BSB corpus:

```bash
leaf fmt study.leaf                         # print formatted .leaf to stdout
leaf fmt --write study.leaf                 # format in place
leaf fmt --write --order canonical studies/ # format & canonically sort a directory
leaf convert --write study.leaf             # convert fenced draft blocks into proposed @REF entries
```

### Query Single or Multiple Files

`leaf query` supports human-readable grouped output, `--count`, and structured `--json` for scripts and agents:

```bash
leaf query study.leaf 'artifacts where by = ai:* and verified = none'
leaf query study.leaf 'notes where tag = #justification' --json
leaf query personal.leaf tsk.leaf 'xrefs where ref in ROM.8 group by file'
leaf query study.leaf 'reads where date = 2026-*' --count
```

### Merge Layers, Import, Export & Sync Obsidian

Collapse multiple `.leaf` files into one canonical file, import exports from `route.bible`, Obsidian, Logos `.html`/`.txt`, Olive Tree `.csv`, Readwise, YouVersion, or `stdin` (`-`), export to Markdown, Obsidian, printable HTML, CSV, or JSON, or run two-way Obsidian vault sync:

```bash
leaf merge personal.leaf sermons.leaf --tag-from-file --out master.leaf
leaf import route-bible-vault.jsonl --into master.leaf
pbpaste | leaf import - --into master.leaf
leaf export master.leaf --format html --out bible-study.html
leaf export master.leaf --format csv --out bible-study.csv
leaf sync master.leaf ~/Vault/Bible/
```

### Run the 50-Year Archive Benchmark

Measure parsing speed on a synthetic 20,000-artifact (~1.2 MB) lifelong study file:

```bash
leaf bench   # or: mise run bench
```
