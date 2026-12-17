---
title: "Query Language"
description: "Complete grammar for Interleaf where expressions, operators, fields, Strong's filters, grouping, sorting, and corpus-free CLI queries."
section: "Rules & Queries"
order: 8
---

# Query Language

Interleaf includes a declarative query language that runs identically in the zero-dependency Rust CLI (`interleaf query`), the Web Reader's `⌘K` Omnibox, and `rule` `where` blocks.

## Syntax

```query
<target> [where <expr>] [group by <field>] [order by <field> [asc|desc]] [limit <n>]
```

### Targets

| Target | Returns | Works Without Bible Text? |
| --- | --- | --- |
| `artifacts` | All `mark`, `xref`, `note`, and `read` artifacts | Yes |
| `marks` | Highlight (`mark`) artifacts | Yes |
| `notes` | Margin notes (`note` and `note:`) | Yes |
| `xrefs` | Cross-references (`xref`) | Yes |
| `reads` | Completed reading log entries (`read`) | Yes |
| `chains` | Ordered `chain` blocks | Yes |
| `chapters` | Any of the 1,189 `v11n: eng` chapters (including unread chapters!) | Yes |
| `verses` | Verses from the loaded Bible text / `StudyProvider` | Requires corpus |

Because the 1,189-chapter `v11n: eng` table is embedded in `interleaf-core`, queries like finding unread chapters in the Gospels work offline with zero Bible text loaded:

```query
chapters where ref in (MAT, MRK, LUK, JHN) and has no read
```

## Operators & Precedence

Operator precedence from lowest to highest:

1. `or`
2. `and`
3. `not`
4. Parentheses `( ... )`, `has` predicates, arrow predicates, and atomic comparisons `<field> <op> <value>`

| Operator / Predicate | Meaning | Examples |
| --- | --- | --- |
| `=` / `!=` | Exact match, or trailing `*` wildcard on strings | `by = ai:*`, `tag = #just*`, `date = 2026-*`, `ref = ROM.8.1` |
| `in` / `not in` | Scripture scope containment/overlap, or parenthesized list `(a, b, ...)` | `ref in ROM.8`, `ref in OT`, `tag in (#justification, #adoption)`, `book not in (ROM, GAL)` |
| `~` | Case-insensitive substring `"..."` or regex `/.../i` | `text ~ "condemnation"`, `text ~ /covenant/i`, `plan ~ "Church"` |
| `<`, `<=`, `>`, `>=` | ISO date range or canonical Scripture order | `date >= 2026-01-01 and date <= 2026-03-31`, `ref >= ROM.8.1 and ref <= ROM.8.17` |
| `has` / `has no` | Existence join across study artifacts (`not has <kind>` also works) | `has note`, `has (note, mark)`, `has no read`, `not has read` |
| `->`, `<->`, `--` | Cross-reference arrows: directed (inclusive of `<->`), strictly bidirectional, or undirected either-way | `NT -> OT`, `ROM.8 -> ISA.53`, `-> ISA.53`, `GAL.4 <-> ROM.8`, `ROM.8 -- *` |

## Query Fields

### Location & Graph

| Field | Values / Behavior |
| --- | --- |
| `ref` | Anchored canonical reference (`ROM.8.1-4`, `ISA.52.13-53.12`); supports `=`, `!=`, `in`, `not in`, `<`, `<=`, `>`, `>=` |
| `from` | Source passage of an `xref` or `chain` |
| `to` | Target passage(s) of an `xref` or `chain` |
| `links` | All linked passages: inline `[[REF]]` note links, `xref` targets, bidirectional `<->` endpoints, and `chain` hops |
| `scope` | `book`, `chapter`, `verse`, `range` |
| `book` | 3-letter USFM code (`GEN`, `PSA`, `ROM`, `REV`, ...) |
| `testament` | `OT` or `NT` |
| `section` | Canonical section (`Pentateuch`, `History`, `Poetry`, `Major Prophets`, `Minor Prophets`, `Gospels`, `Acts`, `Pauline Epistles`, `General Epistles`, `Apocalyptic`) |

### Provenance & Artifact Fields

| Field | Values / Behavior |
| --- | --- |
| `by` | Full actor string (`human:dylan`, `ai:gemini-4-neon`, `source:tsk`) |
| `actor` | Namespace prefix (`human`, `source`, `ai`, `group`, `rule`) |
| `verified` | Verifier actor (`human:dylan`) or `none` |
| `trusted` | `true` (human/source/group or human-verified AI) or `false` (`proposed` AI) |
| `kind` | `mark`, `note`, `xref`, `read`, `chain` |
| `style` | `gold`, `blue`, `green`, `pink`, `purple`, `orange`, `underline` |
| `tag` | Any `#tag` on the artifact (including deterministic tags from `rule` blocks) |
| `rel` | `quotes`, `alludes`, `fulfills`, `parallel`, `contrasts`, `see` |
| `plan` | Reading plan name on `read` entries (`plan ~ "Church"`) |
| `tr` | Local translation tag (`BSB`, `ESV`, `KJV`, ...) |
| `date` | ISO-8601 `YYYY-MM-DD` date |
| `file` | Source filename when querying multiple `.leaf` files or a directory |
| `bidirectional` | `true` or `false` (for `<->` cross-references) |

### Content, Joins & Pluggable Providers

| Field | Values / Behavior |
| --- | --- |
| `text` | Note body, quoted highlight phrase, chain title, or verse text (on `verses`) |
| `text[<TR>]` | Translation-specific verse text when a multi-translation provider is loaded (e.g. `text[KJV] ~ "charity"`) |
| `has` | Prefix predicate (`has <kind>`, `has no <kind>`, `has (<k1>, <k2>)`): `any`, `artifact`, `mark`, `highlight`, `note`, `xref`, `read`, `ai`, `unverified`, `backlink`, `chain` |
| `strongs` | Greek/Hebrew Strong's code (`G4151`, `H2617`), supplied by a host `StudyProvider` |
| `entity` | Named biblical person, place, or concept supplied by a host `StudyProvider` |

## Grouping, Ordering & Limits

- **`group by`**: `book`, `chapter`, `testament`, `section`, `by`, `actor`, `verified`, `trusted`, `style`, `rel`, `plan`, `tr`, `date`, `tag`, `kind`, `file`
- **`order by`**: `ref`, `date`, `by`, `book`, `kind`, `line`, `title`, `file` with optional `asc` (default) or `desc`
- **`limit <n>`**: positive integer (`n >= 1`)

## Strict Query Validation

Interleaf never silently evaluates a typo to `false`. Unknown field names, invalid `has` / `group by` / `order by` values, or illegal field-operator combinations (such as `date ~ "2026"` instead of `date = 2026-*`) fail immediately with a clear diagnostic (`E016` inside `rule` blocks).

## Practical Examples

```query
# Audit every unverified AI proposal across all files
artifacts where by = ai:* and verified = none group by file

# Find all notes in Romans tagged #justification or #adoption
notes where ref in ROM and tag in (#justification, #adoption) order by ref asc

# Find everything linking to Isaiah 53 (explicit xrefs, chains, and [[ISA.53]] note links)
artifacts where links in ISA.53

# Find chapters read in 2026 under a specific reading plan
reads where date >= 2026-01-01 and plan ~ "Church" order by date desc

# Find every NT → OT cross-reference (inclusive of bidirectional <-> links)
xrefs where NT -> OT and rel = fulfills

# Find every cross-reference touching Romans 8 in either direction (including internal links)
xrefs where ROM.8 -- *

# Find verses in Romans 8 with margin notes
verses where ref in ROM.8 and has note

# Compare wording across translations (when BSB and KJV are loaded)
verses where ref in ROM.8 and strongs = G4151 and text[KJV] ~ "Spirit"
```
