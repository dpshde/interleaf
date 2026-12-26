---
title: "Query Language"
seoTitle: "Interleaf Query Language — Search Plain-Text .leaf Bible Notes Without a Database"
description: "Query highlights, margin notes, Strong's numbers, cross-references, unread chapters, and AI drafts across .leaf Bible study files in WASM with zero database."
section: "Rules & Queries"
order: 9
---

# Query Language

Runs identically in `interleaf query`, Web/iOS `⌘K`, 2-way Saved Views in Raw, `/v1/leaf?q=`, MCP `leaf_query`, and `rule` `where` blocks. Unknown fields, out-of-bounds refs, or type mismatches fail validation immediately (`E016`).

```query
<target> [where <expr>] [group by <field>] [order by <field> [asc|desc]] [limit <n>]
```

Target and `where` are optional in interactive search (`ref in Rom 8 contains "condemnation"` → `verses`; `NT -> OT` → `xrefs`; `trusted = false` → `artifacts`).

## Targets

| Target | Returns | Needs Bible Corpus? |
| --- | --- | --- |
| `artifacts` | All `mark`, `xref`, `note`, `read` | No |
| `marks` / `notes` / `xrefs` / `reads` / `chains` / `drafts` | Matching artifact kind (or open `:::` draft block) | No |
| `chapters` | Any of the 1,189 `v11n: eng` chapters (including unread) | No |
| `verses` | Loaded provider verses (or CLI embedded BSB) | Yes |

## Operators (Low → High Precedence: `or` < `and` < `not` < atoms)

| Operator | Behavior | Examples |
| --- | --- | --- |
| `=` / `!=` | Exact, partial ISO year/month, trailing `*` wildcard, or `none` (leading zeros on Strong's normalized: `G0026` = `G26`) | `by = ai:*`, `tag = #just*`, `date = 2026`, `plan = none` |
| `in` / `not in` | Scope overlap (USFM, human ref, section) or `(a, b)` list | `ref in Rom 8`, `ref in "Pauline Epistles"`, `tag in (#grace, #law)` |
| `contains` / `not contains`, `~` / `!~` | Case-insensitive substring `"..."` (preferred: `contains`) or `/regex/i` (`~`); prefix defaults to `text` | `ref in ROM.8 contains "spirit"`, `text !~ /draft/i` |
| `<`, `<=`, `>`, `>=` | ISO date (`2026` spans `2026-01-01`..`2026-12-31`) or canonical Scripture order | `date >= 2026-01-01`, `date <= 2026`, `ref <= ROM.8.17` |
| `has` / `has no` | Existence join on passage or metadata; `(a, b)` matches **any** (`a` or `b`), `has no (a, b)` matches **neither** | `has no read`, `has question`, `has (note, mark)`, `has no tag` |
| `->`, `<->`, `--` | Directed (includes `<->`), bidirectional, or either-way xrefs | `NT -> OT`, `GAL.4 <-> ROM.8`, `ROM.8 -- *` |

## Fields

| Group | Fields |
| --- | --- |
| **Location & Graph** | `ref`, `from`, `to`, `links` (`xref` + `chain` + `[[REF]]`), `scope` (`book\|chapter\|verse\|range`), `book`, `testament` (`OT\|NT\|DC`), `section` (`Torah`/`Pentateuch`, `History`, `Wisdom`/`Poetry`, `Prophets`, `Major Prophets`, `Minor Prophets`, `Gospels`, `Acts`, `Epistles`, `Pauline Epistles`, `General Epistles`, `Apocalyptic`, `Deuterocanon`/`Apocrypha`) |
| **Provenance** | `by`, `actor` (`human\|source\|ai\|group\|tool\|rule`), `via`, `verified`, `trusted` (`true\|false`) |
| **Artifact** | `kind` (`mark\|note\|xref\|read\|chain\|draft`), `style`, `tag`, `rel`, `plan`, `tr`, `date`, `file`, `bidirectional` |
| **Content & Joins** | `text`, `text[<TR>]` (`text[KJV]`), `word` / `word[<TR>]` (whole-word, `sin*`), `strongs` (`G4151`), `entity`, `has` (`any\|mark\|note\|draft\|question\|xref\|read\|ai\|unverified\|backlink\|chain\|tag\|quote\|plan\|date\|tr`) |
| **Aggregates** | `group by` (`book\|chapter\|testament\|section\|by\|actor\|via\|verified\|trusted\|style\|rel\|plan\|tr\|date\|tag\|kind\|file`) · `order by` (`ref\|date\|by\|via\|book\|kind\|line\|title\|file`) · `limit <n>` |

## Saved Query Views

Save any query in Web or iOS `⌘K` (**Save view**) and open it in **Raw** to edit matching `@REF` blocks in 2-way sync without touching non-matching passages (stored in local workspace preferences, never mutating `.leaf`).

## Recipes

```query
chapters where ref in (MAT, MRK, LUK, JHN) and has no read
verses where ref in Rom 8 and word = "sin"
artifacts where trusted = false group by file
notes where ref in ROM.8 and has question
artifacts where links in ISA.53
xrefs where NT -> OT and rel = fulfills
verses where ref in ROM.8 and strongs = G4151 and text[KJV] contains "Spirit"
```
