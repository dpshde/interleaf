# interleaf-import

Zero-external-dependency importers and exporters for **Interleaf** (`.leaf`) Bible study files, built directly on [`interleaf-core`](https://crates.io/crates/interleaf-core).

## Supported Importers

Converts existing study exports into valid Part I `.leaf` documents (`import_to_leaf` with auto-detection or explicit format):

- `route-bible` — Selah Vault v2 `.jsonl` and `/v2/bootstrap` JSON
- `markdown` / `obsidian` — Markdown notes and Obsidian vaults with `[[wikilinks]]`
- `html` / `logos` — Logos and AndBible HTML/text exports
- `csv` / `tsv` — Olive Tree, Readwise, and tabular exports
- `youversion` — YouVersion notes and highlights
- `tsk` — Treasury of Scripture Knowledge / OpenBible cross-reference TSV (`min_votes` filtering)
- `json` — Structured Interleaf JSON IR (round-trip symmetric with `export_to_json`)
- `leaf` — Existing `.leaf` normalization and re-tagging

## Supported Exporters

- `export_to_markdown` — Clean Markdown with YAML frontmatter and optional `[[wikilinks]]`
- `export_to_obsidian_vault` — Multi-file Obsidian vault (`Index.md`, `Books/<Book>.md`, `Chains/<Chain>.md`)
- `export_to_html` — Self-contained printable archival HTML5 document
- `export_to_csv` — RFC 4180 CSV for spreadsheets and round-trip re-import
- `export_to_json` — Structured JSON document IR

## Example

```rust
use interleaf_import::{export_to_markdown, import_to_leaf, ExportMarkdownOptions, ImportOptions};

let csv = "Reference,Note,Tags\nROM.8.1,No condemnation in Christ,#justification\n";
let imported = import_to_leaf(
    csv,
    &ImportOptions {
        format: Some("csv".into()),
        by: Some("human:dylan".into()),
        ..Default::default()
    },
);

assert_eq!(imported.imported_notes, 1);
let md = export_to_markdown(&imported.source, &ExportMarkdownOptions::markdown_default());
assert!(md.contains("Romans 8:1"));
```

## License

MIT
