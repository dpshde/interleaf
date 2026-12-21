---
for: Writing README copy, docs, landing pages, UI microcopy, error messages, or release notes.
---

# Voice & Vocabulary

## Tone
- **Calm, concrete, and durable:** Write like a well-edited book preface or a clean man page, not a SaaS launch page.
- **Show real artifacts over slogans:** Prefer a live `.leaf` snippet, zero-drift structural invariants (`Plain UTF-8 text`, `1,189 chapters offline`, `0 external dependencies`, `MIT open source`), or honestly bounded measurements (`~1–2 MB for decades of notes`, `~100 ms` to parse 20,000 annotations in WASM) over adjectives like "blazingly fast", "revolutionary", or "AI-powered". Avoid hardcoding fast-drifting internal counts (like test vector counts) in marketing copy.
- **Icons over text; zero verbose UI chrome:** Use icon-only buttons for universal controls (`×`, `↺`, `↗`, `‹` with `aria-label` / `title` shortcut hints) and icon + 1 crisp word (`Dismiss`, `Skip`, `Verify`) for primary decisions where an icon alone is ambiguous. Cut filler prepositions (`in`, `by`, `with` between filter chips), duplicate section kickers, `RAW .LEAF` box headers, footer explainer sentences, and verbose button labels (`+ Note` over `+ New margin note`, `QL` over `Edit Query Language`, `Highlight`/`Highlighted` over `Remove blue highlight`).
- **Respect Scripture without being stuffy:** Warm, scholarly, and direct. Never cute, gamified, or preachy.
- **Strict honesty:** Never invent testimonials, user counts, or paid tiers. Label multi-decade sample archives clearly as illustrative (`Illustrative 60-yr file`).

## Vocabulary
Use these terms consistently:
- **WASM** (never spell out `WebAssembly` in landing or UI copy)
- **artifact** (not "item" or "record") for a `.leaf` statement (`mark`, `xref`, `note`, `read`, `chain`, `rule`)
- **proposed** / **verified** for AI provenance state (never "approved by AI" or "auto-verified")
- **Author display in UI:** Keep raw `.leaf` syntax explicit (`by human:dylan`, `by ai:claude`), but in all rendered UI surfaces show human authors by name alone (`dylan`, `clara`) without the `human:` prefix, and reserve prominent `ai:<model>` syntax pills for AI-authored artifacts.
- **margin note** or **sidenote** (not "comment" or "card")
- **Paper** (light theme) and **Ink** (dark theme)
- **`.leaf` file** (not "project" or "database")

## Microcopy, Docs & Errors
- **Human `/docs` vs. Agent schemas (Old Growth split):** Keep human `/docs` pages terse (~250–600 words/page), interactive-first, and scannable in one screen—lead with a live widget, code snippet, or compact table, and never narrate in prose what the table or snippet below already shows. Put exhaustive schemas, internal struct/model IDs, and full edge-case catalogs in `/SPEC.md`, `/openapi.json`, `/vectors/v0.1.json`, `/interleaf-core.d.ts`, and `SKILL.md`, linking to them in one line.
- State what happened and what the user can do next in one plain sentence.
- Never use decorative emojis in UI chrome, docs, or error messages.
