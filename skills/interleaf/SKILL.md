---
name: interleaf
description: >-
  Author, validate, format, and query plain-text Bible study files (.leaf) using the
  Interleaf v0.1 format and Interleaf MCP servers (hosted Streamable HTTP or local stdio).
  Use when creating or editing Scripture highlights, cross-references, chains, margin
  notes/outlines, Strong's marking rules, or declarative queries with strict human/AI blame.
---

# Interleaf (.leaf) Agent Skill (v0.1)

Interleaf is an open-source, human-editable plain-text format for lifelong Bible study artifacts.
When writing or editing `.leaf` files, follow these exact rules so every file passes strict validation on the first try.

## 1. Required Header & Strict Blame Rules

Every `.leaf` file MUST start with a top-level `by <actor>` header (`E001`).

```text
title "Romans 8 — Life in the Spirit"
v11n eng
by ai:claude-sonnet-4
date 2026-12-15
```

**Hard blame rules (enforced by parser):**
1. **Valid actor prefixes:** `human:<id>`, `source:<id>`, `group:<id>` (quote after the colon when a name has spaces or punctuation, e.g. `human:"Dylan Shade"`, `source:"C. S. Lewis"`), `ai:<model>`, `tool:<id>` (`E002`, applies to both `by` and `via`). Machine actors (`ai:`, `tool:`, `rule:`) remain bare slugs.
2. **Optional mediation (`via <actor>`):** Separates who authored the words (`by`) from what tool, model, or export placed/transcribed them (`via`), e.g. `note: [via tool:capture, date 2026-12-20]` under `by human:dylan`.
3. **Never write `status verified` on an unverified `ai:`/`tool:` actor or mediator (`E003`).** Omit `status` entirely—trust is derived structurally from `by` + `via` + `verified`:
   - `human:*`, `source:*`, `group:*` (and `via source:*` curated exports) are trusted by default.
   - `by ai:*`, `by tool:*`, `via ai:*`, and `via tool:*` are **always** `proposed` until a human stamps `verified human:<id> YYYY-MM-DD` (preserving both `by` and `via`).
4. **Never forge `verified human:<id>`** unless the human explicitly instructed you to verify a specific item (`E005` rejects non-human verifiers).
5. When adding AI suggestions into a human-owned file (`by human:<id>` header), attach `[by ai:<model>]` to every AI-authored line (or `[via ai:<model>]` / `[via tool:<id>]` when transcribing/placing the human's own words).

## 2. Canonical Passage Blocks (`@REF`)

Anchor annotations under canonical Book–Chapter–Verse headers using USFM 3-letter codes (`GEN`, `PSA`, `ISA`, `JHN`, `ROM`, `1CO`, `GAL`, `REV`, etc.). All 85 books (66 Protestant / 1,189 chapters + 19 Deuterocanonical / 217 chapters) of Paratext `v11n: eng` verse bounds are validated strictly (`E004`).

- Single verse: `@ROM.8.15`
- Same-chapter range: `@ROM.8.1-4`
- Cross-chapter pericope: `@ISA.52.13-53.12`, `@GEN.1.1-2.3`

### Statements Inside `@REF` (indent 2 spaces)

```text
@ROM.8.1-2
  mark blue "no condemnation" #justification
  xref -> ROM.5.1, JHN.3.18 [rel parallel, by source:tsk]
  xref <-> GAL.4.6 [rel quotes, by ai:claude-sonnet-4]
  note: #justification [by ai:claude-sonnet-4]
    - Outline bullet with "unescaped quotes" and [[GAL.4.6]].

    - Second paragraph inside the same note: block (keep indented deeper than note:).
```

- **`mark <style> ["exact phrase"] [#tag...] [meta]`**
  - Allowed styles: `gold`, `blue`, `green`, `pink`, `purple`, `orange`, `underline`.
  - Files are translation-agnostic (never put `translation` in the header). Optional `[tr <CODE>]` (any translation code like `BSB`, `ESV`, `KJV`) records which wording a phrase quote or `read` entry came from; quotes degrade cleanly to verse-level on other translations.
- **`xref (->|<->) <REF>[, <REF>...] [meta]`**
  - `->` directed; `<->` bidirectional.
  - Allowed `rel` values: `quotes`, `alludes`, `fulfills`, `parallel`, `contrasts`, `see` (default `see`).
- **`note: [#tag...] [meta]`** — canonical note block (indent body 4 spaces; supports single-line prose, multiple paragraphs, bullets, `*italic*`/`**bold**` inline emphasis, unescaped quotes, and inline `[[REF]]` links).
- **`read <YYYY-MM-DD>[, <YYYY-MM-DD>...] [plan "<name>", meta]`** — log only dates the user *actually* read the passage (never pre-fill unread future reading plan days).
- **No stray trailing tokens (`E018`):** Only `#tags` and trailing `[meta]` brackets may follow a statement. Brackets `[...]` inside quoted phrases or indented `note:` bodies are safe literal prose.
- **No unconverted draft fences in agent proposals (`W007`):** Humans may stage rough notes inside column-0 `::: [optional ref / #tags] ... :::` draft containers and click **Convert** (or run `interleaf convert`) to ground them offline into proposed `@REF` entries (`[via tool:convert]`). Agents authoring under `leaf_propose` must always emit anchored `@REF` blocks—`W007` draft fences are rejected by strict proposal validation.

## 3. Chains & Declarative Rules

```text
chain "Seed of the Woman" [rel fulfills, by ai:claude-sonnet-4]
  GEN.3.15 -> ISA.53.5 -> GAL.4.4 -> ROM.8.3 -> REV.12.9

rule "Spirit (G4151) in Romans 8" [by ai:claude-sonnet-4]
  where ref in ROM.8 and strongs = G4151
  mark gold #pneuma

rule "Auto-tag covenant notes" [by human:dylan]
  where kind = note and text ~ /covenant/i
  tag #covenant
```

## 4. Query Grammar (`where` Expressions)

```text
<verses|chapters|marks|xrefs|notes|reads|artifacts|chains|drafts> [where <expr>] [group by <field>] [order by <field> [asc|desc]] [limit <n>]
```

- Precedence: `or` < `and` (and implicit `and` before prefix `[not] contains`) < `not` < `( ... )` / `<field> <op> <value>` / `has` predicate / `contains` predicate / arrow predicate
- Operators & predicates: `=` / `!=` (exact ref, `*` suffix wildcard, or `none` for missing optional fields), `in` / `not in` (scope `OT`/`NT`/`DC`/section/ref — including unquoted human refs like `ref in Rom 8` — or list `(a, b)`), `contains` / `not contains` and `~` / `!~` (Unicode case-insensitive substring `"..."` or regex `/.../i`; prefix `[not] contains` defaults to `text`, e.g. `ref in ROM.8 contains "condemnation"`), `<` / `<=` / `>` / `>=` (on `date`, `ref`, `from`, `to`), `has <kind>` / `has no <kind>` / `has (<k1>, <k2>)`, and xref arrows `A -> B`, `A <-> B`, `A -- B`.
- Fields: `ref`, `from`, `to`, `links`, `scope`, `book`, `testament`, `section` (primary sections + `Pentateuch`, `Poetry`, `Major Prophets`, `Minor Prophets`, `Pauline Epistles`, `General Epistles`, `Apocrypha`), `by`, `actor`, `via`, `verified`, `trusted`, `style`, `tag`, `rel`, `plan`, `tr`, `date`, `kind` (`mark | note | xref | read | chain | draft`), `file` (multi-file queries), `bidirectional`, `has` (`any | mark | note | draft | question | xref | read | ai | unverified | backlink | chain | tag | quote | plan | date | tr`), `text`, `text[KJV]`, `word`, `word[KJV]`, `strongs`, `entity`.
- `group by`: `book | chapter | testament | section | by | actor | via | verified | trusted | style | rel | plan | tr | date | tag | kind | file`.
- `order by`: `ref | date | by | via | book | kind | line | title | file` (`asc` | `desc`).
- Unknown fields, out-of-bounds references, or invalid enum/date/operator pairs fail validation (`E016` inside `rule` blocks).

## 5. Interleaf MCP Servers

Interleaf provides an official Model Context Protocol (MCP) server in both hosted and offline local forms. When connected via MCP, prefer `leaf_query` or `ref`-scoped `leaf_read` before loading a full `.leaf` archive, and use `leaf_propose` to suggest AI artifacts safely without altering human work.

- **Hosted Streamable HTTP MCP:** `https://account.route.bible/mcp`
  - Supports automatic RFC 9728 OAuth 2.1 + PKCE discovery (`/.well-known/oauth-protected-resource` + stateless `POST /oauth/register`) or a scoped Bearer Personal Access Token (`leaf:read`, `leaf:propose`, `leaf:write`).
  - Full OpenAPI 3.1 schema for `/v1/leaf` and `/mcp`: `https://interleaf.bible/openapi.json`
  - Building a `.leaf` client (offline/local files, Remote Sync API, or Git repo): `https://interleaf.bible/docs/automate/build-a-client.md`
- **Local / Offline Stdio MCP:** `interleaf -f /path/to/study.leaf mcp`
  - Zero-dependency local MCP server operating directly on any `.leaf` file with no account or network required (or against a remote `/v1/leaf` server with `--remote`).

### MCP Tools, Resources, & Prompts

Both hosted `/mcp` and local `interleaf mcp` expose the same surface:

- **Tools (7):**
  - `leaf_summary` — header metadata, artifact counts, tags, and current `ETag`.
  - `leaf_read` — read raw `.leaf`, canonical `.leaf`, JSON AST, or Markdown, optionally scoped to a `ref` (e.g., `ROM.8`).
  - `leaf_query` — run Part II queries (e.g., `artifacts where trusted = false`).
  - `leaf_validate` — validate `.leaf` text offline (`E001`–`E019`) without saving.
  - `leaf_propose` — additive proposals attributed to `ai:<model>`, `tool:<id>`, `source:<id>`, or mediated `[via tool:<id>]` / `[via ai:<model>]` (structurally rejects forged `human:*` actors, `W004` unknown metadata, and `verified` stamps across artifacts, chains, and rules; never edits or deletes existing human study).
  - `leaf_patch` — additive union merge (requires `leaf:write`).
  - `leaf_put` — full document replace with `If-Match` ETag concurrency (requires `leaf:write`).
- **Resources (3):** `leaf://me/study.leaf`, `leaf://me/study.json`, `leaf://me/study.md`.
- **Prompts (2):** `study_passage`, `review_proposals`.

## 6. Validate, Query, Merge, & Import Before Delivering

Whenever the `interleaf` CLI is available, operate on either a single `.leaf` file (default, organized by `#tags`) or multiple `.leaf` files / directories:

```bash
interleaf check path/to/study.leaf
interleaf convert path/to/study.leaf --write
interleaf query path/to/study.leaf 'artifacts where trusted = false' --json
interleaf query personal.leaf tsk.leaf 'xrefs where ref in ROM.8 group by file'
interleaf merge personal.leaf sermons.leaf --tag-from-file --out all.leaf
interleaf import route-bible-vault-2026-12-15.jsonl --from auto --into study.leaf
interleaf import export.json --from auto --tag #youversion --into study.leaf
```

Fix any `E001`–`E019` diagnostics before finishing.

## 7. Open `.leaf` Library & Datasets

Twenty-four validated open-licensed commentaries, Church Fathers, study notes, classic hymns, historic creeds & catechisms, and the complete 66-book Treasury of Scripture Knowledge cross-reference graph (`301,454` notes, `346,406` xrefs, `1,550` chains, `0` errors) are published in native `.leaf` and Parquet:

- **GitHub & Release Tarballs (includes 20-pack Public Domain / CC0 subset):** `https://github.com/dpshde/interleaf-library`
- **Hugging Face Datasets (`notes`, `xrefs`, `chains` Parquet + raw `.leaf`):** `https://huggingface.co/datasets/dpshade22/open-bible-commentaries`
- **Live Brotli-11 / Gzip-9 Edge Catalog:** `https://interleaf.bible/library/catalog.json`
