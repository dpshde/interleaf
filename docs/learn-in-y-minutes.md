---
title: "Interactive Tour"
description: "Learn Interleaf (.leaf) interactively: edit live plain-text Bible annotations, switch presets, run live WASM queries, and jump straight to the reference you need."
section: ""
order: 1
---

# Interactive Tour

One plain-text `.leaf` file holds a lifetime of Bible study. Switch presets, edit `.leaf` inside `</>`, or run a live query below—everything runs locally in WASM.

```interleaf live workbench
by human:dylan

@ROM.8.1-3
  read 2026-12-19
  mark blue "no condemnation" #justification [tr BSB]
  mark gold "law of the Spirit of life" #spirit [tr BSB]
  xref -> ROM.5.1 [rel parallel, by source:tsk]
  xref -> ISA.53.5 [rel fulfills, by ai:gemini-4-neon]
  note: #justification
    Forensic acquittal answers [[ROM.5.16]].
```

## Syntax at a Glance

| Construct | Example | Reference |
| --- | --- | --- |
| **Header & blame** | `by human:dylan` · `[by ai:claude]` (`proposed` until `verified human:dylan 2026-12-19`) | [Provenance](/docs/language/provenance) |
| **Passage & pericope** | `@ROM.8.1-3` · `@ISA.52.13-53.12` (85 books, offline `v11n: eng` bounds) | [References](/docs/language/references) |
| **Annotations** | `mark gold "phrase" #tag [tr BSB]` · `note:` · `xref -> REF [rel fulfills]` · `read 2026-12-19` | [Annotations](/docs/language/annotations) |
| **Rough draft fence** | `::: Prov 16 #sermon` … `:::` → offline Convert (`[via tool:convert]`) | [Capture & Convert](/docs/workflows/capture) |
| **Chains & rules** | `chain "Title"` (`A -> B -> C`) · `rule "Chesed"` (`where strongs = H2617` · `mark pink`) | [Rules](/docs/query/rules) |
| **Queries** | `chapters where ref in ROM and has no read` · `artifacts where trusted = false` | [Query Language](/docs/query/queries) |

## Pick a Task

| Goal | Go to |
| --- | --- |
| Install the `leaf` CLI / TUI and create your first file | [Quickstart](/docs/quickstart) · [CLI & TUI](/docs/automate/cli) |
| Import from YouVersion, Logos, Obsidian, voice, or handwriting | [Importing](/docs/workflows/importing) · [Capture & Convert](/docs/workflows/capture) |
| Embed `<interleaf-passage>` on any website | [Embed Widget](/docs/automate/embed) |
| Build a `.leaf` app or agent integration (local WASM/FFI, `/v1/leaf`, MCP) | [Build a Client](/docs/automate/build-a-client) · [Agents & MCP](/docs/automate/agents) |
| Read the formal grammar, OpenAPI 3.1 schema, or test vectors | [`/SPEC.md`](/SPEC.md) · [`/openapi.json`](/openapi.json) · [`/vectors/v0.1.json`](/vectors/v0.1.json) |
