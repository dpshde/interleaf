---
title: "CLI Commands"
seoTitle: "interleaf CLI Command Reference — check, fmt, query, convert, import & mcp"
description: "Complete subcommand and flag reference for the interleaf CLI, Bubbletea TUI, .leaf validator/formatter, query runner, importer/exporter, and stdio MCP server."
section: "Reference"
order: 16
reference: "commands"
---

# CLI Commands

Global flags (before any subcommand, or after `mcp`): `-f` / `--file <path.leaf>` (`INTERLEAF_FILE`), `--remote`, `--origin <url>` (`INTERLEAF_ORIGIN`), `--token <sv2...>` (`INTERLEAF_TOKEN`).

Target resolution order: `-f` / positional `.leaf` / `INTERLEAF_FILE` → `--remote` / `--token` / `INTERLEAF_TOKEN` → `./study.leaf` (or single `*.leaf`) → saved login (`$XDG_CONFIG_HOME/interleaf/config.json`) → `./study.leaf`.

## Interactive, Daily & Sync Subcommands

| Command | Purpose & Flags |
| --- | --- |
| `interleaf [file.leaf]` | Launch Bubbletea TUI (`1`–`8` views, `/` query, `n`/`m`/`r` add, `v` verify, `d` delete, `e` `$EDITOR`, `s` source, `?` help) |
| `interleaf read [file.leaf]` | Print raw `.leaf`, `--pretty` (`--width`, `--theme ink\|paper`, `--no-color`), `--canonical`, `--json` (AST), or `--md` (`--wikilinks`) |
| `interleaf mark <REF> <style> ["quote"]` | Add highlight (`--tag <tags>`, `--tr <CODE>`) |
| `interleaf note <REF> "<text\|->"` | Add margin note (`--tag <tags>`, `-` reads `stdin`) |
| `interleaf log <REF...>` | Append `read` date (`--plan "<name>"`, `--date YYYY-MM-DD`) |
| `interleaf xref <FROM> <TO>` | Add cross-reference (`--rel <rel>`, `--bi` for `<->`) |
| `interleaf verify <REF\|id>` | Stamp `verified human:<id> YYYY-MM-DD` onto `proposed` item(s) |
| `interleaf edit [file.leaf]` | Syntax-highlighted `.leaf` editor with Raw ↔ Pretty toggle (`--web` opens a native WebKit overlay via `leaf browser --overlay` or local browser with `Cmd+E` / `Cmd+S`; `--tui` terminal mode; `--external` `$EDITOR`) |
| `interleaf login` / `logout` / `status` | OAuth 2.1 + PKCE or `--token sv2...` (`--origin`, `--scope`) |
| `interleaf pull [out.leaf]` / `push [in.leaf]` | Pull (`--canonical`) or push (`--patch` additive `PATCH`, default `PUT` + `If-Match`) |
| `interleaf mcp [file.leaf]` | Run stdio MCP server (`-f <path.leaf>`, `--remote`) |

## Batch Automation Subcommands

| Command | Key Flags | Behavior |
| --- | --- | --- |
| `interleaf check <path...>` | `--strict` | Validate files/directories offline (`0` ok, `1` on `E001`–`E019`; `--strict` rejects `W004`/`W007`) |
| `interleaf info <path...>` | — | Print author, artifact counts, provenance breakdown, diagnostics |
| `interleaf fmt [path...]` | `-w` / `--write`, `--order <mode>`, `--scope <REF>` | Idempotent canonical format (`canonical`, `chronological`, `recent`, `date-added`, `date-modified`; optional `--scope HAG.1` or `--scope HAG`) |
| `interleaf convert [path...]` | `-w` / `--write`, `--scope <REF>`, `--hint <text>`, `--keep-note` | Offline `v6-Det` conversion of closed `::: ... :::` blocks into `[via tool:convert]` proposals (supports scoped view, fallback passage/`#tag` hint, and preserving elided prose) |
| `interleaf query [path...] "<expr>"` | `-q` / `--query`, `--json`, `--count` | Run Part II queries across one file, multiple files, or a directory |
| `interleaf merge <path...>` | `--by`, `--title`, `--date`, `--tag`, `--tag-from-file`, `--no-dedupe`, `--order`, `-o` / `--out`, `--git-driver` | Deduplicate and merge multiple `.leaf` files or folders (or run as Git's 3-way merge driver via `--git-driver %O %A %B`) |
| `interleaf git setup` | `--global`, `--no-attributes`, `--print` | Configure Git's semantic 3-way `.leaf` merge driver and `@REF` diff hunk headers (`*.leaf merge=interleaf diff=interleaf`) |
| `interleaf import <path... \| ->` | `-f` / `--from`, `--by`, `--title`, `--style`, `--tr`, `--tag`, `--tag-from-file`, `--min-votes`, `--into`, `-o` / `--out` | Convert `route-bible`, `bible-rs`, `youversion`, `obsidian`, `markdown`, `logos`, `html`, `olive-tree`, `readwise`, `csv`, `tsk`, `json`, `leaf` |
| `interleaf export [path...]` | `-f` / `--format` (`markdown`, `obsidian`, `html`, `csv`, `json`), `--obsidian`, `--wikilinks`, `--no-frontmatter`, `-o` / `--out` | Export `.leaf` while preserving human–AI provenance |
| `interleaf sync <file.leaf> <dir>` | — | Two-way sync between `<file.leaf>` and an Obsidian / Markdown vault folder |
| `interleaf bench` | — | Parse a synthetic 20,000-annotation (~1.2 MB) 50-year study archive via WASM |

```bash
interleaf check studies/ && interleaf fmt --write --order canonical study.leaf
interleaf query study.leaf 'artifacts where trusted = false' --json
interleaf import route-bible-vault.jsonl --into study.leaf
interleaf export study.leaf --format obsidian --out ./vault
```
