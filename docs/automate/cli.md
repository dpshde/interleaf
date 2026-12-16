---
title: "The CLI"
description: "Validate, format, order, query, merge, import, and benchmark .leaf files from the terminal with the zero-dependency interleaf binary."
section: "Automate"
order: 11
---

# The CLI

`interleaf` is the standalone, zero-dependency Rust command-line interface for `.leaf` files. It requires no runtime, no SQLite database, and no external crates—everything, including the 1,189-chapter `v11n: eng` verse-bound table, compiles into one ~537 KB binary.

Run `interleaf` with no arguments to see usage, or inspect the complete flag listing in [CLI Commands](/docs/reference/cli).

## Common Workflows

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

`interleaf query` supports both human-readable grouped output, `--count`, and structured `--json` for scripts and agents:

```bash
interleaf query study.leaf 'artifacts where by = ai:* and verified = none'
interleaf query study.leaf 'notes where tag = #justification' --json
interleaf query personal.leaf tsk.leaf 'xrefs where ref in ROM.8 group by file'
interleaf query study.leaf 'reads where date = 2026-*' --count
```

### Merge Layers & Import Exports

Collapse multiple `.leaf` files into one canonical file, or import exports from `route.bible`, Obsidian, YouVersion, Logos, CSV, or TSK:

```bash
interleaf merge personal.leaf sermons.leaf --tag-from-file --out master.leaf
interleaf import route-bible-vault.jsonl --into master.leaf
```

### Run the 50-Year Archive Benchmark

Measure parsing speed on a synthetic 20,000-artifact (~1.3 MB) lifelong study file:

```bash
interleaf bench
```

On Apple Silicon, `interleaf-core` parses and validates all 20,000 artifacts with zero errors in ~15–20 ms (>65 MB/s).
