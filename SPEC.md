# Interleaf Specification (v0.1 / Part I v1.0-rc1)

Interleaf is an **open-source, human-editable plain-text format** for lifelong Bible study artifacts: highlights (`mark`), cross-references (`xref`), margin notes and outlines (`note:`), reading logs (`read`), ordered chains (`chain`), and optional declarative layers (`rule` + `where`) and authoring drafts (`:::`).

## Constitution

This constitution governs how `.leaf` is designed and what it refuses to become. It aligns contributors and agents on every syntax decision and gives readers and implementers a plain look inside why the format is built this way.

### Principles

1. **Readable without software:** A `.leaf` file holding fifty years of Bible study must stay legible to human eyes in any plain-text editor decades from now and diff cleanly in Git. Indentation expresses ownership; `note:` bodies stay unescaped UTF-8 prose; no hidden binary or app-proprietary envelope is allowed.
2. **Scripture coordinates, never translation locks:** Every durable artifact anchors to a canonical Book–Chapter–Verse coordinate (`@REF`) in one universal wire versification (`v11n eng`, covering Protestant and Deuterocanonical books offline) rather than to translation word offsets or a file-level translation lock. Alternate verse numbering maps at the reader display edge; local `[tr <CODE>]` tags degrade gracefully to verse-level across translations.
3. **Structurally honest provenance:** Authorship (`by`) and mediation (`via`) are orthogonal and preserved forever. Trust is derived purely from `by`, `via`, and `verified`—never from a forgeable `status` flag. Anything authored or mediated by `ai:*` or `tool:*` remains `proposed` until a `human:*` explicitly verifies it, and handing a file down to another person never silently reassigns prior authorship.
4. **One finishable core; optional layers stay isolated:** The format splits strictly by change rate. **Part I** is the small, self-contained storage contract any language or Bible app can re-implement with zero Bible text corpus, query engine, or server—and once frozen, evolves additively only (unknown `[...]` metadata warns and round-trips losslessly). **Part II** (`rule`, `where`, and `:::` staging drafts) adds optional compute and authoring ergonomics without ever invalidating archival Part I files or leaking nullable `@REF`s into Part I.
5. **Forgiving to type, strict and canonical to store:** Humans may type natural shorthands and a small, fixed list of unambiguous aliases, which `fmt` normalizes idempotently (`fmt(fmt(x)) == fmt(x)`). Strict validation rejects stray tokens, invalid bounds, and ambiguous constructs so agents validate and repair rather than silently inventing syntax.
6. **One small, composable vocabulary:** Reuse existing primitives before adding new keywords, delimiters, or metadata keys. `via` reuses the same actor namespaces as `by`; `:::` reuses `.leaf` indentation ownership while staying safe inside Markdown code fences; inline `[[REF]]` links carry backlinks without duplicate `xref` lines; `#tags` organize one file without module or include syntax.

### Where a New Idea Goes

Before adding syntax, metadata, or serialized state, test which layer owns it:

| Layer | Belongs here when | Examples |
| --- | --- | --- |
| **Part I (Core Data)** | Durable study data anchored to Scripture that must stay legible, mergeable, and valid for decades without software | `@REF`, `mark`, `xref`, `note:`, `read`, `chain`, `#tags`, `[by/via/verified/rel/plan/date/tr]` |
| **Part II (Optional Extensions)** | Deterministic compute, queries, or temporary authoring buffers that archival or import/export clients may ignore | `rule`, `where` queries, `::: ... :::` staging drafts |
| **Outside `.leaf` (Host / Client)** | Mutable UI state, future plans, visual styling, display versifications, or third-party export quirks | Saved query views, unread reading schedules, theme/layout preferences, alternate `v11n` display maps, importers |

### Non-Goals

- **Not a Markdown replacement or general wiki:** Markdown (`.md`) is for sermons, essays, and synthesis; `.leaf` is the plain-text ledger anchored to Scripture.
- **Not a schedule or task planner:** `read` records completed reading dates only—never unread future reading-plan rows or checkboxes.
- **Not a rich-text or layout format:** Note bodies stay plain UTF-8 prose and `-` outlines—no tables, embeds, fonts, or layout directives inside `.leaf`.
- **Not unanchored notes in Part I:** Every durable Part I artifact carries a canonical `@REF`; rough unanchored thoughts stay inside temporary `:::` staging fences until grounded.
- **Not a translation-locked file or app database:** No top-level `translation` lock, no client workspace state, and no importer-driven schema churn inside the specification.
- **Not silent AI authorship:** No forgeable `status` shortcut, no AI/tool self-verification, and no erasing `by` or `via` after verification.

*Amendments to Part I syntax or these boundaries require an ADR in `adr/`, conformance vectors in `vectors/v0.1.json`, and a canonical migration path in `fmt` (see [`STABILITY.md`](./STABILITY.md)).*

## Minimal `.leaf` Core at a Glance (Part I `v1.0-rc1`)

| Construct | Canonical syntax | Role |
| --- | --- | --- |
| Header | `by human:dylan` (+ optional `title "..."`, `v11n eng`, `date YYYY-MM-DD`) | File identity and default author (`E001` if `by` missing) |
| Anchor | `@ROM.8.1-2` (or `@ROM`, `@ROM.8`, `@ISA.52.13-53.12`) | Canonical `v11n: eng` passage scope |
| Highlight / Tag | `  mark gold ["phrase"] [#tag...] [meta]` or `  mark <#tag...> [meta]` | Verse/phrase highlight (`gold\|blue\|green\|pink\|purple\|orange\|underline`) or styleless passage tag (`style = "none"`) |
| Cross-ref | `  xref (->\|<->) <REF>[, <REF>...] [meta]` | Directed or bidirectional link (`rel`: `quotes\|alludes\|fulfills\|parallel\|contrasts\|see`) |
| Note | `  note: [#tag...] [meta]` + deeper-indented UTF-8 lines | Prose or `-` outlines with optional inline `[[REF]]` links |
| Read log | `  read YYYY-MM-DD[, YYYY-MM-DD...] [plan "...", meta]` | Completed reading dates (never unread future schedule rows) |
| Chain | `chain "Title" [meta]` + indented `REF -> REF -> REF` | Ordered multi-passage thread (default `rel see`) |
| Metadata | `[by ..., via ..., verified ..., rel ..., plan "...", date ..., tr ...]` | Trailing strict metadata; unknown keys warn `W004` and preserve losslessly |

**v1.0 Compatibility & Authoring Shorthand Policy:** Part I canonical syntax is **`v1.0-rc1`** (additive-only going forward while gathering external client feedback before stamping `v1.0.0`; see [`STABILITY.md`](./STABILITY.md) for the v1.0.0 freeze gate and 30-year compatibility guarantee). Authoring shorthands (such as inline `note "..."`, bare `- ...` bullets, and typo aliases) plus deprecated forms (`status`, top-level `translation`, `has =`) remain accepted by `interleaf-core` for forgiving human input and normalize cleanly to canonical form on `fmt`. Independent Part I-only readers and writers only need to implement canonical Part I syntax and pass the `part: 1`, `tier: "canonical"` slice of `vectors/v0.1.json`.

---

# Part I — Core Data Format (Durable Layer, `v1.0-rc1`)

A conformant **Core Reader/Writer** implements Sections 1–5 and Part I diagnostics. Data written to Part I MUST remain valid and human-readable without any query engine, rule evaluator, draft converter, Bible text corpus, or external service.

## 1. Document Header

Top-level key-value directives (column 0). **`by` is mandatory (`E001`)**.

```text
title "Romans 8 — Life in the Spirit"
v11n eng                      # canonical Paratext eng (all 85 books; default)
by human:dylan                # required: human/source/group:<id|"<name>"> | ai:<model> | tool:<id>
date 2026-12-15               # optional ISO-8601 YYYY-MM-DD
```

* **Actor quoting & real names:** Single-word handles stay bare (`human:dylan`, `human:Dylan`, `source:tsk`, `ai:claude-sonnet-4`). `human:`, `source:`, and `group:` names containing spaces, apostrophes, periods, commas, `&`, or Unicode letters and combining marks (including NFD accents and Indic/Hebrew/Arabic script marks) are quoted canonically after the colon (`by human:"Dylan Shade"`, `[by source:"Lewis, C. S."]`, `[verified human:"Dylan Shade" 2026-12-20]`, `where by = human:"Dylan Shade"`). Machine actors (`ai:`, `tool:`, `rule:`) remain bare ASCII slugs (`[A-Za-z0-9._-]+`). Lenient unquoted multi-word header/`[by ...]` names and outer-quoted `"human:Dylan Shade"` normalize to `human:"Dylan Shade"` on `fmt`, while `[verified ...]` requires quoting when spaces appear so a malformed date cannot be absorbed into a name.
* **Inherited authorship protection:** Top-level `by <actor>` defines the default author for every unmarked statement in the file. Tools that change a file's top-level `by` from a real prior author (for example, when a family member adopts a handed-down `.leaf` file) MUST first materialize explicit `[by <prior_actor>]` onto existing unmarked entries so historical attribution is never silently reassigned.
* `status` is **not** part of canonical syntax. Trust is derived purely from `by` + `via` + `verified`. Legacy `status verified` on an unverified `ai:*`/`tool:*` actor or mediator MUST fail validation with `E003`.
* Top-level `translation` is **not** part of canonical syntax (files are translation-agnostic across a lifetime). Legacy top-level `translation <CODE>` emits `W002` and is stripped by `fmt`; tag phrase marks or reads locally with `[tr <CODE>]` instead.

## 2. Canonical References & Cross-Chapter Pericopes

| Form | Canonical Example | Accepted Human Aliases |
|---|---|---|
| Book | `ROM` | `Romans`, `Rom` |
| Chapter | `PSA.51` | `Ps 51`, `Psalms 51` |
| Chapter range | `ROM.5-8` | `Rom 5-8` |
| Single verse | `ROM.8.15` | `rom8:15`, `Rom 8:15`, `ps 51 1` |
| Same-chapter range | `ROM.8.1-4` | `Rom 8:1-4` |
| Cross-chapter pericope | `ISA.52.13-53.12` | `Isa 52:13-53:12`, `GEN.1.1-2.3` |

* Compliant parsers MUST validate chapter and verse upper bounds against the embedded Paratext `eng.vrs` table (66 Protestant books / 1,189 chapters + 19 USFM 3.0 Deuterocanonical books: `TOB`, `JDT`, `ESG`, `WIS`, `SIR`, `BAR`, `LJE`, `S3Y`, `SUS`, `BEL`, `1MA`, `2MA`, `1ES`, `MAN`, `PS2`, `3MA`, `2ES`, `4MA`, `DAG`) without requiring Bible text to be loaded (e.g., `ROM.13.14` and `WIS.2.23` are valid; `ROM.13.15` and `TOB.15.1` fail with `E004`).

## 3. Passage Blocks (`@REF`)

A top-level `@REF` anchors all indented statements beneath it until the next top-level directive:

```text
@ROM.8.1-2
  mark blue "no condemnation" #justification
  xref -> ROM.5.1, JHN.3.18 [rel parallel, by source:tsk]
  xref -> ISA.53.5 [rel fulfills, by ai:gemini-4-neon]
  note: #justification
    - Forensic acquittal shifts Paul out of ch. 7's defeat into union with Christ.
    - "No condemnation" (G2631) answers [[ROM.5.16]].
```

### Statements Inside `@REF`
* **`mark <style> ["phrase"] [#tag...] [meta]`** or **`mark <#tag...> [meta]`**
  * `<style>`: `gold | blue | green | pink | purple | orange | underline` (visual highlight/underline on a passage or phrase), or omitted when tagging/bookmarking a passage with one or more `#tags` and no visual highlight (`mark #bookmark #memory`, stored with `style = "none"`). Lenient `mark none #tag` normalizes to `mark #tag` on `fmt`; a styleless mark without at least one `#tag` fails with `E011`.
* **`xref (->|<->) <REF>[, <REF>...] [meta]`**
  * `->` directed; `<->` bidirectional.
  * Optional `rel`: `quotes | alludes | fulfills | parallel | contrasts | see` (default `see`).
* **`note: [#tag...] [meta]`** (canonical study note block)
  * Collects all lines indented deeper than `note:`, including single-line prose, multi-paragraph prose (blank lines followed by deeper-indented paragraphs), and `-` outlines. Supports inline `[[REF]]` links with zero quote escaping. Part I treats note bodies as verbatim plain UTF-8 text; clients may optionally style lightweight `*italic*` / `**bold**` inline emphasis (keeping `*` delimiters visible in Raw editors).
  * Inline shorthand `note "<text>" [#tag...] [meta]` (and bare `- ...` bullets) remains accepted by `interleaf-core` as forgiving human input and normalizes to canonical `note:` on `fmt` (`tier: "compat"` in `vectors/v0.1.json`). Canonical Part I examples, CLI/UI/agent outputs, and independent Part I-only parsers use `note:` exclusively.
* **`read <YYYY-MM-DD>[, <YYYY-MM-DD>...] [#tag...] [plan "<name>", meta]`** (reading touch log)
  * Records **only dates the user actually read the passage**—never unread future schedule days.
  * Optional trailing `#tags` categorize informal reading contexts (such as `#mens-bible-study` or `#advent`) alongside optional `[plan "<name>"]` for formal reading plans.

### Auto-Converted Common Typos (Authoring Convenience)
To keep plain-text editing forgiving without duplicating canonical syntax, `interleaf-core` and `fmt` automatically convert a small, fixed set of unambiguous typos into canonical `.leaf` (while keeping invalid statements, bogus styles, and broken references strict errors):
* **Inline notes & spacing:** `note "..."` → `note:` block, `note :` / `Note:` → `note:`.
* **Smart punctuation (outside note prose):** curly quotes `“` / `”` → `"`, typographic dashes `–` / `—` in refs → `-`.
* **Capitalized keywords & prefixes:** `Title`, `By Human:dylan`, `V11n ENG`, `Date`, `Mark`, `Xref`, `Read`, `Chain`, `Rule`, `Where`, `Tag` → lowercase canonical forms.
* **Mark aliases:** `hl` / `highlight` → `mark`; `yellow`/`amber` → `gold`, `red`/`rose`/`crimson` → `pink`, `violet`/`lavender` → `purple`, `cyan`/`teal` → `blue`, `olive`/`sage` → `green`, `peach` → `orange`, `u`/`ul`/`under` → `underline`.
* **Cross-reference arrows & shorthands:** bare `->`/`<->`/`=>`/`<=>`/`→`/`↔`, `xref =>`/`-->`/`→`/`<=>`/`↔`, and `link`/`cf` + arrow → `xref ->` / `xref <->`.

## 4. Strict Trailing Metadata (`[...]`) & Tags

* Trailing metadata `[...]` MUST be lexed **outside** string quotes so `[bracketed text]` inside a note never triggers metadata parsing.
* Allowed bracket keys: `by <actor>`, `via <actor>`, `verified <human-actor> [YYYY-MM-DD]`, `rel <rel>`, `plan "<name>"`, `date YYYY-MM-DD`, `tr <CODE>` (open-ended `[A-Z0-9_-]{2,12}`, e.g. `tr BSB`, `tr ESV`, `tr KJV`; legacy `translation <CODE>` is normalized to `tr <CODE>` on `fmt`).
  * `via <actor>` records the tool or model that placed, imported, or transcribed an artifact without altering its author (`by`). When `via` is `ai:*` or `tool:*`, the artifact resolves to `proposed` until a `human:*` stamps `verified human:<id> [YYYY-MM-DD]` (for example, `note: [via tool:capture, date 2026-12-20]` under `by human:dylan`). Curated external exports (`via source:*`) resolve to `verified`.
* **Forward-compatible metadata (`W004`) vs. strict authoring:** Unrecognized comma-separated segments inside valid `[...]` brackets emit warning `W004` and MUST be preserved losslessly across `fmt`, serialization, and 3-way sync merges so older readers never corrupt files written by future minor versions. Authoring/proposal gates (`interleaf check --strict` and `leaf:propose`) reject `W004` so AI agents cannot hallucinate metadata.
* **Unicode `#tags`:** A tag begins with `#` followed by a Unicode alphabetic letter and zero or more Unicode alphanumeric characters, script combining marks, `_`, or `-` (for example `#justification`, `#café`, `#gnädig`, `#은혜`, `#χάρις`, `#חֶסֶד`). Tags match case-insensitively using Unicode lowercase; writers SHOULD emit NFC-normalized UTF-8. `#` followed by whitespace, `#`, or end-of-line remains a line comment.
* Unrecognized trailing tokens outside `#tags` and `[...]` MUST fail validation with `E018` (strict agent validate-and-repair contract).

## 5. Chains (`chain`)

```text
chain "Seed of the Woman" [rel fulfills, by human:dylan]
  GEN.3.15 -> ISA.53.5 -> GAL.4.4 -> ROM.8.3 -> REV.12.9
```

* `chain` defaults to `rel see` unless `[rel ...]` is specified.
* A `chain` block with fewer than 2 valid references emits warning `W001`.

---

# Part II — Optional Rules, Query & Authoring Extensions

Part II defines optional declarative computed layers (`rule`), the query language (`where`), and authoring staging fences (`::: ... :::`). Clients that only read, export, import, or archive published `.leaf` files are **not** required to implement Part II; changes to Part II MUST NOT break Part I files.

## 6. Declarative Rules (`rule`)

```text
rule "Hebrew Chesed (H2617)" [by human:dylan]
  where ref in OT and strongs = H2617
  mark pink #chesed

rule "Auto-tag covenant notes" [by human:dylan]
  where kind = note and text ~ /covenant/i
  tag #covenant
```

* **`mark <style> [#tag...]`** compiles deterministically (for a given host corpus and `StudyProvider`) to computed `mark` artifacts stamped `by rule:<slug>`, inheriting the rule's trust/verification state.
* **`tag <#tag...>`** evaluates deterministically (for a given host corpus and `StudyProvider`) against existing `note`, `mark`, and `read` artifacts in rule declaration order, attaching computed `#tags` without mutating the source `.leaf` file or creating bare-verse tags.
* A `rule` block MUST include `where <expr>` plus at least one `mark` or `tag` line (`E006`).

## 7. Query Grammar (`where` Expressions)

```text
<verses|chapters|marks|xrefs|notes|reads|artifacts|chains|drafts> [where <expr>] [group by <field>] [order by <field> [asc|desc]] [limit <n>]
```

* **Precedence (lowest to highest):** `or` < `and` (and implicit `and` before prefix `[not] contains`) < `not` < `( ... )` / `<field> <op> <value>` / `has` predicate / `contains` predicate / arrow predicate
* **Operators & predicates:**
  * `=` / `!=` — exact canonical ref match on `ref`/`from`/`to`/`links`; exact, partial ISO year/month (`date = 2026`, `date = 2026-12`), or `*` suffix wildcard match on strings (`by = ai:*`, `by = human:"Dylan Shade"`, `date = 2026-*`, `tag = #just*`); leading-zero normalization on Strong's codes (`strongs = G0026` matches `G26`); `none` matches missing optional fields (`verified = none`, `plan = none`, `tr = none`, `date = none`).
  * `in` / `not in` — scope containment/overlap on `ref`/`from`/`to`/`links` (`OT`, `NT`, `DC`, section or traditional alias, book, chapter, or pericope, including unquoted human refs like `ref in Rom 8` and `ref in 1 John 4`), or parenthesized value lists `(a, b, ...)` on any field (`tag in (#justification, #adoption)`, `book not in (ROM, GAL)`).
  * `contains` / `not contains` and `~` / `!~` — case-insensitive Unicode substring `"..."` (prefer `contains`) or bounded NFA regex `/.../i` match (supporting `^`, `$`, `.`, `|`, `(...)`, `[...]`, `\d`/`\w`/`\s`/`\b`, `*`, `+`, `?`, and `{m,n}` up to 64 repetitions, max 4,096 NFA states) and negation on `text`, `text[<TR>]`, and string fields (`text contains "condemnation"`, `text !~ /sin/i`, `plan contains "Church"`). Prefix `[not] contains "..."` defaults its subject to `text` and attaches directly after a preceding clause (`ref in ROM.8 contains "condemnation"`).
  * `<`, `<=`, `>`, `>=` — lexicographical ISO date range (`date >= 2026-01-01 and date <= 2026-03-31`, with partial years/months expanding to their full inclusive span so `date <= 2026` matches through `2026-12-31`) or canonical Scripture order (`ref >= ROM.8.1 and ref <= ROM.8.17`).
  * **Existence predicate (`has`):** `has <kind>`, `has (<k1>, <k2>)` (matches **any** listed kind), `has no <kind>`, `has no (<k1>, <k2>)` (matches **neither**), and `not has <kind>` (`verses where has note`, `notes where has question`, `chapters where ref in ROM and has no read`, `notes where has no tag`, `marks where has no quote`, `reads where has no plan`). `has question` matches any `note:` containing a human-written question (`?` or `？`), excluding URL query strings (`://`) and uncertainty glosses (`(?)`, `[?]`). Legacy `has =`/`!=`/`in`/`not in` aliases remain accepted.
  * **Cross-reference arrows (`->`, `<->`, `--`):**
    * `A -> B` — directed link from `A` to `B` (inclusive of bidirectional `<->`; supports wildcard `*`, lists `(ISA, PSA)`, human refs `Rom 8 -> Isa 53`, sections `"Pauline Epistles" -> OT`, and leading shorthand `-> ISA.53`).
    * `A <-> B` — strictly bidirectional (`<->`) link connecting `A` and `B` in either order (`ROM.8 <-> *`, `* <-> *`).
    * `A -- B` — undirected link connecting `A` and `B` in either direction, whether `->` or `<->` (`ROM.8 -- *` includes outgoing, incoming, bidirectional, and internal links).
    * Strictly one-way `->` (excluding `<->`) composes cleanly via `A -> B and not (A <-> B)`. Legacy `from`/`to` comparisons remain accepted.
* **Targetless shorthand:** Standalone `where` expressions (such as `ref in ROM.8 contains "condemnation"`, `NT -> OT`, `style = gold`, or `by = ai:*`) lift deterministically to `xrefs`, `marks`, `reads`, `verses`, `chapters`, or `artifacts` across Web `⌘K`, CLI, TUI, and MCP.
* **Core fields:**
  * Location & graph: `ref`, `from`, `to`, `links` (inline `[[REF]]` note links, `xref` targets + bidirectional `<->` endpoints, and `chain` hops), `scope` (`book | chapter | verse | range`), `book` (USFM code or book name), `testament` (`OT | NT | DC`), `section` (`Torah` / `Pentateuch`, `History`, `Wisdom` / `Poetry`, `Prophets` / `Major Prophets` / `Minor Prophets`, `Gospels`, `Acts`, `Epistles` / `Pauline Epistles` / `General Epistles`, `Apocalyptic`, `Deuterocanon` / `Apocrypha`).
  * Provenance & artifact: `by`, `actor`, `via`, `verified`, `trusted`, `style`, `tag`, `rel`, `plan`, `tr`, `date`, `kind`, `file` (populated in multi-file queries), `bidirectional`.
  * Content & joins: `text`, `text[<TR>]`, `word` / `word[<TR>]` (whole-word tokenized matching with `=`, `!=`, `in`, and `*` prefix wildcards — e.g. `word = "sin"` without matching *sing* or *basin*), `has` (`any | artifact | mark | highlight | note | draft | question | xref | read | ai | unverified | backlink | chain | tag | quote | plan | date | tr`, where `has mark` matches all marks including styleless `mark #tag` and `has highlight` matches visual highlights/underlines only).
* **Pluggable provider fields:** `strongs`, `entity` (extensible by any host client via `StudyProvider`).
* **Grouping & sorting:**
  * `group by`: `book | chapter | testament | section | by | actor | via | verified | trusted | style | rel | plan | tr | date | tag | kind | file`.
  * `order by`: `ref | date | by | via | book | kind | line | title | file` (`asc` default or `desc`); `limit <n>` requires `n >= 1`.
* **Strict validation:** Unknown fields, out-of-bounds references, invalid `has` / enum / `date` / `strongs` / `group by` / `order by` values, or illegal field-operator pairs (such as `date ~ "2026"` or `ref ~ ROM`) MUST fail query validation (and emit `E016` inside `rule` `where` blocks) rather than silently evaluating to `false`.
* **Offline & corpus-free CLI mode (single-file or multi-file):** `chapters`, `marks`, `xrefs`, `notes`, `reads`, `chains`, `drafts`, and `artifacts` run without Bible text via the embedded 1,189-chapter `v11n: eng` table; the `interleaf` CLI/TUI/MCP also evaluates `verses` queries offline against its embedded BSB corpus (`interleaf query [file-or-dir...] "<q>" [--json]`). Single-file with `#tags` is the default; multi-file composition and single-file collapse (`interleaf merge`) are opt-in and require no special syntax inside `.leaf` files.
* **Saved query views stay outside `.leaf`:** Host clients (Web, iOS) may save named Part II queries as 2-way editable workspace views, stored in client preferences rather than as `.leaf` directives, so UI lenses never expand the core format or dirty `.leaf` files.

## 8. Optional Authoring Extension: Staging Draft Fences (`::: ... :::`)

Colon container fences (`:::`, `::::`, optionally followed by a passage hint and/or `#tags` such as `::: Prov 16:9 #sermon`) provide a lossless **authoring staging buffer** for rough prose, Markdown, pasted snippets, or verse-free ("homeless") notes without introducing nullable `@REF` artifacts into the Part I AST. Part I is strictly Scripture-anchored by design; until a note has a passage anchor, `::: ... :::` is the supported unanchored container (preserving text verbatim across `fmt`, `order`, and 3-way sync while emitting `W007` and remaining rejected by `interleaf check --strict` and `leaf:propose`). Strict Part I-only exporters may either stage verse-free notes inside `::: ... :::` or keep them outside `.leaf` as sibling Markdown.

* **Indentation indicates ownership:**
  * **Column-0 `:::`** is a standalone draft block (resolves independently of any `@REF` block above it).
  * **Indented `  :::` inside an `@REF` block** is owned by that `@REF` block (stays attached across `fmt`, `order`, Chapter/Book scope, and 3-way sync): clauses matching verses outside `@REF` emit `xref ->` inside `@REF`, while same-passage matches and original commentary emit `note:` inside `@REF`.
  * **Deeper-indented `    :::` inside an open `note:` body** remains literal note prose; opening with four or more colons (`::::`) safely embeds literal `:::` lines inside a draft.
* **Markdown-safe delimiter:** Because the delimiter is `:`, `.leaf` files embed cleanly inside Markdown ```` ```interleaf ```` code fences with zero escaping, and literal Markdown ```` ``` ```` code snippets paste directly inside `::: ... :::`.
* **Indexing & query visibility:** While Part I `artifacts` remain strictly `@REF`-anchored, Part II parsers also expose closed non-empty draft blocks in `drafts` (carrying their header `#tags`, optional owner/hint ref, verbatim text, inline `[[REF]]` links, and author provenance) so `drafts`, `notes`, `artifacts`, `#tag` indexes, and full-text Omnibox searches find open `:::` thoughts alongside anchored notes without introducing nullable `@REF`s into Part I.
* **Diagnostics & round-trip:**
  * A non-empty closed draft block (top-level or `@REF`-owned) emits warning `W007`, survives `fmt` and 3-way sync merges verbatim, and is rejected by `interleaf check --strict` and `leaf:propose` until converted. Empty closed fences emit zero diagnostics.
  * An unclosed draft fence at EOF (top-level or `@REF`-owned) fails validation with `E017` so 3-way sync defers safely mid-typing.
  * Converting a draft block (`interleaf convert`, or the Convert Preview sheet on Web and iOS) runs offline via `v6-Det`, grounding explicit references, cross-references, and Scripture paraphrases into proposed `@REF` statements (`xref`, `mark`, `note:`) attributed `[via tool:convert, date YYYY-MM-DD]`, while keeping low-confidence non-Scripture lines inside a remaining draft fence and surfacing offline facet/pericope Scripture witness candidates so unanchored theological claims can be anchored and linked with supporting (`see`) or contrasting (`contrasts`) cross-references.

---

# Part III — Diagnostics & Conformance Contract

## 9. Diagnostic Codes

`E008` is intentionally unassigned/reserved. Every active code below is emitted by `crates/interleaf-core/src/parser.rs` and pinned in `vectors/v0.1.json`.

| Code | Severity | Meaning |
|---|---|---|
| `E001` | error | Missing required top-level `by <actor>` header |
| `E002` | error | Invalid actor format in `by` or `via` (expected `human:\|source:\|group:<id\|"<name>">` or `ai:\|tool:<id>`) |
| `E003` | error | Unverified `ai:*` or `tool:*` actor/mediator attempted `status verified` without human verification |
| `E004` | error | Invalid Bible reference or chapter/verse out of canonical `v11n: eng` bounds |
| `E005` | error | Non-human actor listed in `verified` (only `human:<id\|"<name>">` may verify) |
| `E006` | error | Incomplete `rule` block (missing `where`, or missing both `mark` and `tag`) |
| `E007` | error | Unsupported `v11n` identifier (canonical coordinate space is `v11n eng`) |
| `E009` | error | Unexpected or unrecognized top-level line |
| `E010` | error | Indented line outside any `@REF`, `chain`, or `rule` block |
| `E011` | error | Unknown `mark` style (expected `gold \| blue \| green \| pink \| purple \| orange \| underline` or mapped alias) |
| `E012` | error | Malformed `rule` body (expected `where <expr>`, `mark <style>`, or `tag <#tag...>`) |
| `E013` | error | Malformed `xref` statement (expected `->` or `<->` arrow before target references) |
| `E014` | error | Malformed inline shorthand `note "..."` string |
| `E015` | error | Unknown statement inside an `@REF` block |
| `E016` | error | Invalid Part II `where` expression inside a `rule` block |
| `E017` | error | Unmatched `]`, unterminated string quote, or unclosed `:::` draft fence (top-level or `@REF`-owned) |
| `E018` | error | Unrecognized trailing token (only `#tags` and `[...]` metadata are allowed) |
| `E019` | error | Missing or invalid ISO `YYYY-MM-DD` date on `read` statement |
| `W001` | warning | `chain` block has fewer than 2 valid references |
| `W002` | warning | Deprecated file-level `translation` header (stripped by `fmt`; use per-statement `[tr <CODE>]`) |
| `W003` | warning | Non-canonical reference alias (normalized by `fmt`) |
| `W004` | warning | Unrecognized `[key value]` bracket metadata (preserved losslessly on read/fmt/merge; rejected by `--strict` and `leaf:propose`) |
| `W005` | warning | Redundant `status` keyword (stripped by `fmt`; trust is derived from `by` + `via` + `verified`) |
| `W006` | warning | Empty `note:` block with no body lines |
| `W007` | warning | Unconverted non-empty `::: ... :::` draft block (top-level or `@REF`-owned; preserved verbatim by `fmt` and 3-way merge; rejected by `--strict` and `leaf:propose`) |

## 10. Conformance & Round-Trip Contract

* **Self-contained, tiered vectors:** `vectors/v0.1.json` carries all canonical reference vectors, document/diagnostic vectors (covering every `E001`–`E019` and `W001`–`W007` code), phrase-span vectors, and `queryFixture` + query vectors. Every document vector declares `"part": 1 | 2` and `"tier": "canonical" | "compat" | "rule" | "draft"`:
  * **Part I Canonical (`part: 1, tier: "canonical"`):** Required minimum conformance target for independent Part I readers and writers (canonical header, `@REF`, `mark`, `xref`, `note:`, `read`, `chain`, `by`/`via`/`verified`, `v11n eng`, and core diagnostics—no quoted-note recovery, no typo aliases, no `where`/regex validator, and no `:::` draft fences).
  * **Part I Authoring / Compat (`part: 1, tier: "compat"`):** Forgiving human authoring shorthands (`note "..."`, `E014`, `@Rom 8:1` `W003`) and deprecated-form guards (`status verified` `E003`/`W005`, top-level `translation` `W002`).
  * **Part II Extensions (`part: 2, tier: "rule" | "draft"`):** Optional declarative `rule`/`where` (`E006`, `E012`, `E016`) and `:::` staging draft fences (`W007`, `E017`), alongside the top-level `queries` array.
  No client test suite may rely on out-of-band fixtures to prove conformance.
* **Formatter idempotence:** For every valid document `x`, `fmt(fmt(x)) == fmt(x)` MUST hold.
* **Canonical phrase spans:** `find_phrase_spans` resolves phrase-mark quotes (`mark <style> "phrase"`) with word-boundary-first matching, punctuation/case/sigma folding, and UTF-16 code-unit spans for JS/DOM and Apple `NSRange` parity.
* **Importers are non-normative:** Third-party format bridges (YouVersion, Logos, Obsidian, CSV, TSK, `route.bible`, JSON) emit valid Part I `.leaf` documents and are intentionally outside this specification so external schema churn never alters `.leaf`.
