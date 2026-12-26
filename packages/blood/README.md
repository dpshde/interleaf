# `interleaf` for Blood (`packages/blood` · `dpshde/leaf-blood`)

Pure-[Blood](https://github.com/anomalyco/blood), zero-capability (`caps: []`), zero-`std.Unsafe`, zero-dependency library for parsing, validating, formatting, and working with Interleaf `.leaf` Scripture study files (**Part I `v1.0-rc1`** + `DraftDef` + `where` syntax validation + canonical JSON).

Maintained in lockstep inside [`dpshde/interleaf`](https://github.com/dpshde/interleaf) (`packages/blood/`) and mechanically differential-verified byte-for-byte against Rust `interleaf-core` on every CI run and release.

## Highlights

- **`caps: []`, `test_caps: []`, `0 std.Unsafe`, `0` external deps:** Zero filesystem, network, process, environment, or FFI privileges (`allow_ffi` not needed).
- **Native & `wasm32` ready:** Compiles cleanly to native binaries and `wasm32-unknown-unknown` (`cdylib`).
- **Byte-for-byte parity with Rust `interleaf-core`:** Verified against every vector in `vectors/v0.1.json` (`31/31` `refs`, `52/52` `documents`, `9/9` `phraseMatches`), all `examples/*.leaf`, plus `600` VM coverage-guided shrinking property test cases (`std.Tape`).
- **85-book Paratext `eng.vrs` canon:** 66 Protestant + 19 USFM 3.0 Deuterocanonical books (`1,406` chapters, `266` aliases), refinement-typed `BookIdx = u8 where self < 85`, offline `E004` bounds checking without bundling Bible text.
- **Unforgeable human–AI–tool provenance:** Enforces `by`, `via`, `verified`, `E003`, `E005`, and `validate_proposal` (`leaf:propose`).

## Install

Add the lightweight standalone mirror repo (auto-synced on every Interleaf release):

```sh
blood pkg add github:dpshde/leaf-blood@v0.17.1 --name interleaf
blood pkg lock
```

Or install directly from the main monorepo release tag:

```sh
blood pkg add github:dpshde/interleaf@v0.17.1 --path packages/blood --name interleaf
blood pkg lock
```

## Quick Start

```blood
namespace my_app

pub fn example() {
    // 1. Canonicalize & inspect Scripture references across the 85-book canon
    let canonical = interleaf.parse_ref("Romans 8:28-30")          // .Some("ROM.8.28-30")
    let label = interleaf.human_ref_label("ISA.52.13-53.12")       // "Isaiah 52:13-53:12"
    let verses = interleaf.expand_ref("ROM.8.28-30")               // ["ROM.8.28", "ROM.8.29", "ROM.8.30"]
    let in_paul = interleaf.ref_in_scope("ROM.8.28", "Pauline")    // true

    // 2. Parse, validate, format, and serialize `.leaf` documents (incl. `doc.drafts`)
    let src = "by human:dylan\n@ROM.8.1\n  mark gold \"no condemnation\" #grace\n  xref -> ROM.5.1 [rel parallel]\n"
    let doc = interleaf.parse_document(src)
    let formatted = interleaf.format_document(src)
    let json = interleaf.document_to_json(doc)

    // 3. Enforce strict human-only verification on AI/tool proposals
    let ok = interleaf.validate_proposal("by ai:claude-sonnet-4\n@ROM.8.1\n  mark blue #study\n").ok // true
    let strict_clean = interleaf.is_strict_clean(formatted) // true

    // 4. Match quoted phrases across translations with Greek/Hebrew/punctuation folding
    let spans = interleaf.find_phrase_spans_utf16("There is now no condemnation.", "no condemnation", false)

    // 5. Validate Part II `where` query expressions (bounded NFA regex, DoS-safe)
    let valid_where = interleaf.validate_where_expr("ref in ROM.8 and has draft")
    let _ = (canonical, label, verses, in_paul, json, ok, strict_clean, spans, valid_where)
}
```

## Public API Summary (`namespace interleaf`)

| Area | Entrypoints |
|---|---|
| **Canon (`v11n.blood`)** | `BookIdx`, `ENG_BOOK_OFFSETS`, `ENG_BOOK_CHAPTERS`, `ENG_VERSE_COUNTS`, `book_code`, `book_name`, `book_chapters`, `max_verse`, `lookup_book` |
| **References (`refs.blood`, `lib.blood`)** | `RefParts`, `parse_ref`, `parse_ref_parts`, `human_ref_label`, `expand_ref`, `ref_in_scope`, `compare_refs`, `classify_ref_scope`, `extract_inline_refs` |
| **Documents (`parser.blood`, `lib.blood`)** | `ParsedDocument`, `DocHeader`, `Artifact`, `Blame`, `ActorKind`, `ChainDef`, `RuleDef`, `DraftDef`, `Diagnostic`, `parse_document`, `format_document`, `document_to_json`, `check`, `has_errors`, `has_warnings`, `is_valid`, `is_strict_clean`, `canonical_mark_style`, `parse_actor` |
| **Proposals (`parser.blood`, `lib.blood`)** | `ProposalValidation`, `validate_proposal`, `validate_proposal_fragment_bytes` |
| **Phrase Spans (`phrase.blood`)** | `PhraseSpan`, `find_phrase_spans_utf8`, `find_phrase_spans_utf16` |
| **Query Syntax (`where_syntax.blood`)** | `validate_where_expr` |
| **Zero-Copy Byte Hot Paths** | `parse_document_bytes`, `format_document_slice`, `format_document_bytes`, `write_document_json_slice`, `parse_ref_parts_bytes`, `out_canonical_parts`, `out_expanded_verses_bytes` |

## Verify Locally

Tested with **Blood `v0.0.23`**:

```sh
blood check
blood test
blood test -k 'prop:' --fuzz 200 --engine vm
blood lint
```

## Scope & Compatibility

- Implements **Interleaf Part I (`v1.0-rc1`)**, `:::` draft block extraction (`DraftDef`), `where` syntax validation, and canonical JSON output matching Rust `interleaf-core` byte-for-byte.
- Does **not** bundle Bible text, Part II query/rule execution, 3-way sync merge, `v6-Det` search, `il-bert-q8-v1` extraction, or format importers.
- Pre-`1.0` (`0.x`) alongside both Interleaf and Blood (`v0.0.23`).

## License

MIT — see [LICENSE](./LICENSE).
