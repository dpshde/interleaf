# interleaf-core

Zero-dependency (`std`-only) Rust engine for **Interleaf** (`.leaf`), an open-source, human-editable plain-text Bible study language.

An entire 50-year Bible study—highlights (`mark`), cross-references (`xref`), margin notes and outlines (`note:`), completed reading logs (`read`), ordered chains (`chain`), and declarative Strong's rules (`rule`)—fits cleanly in one UTF-8 text file (~2–3 MB).

## Capabilities

- **Canon & versification (`v11n: eng`):** Embedded Paratext `eng.vrs` verse-count table covering all 66 Protestant books (1,189 chapters) and 19 USFM 3.0 Deuterocanonical books—zero Bible text required to validate bounds (`ROM.13.14` valid; `ROM.13.15` fails with `E004`).
- **References:** Canonical parsing, alias resolution (`Rom 8:1-4`, `Isa 52:13-53:12`, `ps 51 1`), cross-chapter pericope expansion, scope containment (`OT`, `NT`, `DC`, sections, books, chapters), canonical sorting, and human labels.
- **Parser & strict provenance:** Part I core grammar (`SPEC.md`), diagnostics (`E001`–`E019`, `W002`–`W007`), `via tool:` mediation metadata, fenced `::: ... :::` draft capture blocks with offline conversion (`convert_draft_blocks`), and structural human–AI provenance enforcement (`ai:*` artifacts remain `proposed` until a `human:*` actor stamps `verified`).
- **Formatting, canonicalization & 3-way sync merge:** Idempotent full-file and view-scoped formatters (`format_document`, `format_scoped_slice`), permutation-invariant canonicalizer for clean Git diffs, semantic commit diff summaries, and deletion-preserving 3-way merge (`merge_leaf_for_sync`).
- **Part II query & rule engine:** Full `where` AST parser, strict validator, targetless shorthand lifting, `group by` / `order by` / `limit`, and pluggable corpus/Strong's/entity evaluation.
- **2-way mutations & IntelliSense:** Line-preserving document mutations (`apply_gui_mark`, `apply_gui_xref`, `apply_gui_read`, `verify_line`, `batch_apply_lines`, chapter/book script extract & splice) and completion suggestions.

## Cargo Features

`interleaf-core` has **zero external crates** (`std`-only) and ships **Part I Core by default**:

| Feature config | Included |
|---|---|
| default (`[]`) | **Part I Core** — `v11n: eng` canon bounds, `refs`, `parser` & all `E001`–`E019` / `W002`–`W007` diagnostics (including `where` syntax validation), `phrase` spans, formatter, canonicalizer, and 3-way sync merge (`workspace`). |
| `features = ["full"]` | Complete engine adding Part II `query` & `rule` evaluation, `mutations`, `intellisense`, `search`, `convert`, `atlas`, `commit_diff`, and JSON `bridge`. |

```toml
# Minimal Part I `.leaf` parser, formatter, refs, phrase spans, and 3-way merge (default):
interleaf-core = "0.3"

# Full engine including Part II query/rule evaluation and Interleaf app modules:
# interleaf-core = { version = "0.3", features = ["full"] }
```

## Example

```rust
use interleaf_core::{format_document, merge_leaf_for_sync, parse_document, parse_ref};

let source = r#"title "Romans 8"
by human:dylan

@ROM.8.1-2
  mark blue "no condemnation" #justification [tr BSB]
  xref -> ISA.53.5 [rel fulfills, by ai:claude]
  note: #justification
    - Forensic acquittal in union with Christ.
"#;

let doc = parse_document(source);
assert!(doc.diagnostics.is_empty());
assert_eq!(doc.artifacts.len(), 3);

// Canonical reference parsing & bounds validation
let r = parse_ref("Rom 8:1-4").unwrap();
assert_eq!(r.canonical, "ROM.8.1-4");
assert!(parse_ref("ROM.13.15").is_none());

// Idempotent formatting
let formatted = format_document(source);
assert_eq!(format_document(&formatted), formatted);

// Semantic 3-way sync merge
let merged = merge_leaf_for_sync(&formatted, &formatted, Some(&formatted));
assert!(!merged.changed);

// Corpus-free Part II query (opt-in via `features = ["full"]`)
# #[cfg(feature = "full")]
# {
let proposed = interleaf_core::evaluate_query(
    "artifacts where by = ai:* and verified = none",
    &doc,
);
assert!(proposed.ok);
assert_eq!(proposed.items.len(), 1);
# }
```

## Specification & Conformance

- Formal specification: [`SPEC.md`](https://github.com/dpshde/interleaf/blob/main/SPEC.md)
- Language-agnostic conformance vectors: [`vectors/v0.1.json`](https://github.com/dpshde/interleaf/blob/main/vectors/v0.1.json)
- Importers & exporters crate: [`interleaf-import`](https://crates.io/crates/interleaf-import)

## License

MIT
