---
title: "Interleaf in Y Minutes"
description: "Learn Interleaf (.leaf) interactively in one minute: edit a live passage with marks, notes, xrefs, reads, and AI provenance, and see what else a plain-text Bible file can do."
section: ""
order: 2.5
---

# Learn Interleaf in Y Minutes

Plain-text Bible study in `.leaf`. Edit anything in `</>` below—change `blue` to `green`, edit the note, or switch tabs—to see it live.

```interleaf live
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

## What Else It Can Do

| What you can do | How it looks | Deep dive |
| --- | --- | --- |
| **Switch translations anytime** | Phrase marks degrade cleanly; Strong's rules match the Greek/Hebrew underneath (`strongs = H2617`) | [References](/docs/language/references) |
| **Auto-highlight a Hebrew or Greek word everywhere** | `rule "Chesed"` · `where strongs = H2617` · `mark pink #chesed` | [Rules](/docs/query/rules) |
| **Search decades of notes in milliseconds** | `chapters where ref in ROM and has no read` · `notes where tag = #grace` | [Queries](/docs/query/queries) |
| **Keep AI drafts separate from human & family notes** | `by ai:...` stays `proposed` until `verified human:dylan 2026-12-19` | [Provenance](/docs/language/provenance) |
| **Span chapter breaks & trace Bible-wide themes** | `@ISA.52.13-53.12` · `GEN.3.15 -> ISA.53.5 -> ROM.8.3 -> REV.12.9` | [Annotations](/docs/language/annotations) |
| **Draft rough notes without looking up verses first** | Wrap any text in `::: ... :::` and click **Convert** (offline `v6-Det` → `proposed` `@REF`s) | [Document Structure](/docs/language/document-structure) |
| **Bring your old notes & never get locked in** | Import from YouVersion, Logos, Obsidian, or `route.bible`; plain UTF-8 forever | [Importing](/docs/workflows/importing) |

Next: [Quickstart](/docs/quickstart) · [Open Reader](/) · [Embed Widget](/docs/automate/embed) · [SPEC.md](/SPEC.md)
