---
title: "CLI Commands"
description: "Complete reference for every public interleaf CLI subcommand and flag."
section: "Reference"
order: 13
reference: "commands"
---

# CLI Commands

This page lists every public `interleaf` command and flag. See [The CLI](/docs/automate/cli) for practical workflows and shell pipelines.

## Commands

### `interleaf check <path...>`

Validate one or more `.leaf` files or directories against the v0.1 grammar, canonical `v11n: eng` 1,189-chapter verse bounds, and strict human–AI blame rules.

- Exits `0` if every file has zero errors (warnings are printed to `stderr` without failing).
- Exits `1` if any `E001`–`E019` diagnostic is emitted or a path is unreadable.

```bash
interleaf check examples/romans-8-study.leaf
interleaf check studies/
```

### `interleaf info <path...>`

Print parse duration, header author (`by`), versification (`v11n`), and counts of artifacts, chains, rules, and warnings for each `.leaf` file (plus totals when multiple files are passed).

```bash
interleaf info examples/
```

### `interleaf fmt [options] <path...>`

Format `.leaf` files into canonical, idempotent v0.1 syntax (`fmt(fmt(x)) == fmt(x)`). Prints to `stdout` for a single file unless `--write` is passed.

| Flag | Values / Default | Description |
| --- | --- | --- |
| `--write`, `-w` | flag | Rewrite file(s) in place (required when formatting multiple files or a directory) |
| `--order <mode>` | `canonical`, `chronological`, `recent`, `date-added`, `date-modified` | Reorder `@REF` passage blocks deterministically while formatting |

```bash
interleaf fmt study.leaf
interleaf fmt --write --order canonical study.leaf
```

### `interleaf query <path...> "<query>" [options]`

Evaluate an Interleaf query across one or more `.leaf` files or directories without needing Bible text loaded (for `artifacts`, `marks`, `notes`, `xrefs`, `reads`, `chains`, and `chapters`).

| Flag | Values / Default | Description |
| --- | --- | --- |
| `-q`, `--query <expr>` | string | Pass query explicitly instead of as trailing positional argument(s) |
| `--json` | flag | Emit structured JSON output including `ok`, `items`, `group_by`, and `total_before_limit` |
| `--count` | flag | Print only the number of matching items |

```bash
interleaf query study.leaf 'artifacts where by = ai:* and verified = none' --json
interleaf query personal.leaf tsk.leaf 'xrefs where ref in ROM.8 group by file'
interleaf query study.leaf --query 'chapters where ref in ROM and has no read' --count
```

### `interleaf merge <path...> [options]`

Collapse multiple `.leaf` files or directories into one canonical `.leaf` file.

| Flag | Values / Default | Description |
| --- | --- | --- |
| `--by <actor>` | actor string | Override the merged file's header `by` actor (e.g. `human:dylan`) |
| `--title "<title>"` | string | Set the merged document's `title` header |
| `--date <YYYY-MM-DD>` | ISO date | Set the merged document's `date` header |
| `--tag <#tag>` | repeatable | Attach `#tag` to all merged `mark` and `note` artifacts |
| `--tag-from-file` | flag | Convert each input filename stem into a `#tag` on its marks and notes |
| `--no-dedupe` | flag | Preserve duplicate artifacts instead of deduplicating |
| `--order <mode>` | `canonical` (default) or any order mode | Ordering mode for merged `@REF` blocks |
| `--out`, `-o <file.leaf>` | path (default `stdout`) | Write merged `.leaf` document to disk |

```bash
interleaf merge studies/ --tag-from-file --order canonical --out master.leaf
```

### `interleaf import <path...> [options]`

Convert third-party Bible study exports into valid Part I `.leaf` documents.

| Flag | Values / Default | Description |
| --- | --- | --- |
| `--from`, `-f <fmt>` | `auto` (default), `route-bible`, `markdown`, `obsidian`, `csv`, `tsv`, `youversion`, `logos`, `tsk`, `json`, `leaf` | Source format parser |
| `--by <actor>` | `human:dylan` (`source:tsk` for `tsk`) | Author or source actor for imported artifacts |
| `--title "<title>"` | string | Document title |
| `--style <style>` | `gold`, `blue`, `green`, `pink`, `purple`, `orange`, `underline` | Default highlight style when the source omits a color |
| `--tr <CODE>` | translation code | Default `[tr <CODE>]` tag (e.g. `BSB`, `ESV`, `KJV`) |
| `--tag <#tag>` | repeatable | Attach `#tag` to imported marks and notes |
| `--tag-from-file` | flag | Attach each input filename stem as a `#tag` |
| `--min-votes <n>` | integer | Minimum consensus vote threshold for OpenBible / TSK TSV imports |
| `--into <master.leaf>` | path | Merge imported entries directly into an existing master `.leaf` file with deduplication |
| `--out`, `-o <file.leaf>` | path (default `stdout`) | Write a standalone `.leaf` layer file |

```bash
interleaf import route-bible-vault.jsonl --into study.leaf
interleaf import cross_references.txt --from tsk --min-votes 20 --out tsk.leaf
```

### `interleaf export <path...> [options]`

Export one or more `.leaf` files into clean Markdown or a multi-file Obsidian vault (`Index.md`, `Books/<Book>.md`, `Chains/<Chain>.md`) while keeping strict human–AI provenance visible.

| Flag | Values / Default | Description |
| --- | --- | --- |
| `--format`, `-f <fmt>` | `markdown` (default), `obsidian` | Single Markdown file or structured Obsidian vault folder |
| `--obsidian` | flag | Shorthand for `--format obsidian --wikilinks` |
| `--wikilinks` | flag | Emit Obsidian `[[REF]]` wikilinks in single-file Markdown output |
| `--no-frontmatter` | flag | Omit YAML frontmatter |
| `--out`, `-o <path>` | file or directory | Output `.md` file (default `stdout`) or vault directory (required for `obsidian`) |

```bash
interleaf export study.leaf --out study.md
interleaf export study.leaf --format obsidian --out ./vault
```

### `interleaf sync <study.leaf> <vault-dir>`

Perform a two-way local sync between a canonical `.leaf` file and an Obsidian / Markdown folder: imports user-authored `.md` notes into `<study.leaf>` with deduplication, then writes updated `Index.md`, `Books/<Book>.md`, and `Chains/<Chain>.md` notes.

```bash
interleaf sync study.leaf ~/Vault/Bible/
```

### `interleaf bench`

Generate and parse a synthetic 50-year lifelong Bible study archive (20,000 annotations, ~1.3 MB) in memory and print throughput in milliseconds and MB/s. Exits `1` if any parse error occurs.

```bash
interleaf bench
```
