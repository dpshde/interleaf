---
title: "CLI Commands"
description: "Subcommand and flag reference for leaf — Interleaf's unified CLI, Bubbletea TUI, batch tool, and stdio MCP server."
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
| `leaf [file.leaf]` | Launch Bubbletea TUI (`1`–`8` views, `/` query, `n`/`m`/`r` add, `v` verify, `d` delete, `e` `$EDITOR`, `s` source, `?` help) |
| `leaf read [file.leaf]` | Print raw `.leaf`, `--canonical`, `--json` (AST), or `--md` (`--wikilinks`) |
| `leaf mark <REF> <style> ["quote"]` | Add highlight (`--tag <tags>`, `--tr <CODE>`) |
| `leaf note <REF> "<text\|->"` | Add margin note (`--tag <tags>`, `-` reads `stdin`) |
| `leaf log <REF...>` | Append `read` date (`--plan "<name>"`, `--date YYYY-MM-DD`) |
| `leaf xref <FROM> <TO>` | Add cross-reference (`--rel <rel>`, `--bi` for `<->`) |
| `leaf verify <REF\|id>` | Stamp `verified human:<id> YYYY-MM-DD` onto `proposed` item(s) |
| `leaf edit [file.leaf]` | Open in `$EDITOR` (commits via `PUT` + `If-Match` when `--remote`) |
| `leaf login` / `logout` / `status` | OAuth 2.1 + PKCE or `--token sv2...` (`--origin`, `--scope`) |
| `leaf pull [out.leaf]` / `push [in.leaf]` | Pull (`--canonical`) or push (`--patch` additive `PATCH`, default `PUT` + `If-Match`) |
| `leaf mcp [file.leaf]` | Run stdio MCP server (`-f <path.leaf>`, `--remote`) |

## Batch Automation Subcommands

| Command | Key Flags | Behavior |
| --- | --- | --- |
| `leaf check <path...>` | `--strict` | Validate files/directories offline (`0` ok, `1` on `E001`–`E019`; `--strict` rejects `W004`/`W007`) |
| `leaf info <path...>` | — | Print author, artifact counts, provenance breakdown, diagnostics |
| `leaf fmt [path...]` | `-w` / `--write`, `--order <mode>`, `--scope <REF>` | Idempotent canonical format (`canonical`, `chronological`, `recent`, `date-added`, `date-modified`; optional `--scope HAG.1` or `--scope HAG`) |
| `leaf convert [path...]` | `-w` / `--write`, `--scope <REF>`, `--hint <text>`, `--keep-note` | Offline `v6-Det` conversion of closed `::: ... :::` blocks into `[via tool:convert]` proposals (supports scoped view, fallback passage/`#tag` hint, and preserving elided prose) |
| `leaf query [path...] "<expr>"` | `-q` / `--query`, `--json`, `--count` | Run Part II queries across one file, multiple files, or a directory |
| `leaf merge <path...>` | `--by`, `--title`, `--date`, `--tag`, `--tag-from-file`, `--no-dedupe`, `--order`, `-o` / `--out` | Deduplicate and merge multiple `.leaf` files or folders |
| `leaf import <path... \| ->` | `-f` / `--from`, `--by`, `--title`, `--style`, `--tr`, `--tag`, `--tag-from-file`, `--min-votes`, `--into`, `-o` / `--out` | Convert `route-bible`, `youversion`, `obsidian`, `markdown`, `logos`, `html`, `olive-tree`, `readwise`, `csv`, `tsk`, `json`, `leaf` |
| `leaf export [path...]` | `-f` / `--format` (`markdown`, `obsidian`, `html`, `csv`, `json`), `--obsidian`, `--wikilinks`, `--no-frontmatter`, `-o` / `--out` | Export `.leaf` while preserving human–AI provenance |
| `leaf sync <file.leaf> <dir>` | — | Two-way sync between `<file.leaf>` and an Obsidian / Markdown vault folder |
| `leaf bench` | — | Parse a synthetic 20,000-annotation (~1.2 MB) 50-year study archive via WASM |

```bash
leaf check studies/ && leaf fmt --write --order canonical study.leaf
leaf query study.leaf 'artifacts where trusted = false' --json
leaf import route-bible-vault.jsonl --into study.leaf
leaf export study.leaf --format obsidian --out ./vault
```
