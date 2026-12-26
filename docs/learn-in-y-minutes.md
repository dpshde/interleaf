---
title: "Interactive Tour"
seoTitle: "Interleaf (.leaf) Interactive Tour — Plain-Text Bible Study Format"
description: "Learn the .leaf plain-text Bible study format interactively: edit live highlights, margin notes, and cross-references, run local WASM queries, and browse the spec."
section: ""
order: 1
---

# Interactive Tour

One plain-text `.leaf` file holds a lifetime of Bible study. Switch examples, open notes or cross-references, or edit `.leaf` inside `</>` below:

```interleaf live presets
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

| Construct | Example | Guide |
| --- | --- | --- |
| Header & blame | `by human:dylan` · `[by ai:claude]` | [Provenance](/docs/language/provenance) |
| Passage & pericope | `@ROM.8.1-3` · `@ISA.52.13-53.12` | [References](/docs/language/references) |
| Highlights & notes | `mark gold "phrase" #tag [tr BSB]` · `note:` | [Annotations](/docs/language/annotations) |
| Xrefs & read logs | `xref -> ISA.53.5 [rel fulfills]` · `read 2026-12-19` | [Annotations](/docs/language/annotations) |
| Inline search | `[[valley of the shadow` · `xref -> no condemnation` | [Inline Search](/docs/language/annotations#inline-scripture-search) |
| Draft container | `::: Prov 16 #sermon` → `[via tool:convert]` | [Capture & Convert](/docs/workflows/capture) |
| Chains & rules | `chain "Title"` · `rule "Chesed"` (`strongs = H2617`) | [Rules](/docs/query/rules) |

## Query Language

Filter notes, highlights, cross-references, unread chapters, or unverified AI drafts across any `.leaf` file in WASM—no database required ([Query Language](/docs/query/queries)):

```query live
artifacts where trusted = false
```

## Pick a Task

| Goal | Go to |
| --- | --- |
| Install the `interleaf` CLI / TUI and create your first file | [Quickstart](/docs/quickstart) · [CLI & TUI](/docs/automate/cli) |
| Import from YouVersion, Logos, Obsidian, voice, or handwriting | [Importing](/docs/workflows/importing) · [Capture & Convert](/docs/workflows/capture) |
| Embed `<interleaf-passage>` on any website | [Embed Widget](/docs/automate/embed) |
| Build a `.leaf` app or agent integration (local WASM/FFI, `/v1/leaf`, MCP) | [Build a Client](/docs/automate/build-a-client) · [Agents & MCP](/docs/automate/agents) |
| Read the formal grammar, OpenAPI 3.1 schema, or test vectors | [`/SPEC.md`](/SPEC.md) · [`/openapi.json`](/openapi.json) · [`/vectors/v0.1.json`](/vectors/v0.1.json) |
