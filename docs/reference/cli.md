---
title: "CLI Commands"
description: "Complete command and flag reference for both the Go leaf CLI/TUI/MCP binary and the zero-dependency Rust interleaf CLI."
section: "Reference"
order: 13
reference: "commands"
---

# CLI Commands

This page lists every public command and flag for both **`leaf`** (Go CLI, Bubbletea TUI, and stdio MCP server) and **`interleaf`** (zero-dependency Rust validation, merge, import, export, and benchmark CLI). See [The CLI & TUI](/docs/automate/cli) for practical workflows.

## `leaf` Commands (Go CLI, TUI & MCP)

### Global Flags & Source Resolution

Pass global flags before any subcommand (or directly after `mcp`):

| Flag | Env Var | Description |
| --- | --- | --- |
| `-f`, `--file <path.leaf>` | `INTERLEAF_FILE` | Operate 100% offline on a specific local `.leaf` file |
| `--remote` | — | Force remote `/v1/leaf` even when local `.leaf` files exist |
| `--origin <url>` | `INTERLEAF_ORIGIN` | Override API origin (default `https://account.route.bible`) |
| `--token <sv2...>` | `INTERLEAF_TOKEN` | Authenticate with an explicit Bearer token |

When no flag is given, `leaf` resolves its target in order: explicit `-f`/positional `.leaf`/`INTERLEAF_FILE` → explicit `--remote`/`--token`/`INTERLEAF_TOKEN` → local `study.leaf` (or single `*.leaf` in current directory) → saved login in `$XDG_CONFIG_HOME/interleaf/config.json` → local `./study.leaf`.

### `leaf [file.leaf]`

Launch the interactive Bubbletea TUI against a local `.leaf` file or remote `/v1/leaf` server (with live `wss://.../v1/leaf` pokes).

- **Keys:** `1`–`8` / `Tab` switch views (`All`, `Marks`, `Notes`, `Xrefs`, `Reads`, `Proposed`, `Chains`, `Source`), `/` filter or Part II query, `n`/`m`/`r` add margin note/highlight/chapter read, `v` verify an AI-proposed artifact, `d` delete, `e` open in `$EDITOR`, `s` toggle raw `.leaf` source, `R` refresh, `?` help, `q` quit.

### `leaf read [file.leaf] [options]`

Print the study document as raw `.leaf`, canonical `.leaf` (`--canonical`), parsed JSON AST (`--json`), or clean Markdown (`--md`, optional `--wikilinks`).

### `leaf query "<expr>" [--json|--count]`

Evaluate a Part II query expression locally or via `GET /v1/leaf?q=`.

### `leaf info | check [file.leaf]`

Print summary counts, provenance stats, and diagnostics (`check` exits `1` on any error).

### `leaf mark <REF> <style> ["quote"] [--tag <tags>] [--tr <CODE>]`

Add a highlight (`gold`, `blue`, `green`, `pink`, `purple`, `orange`, `underline`).

### `leaf note <REF> "<text>" [--tag <tags>]`

Add a single-line or multi-line margin note (pass `-` to read note text from `stdin`).

### `leaf log <REF...> [--plan "<name>"] [--date YYYY-MM-DD]`

Log one or more completed chapter or passage reading touches (`read`).

### `leaf xref <FROM> <TO> [--rel <relation>] [--bi]`

Add a cross-reference (`quotes`, `alludes`, `fulfills`, `parallel`, `contrasts`, `see`; `--bi` for `<->`).

### `leaf verify <REF|id>`

Stamp human verification (`verified human:<id> YYYY-MM-DD`) onto AI-proposed artifact(s) while preserving original `by ai:*` attribution.

### `leaf edit [file.leaf]`

Open the study in `$EDITOR` and save locally or commit remotely via `PUT /v1/leaf` with `If-Match`.

### `leaf pull [out.leaf] [--canonical]` / `leaf push [in.leaf] [--patch]`

Pull remote `/v1/leaf` to disk, or push a local `.leaf` file via additive `PATCH` (`--patch`) or optimistic `PUT`.

### `leaf mcp [file.leaf] [-f <path.leaf>] [--remote]`

Run the stdio Model Context Protocol (MCP) JSON-RPC 2.0 server exposing 7 tools (`leaf_summary`, `leaf_read`, `leaf_query`, `leaf_validate`, `leaf_propose`, `leaf_patch`, `leaf_put`), 3 resources, and 2 prompts against a local `.leaf` file or remote `/v1/leaf`.

### `leaf login [--token sv2...] [--origin <url>] [--scope "<scopes>"]` / `leaf logout` / `leaf status`

Sign in with browser OAuth 2.1 + PKCE or save a PAT, remove saved credentials, or inspect active local/remote target.

## `interleaf` Commands (Rust CLI)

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

### `interleaf import <path... | -> [options]`

Convert third-party Bible study exports (or clipboard/piped text via `-`) into valid Part I `.leaf` documents.

| Flag | Values / Default | Description |
| --- | --- | --- |
| `--from`, `-f <fmt>` | `auto` (default), `route-bible`, `markdown`, `obsidian`, `html`, `csv`, `tsv`, `olive-tree`, `readwise`, `youversion`, `logos`, `tsk`, `json`, `leaf` | Source format parser |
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
interleaf import logos-notes.html --tag #logos --into study.leaf
pbpaste | interleaf import - --into study.leaf
interleaf import cross_references.txt --from tsk --min-votes 20 --out tsk.leaf
```

### `interleaf export <path...> [options]`

Export one or more `.leaf` files into clean Markdown, a multi-file Obsidian vault (`Index.md`, `Books/<Book>.md`, `Chains/<Chain>.md`), self-contained printable HTML, RFC 4180 CSV, or structured JSON while keeping strict human–AI provenance visible.

| Flag | Values / Default | Description |
| --- | --- | --- |
| `--format`, `-f <fmt>` | `markdown` (default), `obsidian`, `html`, `csv`, `json` | Target output format |
| `--obsidian` | flag | Shorthand for `--format obsidian --wikilinks` |
| `--wikilinks` | flag | Emit Obsidian `[[REF]]` wikilinks in single-file Markdown output |
| `--no-frontmatter` | flag | Omit YAML frontmatter in Markdown/Obsidian output |
| `--out`, `-o <path>` | file or directory | Output file (default `stdout`) or vault directory (required for `obsidian`) |

```bash
interleaf export study.leaf --out study.md
interleaf export study.leaf --format html --out study.html
interleaf export study.leaf --format csv --out study.csv
interleaf export study.leaf --format json --out study.json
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
