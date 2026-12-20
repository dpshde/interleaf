---
title: "Query Language"
description: "Complete grammar for Interleaf where expressions, operators, fields, Strong's filters, grouping, sorting, and corpus-free CLI queries."
section: "Rules & Queries"
order: 8
---

# Query Language

Interleaf includes a declarative query language that runs identically in the `leaf` CLI (`leaf query`), the Web and iOS Omnibox, Saved Query Views in the Raw editor, and `rule` `where` blocks.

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
| `verses` | Verses from the loaded Bible text / `StudyProvider` (or `leaf` CLI's embedded BSB corpus) | Uses loaded or embedded corpus |

Because the 1,189-chapter `v11n: eng` table is embedded in `interleaf-core`, queries like finding unread chapters in the Gospels work offline with zero Bible text loaded:

```query
chapters where ref in (MAT, MRK, LUK, JHN) and has no read
```

You can also omit the target and `where` for quick interactive searches across `⌘K`, `leaf query`, TUI, and MCP — Interleaf infers the target deterministically (`ref in ROM.8 contains "condemnation"` runs on `verses`; `NT -> OT` runs on `xrefs`; `by = ai:*` runs on `artifacts`).

## Operators & Precedence

Operator precedence from lowest to highest:

1. `or`
2. `and` (and implicit `and` before prefix `[not] contains`)
3. `not`
4. Parentheses `( ... )`, `has` predicates, `contains` predicates, arrow predicates, and atomic comparisons `<field> <op> <value>`

| Operator / Predicate | Meaning | Examples |
| --- | --- | --- |
| `=` / `!=` | Exact match, trailing `*` wildcard, or `none` for missing optional fields | `by = ai:*`, `by = human:"Dylan Shade"`, `tag = #just*`, `date = 2026-*`, `ref = ROM.8.1`, `plan = none` |
| `in` / `not in` | Scripture scope containment/overlap (including human refs & sections), or parenthesized list `(a, b, ...)` | `ref in ROM.8`, `ref in Rom 8`, `ref in "Pauline Epistles"`, `tag in (#justification, #adoption)`, `book not in (ROM, GAL)` |
| `contains` / `not contains`, `~` / `!~` | Case-insensitive Unicode substring `"..."` or regex `/.../i` (and negation); prefix `[not] contains` defaults to `text` | `ref in ROM.8 contains "condemnation"`, `text contains "grace"`, `text !~ /sin/i`, `notes where not contains "draft"`, `plan contains "Church"` |
| `<`, `<=`, `>`, `>=` | ISO date range or canonical Scripture order | `date >= 2026-01-01 and date <= 2026-03-31`, `ref >= ROM.8.1 and ref <= ROM.8.17` |
| `has` / `has no` | Existence join across study artifacts or artifact metadata (`not has <kind>` also works) | `has note`, `has question`, `has (note, mark)`, `has no read`, `notes where has no tag`, `marks where has no quote` |
| `->`, `<->`, `--` | Cross-reference arrows: directed (inclusive of `<->`), strictly bidirectional, or undirected either-way | `NT -> OT`, `Rom 8 -> Isa 53`, `"Pauline Epistles" -> OT`, `-> ISA.53`, `GAL.4 <-> ROM.8`, `ROM.8 -- *` |

## Query Fields

### Location & Graph

| Field | Values / Behavior |
| --- | --- |
| `ref` | Anchored canonical reference (`ROM.8.1-4`, `ISA.52.13-53.12`) or human alias (`Rom 8`, `1 John 4`); supports `=`, `!=`, `in`, `not in`, `<`, `<=`, `>`, `>=` |
| `from` | Source passage of an `xref` or `chain` |
| `to` | Target passage(s) of an `xref` or `chain` |
| `links` | All linked passages: inline `[[REF]]` note links, `xref` targets, bidirectional `<->` endpoints, and `chain` hops |
| `scope` | `book`, `chapter`, `verse`, `range` |
| `book` | 3-letter USFM code (`GEN`, `PSA`, `ROM`, `REV`, ...) or book name (`Romans`, `1 John`) |
| `testament` | `OT`, `NT`, or `DC` |
| `section` | Primary section (`Torah`, `History`, `Wisdom`, `Prophets`, `Gospels`, `Acts`, `Epistles`, `Apocalyptic`, `Deuterocanon`) or traditional alias (`Pentateuch`, `Law`, `Poetry`, `Major Prophets`, `Minor Prophets`, `Pauline Epistles`, `General Epistles`, `Apocrypha`) |

### Provenance & Artifact Fields

| Field | Values / Behavior |
| --- | --- |
| `by` | Full actor string (`human:dylan`, `ai:gemini-4-neon`, `source:tsk`, `tool:capture`) |
| `actor` | Namespace prefix (`human`, `source`, `ai`, `group`, `tool`, `rule`) |
| `via` | Optional mediator actor (`tool:capture`, `ai:cf-gemma-4-26b`, `source:youversion`) or `none` |
| `verified` | Verifier actor (`human:dylan`) or `none` |
| `trusted` | `true` (trusted author without unverified mediation, or human-verified AI/tool) or `false` (`proposed` AI/tool authorship or mediation) |
| `kind` | `mark`, `note`, `xref`, `read`, `chain` |
| `style` | `gold`, `blue`, `green`, `pink`, `purple`, `orange`, `underline` |
| `tag` | Any `#tag` on the artifact (including deterministic tags from `rule` blocks) |
| `rel` | `quotes`, `alludes`, `fulfills`, `parallel`, `contrasts`, `see` (or `none`) |
| `plan` | Reading plan name on `read` entries (`plan contains "Church"`, `plan = none`) |
| `tr` | Local translation tag (`BSB`, `ESV`, `KJV`, ..., or `none`) |
| `date` | ISO-8601 `YYYY-MM-DD` date, wildcard (`2026-*`), or `none` |
| `file` | Source filename when querying multiple `.leaf` files or a directory |
| `bidirectional` | `true` or `false` (for `<->` cross-references) |

### Content, Joins & Pluggable Providers

| Field | Values / Behavior |
| --- | --- |
| `text` | Note body, quoted highlight phrase, chain title, or verse text (on `verses`). Default subject for prefix `contains "..."` / `not contains "..."` |
| `text[<TR>]` | Translation-specific verse text when a multi-translation provider is loaded (e.g. `text[KJV] contains "charity"`) |
| `word` / `word[<TR>]` | Whole-word tokenized text matching without substring false positives (`word = "sin"` never matches *sing* or *basin*; supports `word = sin*` and `word in (faith, works)`) |
| `has` | Prefix predicate (`has <kind>`, `has no <kind>`, `has (<k1>, <k2>)`): `any`, `artifact`, `mark`, `highlight`, `note`, `question` (notes with a `?` study question, excluding URLs and `(?)`/`[?]`), `xref`, `read`, `ai`, `unverified` (any `proposed` artifact—whether `by` or `via` `ai:*` / `tool:*`), `backlink`, `chain`, `tag`, `quote`, `plan`, `date`, `tr` |
| `strongs` | Greek/Hebrew Strong's code (`G4151`, `H2617`), supplied by a host `StudyProvider` |
| `entity` | Named biblical person, place, or concept supplied by a host `StudyProvider` |

## Grouping, Ordering & Limits

- **`group by`**: `book`, `chapter`, `testament`, `section`, `by`, `actor`, `via`, `verified`, `trusted`, `style`, `rel`, `plan`, `tr`, `date`, `tag`, `kind`, `file`
- **`order by`**: `ref`, `date`, `by`, `book`, `kind`, `line`, `title`, `file` with optional `asc` (default) or `desc`
- **`limit <n>`**: positive integer (`n >= 1`)

## Strict Query Validation

Interleaf never silently evaluates a typo to `false`. Unknown field names, out-of-bounds references (`ref in ROM.99`), invalid enum/date/Strong's values (`style = yellow`, `date = 2026-99-99`, `section = Bogus`), unknown `has` / `group by` / `order by` values, or illegal field-operator combinations (such as `date ~ "2026"` instead of `date = 2026-*`) fail immediately with a clear diagnostic (`E016` inside `rule` blocks).

## Saved Query Views (2-Way Raw Editor)

Any valid query—structured QL, targetless shorthand (`by = ai:* and verified = none`), a bare `#tag`, or a Strong's code (`G4151`)—can be saved as a named **Saved View** from the Web or iOS Omnibox (**Save view**) and opened directly in the **Raw** editor (**Raw** / **Open in Raw**), while the Raw toolbar keeps a 1-tap **Chapter / All** toggle and the active view banner lets you switch between saved views or exit back to **All**.

- **2-way editing:** A saved query view displays the full `@REF` (or `chain`) blocks matching the query, along with a banner showing the active query and matched block count. Edits made inside the view splice directly back into your `.leaf` file while leaving all non-matching passages untouched (`extractScopedScript` / `spliceScopedScript` in `interleaf-core`).
- **Stored in workspace preferences, not `.leaf`:** Saved views are client-side lenses stored alongside `orderMode` and search history (`IndexedDB` / `localStorage` on Web, `UserDefaults` on iOS). Adding, renaming, or removing a saved view never mutates your `.leaf` file or creates snapshot noise.

## Practical Examples

```query
# Search text within a passage scope using natural English `contains`
verses where ref in Rom 8 contains "condemnation"

# Targetless shorthand works directly in ⌘K, leaf query, TUI, and MCP
ref in "Pauline Epistles" contains "adoption"

# Match whole words cleanly (matches "sin", never "sing" or "basin")
verses where ref in ROM.8 and word = "sin"

# Audit every unverified AI or tool proposal across all files
artifacts where trusted = false group by file

# Audit tool-mediated captures awaiting review (or group mediated notes by pipeline)
artifacts where via = tool:* and verified = none
notes where via != none group by via

# Pull study questions directly from margin notes (`?`) for Bible study prep
notes where ref in ROM.8 and has question

# Find untagged notes or reads without a plan
notes where has no tag
reads where plan = none

# Find all notes in Romans tagged #justification or #adoption
notes where ref in ROM and tag in (#justification, #adoption) order by ref asc

# Find everything linking to Isaiah 53 (explicit xrefs, chains, and [[ISA.53]] note links)
artifacts where links in ISA.53

# Find chapters read in 2026 under a specific reading plan
reads where date >= 2026-01-01 and plan contains "Church" order by date desc

# Find every NT → OT cross-reference (inclusive of bidirectional <-> links)
xrefs where NT -> OT and rel = fulfills

# Find every cross-reference touching Romans 8 in either direction (including internal links)
xrefs where ROM.8 -- *

# Find verses in Romans 8 with margin notes
verses where ref in ROM.8 and has note

# Compare wording across translations (when BSB and KJV are loaded)
verses where ref in ROM.8 and strongs = G4151 and text[KJV] contains "Spirit"
```
