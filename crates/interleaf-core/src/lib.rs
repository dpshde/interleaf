#![doc = include_str!("../README.md")]
#![forbid(unsafe_code)]

#[cfg(feature = "full")]
pub mod atlas;
#[cfg(feature = "full")]
pub mod bridge;
#[cfg(feature = "full")]
pub mod commit_diff;
#[cfg(feature = "full")]
pub mod convert;
#[cfg(feature = "full")]
pub mod extract;
#[cfg(feature = "full")]
pub mod intellisense;
#[cfg(test)]
mod invariants;
pub mod json;
#[cfg(feature = "full")]
pub mod mutations;
pub mod parser;
pub mod phrase;
#[cfg(feature = "full")]
pub mod query;
#[cfg(feature = "full")]
pub mod query_guide;
pub mod refs;
#[cfg(feature = "full")]
pub mod search;
pub mod v11n_eng;
pub mod where_syntax;
pub mod workspace;

#[cfg(feature = "full")]
pub use atlas::{build_leaf_atlas_json, DEFAULT_ATLAS_MAX_PASSAGES};
#[cfg(feature = "full")]
pub use commit_diff::{
    collapse_readable_refs, describe_leaf_commit, describe_leaf_commit_to_json,
    diff_leaf_for_commit, format_readable_ref, is_auto_or_generic_commit_message,
    resolve_commit_message, HeaderChange, LeafCommitDescription, LeafCommitDiff, MarkEntry,
    NoteEntry, ReadEntry, XrefEntry,
};
#[cfg(feature = "full")]
pub use convert::{
    convert_draft_blocks, convert_draft_blocks_with_hint, convert_draft_blocks_with_options,
    convert_draft_blocks_with_request, plan_capture, CaptureBsbVerseInput, CapturePlanResult,
    CapturePlanSpanInput, CaptureSpanDecision, ConvertArtifactPreview, ConvertDraftOptions,
    ConvertDraftResult, ConvertEvidenceCandidate, ConvertEvidenceSelection, ConvertFocusedDraft,
    ConvertParaphraseLink,
};
#[cfg(feature = "full")]
pub use extract::{
    ExtractBorder, ExtractModel, ExtractRole, ExtractedDocument, ExtractedSpan, RawWord,
    WordPrediction,
};
#[cfg(feature = "full")]
pub use intellisense::{
    complete_leaf, complete_leaf_json, complete_leaf_with_search_json, IntelliSenseItem,
    IntelliSenseMode, IntelliSenseProvider, IntelliSenseRequest, IntelliSenseResult,
    ProviderSearchHit,
};
pub use json::{
    parse_json, push_hex4, push_json_escaped, push_json_opt_str, push_json_str_array,
    push_json_usize, JsonVal,
};
#[cfg(feature = "full")]
pub use mutations::{
    append_ref_to_chain, apply_diagnostic_fix, apply_diagnostic_fix_dated, apply_gui_mark,
    apply_gui_mark_dated, apply_gui_phrase_mark_dated, apply_gui_read, apply_gui_xref,
    apply_gui_xref_dated, apply_inline_input, apply_mutation_json, apply_mutation_json_with_corpus,
    apply_rule,
    apply_structured_ops, batch_apply_lines, chain_hops_to_json, chains_containing_verse,
    delete_lines, extract_scoped_script, extract_scoped_script_with_corpus, format_scoped_slice,
    insert_into_ref_block, passage_touch_history, recent_anchor, resolve_natural_date,
    sanitize_author_slug, set_gui_xref_direction, slice_leaf_for_share, slice_selected_artifacts,
    splice_scoped_script, splice_scoped_script_with_corpus, split_trailing_bracket, stage_draft,
    stamp_statement_line_date, touch_history_to_json, update_document_title,
    update_human_header_actor, update_note_lines, verify_line, ChainHop, LayerIndexStore,
    LeafSpanIndex, RecentAnchor, ScopedFormatResult, ScopedScriptSlice, SendArtifactRequest,
    SendArtifactResult, ShareSliceResult, StructuredOpsResult, TouchEvent,
};
pub use parser::{
    blame_from_json, decode_actor_wire_full, format_actor, format_document, is_bare_actor_id,
    parse_actor, parse_actor_wire_prefix, parse_document, parsed_document_from_json,
    push_json_blame_pub, validate_proposal_fragment, validate_where_expr, ActorKind, Artifact,
    Blame, ChainDef, Diagnostic, DocHeader, DraftDef, ParsedDocument, ProposalValidation, RuleDef,
};
pub use phrase::{
    find_phrase_span_utf16, find_phrase_spans_utf16, find_phrase_spans_utf8, PhraseSpan,
};
#[cfg(feature = "full")]
pub use query::{
    apply_tag_rules, apply_tag_rules_with_corpus, computed_rule_marks_to_json, evaluate_query,
    evaluate_query_with_corpus, evaluate_query_with_index, evaluate_rules_with_corpus, lift_query,
    parse_query_parts_json, parse_top_level_query, split_top_level_and, ComputedRuleMark,
    CorpusIndex, CorpusVerse, QueryOrderBy, QueryResult, QueryResultItem,
};
#[cfg(feature = "full")]
pub use query_guide::{
    guide_query, guide_query_json, lift_shorthand_query, normalize_query_clauses, LiftedShorthand,
    NormalizedQuery, QueryClauseCorrection, QueryGuideRequest, QueryGuideResult,
    QuerySuggestionChip, StrongsHint,
};
pub use refs::{
    book_matches_section, book_sections, book_short_label, books_catalog_json, build_verse_range,
    classify_ref_scope, compare_canonical_ref, expand_ref_to_verses, extract_inline_refs,
    human_ref_label, is_valid_section_name, lookup_book, parse_ref, parsed_ref_to_json,
    ref_in_scope, ref_overlaps, BookMeta, ParsedRef, BOOKS,
};
#[cfg(feature = "full")]
pub use search::{
    damerau_distance, extract_book_hint, normalize_text, parse_search_pack_json, search_error_json,
    stem, BookHintResult, ScriptureSearchEngine, ScriptureSearchHit, ScriptureSearchResponse,
    SearchPack, SearchScratch,
};
pub use v11n_eng::{eng_book_verse_counts, eng_max_verse, eng_verse_counts_json};
pub use where_syntax::parse_where_ast;
pub use workspace::{
    canonicalize_document, combine_documents_to_source, has_semantic_leaf_changes, merge_documents,
    merge_leaf_for_sync, normalize_tag, order_document, prepare_semantic_leaf_diff_pair,
    safe_canonicalize_document, serialize_document, tag_from_filename, CombineOptions,
    CombineResult, LeafSourceFile, LeafSyncMergeResult, OrderMode, SyncMergeStats,
};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn canonical_and_cross_chapter_refs() {
        assert_eq!(parse_ref("ROM.8.1").unwrap().canonical, "ROM.8.1");
        assert_eq!(parse_ref("Rom 8:1-4").unwrap().canonical, "ROM.8.1-4");
        assert_eq!(parse_ref("rom8:15").unwrap().canonical, "ROM.8.15");
        assert_eq!(parse_ref("ps 51 1").unwrap().canonical, "PSA.51.1");
        assert_eq!(parse_ref("ISA.52.13-53.12").unwrap().canonical, "ISA.52.13-53.12");
        assert_eq!(parse_ref("Isa 52:13-53:12").unwrap().canonical, "ISA.52.13-53.12");
        assert_eq!(parse_ref("GEN.1.1-2.3").unwrap().canonical, "GEN.1.1-2.3");
        assert_eq!(parse_ref("ROM.13.14").unwrap().canonical, "ROM.13.14");
        assert!(parse_ref("ROM.13.15").is_none());
        assert_eq!(parse_ref("MAT.12.50").unwrap().canonical, "MAT.12.50");
        assert!(parse_ref("MAT.12.51").is_none());
        assert_eq!(eng_max_verse("MAT", 12), Some(50));
        for book in BOOKS {
            let counts = eng_book_verse_counts(book.code).expect("missing v11n counts for book");
            assert_eq!(counts.len(), book.chapters as usize, "chapter count mismatch for {}", book.code);
        }
        assert!(parse_ref("ROM.99.1").is_none());
    }

    #[test]
    fn strict_blame_enforced() {
        let missing = parse_document("@ROM.8.1\n  mark gold\n");
        assert!(missing.diagnostics.iter().any(|d| d.code == "E001"));

        let bad_actor = parse_document("by dylan\n@ROM.8.1\n  mark gold\n");
        assert!(bad_actor.diagnostics.iter().any(|d| d.code == "E002"));
        if let Artifact::Mark { blame, .. } = &bad_actor.artifacts[0] {
            assert_eq!(blame.status, "proposed");
        } else {
            panic!("expected mark");
        }

        let ai_self_verify = parse_document(
            "by ai:gemini-4-neon\nstatus verified\n@ROM.8.1\n  xref -> ROM.5.1 [by ai:gemini-4-neon, status verified]\n",
        );
        assert_eq!(ai_self_verify.diagnostics.iter().filter(|d| d.code == "E003").count(), 2);

        let ai_verifies_ai = parse_document("by ai:gemini-4-neon\n@ROM.8.1\n  mark blue [verified ai:claude-sonnet-4]\n");
        assert!(ai_verifies_ai.diagnostics.iter().any(|d| d.code == "E005"));

        let ai_proposed = parse_document("by ai:claude-sonnet-4\n@ROM.8.1\n  mark blue \"no condemnation\"\n");
        assert!(ai_proposed.diagnostics.is_empty());
        if let Artifact::Mark { blame, .. } = &ai_proposed.artifacts[0] {
            assert_eq!(blame.status, "proposed");
            assert!(blame.verified_by.is_none());
        } else {
            panic!("expected mark");
        }

        let ai_verified = parse_document(
            "by ai:claude-sonnet-4\n@ROM.8.1\n  mark blue \"no condemnation\" [verified human:dylan 2026-12-15]\n",
        );
        assert!(ai_verified.diagnostics.is_empty());
        if let Artifact::Mark { blame, .. } = &ai_verified.artifacts[0] {
            assert_eq!(blame.by, "ai:claude-sonnet-4");
            assert_eq!(blame.status, "verified");
            assert_eq!(blame.verified_by.as_deref(), Some("human:dylan"));
        } else {
            panic!("expected mark");
        }
    }

    #[test]
    fn multiline_note_brackets_and_stray_tokens() {
        let multi = parse_document(
            "by human:dylan\n@ROM.8.1\n  note: #study\n    First paragraph.\n\n    Second paragraph!\n",
        );
        assert!(multi.diagnostics.is_empty());
        if let Artifact::Note { text, .. } = &multi.artifacts[0] {
            assert_eq!(text, "First paragraph.\n\nSecond paragraph!");
        } else {
            panic!("expected note");
        }

        let bracket = parse_document("by human:dylan\n@ROM.8.1\n  note \"See [bracketed text]\"\n");
        assert!(bracket.diagnostics.is_empty());

        let stray = parse_document("by human:dylan\n@ROM.8.1\n  mark blue \"no condemnation\" stray_word #tag\n");
        assert!(stray.diagnostics.iter().any(|d| d.code == "E018"));

        // Legacy quoted notes containing unescaped inner double quotes recover cleanly without E018 spam
        let inner_quotes_src = "by human:dylan\n@MAT.6.33\n  note \"\"God's kingdom is His sovereign rule\" - Frank Stagg\" #route-bible [date 2026-10-12]\n";
        let inner_parsed = parse_document(inner_quotes_src);
        assert!(inner_parsed.diagnostics.is_empty(), "unexpected diagnostics: {:?}", inner_parsed.diagnostics);
        if let Artifact::Note { text, tags, blame, .. } = &inner_parsed.artifacts[0] {
            assert_eq!(text, "\"God's kingdom is His sovereign rule\" - Frank Stagg");
            assert_eq!(tags, &vec!["#route-bible".to_string()]);
            assert_eq!(blame.date.as_deref(), Some("2026-10-12"));
        } else {
            panic!("expected note artifact");
        }
        let formatted = format_document(inner_quotes_src);
        assert_eq!(
            formatted,
            "by human:dylan\n\n@MAT.6.33\n  note: #route-bible [date 2026-10-12]\n    \"God's kingdom is His sovereign rule\" - Frank Stagg\n"
        );
        // True stray words after a legacy quoted note still fail strictly with E018
        let bad_note_tail = parse_document("by human:dylan\n@MAT.6.33\n  note \"Plain note\" stray_word #route-bible\n");
        assert!(bad_note_tail.diagnostics.iter().any(|d| d.code == "E018"));
    }

    #[cfg(feature = "full")]
    #[test]
    fn batch_apply_lines_tags_marks_xrefs_and_dates() {
        let src = [
            "by human:dylan",
            "",
            "@MAT.6.33",
            "  note: #route-bible [date 2026-10-12]",
            "    Seek first the kingdom.",
            "",
            "@ROM.8.15",
            "  mark underline \"Abba, Father!\" [date 2026-12-01]",
            "  note:",
            "    Cry of the adopted child.",
            "",
            "@HAG.1.4",
            "  read 2026-12-18",
        ]
        .join("\n");

        // 1. Add tag targeting a note prose line (5), a mark line (8), and a note header line (9) at once
        let tagged = batch_apply_lines(&src, &[5, 8, 9], "addTag", "#kingdom #grace", "human:dylan", Some("2026-12-18"));
        assert!(tagged.contains("  note: #route-bible #kingdom #grace [date 2026-10-12]"), "got:\n{tagged}");
        assert!(tagged.contains("  mark underline \"Abba, Father!\" #kingdom #grace [date 2026-12-01]"), "got:\n{tagged}");
        assert!(tagged.contains("  note: #kingdom #grace\n    Cry of the adopted child."), "got:\n{tagged}");
        assert!(parse_document(&tagged).diagnostics.is_empty(), "tagged doc must parse cleanly");

        // 2. Idempotent re-tag & remove tag targeting `@ROM.8.15` anchor header (line 7 -> updates all taggable lines in block)
        let deduped = batch_apply_lines(&tagged, &[4], "addTag", "#KINGDOM", "human:dylan", Some("2026-12-18"));
        assert_eq!(deduped, tagged, "case-insensitive duplicate tags must not be added twice");

        let removed = batch_apply_lines(&tagged, &[7], "removeTag", "#kingdom", "human:dylan", Some("2026-12-18"));
        assert!(removed.contains("  note: #route-bible #kingdom #grace"), "MAT.6.33 untouched");
        assert!(removed.contains("  mark underline \"Abba, Father!\" #grace [date 2026-12-01]"), "got:\n{removed}");
        assert!(removed.contains("  note: #grace\n    Cry of the adopted child."), "got:\n{removed}");

        // 3. Batch stamp date on note prose line (10 -> resolves to line 9 `note:` header)
        let dated = batch_apply_lines(&removed, &[10], "stampDate", "2026-12-18", "human:dylan", Some("2026-12-18"));
        assert!(dated.contains("  note: #grace [date 2026-12-18]\n    Cry of the adopted child."), "got:\n{dated}");

        // 4. Batch mark across disparate refs (lines 5 = MAT.6.33, 12 = HAG.1.4)
        let marked = batch_apply_lines(&dated, &[5, 12], "addMark", "gold #calling", "human:dylan", Some("2026-12-18"));
        assert!(marked.contains("@MAT.6.33") && marked.contains("mark gold #calling [date 2026-12-18]"), "got:\n{marked}");
        assert!(marked.contains("@HAG.1.4\n  read 2026-12-18\n  mark gold #calling [date 2026-12-18]"), "got:\n{marked}");
        assert!(parse_document(&marked).diagnostics.is_empty(), "marked doc must parse cleanly");

        // 5. Batch xref linking disparate blocks to ROM.8.28 (skips self-link if target is same ref)
        let hag_line = marked.lines().position(|l| l.trim() == "@HAG.1.4").unwrap() + 1;
        let linked = batch_apply_lines(&marked, &[3, hag_line], "addXref", "Romans 8:28", "human:dylan", Some("2026-12-18"));
        assert!(linked.matches("xref -> ROM.8.28").count() == 2, "got:\n{linked}");
        assert!(parse_document(&linked).diagnostics.is_empty(), "linked doc must parse cleanly");
    }

    #[test]
    fn where_expression_validation() {
        assert!(validate_where_expr("(ref in ROM.8 or ref in PSA.51) and strongs = G4151").is_ok());
        assert!(validate_where_expr(r"ref in ROM and text ~ /grace\/peace/i").is_ok());
        assert!(validate_where_expr("date >= 2026-01-01 and date <= 2026-12-31").is_ok());
        assert!(validate_where_expr("tag in (#justification, #adoption) and ref not in OT").is_ok());
        assert!(validate_where_expr("links in ISA.53 and scope = chapter").is_ok());
        assert!(validate_where_expr("ref in ROM and text ~ /grace").is_err());
        assert!(validate_where_expr("ref in ROM and strongs =").is_err());
        // Strict unknown field & operator rejection
        assert!(validate_where_expr("stongs = G4151").is_err());
        assert!(validate_where_expr("style >= gold").is_err());
        assert!(validate_where_expr("ref ~ /ROM/").is_err());
        assert!(validate_where_expr("tag = (#a, #b)").is_err());
        assert!(validate_where_expr("has = bogus").is_err());
        // Canonical `has` prefix predicates + strict rejections
        assert!(validate_where_expr("has note").is_ok());
        assert!(validate_where_expr("has (note, mark)").is_ok());
        assert!(validate_where_expr("has no read").is_ok());
        assert!(validate_where_expr("has no (read, mark)").is_ok());
        assert!(validate_where_expr("not has read").is_ok());
        assert!(validate_where_expr("has bogus").is_err());
        assert!(validate_where_expr("has no bogus").is_err());
        assert!(validate_where_expr("has ~ \"note\"").is_err());
        assert!(validate_where_expr("has").is_err());
        assert!(validate_where_expr("has no").is_err());
        assert!(validate_where_expr("has ()").is_err());
        // Canonical arrow predicates (Model B: `->` inclusive, `<->` strict bidir, `--` undirected)
        assert!(validate_where_expr("NT -> OT").is_ok());
        assert!(validate_where_expr("ROM.8 -> ISA.53 and rel = fulfills").is_ok());
        assert!(validate_where_expr("NT -> (ISA, PSA)").is_ok());
        assert!(validate_where_expr("(ROM, GAL) -> OT").is_ok());
        assert!(validate_where_expr("-> ISA.53").is_ok());
        assert!(validate_where_expr("* -> ISA.53").is_ok());
        assert!(validate_where_expr("ROM.8 -> *").is_ok());
        assert!(validate_where_expr("GAL.4 <-> ROM.8").is_ok());
        assert!(validate_where_expr("ROM.8 -- ISA.53").is_ok());
        assert!(validate_where_expr("ROM.8 -- *").is_ok());
        assert!(validate_where_expr("* <-> *").is_ok());
        assert!(validate_where_expr("NT -> OT and not (NT <-> OT)").is_ok());
        assert!(validate_where_expr("bogus -> OT").is_err());
        assert!(validate_where_expr("NT -> bogus").is_err());
        assert!(validate_where_expr("NT ->").is_err());
        assert!(validate_where_expr("ROM.8 <->").is_err());
        assert!(validate_where_expr("ROM.8 --").is_err());
    }

    #[cfg(feature = "full")]
    #[test]
    fn query_engine_parity_and_features() {
        let src = r#"title "Query Test"
v11n eng
by human:dylan
date 2026-12-15

@ROM
  note "Book intro" #intro

@ROM.8
  read 2024-03-14, 2025-09-02
  read 2026-12-15 [plan "Church 2026", tr ESV]
  note "Chapter overview" #overview

@ROM.8.1-2
  mark blue "no condemnation" #justification [tr BSB]
  xref -> ISA.53.5 [rel fulfills, by ai:gemini-4-neon]
  note: #justification
    - Answers [[ROM.5.16]].

@ROM.8.15-17
  xref <-> GAL.4.6 [rel quotes, by ai:claude-sonnet-4, verified human:dylan 2026-12-15]

chain "Seed of the Woman" [rel fulfills, by human:dylan]
  GEN.3.15 -> ISA.53.5 -> GAL.4.4 -> ROM.8.3 -> REV.12.9
"#;
        let doc = parse_document(src);
        assert!(doc.diagnostics.is_empty(), "diags: {:?}", doc.diagnostics);

        // Exact ref = vs ref in
        let exact = evaluate_query("notes where ref = ROM.8", &doc);
        assert!(exact.ok && exact.items.len() == 1 && exact.items[0].ref_str == "ROM.8");
        let in_ch = evaluate_query("notes where ref in ROM.8", &doc);
        assert!(in_ch.ok && in_ch.items.len() == 2);

        // Date range + order by + limit
        let ranged = evaluate_query("reads where date >= 2025-01-01 and date <= 2026-12-31 order by date desc limit 1", &doc);
        assert!(ranged.ok && ranged.items.len() == 1 && ranged.total_before_limit == 2);
        assert_eq!(ranged.items[0].date.as_deref(), Some("2026-12-15"));

        // Value lists & not in & tag wildcard & regex
        let tagged = evaluate_query("notes where tag in (#intro, #overview)", &doc);
        assert!(tagged.ok && tagged.items.len() == 2);
        let not_in = evaluate_query("notes where tag not in (#intro, #overview)", &doc);
        assert!(not_in.ok && not_in.items.len() == 1);
        let plan_sub = evaluate_query("reads where plan ~ \"Church\"", &doc);
        assert!(plan_sub.ok && plan_sub.items.len() == 1);
        let rx = evaluate_query("notes where text ~ /intro|overview/i", &doc);
        assert!(rx.ok && rx.items.len() == 2);

        // Backlinks & inlineRefs & bidirectional <->
        let link_rom5 = evaluate_query("notes where links in ROM.5.16", &doc);
        assert!(link_rom5.ok && link_rom5.items.len() == 1 && link_rom5.items[0].ref_str == "ROM.8.1-2");
        let link_rom8 = evaluate_query("xrefs where links in ROM.8.15", &doc);
        assert!(link_rom8.ok && link_rom8.items.len() == 1); // via <-> bidirectional
        let bidir = evaluate_query("xrefs where bidirectional = true", &doc);
        assert!(bidir.ok && bidir.items.len() == 1);

        // chains where filtering actually runs!
        let chain_hit = evaluate_query("chains where ref in ISA.53 and rel = fulfills", &doc);
        assert!(chain_hit.ok && chain_hit.items.len() == 1);
        let chain_miss = evaluate_query("chains where ref in MAT", &doc);
        assert!(chain_miss.ok && chain_miss.items.is_empty());
        let chain_bad = evaluate_query("chains where bogus = 1", &doc);
        assert!(!chain_bad.ok);

        // group by date on notes (fixed bug) & group by tag & invalid group by error
        let gb_date = evaluate_query("notes group by date", &doc);
        assert!(gb_date.ok && gb_date.items.iter().all(|i| i.group_key == "2026-12-15"));
        let gb_tag = evaluate_query("notes group by tag", &doc);
        assert!(gb_tag.ok && gb_tag.items.iter().any(|i| i.group_key == "#justification"));
        assert!(!evaluate_query("notes group by bogus", &doc).ok);

        // chapters target (1,189-chapter v11n:eng, zero Bible text required!)
        let unread_rom = evaluate_query("chapters where ref in ROM and has no read", &doc);
        assert!(unread_rom.ok && unread_rom.items.len() == 15); // 16 chapters minus ROM.8
        let unread_rom_legacy = evaluate_query("chapters where ref in ROM and has != read", &doc);
        assert!(unread_rom_legacy.ok && unread_rom_legacy.items.len() == 15);
        let unread_rom_not = evaluate_query("chapters where ref in ROM and not has read", &doc);
        assert!(unread_rom_not.ok && unread_rom_not.items.len() == 15);
        let read_rom = evaluate_query("chapters where ref in ROM and has read", &doc);
        assert!(read_rom.ok && read_rom.items.len() == 1 && read_rom.items[0].ref_str == "ROM.8");
        let read_rom_legacy = evaluate_query("chapters where ref in ROM and has = read", &doc);
        assert!(read_rom_legacy.ok && read_rom_legacy.items.len() == 1);
        let has_list_rom = evaluate_query("chapters where ref in ROM and has (read, mark)", &doc);
        assert!(has_list_rom.ok && has_list_rom.items.len() == 1);
        let has_no_list_rom = evaluate_query("chapters where ref in ROM and has no (read, mark)", &doc);
        assert!(has_no_list_rom.ok && has_no_list_rom.items.len() == 15);
        let backlinked_ch = evaluate_query("chapters where ref in GAL.4 and has xref", &doc);
        assert!(backlinked_ch.ok && backlinked_ch.items.len() == 1); // via <-> bidirectional

        // Canonical xref arrow predicates (Model B: `->` inclusive of `<->`, `<->` strict bidir, `--` undirected)
        assert_eq!(evaluate_query("xrefs where NT -> OT", &doc).items.len(), 1);
        assert_eq!(evaluate_query("xrefs where ROM.8 -> ISA.53 and rel = fulfills", &doc).items.len(), 1);
        assert_eq!(evaluate_query("xrefs where -> ISA.53", &doc).items.len(), 2); // ROM.8.1-2 -> ISA.53.5 + chain GEN.3.15 -> ISA.53.5
        assert_eq!(evaluate_query("xrefs where * -> ISA.53", &doc).items.len(), 2);
        assert_eq!(evaluate_query("xrefs where ROM.8 -> *", &doc).items.len(), 3); // ROM.8.1-2, ROM.8.15-17 <->, chain ROM.8.3 -> REV.12.9
        // `->` is inclusive of `<->` in reverse direction (`GAL.4.6 -> ROM.8.15` finds `@ROM.8.15-17 xref <-> GAL.4.6`)
        assert_eq!(evaluate_query("xrefs where GAL.4.6 -> ROM.8.15", &doc).items.len(), 1);
        assert_eq!(evaluate_query("xrefs where GAL.4 -> ROM.8", &doc).items.len(), 2);
        assert_eq!(evaluate_query("xrefs where ISA.53 -> ROM.8", &doc).items.len(), 0);
        // `<->` is strictly bidirectional
        assert_eq!(evaluate_query("xrefs where GAL.4 <-> ROM.8", &doc).items.len(), 1);
        assert_eq!(evaluate_query("xrefs where ROM.8 <-> ISA.53", &doc).items.len(), 0);
        assert_eq!(evaluate_query("xrefs where * <-> *", &doc).items.len(), 1);
        // `--` is undirected (any link in either direction)
        assert_eq!(evaluate_query("xrefs where ISA.53 -- ROM.8", &doc).items.len(), 1);
        assert_eq!(evaluate_query("xrefs where GAL.4 -- ROM.8", &doc).items.len(), 2);
        assert_eq!(evaluate_query("xrefs where ROM.8 -- *", &doc).items.len(), 4);
        // Strictly one-way composition without `bidirectional = false`
        assert_eq!(evaluate_query("xrefs where ROM.8 -> * and not (ROM.8 <-> *)", &doc).items.len(), 2);
        assert_eq!(evaluate_query("xrefs where GAL.4 -> ROM.8 and not (GAL.4 <-> ROM.8)", &doc).items.len(), 1);
        // Guard against matching notes/marks on `artifacts where ROM.8 -> *`
        assert_eq!(evaluate_query("artifacts where ROM.8 -> *", &doc).items.len(), 3);

        // Per-statement [tr <CODE>] queries & grouping
        let tr_bsb = evaluate_query("marks where tr = BSB", &doc);
        assert!(tr_bsb.ok && tr_bsb.items.len() == 1);
        let tr_esv = evaluate_query("reads where tr = ESV group by tr", &doc);
        assert!(tr_esv.ok && tr_esv.items.len() == 1 && tr_esv.items[0].group_key == "ESV");

        // Deprecated file-level translation warns W002 and strips on fmt
        let legacy = "translation BSB\nby human:dylan\n@ROM.8.1\n  mark gold [translation KJV]\n";
        let legacy_doc = parse_document(legacy);
        assert!(legacy_doc.diagnostics.iter().any(|d| d.code == "W002"));
        let formatted_legacy = format_document(legacy);
        assert!(!formatted_legacy.contains("translation BSB"));
        assert!(formatted_legacy.contains("[tr KJV]"));

        // verses target honestly reports corpus-free limitation
        assert!(!evaluate_query("verses where ref in ROM.8", &doc).ok);

        // Deuterocanonical USFM 3.0 codes work natively under canonical v11n eng; unsupported v11n fails E007
        assert_eq!(evaluate_query("chapters", &doc).items.len(), 1189);
        assert_eq!(evaluate_query("chapters where ref in WIS", &doc).items.len(), 19);
        assert_eq!(evaluate_query("chapters where ref in DC", &doc).items.len(), 217);

        let dc_doc = parse_document(
            "v11n eng\nby human:dylan\n@WIS.2.23\n  note \"Created for incorruption.\" #wisdom\n@1MA.2.50\n  read 2026-12-16\n@S3Y.1.29\n  mark gold\n@PS2.1.1\n  note \"Psalm 151.\"\n",
        );
        assert!(dc_doc.diagnostics.is_empty(), "dc diags: {:?}", dc_doc.diagnostics);
        assert_eq!(evaluate_query("notes where ref in DC", &dc_doc).items.len(), 2);
        assert_eq!(evaluate_query("notes where ref in Deuterocanon", &dc_doc).items.len(), 2);

        for unsupported in ["v11n cath\nby human:dylan\n", "v11n org\nby human:dylan\n", "v11n lxx\nby human:dylan\n"] {
            let bad = parse_document(unsupported);
            assert!(
                bad.diagnostics.iter().any(|d| d.code == "E007"),
                "expected E007 for unsupported v11n: {unsupported}"
            );
            let fixed = apply_diagnostic_fix(unsupported, "E007", 1, "human:dylan");
            assert!(fixed.starts_with("v11n eng\n"), "E007 fix must normalize to v11n eng: {fixed}");
        }
    }

    #[test]
    fn read_touch_log_and_plan_context() {
        let doc = parse_document(
            "by human:dylan\n@ROM.8\n  read 2024-03-14, 2025-09-02\n  read 2026-12-15 [plan \"Church 2026\"]\n",
        );
        assert!(doc.diagnostics.is_empty(), "diags: {:?}", doc.diagnostics);
        assert_eq!(doc.artifacts.len(), 3);
        if let Artifact::Read { date, plan, .. } = &doc.artifacts[2] {
            assert_eq!(date, "2026-12-15");
            assert_eq!(plan.as_deref(), Some("Church 2026"));
        } else {
            panic!("expected read artifact");
        }

        let bad = parse_document("by human:dylan\n@ROM.8\n  read 2026-13-45\n");
        assert!(bad.diagnostics.iter().any(|d| d.code == "E019"));

        let book_and_chap = parse_document(
            "by human:dylan\n@ROM\n  note \"Paul's letter to Rome.\" #intro\n@ROM.8\n  note \"No condemnation to no separation.\" #overview\n",
        );
        assert!(book_and_chap.diagnostics.is_empty());
        assert_eq!(book_and_chap.artifacts.len(), 2);
    }

    #[test]
    fn examples_parse_cleanly() {
        let rom8 = include_str!("../../../examples/romans-8-study.leaf");
        let doc1 = parse_document(rom8);
        assert!(doc1.diagnostics.is_empty(), "romans-8-study.leaf diags: {:?}", doc1.diagnostics);
        let fmt1 = format_document(rom8);
        assert_eq!(fmt1, format_document(&fmt1), "format_document must be idempotent");

        let chesed = include_str!("../../../examples/strongs-chesed.leaf");
        let doc2 = parse_document(chesed);
        assert!(doc2.diagnostics.is_empty(), "strongs-chesed.leaf diags: {:?}", doc2.diagnostics);
        let fmt2 = format_document(chesed);
        assert_eq!(fmt2, format_document(&fmt2), "multi-paragraph note: format must be idempotent");

        // Non-canonical ref & redundant status stripped cleanly by format_document
        let messy = "by human:dylan\nstatus verified\n@Rom 8:1-2\n  xref -> rom 5:1, jn 3:18\n";
        let clean = format_document(messy);
        assert!(clean.contains("@ROM.8.1-2"));
        assert!(clean.contains("xref -> ROM.5.1, JHN.3.18"));
        assert!(!clean.contains("status verified"));
    }

    #[test]
    fn multi_file_workspace_and_single_file_collapse() {
        let f1 = LeafSourceFile {
            name: "personal.leaf".into(),
            source: "title \"My Study\"\nv11n eng\nby human:dylan\ndate 2026-12-15\n\n@ROM.8.1\n  mark blue \"no condemnation\" #justification\n  note \"Forensic acquittal.\" #justification\n".into(),
        };
        let f2 = LeafSourceFile {
            name: "tsk.leaf".into(),
            source: "v11n eng\nby source:tsk\n\n@ROM.8.1\n  xref -> ROM.5.1, JHN.3.18 [rel parallel]\n".into(),
        };
        let f3 = LeafSourceFile {
            name: "ai-drafts.leaf".into(),
            source: "v11n eng\nby ai:claude-sonnet-4\n\n@ROM.8.15\n  note \"Abba echoes Gethsemane.\" #adoption\n".into(),
        };

        let merged = merge_documents(&[f1.clone(), f2.clone(), f3.clone()]);
        assert!(merged.diagnostics.is_empty());
        assert_eq!(merged.artifacts.len(), 5);

        #[cfg(feature = "full")]
        {
            let q_tsk = evaluate_query("artifacts where file = tsk.leaf", &merged);
            assert!(q_tsk.ok && q_tsk.items.len() == 2);
            assert_eq!(q_tsk.items[0].source_file.as_deref(), Some("tsk.leaf"));

            let q_gb = evaluate_query("artifacts group by file order by file asc", &merged);
            assert!(q_gb.ok && q_gb.items[0].group_key == "ai-drafts.leaf");
        }

        let collapsed = combine_documents_to_source(
            &[f1.clone(), f2, f3],
            &CombineOptions {
                by: Some("human:dylan".into()),
                tag_from_filename: true,
                dedupe: true,
                ..Default::default()
            },
        );
        let parsed = parse_document(&collapsed.source);
        assert!(parsed.diagnostics.iter().all(|d| d.severity != "error"), "diags: {:?}", parsed.diagnostics);
        assert!(collapsed.source.contains("[rel parallel, by source:tsk]"));
        assert!(collapsed.source.contains("[by ai:claude-sonnet-4]"));
        assert!(collapsed.source.contains("#personal") && collapsed.source.contains("#ai-drafts"));

        // Deduplication when merging same file twice
        let dup = combine_documents_to_source(
            &[f1.clone(), f1],
            &CombineOptions { dedupe: true, ..Default::default() },
        );
        assert_eq!(dup.skipped_duplicates, 2);
    }

    #[test]
    fn auto_ordering_modes() {
        // Auto-ordering modes (canonical, chronological, recent, date-added, date-modified)
        let unordered = "v11n eng\nby human:dylan\n\n@ROM.8.1\n  note \"March\" [date 2026-03-01]\n\n@GEN.1.1\n  note \"Jan\" [date 2026-01-10]\n  note \"Revisited in April\" [date 2026-04-02]\n\n@PSA.23.1\n  note \"Feb\" [date 2026-02-05]\n\n@EXO.1.1\n  note \"Undated\"\n\nrule \"Grace\"\n  where text ~ /grace/i\n  mark gold #grace\n";
        let canon = order_document(unordered, OrderMode::Canonical);
        assert!(canon.find("@GEN.1.1").unwrap() < canon.find("@EXO.1.1").unwrap());
        assert!(canon.find("@EXO.1.1").unwrap() < canon.find("@PSA.23.1").unwrap());
        assert!(canon.find("@PSA.23.1").unwrap() < canon.find("@ROM.8.1").unwrap());
        assert!(canon.find("@ROM.8.1").unwrap() < canon.find("rule \"Grace\"").unwrap());
        // Recent puts chains/rules & undated blocks above dated blocks and places the most recently active passage at the bottom
        let recent = order_document(unordered, OrderMode::Recent);
        assert!(recent.find("rule \"Grace\"").unwrap() < recent.find("@EXO.1.1").unwrap());
        assert!(recent.find("@EXO.1.1").unwrap() < recent.find("@PSA.23.1").unwrap());
        assert!(recent.find("@PSA.23.1").unwrap() < recent.find("@ROM.8.1").unwrap());
        assert!(recent.find("@ROM.8.1").unwrap() < recent.find("@GEN.1.1").unwrap());
        // Chronological orders by earliest first-study date (Jan < Feb < Mar, undated last)
        let chrono = order_document(unordered, OrderMode::Chronological);
        assert!(chrono.find("@GEN.1.1").unwrap() < chrono.find("@PSA.23.1").unwrap());
        assert!(chrono.find("@PSA.23.1").unwrap() < chrono.find("@ROM.8.1").unwrap());
        assert!(chrono.find("@ROM.8.1").unwrap() < chrono.find("@EXO.1.1").unwrap());

        // Permutation invariance: shuffling blocks, statements, tags, xref targets, read dates, and sort modes
        // produces byte-for-byte identical canonical output (0 Git diff lines)
        let perm_a = r#"title "Permutation Test"
v11n eng
by human:dylan

@ROM.8.1
  note "Second note" #b #a
  mark gold "phrase" #z #a
  xref -> JHN.3.18, ROM.5.1 [rel parallel]
  read 2026-12-15, 2025-01-01

@GEN.1.1
  note "In the beginning" #creation

chain "Beta"
  ROM.8.1 -> REV.21.1

chain "Alpha"
  GEN.1.1 -> JHN.1.1
"#;
        let perm_b = r#"title "Permutation Test"
v11n eng
by human:dylan

@GEN.1.1
  note "In the beginning" #creation

@ROM.8.1
  read 2025-01-01, 2026-12-15
  xref -> ROM.5.1, JHN.3.18 [rel parallel]
  mark gold "phrase" #a #z
  note "Second note" #a #b

chain "Alpha"
  GEN.1.1 -> JHN.1.1

chain "Beta"
  ROM.8.1 -> REV.21.1
"#;
        let c_a = canonicalize_document(perm_a);
        let c_b = canonicalize_document(perm_b);
        let c_after_recent = canonicalize_document(&order_document(perm_a, OrderMode::Recent));
        assert_eq!(c_a, c_b, "canonicalize_document must be invariant to block, statement, tag, xref, date, and chain ordering");
        assert_eq!(c_a, c_after_recent, "switching sort modes must produce 0 canonical diff");
        assert_eq!(c_a, canonicalize_document(&c_a), "canonicalize_document must be idempotent");

        // Legacy parse aliases map cleanly onto the 3 pure modes, and Recent is idempotent on undated ties.
        assert_eq!(OrderMode::parse("date-modified"), Some(OrderMode::Recent));
        assert_eq!(OrderMode::parse("date-added"), Some(OrderMode::Chronological));
        assert_eq!(OrderMode::parse("oldest"), Some(OrderMode::Chronological));
        assert_eq!(OrderMode::parse("newest"), Some(OrderMode::Recent));
        let undated = "v11n eng\nby human:dylan\n\n@ROM.8.1\n  note \"A\"\n\n@GEN.1.1\n  note \"B\"\n";
        let r1 = order_document(undated, OrderMode::Recent);
        let r2 = order_document(&r1, OrderMode::Recent);
        assert_eq!(r1, r2, "Recent must be idempotent on undated blocks");

        // Same-day ties in Recent preserve top-to-bottom document order so newly appended notes stay at the bottom
        let same_day = "v11n eng\nby human:dylan\n\n@PSA.23.1\n  note \"Yesterday\" [date 2026-12-17]\n\n@REV.22.20\n  note \"Earlier today\" [date 2026-12-18]\n\n@GEN.1.1\n  note \"Latest today\" [date 2026-12-18]\n";
        let recent_same = order_document(same_day, OrderMode::Recent);
        assert!(
            recent_same.find("@PSA.23.1").unwrap() < recent_same.find("@REV.22.20").unwrap()
                && recent_same.find("@REV.22.20").unwrap() < recent_same.find("@GEN.1.1").unwrap(),
            "Recent preserves same-day document order while keeping newer dates at the bottom"
        );
    }

    #[cfg(feature = "full")]
    #[test]
    fn newline_date_stamping_and_overrides() {
        let src = "by human:dylan\n\n@ROM.8.28\n  mark gold\n  note \"All things work together\" #grace\n  xref -> GEN.50.20 [rel parallel]\n  note \"Hand dated\" [date 2023-05-01]\n  note \"AI verified\" [by ai:claude, verified human:dylan 2025-04-01]\n  read 2026-12-15\n  note: #study\n    - bullet line\n  note \"Unclosed quote\n\nrule \"Auto\"\n  where text ~ /grace/i\n  mark gold #grace\n";
        // Line 4: `  mark gold` -> stamped
        let s1 = stamp_statement_line_date(src, 4, "2026-12-18");
        assert!(s1.contains("  mark gold [date 2026-12-18]"));
        // Line 5: `  note "..." #grace` -> stamped
        let s2 = stamp_statement_line_date(&s1, 5, "2026-12-18");
        assert!(s2.contains("  note \"All things work together\" #grace [date 2026-12-18]"));
        // Line 6: existing `[rel parallel]` -> merges `, date 2026-12-18`
        let s3 = stamp_statement_line_date(&s2, 6, "2026-12-18");
        assert!(s3.contains("  xref -> GEN.50.20 [rel parallel, date 2026-12-18]"));
        // Line 7: hand-stamped `[date 2023-05-01]` -> untouched
        assert_eq!(stamp_statement_line_date(&s3, 7, "2026-12-18"), s3);
        // Line 8: verified date -> untouched
        assert_eq!(stamp_statement_line_date(&s3, 8, "2026-12-18"), s3);
        // Line 9: read line -> untouched
        assert_eq!(stamp_statement_line_date(&s3, 9, "2026-12-18"), s3);
        // Line 10: multiline note header `note: #study` -> stamped
        let s4 = stamp_statement_line_date(&s3, 10, "2026-12-18");
        assert!(s4.contains("  note: #study [date 2026-12-18]"));
        // Line 11: multiline note body bullet -> untouched
        assert_eq!(stamp_statement_line_date(&s4, 11, "2026-12-18"), s4);
        // Line 12: incomplete unclosed quote -> untouched
        assert_eq!(stamp_statement_line_date(&s4, 12, "2026-12-18"), s4);
        // Line 16: `mark gold #grace` inside `rule` block -> untouched!
        assert_eq!(stamp_statement_line_date(&s4, 16, "2026-12-18"), s4);

        // GUI mark creation stamps date & appends new @REF block at bottom, while in-place style swap preserves existing date
        let existing = "by human:dylan\n\n@REV.22.20\n  note \"Earlier\" [date 2026-12-18]\n";
        let m1 = apply_gui_mark_dated(existing, "GEN.1.1", "gold", "human:dylan", Some("2026-12-18"));
        assert!(m1.contains("  mark gold [date 2026-12-18]"));
        assert!(m1.find("@REV.22.20").unwrap() < m1.find("@GEN.1.1").unwrap(), "new GUI @REF block appends at bottom");
        let m2 = apply_gui_mark_dated(&m1, "GEN.1.1", "blue", "human:dylan", Some("2026-12-20"));
        assert!(m2.contains("  mark blue [date 2026-12-18]"), "in-place style replace preserves original date");
    }

    #[test]
    fn tag_order_canonicalization_in_format_and_merge() {
        let unsorted = r#"title "DPS Prim Library"
v11n eng
by human:dylan

@ACT.20.7
  mark underline #saved #route-bible [date 2026-10-24]
  note: #zeta #alpha [date 2026-10-07]
    - Paul spoke with the believers.

@ROM.5.3-5
  mark gold "quote #z #a inside" #saved #route-bible #saved [date 2026-11-03]
  note "Single line #z #a" #second #first

rule "Auto tag"
  where kind = note and text ~ /Paul/i
  mark gold #z #a
  tag #zeta #alpha
"#;
        let sorted = unsorted
            .replace("#saved #route-bible #saved", "#route-bible #saved")
            .replace("#saved #route-bible", "#route-bible #saved")
            .replace("#zeta #alpha", "#alpha #zeta")
            .replace("#second #first", "#first #second")
            .replace("mark gold #z #a", "mark gold #a #z");

        let fmt_unsorted = format_document(unsorted);
        let fmt_sorted = format_document(&sorted);
        assert_eq!(
            fmt_unsorted, fmt_sorted,
            "format_document must emit identical output regardless of input tag order or duplicate tags"
        );
        assert!(
            fmt_unsorted.contains("mark gold \"quote #z #a inside\" #route-bible #saved [date 2026-11-03]"),
            "format_document must preserve quoted text verbatim while sorting trailing tags: {fmt_unsorted}"
        );
        assert!(
            fmt_unsorted.contains("  note: #first #second\n    Single line #z #a"),
            "format_document must convert legacy note \"...\" to canonical note: and sort trailing tags without touching prose: {fmt_unsorted}"
        );
        assert!(
            fmt_unsorted.contains("  note: #alpha #zeta [date 2026-10-07]"),
            "format_document must sort multi-line note tags"
        );
        assert!(
            fmt_unsorted.contains("  tag #alpha #zeta"),
            "format_document must sort rule apply tags"
        );
        assert_eq!(fmt_unsorted, format_document(&fmt_unsorted), "format_document must remain idempotent");

        // Inline comments and invalid stray tokens are left intact by format_document
        let with_comment = "by human:dylan\n@ROM.8.1\n  mark gold #z #a # keep comment\n";
        assert!(
            format_document(with_comment).contains("# keep comment"),
            "format_document must never strip inline comments"
        );

        // Combining duplicate marks/rules with swapped tag order must deduplicate cleanly
        let dup_combo = combine_documents_to_source(
            &[
                LeafSourceFile { name: "a.leaf".into(), source: unsorted.into() },
                LeafSourceFile { name: "b.leaf".into(), source: sorted.clone() },
            ],
            &CombineOptions { dedupe: true, ..Default::default() },
        );
        assert_eq!(dup_combo.skipped_duplicates, 5, "swapped-tag duplicates must be deduplicated");

        // 3-way sync merge treats tag-order swaps as identical (no false conflict, respects tag removal)
        let base = "by human:dylan\n\n@ACT.20.7\n  mark underline #saved #route-bible [date 2026-10-24]\n";
        let local_swapped = "by human:dylan\n\n@ACT.20.7\n  mark underline #route-bible #saved [date 2026-10-24]\n";
        let remote_removed_saved = "by human:dylan\n\n@ACT.20.7\n  mark underline #route-bible [date 2026-10-24]\n";
        let merged = merge_leaf_for_sync(local_swapped, remote_removed_saved, Some(base));
        assert!(
            !merged.merged.contains("#saved"),
            "tag-order swap on local must not conflict with or resurrect tag removed on remote: {}",
            merged.merged
        );
        assert!(
            merged.merged.contains("mark underline #route-bible [date 2026-10-24]"),
            "merged mark must keep remaining tag: {}",
            merged.merged
        );
    }

    #[test]
    fn common_syntax_typos_auto_convert_and_canonical_note_rewrite() {
        let typo_source = concat!(
            "Title \u{201C}Haggai Study\u{201D}\n",
            "V11n ENG\n",
            "By Human:dylan\n",
            "Date 2026-12-18\n",
            "\n",
            "@HAG.1.2\n",
            "  Note \u{201C}Where in our life are we pushing off a righteous calling?\u{201D} #calling\n",
            "\n",
            "@HAG.1.11\u{2013}13\n",
            "  note : [date 2026-12-18]\n",
            "    He switches to saying \u{201C}I am with you\u{201D}.\n",
            "\n",
            "@HAG.1.14\n",
            "  hl yellow #motivation [by Human:dylan, date 2026-12-18]\n",
            "  highlight red \u{201C}stirred up the spirit\u{201D} #revival\n",
            "  Mark u\n",
            "  -> MAT.6.33 [rel Parallel]\n",
            "  xref => EZR.5.1\n",
            "  <-> ZEC.1.3\n",
            "  link \u{2192} ROM.8.1\n",
            "  cf \u{2194} GAL.4.6\n",
            "  Read 2026-12-18 [plan \u{201C}Minor Prophets\u{201D}]\n",
            "\n",
            "Chain \u{201C}Temple Rebuild\u{201D}\n",
            "  HAG.1.14 \u{2192} EZR.5.1 => ZEC.1.3\n",
            "\n",
            "Rule \u{201C}Spirit\u{201D}\n",
            "  Where strongs = H7307\n",
            "  Mark violet #spirit\n",
            "  Tag #auto\n",
        );

        let parsed = parse_document(typo_source);
        let errs: Vec<_> = parsed.diagnostics.iter().filter(|d| d.severity == "error").collect();
        assert!(errs.is_empty(), "curated typos must parse cleanly with 0 errors: {errs:?}");
        assert_eq!(parsed.header.title.as_deref(), Some("Haggai Study"));
        assert_eq!(parsed.header.v11n, "eng");
        assert_eq!(parsed.header.by.as_deref(), Some("human:dylan"));
        assert_eq!(parsed.chains.len(), 1);
        assert_eq!(parsed.chains[0].refs, vec!["HAG.1.14", "EZR.5.1", "ZEC.1.3"]);
        assert_eq!(parsed.rules.len(), 1);
        assert_eq!(parsed.rules[0].style.as_deref(), Some("purple"));

        let formatted = format_document(typo_source);
        assert!(formatted.contains("title \"Haggai Study\""));
        assert!(formatted.contains("v11n eng"));
        assert!(formatted.contains("by human:dylan"));
        assert!(formatted.contains("  note: #calling\n    Where in our life are we pushing off a righteous calling?"));
        assert!(formatted.contains("@HAG.1.11-13\n  note: [date 2026-12-18]\n    He switches to saying \u{201C}I am with you\u{201D}."));
        assert!(formatted.contains("  mark gold #motivation [by human:dylan, date 2026-12-18]"));
        assert!(formatted.contains("  mark pink \"stirred up the spirit\" #revival"));
        assert!(formatted.contains("  mark underline"));
        assert!(formatted.contains("  xref -> MAT.6.33 [rel parallel]"));
        assert!(formatted.contains("  xref -> EZR.5.1"));
        assert!(formatted.contains("  xref <-> ZEC.1.3"));
        assert!(formatted.contains("  xref -> ROM.8.1"));
        assert!(formatted.contains("  xref <-> GAL.4.6"));
        assert!(formatted.contains("  read 2026-12-18 [plan \"Minor Prophets\"]"));
        assert!(formatted.contains("  HAG.1.14 -> EZR.5.1 -> ZEC.1.3"));
        assert!(formatted.contains("  where strongs = H7307\n  mark purple #spirit\n  tag #auto"));
        assert!(!formatted.contains("note \""), "format_document must rewrite all legacy note \"...\" to note:");
        assert_eq!(formatted, format_document(&formatted), "auto-converted output must be idempotent");

        // Bogus styles & missing-arrow xrefs must still fail strictly (never swallowed!)
        let invalid = parse_document("by human:dylan\n@ROM.8.1\n  mark bogus_style\n  xref ROM.5.1\n");
        assert!(invalid.diagnostics.iter().any(|d| d.code == "E011"));
        assert!(invalid.diagnostics.iter().any(|d| d.code == "E013"));

        // Legacy note "..." and canonical note: produce identical canonical bytes (0 sync diff)
        let legacy = "by human:dylan\n\n@HAG.1.2\n  note \"Calling\" #grace\n";
        let canon = "by human:dylan\n\n@HAG.1.2\n  note: #grace\n    Calling\n";
        assert_eq!(canonicalize_document(legacy), canonicalize_document(canon));
    }

    #[cfg(feature = "full")]
    #[test]
    fn deterministic_auto_tag_rules_on_notes_and_marks() {
        let src = r#"by human:dylan

@ROM.8.1
  mark blue "no condemnation"
  note "Forensic acquittal and covenant union with Christ."

@ROM.8.15
  note "Cry of adoption: Abba, Father."

rule "Tag covenant notes"
  where kind = note and text ~ /covenant/i
  tag #covenant #gospel

rule "Tag Romans 8 marks"
  where kind = mark and ref in ROM.8
  tag #romans-8
"#;
        let doc = parse_document(src);
        assert!(doc.diagnostics.is_empty(), "diags: {:?}", doc.diagnostics);
        assert_eq!(doc.rules.len(), 2);
        assert!(doc.rules[0].style.is_none());

        let tagged = apply_tag_rules(&doc);
        assert!(tagged.artifacts.iter().any(|a| matches!(
            a,
            Artifact::Note { ref_str, tags, computed_tags, .. }
                if ref_str == "ROM.8.1" && tags.contains(&"#covenant".into()) && computed_tags.contains(&"#covenant".into())
        )));
        assert!(tagged.artifacts.iter().any(|a| matches!(
            a,
            Artifact::Note { ref_str, tags, .. }
                if ref_str == "ROM.8.15" && !tags.contains(&"#covenant".into())
        )));
        assert!(tagged.artifacts.iter().any(|a| matches!(
            a,
            Artifact::Mark { ref_str, tags, .. }
                if ref_str == "ROM.8.1" && tags.contains(&"#romans-8".into())
        )));

        let q = evaluate_query("notes where tag = #covenant", &doc);
        assert!(q.ok && q.items.len() == 1 && q.items[0].ref_str == "ROM.8.1");

        let reordered = order_document(src, OrderMode::Canonical);
        assert!(reordered.contains("  tag #covenant #gospel"));
        assert!(!reordered.contains("with Christ.\" #covenant"));
    }

    fn expand_parsed_ref(p: &ParsedRef) -> Vec<String> {
        let mut out = Vec::new();
        let Some(start_ch) = p.chapter else {
            return out;
        };
        let end_ch = p.end_chapter.unwrap_or(start_ch);
        for ch in start_ch..=end_ch {
            let max_v = eng_max_verse(&p.book, ch).unwrap_or(0);
            let v_start = if ch == start_ch {
                p.verse_start.unwrap_or(1)
            } else {
                1
            };
            let v_end = if ch == end_ch {
                p.verse_end.unwrap_or(if p.verse_start.is_some() && end_ch == start_ch {
                    v_start
                } else {
                    max_v
                })
            } else {
                max_v
            };
            for v in v_start..=v_end {
                out.push(format!("{}.{}.{}", p.book, ch, v));
            }
        }
        out
    }

    #[test]
    fn conformance_vectors_v0_1() {
        let manifest_dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
        let vec_path = manifest_dir.join("../../vectors/v0.1.json");
        let raw = std::fs::read_to_string(&vec_path)
            .unwrap_or_else(|e| panic!("failed to read {}: {}", vec_path.display(), e));
        let root = crate::json::parse_json(&raw)
            .unwrap_or_else(|e| panic!("failed to parse vectors/v0.1.json: {}", e));

        // 1. Refs (12 vectors)
        let refs = root.get("refs").and_then(|v| v.as_arr()).expect("missing refs array");
        assert!(!refs.is_empty());
        for r in refs {
            let input = r.get("input").and_then(|v| v.as_str()).expect("ref input");
            let invalid = r.get("invalid").and_then(|v| v.as_bool()).unwrap_or(false);
            let parsed = parse_ref(input);
            if invalid {
                assert!(parsed.is_none(), "expected invalid ref for '{}', got {:?}", input, parsed);
                continue;
            }
            let p = parsed.unwrap_or_else(|| panic!("failed to parse ref '{}'", input));
            let expected_canon = r.get("canonical").and_then(|v| v.as_str()).expect("canonical");
            assert_eq!(p.canonical, expected_canon, "canonical mismatch for '{}'", input);
            let expected_label = r.get("label").and_then(|v| v.as_str()).expect("label");
            assert_eq!(human_ref_label(&p.canonical), expected_label, "label mismatch for '{}'", input);

            let expanded = expand_parsed_ref(&p);
            if let Some(verses) = r.get("verses").and_then(|v| v.as_arr()) {
                let expected: Vec<&str> = verses.iter().filter_map(|x| x.as_str()).collect();
                let got: Vec<&str> = expanded.iter().map(|s| s.as_str()).collect();
                assert_eq!(got, expected, "expanded verses mismatch for '{}'", input);
            }
            if let Some(min_v) = r.get("minVerses").and_then(|v| v.as_i64()) {
                assert!(
                    expanded.len() >= min_v as usize,
                    "expected >= {} verses for '{}', got {}",
                    min_v,
                    input,
                    expanded.len()
                );
            }
        }

        // 2. Documents (partitioned by part: 1|2 and tier + format idempotence)
        let docs = root.get("documents").and_then(|v| v.as_arr()).expect("missing documents array");
        assert!(!docs.is_empty());
        let mut p1_canonical = 0usize;
        let mut p1_compat = 0usize;
        let mut p2_ext = 0usize;
        for d in docs {
            let id = d.get("id").and_then(|v| v.as_str()).expect("doc id");
            let part = d.get("part").and_then(|v| v.as_i64()).unwrap_or_else(|| panic!("{id}: missing integer 'part'"));
            let tier = d.get("tier").and_then(|v| v.as_str()).unwrap_or_else(|| panic!("{id}: missing string 'tier'"));
            match (part, tier) {
                (1, "canonical") => p1_canonical += 1,
                (1, "compat") => p1_compat += 1,
                (2, "rule") | (2, "draft") => p2_ext += 1,
                _ => panic!("{id}: invalid (part={part}, tier={tier:?}) combination"),
            }
            let source = d.get("source").and_then(|v| v.as_str()).expect("doc source");
            let doc = parse_document(source);
            let errs: Vec<&str> = doc
                .diagnostics
                .iter()
                .filter(|x| x.severity == "error")
                .map(|x| x.code)
                .collect();
            let warns: Vec<&str> = doc
                .diagnostics
                .iter()
                .filter(|x| x.severity == "warning")
                .map(|x| x.code)
                .collect();

            let expect_errs: Vec<&str> = d
                .get("expectErrors")
                .and_then(|v| v.as_arr())
                .expect("expectErrors")
                .iter()
                .filter_map(|x| x.as_str())
                .collect();
            if expect_errs.is_empty() {
                assert!(errs.is_empty(), "{}: unexpected errors {:?}", id, errs);
            } else {
                for code in &expect_errs {
                    assert!(errs.contains(code), "{}: expected error {}, got {:?}", id, code, errs);
                }
            }

            if let Some(expect_warns) = d.get("expectWarnings").and_then(|v| v.as_arr()) {
                for w in expect_warns.iter().filter_map(|x| x.as_str()) {
                    assert!(warns.contains(&w), "{}: expected warning {}, got {:?}", id, w, warns);
                }
            }

            if let Some(fb) = d.get("expectFirstBlame") {
                let first = doc.artifacts.first().unwrap_or_else(|| panic!("{}: no artifacts", id));
                let b = match first {
                    Artifact::Mark { blame, .. }
                    | Artifact::Xref { blame, .. }
                    | Artifact::Note { blame, .. }
                    | Artifact::Read { blame, .. } => blame,
                };
                assert_eq!(b.by, fb.get("by").and_then(|v| v.as_str()).unwrap(), "{}: blame.by", id);
                if let Some(exp_via) = fb.get("via").and_then(|v| v.as_str()) {
                    assert_eq!(b.via.as_deref(), Some(exp_via), "{}: blame.via", id);
                }
                assert_eq!(b.status, fb.get("status").and_then(|v| v.as_str()).unwrap(), "{}: blame.status", id);
                let exp_vb = fb.get("verifiedBy").and_then(|v| v.as_str());
                assert_eq!(b.verified_by.as_deref(), exp_vb, "{}: blame.verifiedBy", id);
            }

            if let Some(exp_count) = d.get("expectArtifacts").and_then(|v| v.as_i64()) {
                assert_eq!(doc.artifacts.len(), exp_count as usize, "{}: artifact count", id);
            }

            if let Some(exp_inline) = d.get("expectInlineRefs").and_then(|v| v.as_arr()) {
                let expected: Vec<&str> = exp_inline.iter().filter_map(|x| x.as_str()).collect();
                match doc.artifacts.first() {
                    Some(Artifact::Note { inline_refs, .. }) => {
                        let got: Vec<&str> = inline_refs.iter().map(|s| s.as_str()).collect();
                        assert_eq!(got, expected, "{}: inlineRefs mismatch", id);
                    }
                    other => panic!("{}: expected Note artifact, got {:?}", id, other),
                }
            }

            if let Some(exp_ref) = d.get("expectFirstRef").and_then(|v| v.as_str()) {
                let got_ref = match doc.artifacts.first() {
                    Some(Artifact::Mark { ref_str, .. })
                    | Some(Artifact::Note { ref_str, .. })
                    | Some(Artifact::Read { ref_str, .. }) => ref_str.as_str(),
                    Some(Artifact::Xref { from, .. }) => from.as_str(),
                    None => panic!("{}: expected first artifact", id),
                };
                assert_eq!(got_ref, exp_ref, "{}: first ref mismatch", id);
            }

            if let Some(exp_rel) = d.get("expectChainRel").and_then(|v| v.as_str()) {
                assert_eq!(
                    doc.chains.first().map(|c| c.rel.as_str()),
                    Some(exp_rel),
                    "{}: chain rel mismatch",
                    id
                );
            }

            // Idempotent canonical format check
            let f1 = format_document(source);
            let f2 = format_document(&f1);
            assert_eq!(f1, f2, "{}: format_document not idempotent", id);
        }
        assert!(
            p1_canonical >= 30 && p1_compat >= 8 && p2_ext >= 13,
            "unexpected vector partition counts: p1_canonical={p1_canonical}, p1_compat={p1_compat}, p2_ext={p2_ext}"
        );

        // 3. Corpus-free queries & strict query error vectors
        #[cfg(feature = "full")]
        {
            let fixture = root
                .get("queryFixture")
                .and_then(|v| v.as_str())
                .expect("missing queryFixture");
            let base_doc = parse_document(fixture);
            assert!(
                base_doc.diagnostics.iter().all(|d| d.severity != "error"),
                "queryFixture parse errors: {:?}",
                base_doc.diagnostics
            );

            let queries = root.get("queries").and_then(|v| v.as_arr()).expect("missing queries array");
            let mut ran_queries = 0usize;
            for q in queries {
                if q.get("shorthand").is_some() {
                    continue; // UI shorthand lift is web-client specific
                }
                let id = q.get("id").and_then(|v| v.as_str()).expect("query id");
                let query_str = q.get("query").and_then(|v| v.as_str()).expect("query str");
                let expect_error = q.get("expectError").and_then(|v| v.as_bool()).unwrap_or(false);

                // Corpus-free CLI does not evaluate positive `verses` queries (requires Bible text corpus),
                // but DOES validate `verses` query syntax errors.
                if query_str.starts_with("verses ") && !expect_error {
                    continue;
                }

                ran_queries += 1;
                let res = evaluate_query(query_str, &base_doc);
                if expect_error {
                    assert!(!res.ok, "{}: expected query error, got ok=true ({} hits)", id, res.items.len());
                    continue;
                }
                assert!(res.ok, "{}: unexpected query error: {:?}", id, res.error);

                if let Some(min_hits) = q.get("minHits").and_then(|v| v.as_i64()) {
                    assert!(
                        res.items.len() >= min_hits as usize,
                        "{}: expected >= {} hits, got {}",
                        id,
                        min_hits,
                        res.items.len()
                    );
                }
                if let Some(exact_hits) = q.get("exactHits").and_then(|v| v.as_i64()) {
                    assert_eq!(
                        res.items.len(),
                        exact_hits as usize,
                        "{}: expected exact {} hits, got {}",
                        id,
                        exact_hits,
                        res.items.len()
                    );
                }
                if let Some(exp_ref) = q.get("expectFirstRef").and_then(|v| v.as_str()) {
                    assert_eq!(
                        res.items.first().map(|i| i.ref_str.as_str()),
                        Some(exp_ref),
                        "{}: first ref mismatch",
                        id
                    );
                }
                if let Some(exp_date) = q.get("expectFirstDate").and_then(|v| v.as_str()) {
                    assert_eq!(
                        res.items.first().and_then(|i| i.date.as_deref()),
                        Some(exp_date),
                        "{}: first date mismatch",
                        id
                    );
                }
                if let Some(exp_gk) = q.get("expectFirstGroupKey").and_then(|v| v.as_str()) {
                    assert_eq!(
                        res.items.first().map(|i| i.group_key.as_str()),
                        Some(exp_gk),
                        "{}: first groupKey mismatch",
                        id
                    );
                }
            }
            assert!(ran_queries >= 23, "expected at least 23 Rust query vectors, ran {}", ran_queries);
        }

        // 4. Canonical phrase-mark matching vectors (UTF-16 offsets)
        let phrase_matches = root
            .get("phraseMatches")
            .and_then(|v| v.as_arr())
            .expect("missing phraseMatches array");
        assert!(phrase_matches.len() >= 9);
        for pm in phrase_matches {
            let id = pm.get("id").and_then(|v| v.as_str()).expect("phrase id");
            let text = pm.get("text").and_then(|v| v.as_str()).expect("phrase text");
            let quote = pm.get("quote").and_then(|v| v.as_str()).expect("phrase quote");
            let find_all = pm.get("all").and_then(|v| v.as_bool()).unwrap_or(false);
            let expected: Vec<PhraseSpan> = pm
                .get("expectSpans")
                .and_then(|v| v.as_arr())
                .expect("expectSpans")
                .iter()
                .map(|sp| PhraseSpan {
                    start: sp.get("start").and_then(|v| v.as_i64()).expect("span start") as usize,
                    end: sp.get("end").and_then(|v| v.as_i64()).expect("span end") as usize,
                })
                .collect();
            let got = find_phrase_spans_utf16(text, quote, find_all);
            assert_eq!(got, expected, "{}: phrase match mismatch", id);
        }
    }

    #[cfg(feature = "full")]
    #[test]
    fn upgraded_ql_contains_word_sections_validation_and_corpus() {
        let src = r#"by human:dylan

@ROM.8.1
  mark gold "no condemnation" #justification
  mark blue
  note "Forensic acquittal and Ἀγάπη in Christ." #justification
  note "Untagged plain note about sin."
  xref -> ISA.53.5 [rel fulfills]

@ROM.8.2
  note "Singing praise in the basin."

@HEB.11.1
  note "Faith is the assurance of things hoped for."

@PSA.51.1
  read 2026-12-15 [plan "Church 2026"]
  read 2026-12-16
"#;
        let doc = parse_document(src);
        assert!(doc.diagnostics.is_empty(), "unexpected diagnostics: {:?}", doc.diagnostics);

        // 1. contains / not contains / !~ / prefix contains / implicit `and` after `ref in`
        assert_eq!(evaluate_query(r#"notes where ref in ROM.8 contains "acquittal""#, &doc).items.len(), 1);
        assert_eq!(evaluate_query(r#"notes where ref in Rom 8 contains "acquittal""#, &doc).items.len(), 1);
        assert_eq!(evaluate_query(r#"notes where ref in ROM.8 and text contains "acquittal""#, &doc).items.len(), 1);
        assert_eq!(evaluate_query(r#"notes where ref in ROM.8 not contains "acquittal""#, &doc).items.len(), 2);
        assert_eq!(evaluate_query(r#"notes where ref in ROM.8 and text !~ "acquittal""#, &doc).items.len(), 2);
        assert_eq!(evaluate_query(r#"notes where contains "ἀγάπη""#, &doc).items.len(), 1);
        assert_eq!(evaluate_query(r#"notes where contains /ἀγάπη/i"#, &doc).items.len(), 1);
        assert_eq!(evaluate_query(r#"notes where text ~ /\w{9,}/"#, &doc).items.len(), 2); // acquittal + assurance

        // 2. Whole-word `word` vs substring `contains`
        assert_eq!(evaluate_query(r#"notes where ref in ROM.8 contains "sin""#, &doc).items.len(), 2); // sin + Singing + basin
        assert_eq!(evaluate_query(r#"notes where ref in ROM.8 and word = "sin""#, &doc).items.len(), 1); // only "sin."
        assert_eq!(evaluate_query(r#"notes where ref in ROM.8 and word = sin*"#, &doc).items.len(), 2); // sin + Singing (not basin!)
        assert_eq!(evaluate_query(r#"notes where word in (faith, acquittal)"#, &doc).items.len(), 2);

        // 3. Traditional section aliases & sub-sections (both quoted and unquoted)
        assert_eq!(evaluate_query(r#"notes where section = "Pauline Epistles""#, &doc).items.len(), 3);
        assert_eq!(evaluate_query(r#"notes where section = Pauline Epistles"#, &doc).items.len(), 3);
        assert_eq!(evaluate_query(r#"notes where section = "General Epistles""#, &doc).items.len(), 1);
        assert_eq!(evaluate_query(r#"notes where ref in "Pauline Epistles""#, &doc).items.len(), 3);
        assert_eq!(evaluate_query(r#"reads where ref in Poetry"#, &doc).items.len(), 2);
        assert_eq!(evaluate_query(r#"xrefs where "Pauline Epistles" -> "Major Prophets""#, &doc).items.len(), 1);
        assert_eq!(evaluate_query(r#"xrefs where rom 8 -> isa 53"#, &doc).items.len(), 1);

        // 4. Missing / empty metadata (`has no tag`, `has no quote`, `has no plan`, `= none`)
        assert_eq!(evaluate_query("notes where ref in ROM.8.1 and has no tag", &doc).items.len(), 1);
        assert_eq!(evaluate_query("notes where ref in ROM.8.1 and has tag", &doc).items.len(), 1);
        assert_eq!(evaluate_query("marks where has no quote", &doc).items.len(), 1);
        assert_eq!(evaluate_query("marks where has quote", &doc).items.len(), 1);
        assert_eq!(evaluate_query("reads where has no plan", &doc).items.len(), 1);
        assert_eq!(evaluate_query("reads where plan = none", &doc).items.len(), 1);
        assert_eq!(evaluate_query("reads where plan != none", &doc).items.len(), 1);

        // 5. Strict E016 validation rejects typos, out-of-bounds refs, invalid dates, bad enums
        for bad in [
            "ref in ROM.99",
            "ref = ROM.13.15",
            "ref in Narnia",
            "style = yellow",
            "kind = notes",
            "rel = echoes",
            "testament = APOC",
            "scope = verses",
            "trusted = yes",
            "book = ROMS",
            "section = \"Fake Section\"",
            "date ~ \"2026\"",
            "date = 2026-99-99",
            "strongs = grace",
        ] {
            assert!(validate_where_expr(bad).is_err(), "expected E016 rejection for `{bad}`");
        }

        // 6. Shared targetless query lifting & optional corpus evaluation
        assert_eq!(
            lift_query(r#"ref in ROM.8 contains "condemnation""#).as_deref(),
            Some(r#"verses where ref in ROM.8 contains "condemnation""#)
        );
        assert_eq!(lift_query("NT -> OT").as_deref(), Some("xrefs where NT -> OT"));
        assert_eq!(lift_query("by = ai:*").as_deref(), Some("artifacts where by = ai:*"));
        assert_eq!(lift_query("grace in romans"), None);

        let corpus = vec![
            CorpusVerse::simple("ROM.8.1".into(), "Therefore there is now no condemnation for those who are in Christ Jesus.".into()),
            CorpusVerse::simple("ROM.8.2".into(), "The law of the Spirit of life has set you free from the law of sin and death.".into()),
            CorpusVerse::simple("PSA.98.1".into(), "Sing to the LORD a new song.".into()),
        ];
        let v1 = evaluate_query_with_corpus(r#"ref in Rom 8 contains "condemnation""#, &doc, Some(&corpus));
        assert!(v1.ok && v1.target == "verses" && v1.items.len() == 1 && v1.items[0].ref_str == "ROM.8.1");
        let v2 = evaluate_query_with_corpus(r#"verses where word = "sin""#, &doc, Some(&corpus));
        assert!(v2.ok && v2.items.len() == 1 && v2.items[0].ref_str == "ROM.8.2");
    }

    #[cfg(feature = "full")]
    #[test]
    fn single_source_refs_mutations_and_rich_corpus_queries() {
        // 1. expand_ref_to_verses, build_verse_range, books_catalog_json
        assert_eq!(expand_ref_to_verses("ROM.8.1-3"), vec!["ROM.8.1", "ROM.8.2", "ROM.8.3"]);
        let (canon, verses) = build_verse_range("ROM.8.3", "ROM.8.1");
        assert_eq!(canon, "ROM.8.1-3");
        assert_eq!(verses, vec!["ROM.8.1", "ROM.8.2", "ROM.8.3"]);
        let catalog_val = parse_json(&books_catalog_json()).expect("valid catalog JSON");
        assert_eq!(catalog_val.as_arr().map(|a| a.len()), Some(85));

        // 2. 2-way mutations (mark add/replace/toggle, read compact/idempotent, note update, verify, rule upsert, slice/splice)
        let base = "by human:dylan\n\n@ROM.8.1\n  note \"Initial\" #grace\n";
        let m1 = apply_gui_mark(base, "ROM.8.1", "gold", "human:dylan");
        assert!(m1.contains("  mark gold"));
        let m2 = apply_gui_mark(&m1, "ROM.8.1", "blue", "human:dylan");
        assert!(m2.contains("  mark blue") && !m2.contains("  mark gold"));
        let m3 = apply_gui_mark(&m2, "ROM.8.1", "blue", "human:dylan");
        assert!(!m3.contains("mark blue"));

        let r1 = apply_gui_read("by human:dylan\n@PSA.23\n  read 2025-04-01\n", "PSA.23", "2026-12-15", None, "human:dylan");
        assert!(r1.contains("read 2025-04-01, 2026-12-15"));
        assert_eq!(apply_gui_read(&r1, "PSA.23", "2026-12-15", None, "human:dylan"), r1);

        let ai_src = "by human:dylan\n@ROM.8.1\n  xref -> ISA.53.5 [rel fulfills, by ai:gemini]\n";
        let verified = verify_line(ai_src, 3, "human:dylan", "2026-12-17");
        assert!(verified.contains("by ai:gemini") && verified.contains("verified human:dylan 2026-12-17"));

        let multi = "by human:dylan\n\n@ROM.8.1\n  mark gold\n\n@ISA.52.13-53.12\n  note \"Servant\"\n";
        let s52 = extract_scoped_script(multi, "chapter", "ISA.52");
        let s53 = extract_scoped_script(multi, "chapter", "ISA.53");
        assert!(s52.text.contains("@ISA.52.13-53.12") && s53.text.contains("@ISA.52.13-53.12"));
        let spliced = splice_scoped_script(multi, "chapter", "ROM.8", "@ROM.8.1\n  mark blue");
        assert!(spliced.contains("mark blue") && spliced.contains("@ISA.52.13-53.12"));

        // 3. Rich 5-column TSV corpus: Strong's, entities, KJV, rules, and auto-tag rules on multi-verse notes
        let tsv = concat!(
            "ROM.8.1\tTherefore there is now no condemnation for those who are in Christ Jesus.\tThere is therefore now no condemnation to them which are in Christ Jesus.\tG2631,G5547\tChrist Jesus\n",
            "ROM.8.2\tFor in Christ Jesus the law of the Spirit of life set you free.\tFor the law of the Spirit of life in Christ Jesus hath made me free.\tG4151,G2222\tSpirit|Christ Jesus\n"
        );
        let idx = CorpusIndex::from_tsv(tsv);
        let study = parse_document(
            "by human:dylan\n@ROM.8.1-2\n  note \"Union with Christ.\"\nrule \"Spirit\"\n  where strongs = G4151\n  mark gold #pneuma\nrule \"Tag Pneuma\"\n  where kind = note and strongs = G4151\n  tag #pneuma\n",
        );
        let computed = evaluate_rules_with_corpus(&study, "BSB", Some(&idx));
        assert_eq!(computed.len(), 1);
        assert_eq!(computed[0].ref_str, "ROM.8.2");
        assert_eq!(computed[0].matched_strongs, vec!["G4151"]);

        let tagged = apply_tag_rules_with_corpus(&study, "BSB", Some(&idx));
        if let Artifact::Note { tags, computed_tags, .. } = &tagged.artifacts[0] {
            assert!(tags.contains(&"#pneuma".to_string()));
            assert!(computed_tags.contains(&"#pneuma".to_string()));
        } else {
            panic!("expected note");
        }

        let q_kjv = evaluate_query_with_index(r#"verses where text[KJV] ~ "hath""#, &study, "BSB", Some(&idx), true);
        assert!(q_kjv.ok && q_kjv.items.len() == 1 && q_kjv.items[0].ref_str == "ROM.8.2");
        let q_strongs = evaluate_query_with_index("verses where strongs = G2631", &study, "BSB", Some(&idx), true);
        assert!(q_strongs.ok && q_strongs.items.len() == 1 && q_strongs.items[0].ref_str == "ROM.8.1");
        let q_entity = evaluate_query_with_index("verses where entity = Spirit", &study, "BSB", Some(&idx), true);
        assert!(q_entity.ok && q_entity.items.len() == 1 && q_entity.items[0].ref_str == "ROM.8.2");
        let q_marks = evaluate_query_with_index("marks where tag = #pneuma", &study, "BSB", Some(&idx), true);
        assert!(q_marks.ok && q_marks.items.len() == 1 && q_marks.items[0].ref_str == "ROM.8.2");

        // 4. Semantic diff ignores cosmetic order/formatting/tag-order changes
        let ordered_src = concat!(
            "title \"Study\"\nv11n eng\nby human:dylan\n\n",
            "@GEN.1.1\n  mark gold #creation #first [date 2026-01-10]\n\n",
            "@ROM.8.1\n  note \"No condemnation\" #gospel #grace [date 2026-03-01]\n"
        );
        for mode in [
            OrderMode::Recent,
            OrderMode::Canonical,
            OrderMode::Chronological,
        ] {
            let reordered = order_document(ordered_src, mode);
            assert!(
                !has_semantic_leaf_changes(ordered_src, &reordered),
                "reordering via {:?} must not count as a semantic change",
                mode
            );
            let (pb, pa) = prepare_semantic_leaf_diff_pair(ordered_src, &reordered);
            assert_eq!(pb, pa, "semantic diff pair must be identical after {:?} reorder", mode);
        }
        let substantive = apply_gui_mark(ordered_src, "ROM.8.2", "blue", "human:dylan");
        assert!(has_semantic_leaf_changes(ordered_src, &substantive));
    }

    #[cfg(feature = "full")]
    #[test]
    fn semantic_commit_diff_and_message_resolution() {
        let base_no_title = "v11n eng\nby human:dylan\n\n@ROM.8.1\n  mark gold [date 2026-10-24]\n";
        let with_title = "title \"DPS Study Bible\"\nv11n eng\nby human:dylan\n\n@ROM.8.1\n  mark gold [date 2026-10-24]\n";
        let title_desc = describe_leaf_commit(Some(base_no_title), with_title, "study.leaf");
        assert!(title_desc.has_changes);
        assert_eq!(title_desc.subject, "Set title to \"DPS Study Bible\"");
        assert_eq!(title_desc.body, vec!["+ title: \"DPS Study Bible\""]);

        assert_eq!(
            resolve_commit_message(Some(base_no_title), with_title, Some("Order script: Date added"), "study.leaf", false),
            "Set title to \"DPS Study Bible\""
        );
        assert_eq!(
            resolve_commit_message(Some(base_no_title), with_title, Some("Romans 8 study"), "study.leaf", false),
            "Romans 8 study"
        );

        let renamed = with_title.replace("DPS Study Bible", "Dylan Study Bible");
        assert_eq!(
            describe_leaf_commit(Some(with_title), &renamed, "study.leaf").subject,
            "Rename library to \"Dylan Study Bible\""
        );

        let tagged_a = "title \"DPS\"\nv11n eng\nby human:dylan\n\n@ACT.20.7\n  mark underline #saved #route-bible [date 2026-10-24]\n@ROM.8.1\n  mark gold [date 2026-10-24]\n";
        let tagged_b = "title \"DPS\"\nv11n eng\nby human:dylan\n\n@ROM.8.1\n  mark gold [date 2026-10-24]\n@ACT.20.7\n  mark underline #route-bible #saved [date 2026-10-24]\n";
        let noop_desc = describe_leaf_commit(Some(tagged_a), tagged_b, "study.leaf");
        assert!(!noop_desc.has_changes && noop_desc.total_changes == 0);

        let added_mark = format!("{tagged_a}\n@ROM.8.28\n  mark gold #route-bible [date 2026-12-17]\n");
        let mark_desc = describe_leaf_commit(Some(tagged_a), &added_mark, "study.leaf");
        assert_eq!(mark_desc.subject, "Mark Rom 8:28 (gold)");
        assert!(mark_desc.message.contains("+ mark gold @ROM.8.28 #route-bible"));

        let recolored = added_mark.replace("mark gold #route-bible", "mark blue #route-bible");
        assert_eq!(
            describe_leaf_commit(Some(&added_mark), &recolored, "study.leaf").subject,
            "Update mark Rom 8:28 (gold -> blue)"
        );

        let with_reads = format!(
            "{tagged_a}\n@PSA.1\n  read 2026-12-17 [plan \"M'Cheyne\"]\n@GEN.3\n  read 2026-12-17 [plan \"M'Cheyne\"]\n@GEN.1\n  read 2026-12-17 [plan \"M'Cheyne\"]\n@GEN.2\n  read 2026-12-17 [plan \"M'Cheyne\"]\n"
        );
        assert_eq!(
            describe_leaf_commit(Some(tagged_a), &with_reads, "study.leaf").subject,
            "Read Gen 1-3, Ps 1 (M'Cheyne)"
        );

        let with_note = format!("{tagged_a}\n@ROM.8.28\n  note:\n    - God works all things together for good\n");
        assert_eq!(
            describe_leaf_commit(Some(tagged_a), &with_note, "study.leaf").subject,
            "Note Rom 8:28: God works all things together for good"
        );
        let edited_note = with_note.replace("God works all things together for good", "Sovereign grace in every trial");
        assert_eq!(
            describe_leaf_commit(Some(&with_note), &edited_note, "study.leaf").subject,
            "Edit note Rom 8:28: Sovereign grace in every trial"
        );

        let mixed = format!("{added_mark}\n@ROM.8.28\n  note \"Providence in suffering\"\n@GEN.1\n  read 2026-12-17\n");
        let mixed_desc = describe_leaf_commit(Some(tagged_a), &mixed, "study.leaf");
        assert!(mixed_desc.subject.starts_with("Study: +1 mark, +1 note, +1 read"));
        assert!(mixed_desc.subject.chars().count() <= 72);

        // 1-line header `by` rename must NOT emit phantom +N/-N across inherited entries.
        let before_by = concat!(
            "title \"Personal\"\nv11n eng\nby human:dylan\n\n",
            "@GEN.1.1\n  mark gold\n  note:\n    In the beginning.\n",
            "@ISA.1.11\n  xref <-> HEB.10.8\n",
            "@PRO.21\n  read 2026-12-17 [plan \"Daily\"]\n",
        );
        let after_by = before_by.replace("by human:dylan", "by human:dylan-shade");
        let by_desc = describe_leaf_commit(Some(before_by), &after_by, "study.leaf");
        assert_eq!(by_desc.subject, "Update by");
        assert_eq!(by_desc.total_changes, 1);
        assert_eq!(by_desc.body, vec!["~ by: human:dylan -> human:dylan-shade"]);

        // Heirloom stamping when changing header `by` also stays a clean `Update by`.
        let heirloom = update_human_header_actor(before_by, "human:\"Dylan Shade\"");
        let heirloom_desc = describe_leaf_commit(Some(before_by), &heirloom, "study.leaf");
        assert_eq!(heirloom_desc.subject, "Update by");
        assert_eq!(heirloom_desc.total_changes, 1);

        // Bulk reattribution (removing explicit `[by human:dylan]`) reports updates (`~`), not `+N/-N`.
        let stripped = heirloom
            .replace(" [by human:dylan]", "")
            .replace(", by human:dylan", "");
        let reattr_desc = describe_leaf_commit(Some(&heirloom), &stripped, "study.leaf");
        assert_eq!(reattr_desc.subject, "Study: ~1 mark, ~1 note, ~1 read, ~1 xref");
        assert!(reattr_desc.message.contains("by human:dylan -> human:Dylan Shade"));

        // Adding header `date` must NOT trigger ghost changes on untouched dateless entries.
        let with_hdr_date = before_by.replace("by human:dylan\n", "by human:dylan\ndate 2026-12-20\n");
        let hdr_date_desc = describe_leaf_commit(Some(before_by), &with_hdr_date, "study.leaf");
        assert_eq!(hdr_date_desc.subject, "Update date");
        assert_eq!(hdr_date_desc.total_changes, 1);
        assert_eq!(hdr_date_desc.body, vec!["~ date: (none) -> 2026-12-20"]);

        // Multi-note same-ref edit (tag one note + delete another) pairs cleanly as `~1 note, -1 note`.
        let multi_before = concat!(
            "v11n eng\nby human:dylan\n\n@HAG.1.2\n",
            "  note:\n    Testing\n",
            "  note: [date 2026-12-18]\n    Where in our life are we pushing off a calling?\n",
        );
        let multi_after = concat!(
            "v11n eng\nby human:dylan\n\n@HAG.1.2\n",
            "  note: #mens-bstudy [date 2026-12-18]\n    Where in our life are we pushing off a calling?\n",
        );
        let multi_desc = describe_leaf_commit(Some(multi_before), multi_after, "study.leaf");
        assert_eq!(multi_desc.subject, "Study: ~1 note, -1 note (Hag 1:2)");

        // Verifying an AI xref reports an update instead of +1/-1 xref.
        let ai_xref = "v11n eng\nby human:dylan\n\n@ISA.1.11\n  xref <-> HEB.10.8 [by ai:claude]\n";
        let ver_xref = "v11n eng\nby human:dylan\n\n@ISA.1.11\n  xref <-> HEB.10.8 [by ai:claude, verified human:dylan 2026-12-21]\n";
        let ver_desc = describe_leaf_commit(Some(ai_xref), ver_xref, "study.leaf");
        assert_eq!(ver_desc.subject, "Update xref Isa 1:11 <-> Heb 10:8");
        assert!(ver_desc.message.contains("~ xref @ISA.1.11 <-> @HEB.10.8 (verified human:dylan 2026-12-21)"));
    }

    #[test]
    fn incremental_leaf_reimport_dedupes_and_merges_tags_and_blame() {
        let local_after_v1 = concat!(
            "title \"Personal Study\"\n",
            "v11n eng\n",
            "by human:dylan\n",
            "\n",
            "@ROM.8.1\n",
            "  mark gold \"no condemnation\" #study [date 2026-10-01, tr BSB]\n",
            "  xref -> ISA.53.5 [rel fulfills, by ai:claude-sonnet-4, date 2026-10-02]\n",
            "  note: #grace [date 2026-10-01]\n",
            "    Forensic acquittal in Christ.\n",
            "\n",
            "rule \"Covenant\" [by ai:claude-sonnet-4, date 2026-10-02]\n",
            "  where ref in ROM.8\n",
            "  mark blue #romans\n",
        );

        let incremental_v2 = concat!(
            "title \"External Export\"\n",
            "v11n eng\n",
            "by human:dylan\n",
            "\n",
            "@ROM.8.1\n",
            "  mark gold \"no condemnation\" #export [tr BSB]\n",
            "  xref -> ISA.53.5 [rel fulfills, by ai:claude-sonnet-4, verified human:dylan 2026-12-18]\n",
            "  note: #romans\n",
            "    Forensic acquittal in Christ.\n",
            "\n",
            "@ROM.8.28\n",
            "  mark blue #providence [date 2026-12-18]\n",
            "\n",
            "rule \"Covenant\" [by ai:claude-sonnet-4, verified human:dylan 2026-12-18]\n",
            "  where ref in ROM.8\n",
            "  mark blue #verified-layer\n",
        );

        // 1. combine_documents_to_source must not duplicate marks/notes/xrefs/rules when tags or
        //    verification stamps differ across incremental imports; it unions tags and merges blame.
        let combined = combine_documents_to_source(
            &[
                LeafSourceFile { name: "study.leaf".into(), source: local_after_v1.into() },
                LeafSourceFile { name: "export-v2.leaf".into(), source: incremental_v2.into() },
            ],
            &CombineOptions { dedupe: true, ..Default::default() },
        );
        let parsed = parse_document(&combined.source);
        assert!(parsed.diagnostics.is_empty(), "unexpected diagnostics: {:?}", parsed.diagnostics);
        assert_eq!(combined.skipped_duplicates, 4, "all 4 common entries must be deduplicated");
        assert_eq!(
            parsed.artifacts.iter().filter(|a| matches!(a, Artifact::Mark { .. })).count(),
            2,
            "ROM.8.1 mark must not duplicate when tags differ:\n{}",
            combined.source
        );
        assert_eq!(
            parsed.artifacts.iter().filter(|a| matches!(a, Artifact::Note { .. })).count(),
            1,
            "ROM.8.1 note must not duplicate when tags differ:\n{}",
            combined.source
        );
        assert_eq!(
            parsed.artifacts.iter().filter(|a| matches!(a, Artifact::Xref { .. })).count(),
            1
        );
        assert_eq!(parsed.rules.len(), 1);
        assert!(
            combined.source.contains("mark gold \"no condemnation\" #export #study [date 2026-10-01, tr BSB]"),
            "mark must union tags and keep date:\n{}",
            combined.source
        );
        assert!(
            combined.source.contains("xref -> ISA.53.5 [rel fulfills, by ai:claude-sonnet-4, verified human:dylan 2026-12-18, date 2026-10-02]"),
            "xref must preserve both human verification and original date:\n{}",
            combined.source
        );
        assert!(
            combined.source.contains("note: #grace #romans [date 2026-10-01]"),
            "note must union tags and keep date:\n{}",
            combined.source
        );
        assert!(
            combined.source.contains("rule \"Covenant\" [by ai:claude-sonnet-4, verified human:dylan 2026-12-18, date 2026-10-02]"),
            "rule must preserve verification and original date:\n{}",
            combined.source
        );
        assert!(
            combined.source.contains("  mark blue #romans #verified-layer"),
            "rule mark tags must union across incremental imports:\n{}",
            combined.source
        );

        // 2. merge_leaf_for_sync (2-way union) must produce the exact same semantic result,
        //    reporting only the 1 genuinely new entry in kept_remote and preserving local header.
        let synced = merge_leaf_for_sync(local_after_v1, incremental_v2, None);
        assert_eq!(synced.stats.kept_remote, 1, "only ROM.8.28 mark is newly added");
        assert!(!has_semantic_leaf_changes(&combined.source, &synced.merged),
            "combine_documents_to_source and merge_leaf_for_sync must agree semantically:\ncombine:\n{}\nsync:\n{}",
            combined.source,
            synced.merged
        );

        // 3. Re-importing incremental_v2 a third time is a strict semantic no-op.
        let third = merge_leaf_for_sync(&synced.merged, incremental_v2, None);
        assert_eq!(third.stats.kept_remote, 0);
        assert!(!has_semantic_leaf_changes(&synced.merged, &third.merged));
    }

    #[cfg(feature = "full")]
    #[test]
    fn inherited_authorship_preserved_on_header_actor_change() {
        let dad_study = concat!(
            "title \"Family Study Bible\"\n",
            "v11n eng\n",
            "by human:dad\n",
            "\n",
            "@ROM.8.1\n",
            "  mark gold [date 2020-05-01]\n",
            "  note: #grace\n",
            "    Forensic acquittal in Christ.\n",
            "  xref -> ROM.5.1 [by source:tsk]\n",
            "  read 2020-05-01\n",
            "\n",
            "chain \"Seed of the Woman\" [rel fulfills]\n",
            "  GEN.3.15 -> ISA.53.5\n",
            "\n",
            "rule \"Grace\"\n",
            "  where text contains \"grace\"\n",
            "  mark gold #grace\n",
        );

        let inherited = update_human_header_actor(dad_study, "human:sarah");
        let parsed = parse_document(&inherited);
        assert!(parsed.diagnostics.is_empty(), "unexpected diagnostics: {:?}", parsed.diagnostics);
        assert_eq!(parsed.header.by.as_deref(), Some("human:sarah"));

        // Every entry originally authored by Dad stays attributed to human:dad (never silently reassigned to Sarah)
        for a in &parsed.artifacts {
            match a {
                Artifact::Xref { from_chain: false, blame, .. } => assert_eq!(blame.by, "source:tsk"),
                Artifact::Mark { blame, .. }
                | Artifact::Note { blame, .. }
                | Artifact::Read { blame, .. } => assert_eq!(blame.by, "human:dad"),
                _ => {}
            }
        }
        assert_eq!(parsed.chains[0].blame.by, "human:dad");
        assert_eq!(parsed.rules[0].blame.by, "human:dad");

        // Sarah clicking gold on @ROM.8.1 adds her own mark instead of deleting Dad's whole-verse mark
        let sarah_marked = apply_gui_mark_dated(&inherited, "ROM.8.1", "gold", "human:sarah", Some("2026-12-18"));
        let parsed_both = parse_document(&sarah_marked);
        let rom_marks: Vec<&str> = parsed_both
            .artifacts
            .iter()
            .filter_map(|a| match a {
                Artifact::Mark { ref_str, blame, .. } if ref_str == "ROM.8.1" => Some(blame.by.as_str()),
                _ => None,
            })
            .collect();
        assert!(rom_marks.contains(&"human:dad") && rom_marks.contains(&"human:sarah"));

        // Adopting from default placeholder `human:reader` updates cleanly without cluttering lines
        let starter = "v11n eng\nby human:reader\n\n@ROM.8.1\n  mark gold\n";
        let claimed = update_human_header_actor(starter, "human:dylan");
        assert!(!claimed.contains("human:reader"));
        assert!(claimed.contains("by human:dylan"));
    }

    #[test]
    fn merge_preserves_comments_order_edits_and_extra_meta() {
        // 1. Comments & Recent order survive order_document and merge_leaf_for_sync while canonicalize stays invariant
        let base = concat!(
            "# Master study archive\n",
            "title \"Romans\"\n",
            "v11n eng\n",
            "by human:dylan\n",
            "\n",
            "@PSA.23.1\n",
            "  mark gold [date 2026-01-10]\n",
            "\n",
            "# --- Fall Romans Seminar ---\n",
            "@GEN.1.1\n",
            "  note: #grace [date 2026-12-18]\n",
            "    Forensic acquittal in Christ.\n",
            "\n",
            "# End of file note\n",
        );
        let ordered_recent = order_document(base, OrderMode::Recent);
        assert!(ordered_recent.contains("# Master study archive"));
        assert!(ordered_recent.contains("# --- Fall Romans Seminar ---"));
        assert!(ordered_recent.contains("# End of file note"));
        assert!(ordered_recent.find("@PSA.23.1").unwrap() < ordered_recent.find("@GEN.1.1").unwrap());
        assert_eq!(ordered_recent, order_document(&ordered_recent, OrderMode::Recent));
        // canonicalize_document ignores comments so Git semantic diff stays invariant
        assert!(!canonicalize_document(base).contains("# Master study archive"));

        // 2. 3-way concurrent text edit (local) + tag addition (remote) folds cleanly into ONE note
        let local_text_edit = base.replace(
            "Forensic acquittal in Christ.",
            "Forensic acquittal in Christ Jesus.",
        );
        let remote_tag_edit = base.replace(
            "  note: #grace [date 2026-12-18]",
            "  note: #grace #justification [date 2026-12-18]",
        );
        let merged = merge_leaf_for_sync(&local_text_edit, &remote_tag_edit, Some(base));
        let parsed_merged = parse_document(&merged.merged);
        let gen_notes: Vec<_> = parsed_merged
            .artifacts
            .iter()
            .filter_map(|a| match a {
                Artifact::Note { ref_str, text, tags, .. } if ref_str == "GEN.1.1" => Some((text.as_str(), tags.clone())),
                _ => None,
            })
            .collect();
        assert_eq!(gen_notes.len(), 1, "concurrent text+tag edit must not duplicate note: {:?}", gen_notes);
        assert_eq!(gen_notes[0].0, "Forensic acquittal in Christ Jesus.");
        assert!(gen_notes[0].1.contains(&"#justification".to_string()));
        assert!(merged.merged.contains("# --- Fall Romans Seminar ---"));
        assert!(
            merged.merged.find("@PSA.23.1").unwrap() < merged.merged.find("@GEN.1.1").unwrap(),
            "Recent order from local must survive sync merge"
        );

        // 2b. 3-way comment deletion and in-place comment edit stay deleted/replaced across header, block, and trailing slots
        let local_comment_edits = base
            .replace("# Master study archive\n", "")
            .replace("# --- Fall Romans Seminar ---\n", "# --- Spring Romans Seminar ---\n");
        let remote_comment_edits = base
            .replace("# End of file note\n", "# Fresh footer note\n");
        let merged_comments = merge_leaf_for_sync(&local_comment_edits, &remote_comment_edits, Some(base));
        assert!(
            !merged_comments.merged.contains("# Master study archive"),
            "deleted header comment must not resurrect:\n{}",
            merged_comments.merged
        );
        assert!(
            !merged_comments.merged.contains("# --- Fall Romans Seminar ---")
                && merged_comments.merged.contains("# --- Spring Romans Seminar ---"),
            "edited block comment must replace old comment cleanly:\n{}",
            merged_comments.merged
        );
        assert!(
            !merged_comments.merged.contains("# End of file note")
                && merged_comments.merged.contains("# Fresh footer note"),
            "remote deleted/replaced trailing comment must not resurrect:\n{}",
            merged_comments.merged
        );

        // 3. 2-way merge coalesces near-identical typo edit but keeps genuinely distinct notes
        let local_typo = "v11n eng\nby human:dylan\n\n@ROM.8.1\n  note:\n    Forensic acquittal shifts Paul out of ch. 7 defeat into union with Christ.\n";
        let remote_typo = "v11n eng\nby human:dylan\n\n@ROM.8.1\n  note: #justification\n    Forensic acquittal shifts Paul out of ch. 7's defeat into union with Christ!\n";
        let union_typo = merge_leaf_for_sync(local_typo, remote_typo, None);
        let union_doc = parse_document(&union_typo.merged);
        assert_eq!(union_doc.artifacts.len(), 1, "near-identical 2-way note edit must coalesce");

        let remote_distinct = "v11n eng\nby human:dylan\n\n@ROM.8.1\n  note:\n    Compare Galatians 4 adoption and Spirit-led sonship.\n";
        let union_distinct = merge_leaf_for_sync(local_typo, remote_distinct, None);
        assert_eq!(parse_document(&union_distinct.merged).artifacts.len(), 2, "distinct notes must both be preserved");

        // 4. Chain hop extension & rule edit update in place without duplicating
        let chain_base = "v11n eng\nby human:dylan\n\nchain \"Seed\" [rel fulfills]\n  GEN.3.15 -> ISA.53.5\n\nrule \"Spirit\"\n  where ref in ROM.8 and strongs = G4151\n  mark gold #pneuma\n";
        let chain_local = "v11n eng\nby human:dylan\n\nchain \"Seed\" [rel fulfills]\n  GEN.3.15 -> ISA.53.5 -> GAL.4.4\n\nrule \"Spirit\"\n  where ref in ROM and strongs = G4151\n  mark blue #pneuma\n";
        let chain_remote = "v11n eng\nby human:dylan\n\nchain \"Seed\" [rel fulfills]\n  GEN.3.15 -> ISA.53.5\n\nrule \"Spirit\"\n  where ref in ROM.8 and strongs = G4151\n  mark gold #pneuma\n";
        let chain_merged = merge_leaf_for_sync(chain_local, chain_remote, Some(chain_base));
        let chain_doc = parse_document(&chain_merged.merged);
        assert_eq!(chain_doc.chains.len(), 1);
        assert_eq!(chain_doc.chains[0].refs, vec!["GEN.3.15", "ISA.53.5", "GAL.4.4"]);
        assert_eq!(chain_doc.rules.len(), 1);
        assert_eq!(chain_doc.rules[0].where_expr, "ref in ROM and strongs = G4151");

        // 5. Forward-compatible unknown [meta] warns W004 and survives fmt/merge/JSON round-trip
        let future_src = "v11n eng\nby human:dylan\n\n@ROM.8.1\n  mark gold [date 2026-12-18, lemma G2631]\n";
        let parsed_future = parse_document(future_src);
        assert!(!parsed_future.diagnostics.iter().any(|d| d.severity == "error"));
        assert!(parsed_future.diagnostics.iter().any(|d| d.code == "W004"));
        assert!(format_document(future_src).contains("lemma G2631"));
        assert!(canonicalize_document(future_src).contains("lemma G2631"));
        let json_rt = parse_json(&parsed_future.to_json()).unwrap();
        let doc_rt = parsed_document_from_json(&json_rt);
        assert!(serialize_document(&doc_rt).contains("lemma G2631"));
    }

    #[test]
    fn simple_regex_bounds_prevent_quantifier_explosion() {
        assert!(validate_where_expr("text ~ /[a-z]{1,8}/i").is_ok());
        assert!(validate_where_expr("text ~ /a{1,10000}/i").is_err());
        assert!(validate_where_expr("text ~ /(a|b){65}/i").is_err());
    }

    #[cfg(feature = "full")]
    #[test]
    fn apply_gui_xref_upgrades_one_way_to_bidirectional_in_place() {
        let src = "v11n eng\nby human:dylan\n\n@ROM.8.1-2\n  xref -> ISA.53.5 [rel fulfills, by ai:gemini-4-neon]\n  xref -> ROM.5.1, JHN.3.18 [rel parallel]\n";

        // 1. Single-target outgoing xref upgrades `->` to `<->` in-place, preserving metadata
        let upgraded = apply_gui_xref(src, "ROM.8.1-2", "ISA.53.5", "human:dylan", true, None);
        assert!(
            upgraded.contains("  xref <-> ISA.53.5 [rel fulfills, by ai:gemini-4-neon]\n"),
            "Single-target one-way xref must upgrade in-place (got:\n{upgraded})"
        );
        // 2. Re-applying bidirectional or one-way on already-bidirectional xref is an idempotent no-op
        assert_eq!(
            apply_gui_xref(&upgraded, "ROM.8.1-2", "ISA.53.5", "human:dylan", true, None),
            upgraded
        );
        assert_eq!(
            apply_gui_xref(&upgraded, "ISA.53.5", "ROM.8.1-2", "human:dylan", true, None),
            upgraded
        );
        assert_eq!(
            apply_gui_xref(&upgraded, "ISA.53.5", "ROM.8.1-2", "human:dylan", false, None),
            upgraded
        );

        // 3. Multi-target line is NOT mutated for sibling target; inserts dedicated bidirectional statement
        let multi_bidir = apply_gui_xref(src, "ROM.8.1-2", "JHN.3.18", "human:dylan", true, None);
        assert!(multi_bidir.contains("  xref -> ROM.5.1, JHN.3.18 [rel parallel]\n"));
        assert!(multi_bidir.contains("  xref <-> JHN.3.18\n"));

        // 4. Incoming single-target xref upgrades cleanly when requested from the reverse direction
        let incoming = "v11n eng\nby human:dylan\n\n@ISA.53.5\n  xref -> ROM.8.1 [rel fulfills]\n";
        let upgraded_in = apply_gui_xref(incoming, "ROM.8.1", "ISA.53.5", "human:dylan", true, None);
        assert!(
            upgraded_in.contains("  xref <-> ROM.8.1 [rel fulfills]\n"),
            "Incoming single-target xref must upgrade in-place (got:\n{upgraded_in})"
        );

        // 5. set_gui_xref_direction transitions cleanly across all 3 directions (out <-> bidir <-> in)
        let to_out = set_gui_xref_direction(
            &upgraded,
            "ROM.8.1-2",
            "ISA.53.5",
            "out",
            "human:dylan",
            None,
            None,
        );
        assert!(
            to_out.contains("  xref -> ISA.53.5 [rel fulfills, by ai:gemini-4-neon]\n"),
            "bidir -> out must downgrade in-place preserving metadata (got:\n{to_out})"
        );
        let to_in = set_gui_xref_direction(
            &to_out,
            "ROM.8.1-2",
            "ISA.53.5",
            "in",
            "human:dylan",
            None,
            None,
        );
        assert!(
            !to_in.contains("xref -> ISA.53.5")
                && to_in.contains("@ISA.53.5\n  xref -> ROM.8.1-2 [rel fulfills, by ai:gemini-4-neon]"),
            "out -> in must flip direction cleanly preserving metadata (got:\n{to_in})"
        );
        let back_to_bidir = set_gui_xref_direction(
            &to_in,
            "ROM.8.1-2",
            "ISA.53.5",
            "bidir",
            "human:dylan",
            None,
            None,
        );
        assert!(
            back_to_bidir.contains("  xref <-> ROM.8.1-2 [rel fulfills, by ai:gemini-4-neon]"),
            "in -> bidir must upgrade cleanly in-place (got:\n{back_to_bidir})"
        );
    }

    #[cfg(feature = "full")]
    #[test]
    fn shorthand_bullet_lines_auto_parse_and_convert() {
        // Unindented `- ` bullet directly under @REF (with URL & prose) parses with 0 errors and formats to `note:`
        let raw = "by human:dylan\n\n@HAB.1\n- https://www.thegospelcoalition.org/commentary/haggai/ Estimates no work was done on the temple for 10-15 years!\n";
        let doc = parse_document(raw);
        assert!(
            doc.diagnostics.is_empty(),
            "bare bullet under @REF must parse with 0 diagnostics (got: {:?})",
            doc.diagnostics
        );
        assert_eq!(doc.artifacts.len(), 1);
        match &doc.artifacts[0] {
            Artifact::Note { ref_str, text, .. } => {
                assert_eq!(ref_str, "HAB.1");
                assert_eq!(
                    text,
                    "- https://www.thegospelcoalition.org/commentary/haggai/ Estimates no work was done on the temple for 10-15 years!"
                );
            }
            other => panic!("expected Note artifact, got {:?}", other),
        }

        let formatted = format_document(raw);
        assert!(
            formatted.contains("@HAB.1\n  note:\n    - https://www.thegospelcoalition.org/commentary/haggai/ Estimates no work was done on the temple for 10-15 years!\n"),
            "format_document must convert bare bullet into canonical note: block (got:\n{formatted})"
        );
        assert_eq!(formatted, format_document(&formatted), "format_document must be idempotent");
        assert_eq!(
            canonicalize_document(raw),
            canonicalize_document(&formatted),
            "canonicalize_document must treat bare bullet and canonical note: identically"
        );

        // Consecutive bullets + sub-bullet group into one note:, while a following statement stays separate
        let multi = "by human:dylan\n\n@HAB.1\n- First point\n  - Subpoint\n- Second point\n  mark gold\n";
        let multi_doc = parse_document(multi);
        assert!(multi_doc.diagnostics.is_empty(), "got: {:?}", multi_doc.diagnostics);
        assert_eq!(multi_doc.artifacts.len(), 2);
        let multi_fmt = format_document(multi);
        assert!(
            multi_fmt.contains("@HAB.1\n  note:\n    - First point\n      - Subpoint\n    - Second point\n  mark gold\n"),
            "multi-bullet shorthand must group bullets and preserve trailing statements (got:\n{multi_fmt})"
        );

        // Chapter-scoped extract preserves unindented bullet under @HAB.1
        let slice = extract_scoped_script(raw, "chapter", "HAB.1");
        assert!(slice.text.contains("https://www.thegospelcoalition.org/commentary/haggai/"));

        // Pressing Enter on bare bullet auto-converts to `  note: [date ...]\n    - ...`,
        // and pressing Enter on an immediately following bare bullet indents it into the same note: block
        let stamped1 = stamp_statement_line_date(raw, 4, "2026-12-18");
        assert!(
            stamped1.contains("@HAB.1\n  note: [date 2026-12-18]\n    - https://www.thegospelcoalition.org/commentary/haggai/ Estimates no work was done on the temple for 10-15 years!"),
            "newline stamp must convert bare bullet to dated note: block (got:\n{stamped1})"
        );
        let with_second = format!("{stamped1}- Second bullet\n");
        let stamped2 = stamp_statement_line_date(&with_second, 6, "2026-12-18");
        assert!(
            stamped2.contains("    - https://www.thegospelcoalition.org/commentary/haggai/ Estimates no work was done on the temple for 10-15 years!\n    - Second bullet"),
            "consecutive bare bullet after stamped note: bullet must indent into same note: (got:\n{stamped2})"
        );

        // Full-line `@HAG 1 5` parses cleanly and auto-converts to `@HAG.1.5` on Enter and Format
        let hag_raw = "by human:dylan\n\n@HAG 1 5\n- Consider your ways\n";
        let hag_stamped = stamp_statement_line_date(hag_raw, 3, "2026-12-18");
        assert!(
            hag_stamped.contains("@HAG.1.5\n"),
            "pressing Enter on `@HAG 1 5` must auto-convert full line to `@HAG.1.5` (got:\n{hag_stamped})"
        );
        let hag_fmt = format_document(hag_raw);
        assert!(
            hag_fmt.contains("@HAG.1.5\n  note:\n    - Consider your ways\n"),
            "format_document must convert `@HAG 1 5` + bare bullet cleanly (got:\n{hag_fmt})"
        );

        // Diagnostic fix with date auto-stamps repaired statement lines (and never double-stamps)
        let status_src = "by human:dylan\n\n@HAG.1.5\n  mark gold [status proposed]\n";
        let fixed_dated = apply_diagnostic_fix_dated(status_src, "E003", 4, "human:dylan", Some("2026-12-18"));
        assert!(
            fixed_dated.contains("  mark gold [date 2026-12-18]\n"),
            "apply_diagnostic_fix_dated must auto-stamp date on repaired statement (got:\n{fixed_dated})"
        );
        let already_dated = "by human:dylan\n\n@HAG.1.5\n  mark gold [status proposed, date 2025-01-01]\n";
        let fixed_keep = apply_diagnostic_fix_dated(already_dated, "E003", 4, "human:dylan", Some("2026-12-18"));
        assert!(
            fixed_keep.contains("  mark gold [date 2025-01-01]\n") && !fixed_keep.contains("2026-12-18"),
            "apply_diagnostic_fix_dated must preserve existing date (got:\n{fixed_keep})"
        );

        // Editing a note with update_note_lines preserves multi-bullet & nested sub-bullet indentation
        let bullet_note_src = "by human:dylan\n\n@HAG.1.5\n  note: [date 2026-12-18]\n    Initial thought\n";
        let edited_bullets = update_note_lines(
            bullet_note_src,
            4,
            5,
            "- First thought\n  - Sub-thought\n- Second thought",
        );
        assert!(
            edited_bullets.contains("  note: [date 2026-12-18]\n    - First thought\n      - Sub-thought\n    - Second thought"),
            "update_note_lines must preserve bullet and nested sub-bullet indentation (got:\n{edited_bullets})"
        );
        let parsed_bullets = parse_document(&edited_bullets);
        assert!(parsed_bullets.diagnostics.is_empty());
        if let Some(Artifact::Note { text, .. }) = parsed_bullets.artifacts.first() {
            assert_eq!(text, "- First thought\n  - Sub-thought\n- Second thought");
        } else {
            panic!("expected Note artifact after bullet edit");
        }

        // Unambiguous natural-language date conversion on Enter (and rejection of ambiguous MM/DD)
        assert_eq!(resolve_natural_date("today", "2026-12-18").as_deref(), Some("2026-12-18"));
        assert_eq!(resolve_natural_date("yesterday", "2026-12-18").as_deref(), Some("2026-12-17"));
        assert_eq!(resolve_natural_date("yesterday", "2026-01-01").as_deref(), Some("2025-12-31"));
        assert_eq!(resolve_natural_date("Dec 14", "2026-12-18").as_deref(), Some("2026-12-14"));
        assert_eq!(resolve_natural_date("Dec 14th, 2025", "2026-12-18").as_deref(), Some("2025-12-14"));
        assert_eq!(resolve_natural_date("14 Dec", "2026-12-18").as_deref(), Some("2026-12-14"));
        assert_eq!(resolve_natural_date("2026/1/5", "2026-12-18").as_deref(), Some("2026-01-05"));
        assert_eq!(resolve_natural_date("04/05/2026", "2026-12-18"), None);
        assert_eq!(resolve_natural_date("Feb 30", "2026-12-18"), None);

        let nat_src = concat!(
            "by human:dylan\n",
            "date today\n\n",
            "@HAG.1.5\n",
            "  read yesterday [plan \"Church 2026\"]\n",
            "  mark gold [date Dec 14]\n",
            "  mark blue [by ai:claude, verified human:dylan today]\n",
            "  note: [date Dec 14, 2025]\n",
            "    I read this yesterday on Dec 14\n",
        );
        let n1 = stamp_statement_line_date(nat_src, 2, "2026-12-18");
        assert!(n1.contains("date 2026-12-18\n"), "header `date today` converts (got:\n{n1})");
        let n2 = stamp_statement_line_date(&n1, 5, "2026-12-18");
        assert!(n2.contains("  read 2026-12-17 [plan \"Church 2026\"]\n"), "`read yesterday` converts (got:\n{n2})");
        let n3 = stamp_statement_line_date(&n2, 6, "2026-12-18");
        assert!(n3.contains("  mark gold [date 2026-12-14]\n"), "`[date Dec 14]` converts (got:\n{n3})");
        let n4 = stamp_statement_line_date(&n3, 7, "2026-12-18");
        assert!(
            n4.contains("  mark blue [by ai:claude, verified human:dylan 2026-12-18]\n"),
            "`verified ... today` converts (got:\n{n4})"
        );
        let n5 = stamp_statement_line_date(&n4, 8, "2026-12-18");
        assert!(n5.contains("  note: [date 2025-12-14]\n"), "`note: [date Dec 14, 2025]` converts (got:\n{n5})");
        let n6 = stamp_statement_line_date(&n5, 9, "2026-12-18");
        assert_eq!(n6, n5, "note body prose containing 'yesterday' and 'Dec 14' must never be altered");
    }

    #[cfg(feature = "full")]
    #[test]
    fn query_scoped_script_extract_and_splice_round_trip() {
        let src = concat!(
            "title \"Study\"\n",
            "v11n eng\n",
            "by human:dylan\n\n",
            "@GEN.1.1\n",
            "  mark gold #creation\n",
            "  note: #grace\n",
            "    Creation begins in grace.\n\n",
            "@PSA.23.1\n",
            "  mark blue #shepherd\n\n",
            "@ROM.8.1\n",
            "  mark blue #justification [by ai:claude]\n",
            "  note: #grace\n",
            "    No condemnation.\n\n",
            "chain \"Redemption\" [rel fulfills]\n",
            "  GEN.3.15 -> ROM.8.1\n",
        );

        // 1. Structured note/tag query extracts full matching @REF blocks with accurate line map
        let grace = extract_scoped_script(src, "query", "notes where tag = #grace");
        assert_eq!(grace.block_count, 2);
        assert!(grace.text.contains("@GEN.1.1") && grace.text.contains("@ROM.8.1"));
        assert!(!grace.text.contains("@PSA.23.1") && !grace.text.contains("chain \"Redemption\""));
        assert_eq!(grace.line_map.first().copied().flatten(), Some(5));

        // 2. 2-way splice preserves untouched blocks (Header, @PSA.23.1, chain) while updating matched blocks
        let base = splice_scoped_script(src, "query", "notes where tag = #grace", "");
        assert!(base.contains("title \"Study\"") && base.contains("@PSA.23.1") && base.contains("chain \"Redemption\""));
        assert!(!base.contains("@GEN.1.1") && !base.contains("@ROM.8.1"));
        let edited = grace.text.replace("No condemnation.", "Zero condemnation in Christ.");
        let spliced = splice_scoped_script(&base, "query", "notes where tag = #grace", &edited);
        assert!(spliced.contains("@PSA.23.1") && spliced.contains("Zero condemnation in Christ.") && spliced.contains("chain \"Redemption\""));

        // 3. Targetless shorthand (`by = ai:* and verified = none`) and bare `#tag` shorthand
        let ai_slice = extract_scoped_script(src, "query", "by = ai:* and verified = none");
        assert_eq!(ai_slice.block_count, 1);
        assert!(ai_slice.text.contains("@ROM.8.1"));

        let tag_slice = extract_scoped_script(src, "query", "#shepherd");
        assert_eq!(tag_slice.block_count, 1);
        assert!(tag_slice.text.contains("@PSA.23.1"));

        // 4. Chain query extracts matching chain block
        let chain_slice = extract_scoped_script(src, "query", "chains where rel = fulfills");
        assert_eq!(chain_slice.block_count, 1);
        assert!(chain_slice.text.contains("chain \"Redemption\""));

        // 5. Corpus-backed Strong's query (`G4151`) matches overlapping @REF blocks
        let corpus = CorpusIndex::from_verses(vec![CorpusVerse {
            ref_str: "ROM.8.1".into(),
            text: "Therefore there is now no condemnation".into(),
            translations: vec![],
            strongs: vec!["G2631".into()],
            entities: vec![],
        }]);
        let strongs_slice = extract_scoped_script_with_corpus(src, "query", "G2631", "BSB", Some(&corpus));
        assert_eq!(strongs_slice.block_count, 1);
        assert!(strongs_slice.text.contains("@ROM.8.1"));

        // 6. Invalid or non-matching query returns empty slice safely
        let empty_slice = extract_scoped_script(src, "query", "notes where #nonexistent");
        assert_eq!(empty_slice.block_count, 0);
        assert!(empty_slice.text.is_empty());
        let bad_slice = extract_scoped_script(src, "query", "bogus_field = 123");
        assert_eq!(bad_slice.block_count, 0);
        assert!(bad_slice.text.is_empty());
    }

    #[cfg(feature = "full")]
    #[test]
    fn compose_active_raw_script_solo_and_merged() {
        let personal = "title \"Personal\"\nv11n eng\nby human:dylan\n\n@ROM.8.1\n  note:\n    Personal reflection.\n\n@PSA.23.1\n  mark gold\n";
        let geneva = "title \"Geneva\"\nv11n eng\nby source:geneva\n\n@ROM.8.1\n  note:\n    Geneva commentary.\n";

        // 1. Solo separate commentary in chapter & all scopes excludes personal notes
        let solo_files = vec![LeafSourceFile {
            name: "geneva.leaf".into(),
            source: geneva.into(),
        }];
        let solo_chap = mutations::compose_active_raw_script_with_corpus(
            &solo_files,
            "chapter",
            "ROM.8",
            "BSB",
            OrderMode::Canonical,
            None,
        );
        assert_eq!(solo_chap.block_count, 1);
        assert!(solo_chap.text.contains("Geneva commentary."));
        assert!(!solo_chap.text.contains("Personal reflection."));

        let solo_all = mutations::compose_active_raw_script_with_corpus(
            &solo_files,
            "all",
            "",
            "BSB",
            OrderMode::Canonical,
            None,
        );
        assert_eq!(solo_all.text, geneva);

        // 2. Merged multiple files in chapter scope preserves source:geneva blame & excludes PSA.23.1
        let merged_files = vec![
            LeafSourceFile {
                name: "study.leaf".into(),
                source: personal.into(),
            },
            LeafSourceFile {
                name: "geneva.leaf".into(),
                source: geneva.into(),
            },
        ];
        let merged_chap = mutations::compose_active_raw_script_with_corpus(
            &merged_files,
            "chapter",
            "ROM.8",
            "BSB",
            OrderMode::Canonical,
            None,
        );
        assert_eq!(merged_chap.block_count, 1);
        assert!(merged_chap.text.contains("Personal reflection."));
        assert!(merged_chap.text.contains("Geneva commentary."));
        assert!(merged_chap.text.contains("source:geneva"));
        assert!(!merged_chap.text.contains("@PSA.23.1"));

        // 3. Non-matching chapter returns empty cleanly
        let empty = mutations::compose_active_raw_script_with_corpus(
            &merged_files,
            "chapter",
            "JHN.1",
            "BSB",
            OrderMode::Canonical,
            None,
        );
        assert_eq!(empty.block_count, 0);
        assert!(empty.text.is_empty());

        // 4. Zero-copy first_chapter_in_source & chapters-list extraction
        assert_eq!(mutations::first_chapter_in_source(geneva, "ROM"), "");
        assert_eq!(mutations::first_chapter_in_source(geneva, "GEN"), "ROM.8");
        let lens = "title \"Isaiah 40–66: Servant, Comfort & Salvation\"\nv11n eng\nby source:interleaf\n\nrule \"Servant (H5650)\"\n  where ref in ISA.40-66 and strongs = H5650\n  mark blue #servant\n";
        assert_eq!(mutations::first_chapter_in_source(lens, "GEN"), "ISA.40");
        assert_eq!(mutations::first_chapter_in_source(lens, "ISA"), "");
        let rom_lens = "title \"Romans: Spirit, Flesh & Grace\"\nv11n eng\nby source:interleaf\n\nrule \"Spirit (G4151)\"\n  where ref in ROM and strongs = G4151\n  mark blue #spirit\n";
        assert_eq!(mutations::first_chapter_in_source(rom_lens, "PSA"), "ROM.1");
        assert_eq!(mutations::first_chapter_in_source(rom_lens, "ROM"), "");
        let multi_chap = mutations::extract_scoped_script(personal, "chapters", "ROM.8,PSA.23");
        assert_eq!(multi_chap.block_count, 2);
        assert!(multi_chap.text.contains("@ROM.8.1"));
        assert!(multi_chap.text.contains("@PSA.23.1"));

        // 5. Indexed LayerIndexStore: O(1) firstChapter, extractScoped, composeActiveRaw
        let mut store = LayerIndexStore::default();
        assert!(store.register_raw(&format!("k:geneva\n{geneva}")));
        assert_eq!(
            store.query_json(r#"{"op":"firstChapter","layerKey":"k:geneva","currentBook":"GEN"}"#, None),
            "ROM.8"
        );
        assert_eq!(
            store.query_json(r#"{"op":"firstChapter","layerKey":"k:geneva","currentBook":"ROM"}"#, None),
            ""
        );
        let idx_chap = store.query_json(
            r#"{"op":"extractScoped","layerKey":"k:geneva","scopeKind":"chapters","scopeRef":"ROM.8","includeHeader":true,"includeChainsAndRules":true}"#,
            None,
        );
        assert!(idx_chap.contains("by source:geneva") && idx_chap.contains("Geneva commentary."));
        let scope_idx = store.query_json(
            r#"{"op":"scopeIndex","layerKey":"k:geneva"}"#,
            None,
        );
        assert!(scope_idx.contains(r#""code":"ROM""#) && scope_idx.contains(r#""chapters":[8]"#));
        let multi_scope = mutations::apply_mutation_json(
            &format!(
                r#"{{"op":"layerScopeIndex","source":{}}}"#,
                {
                    let mut esc = String::new();
                    push_json_escaped(&mut esc, personal);
                    esc
                }
            ),
        );
        let psa_pos = multi_scope.find(r#""code":"PSA""#).expect("PSA in scopeIndex");
        let rom_pos = multi_scope.find(r#""code":"ROM""#).expect("ROM in scopeIndex");
        assert!(psa_pos < rom_pos, "scopeIndex must order books canonically (PSA before ROM)");
        let idx_merged = store.query_json(
            &format!(
                r#"{{"op":"composeActiveRaw","scopeKind":"chapter","scopeRef":"ROM.8","order":"canonical","files":[{{"name":"study.leaf","source":{}}},{{"name":"geneva.leaf","layerKey":"k:geneva"}}]}}"#,
                {
                    let mut esc = String::new();
                    push_json_escaped(&mut esc, personal);
                    esc
                }
            ),
            None,
        );
        assert!(idx_merged.contains("Personal reflection.") && idx_merged.contains("Geneva commentary.") && idx_merged.contains("source:geneva"));

        // 5b. Passage-level `ref` scope: verse overlap vs exact chapter/book, indexed & composed, plus splice
        let ref_doc = "\
title Study
by human:dylan

@ROM
  note:
    Book overview.

@ROM.8
  note:
    Chapter overview.

@ROM.8.1
  mark gold \"no condemnation\" #grace

@ROM.8.1-2
  note:
    Union in Christ.

@ROM.8.28
  note:
    All things together.

chain gospel: ROM.8.1 -> ROM.8.28
";
        let v1 = mutations::extract_scoped_script(ref_doc, "ref", "ROM.8.1");
        assert_eq!(v1.block_count, 2);
        assert!(v1.text.contains("@ROM.8.1\n") && v1.text.contains("@ROM.8.1-2\n"));
        assert!(!v1.text.contains("Book overview.") && !v1.text.contains("Chapter overview.") && !v1.text.contains("@ROM.8.28") && !v1.text.contains("chain gospel"));
        assert_eq!(v1.line_map.first().copied().flatten(), Some(12));

        let ch8 = mutations::extract_scoped_script(ref_doc, "ref", "ROM.8");
        assert_eq!(ch8.block_count, 1);
        assert!(ch8.text.contains("Chapter overview.") && !ch8.text.contains("@ROM.8.1") && !ch8.text.contains("Book overview."));

        let book_rom = mutations::extract_scoped_script(ref_doc, "ref", "ROM");
        assert_eq!(book_rom.block_count, 1);
        assert!(book_rom.text.contains("Book overview.") && !book_rom.text.contains("Chapter overview.") && !book_rom.text.contains("@ROM.8.1"));

        let mut ref_store = LayerIndexStore::default();
        assert!(ref_store.register_raw(&format!("k:refdoc\n{ref_doc}")));
        assert!(ref_store.register_raw(&format!("k:geneva\n{geneva}")));
        let idx_v1 = ref_store.query_json(
            r#"{"op":"extractScoped","layerKey":"k:refdoc","scopeKind":"ref","scopeRef":"ROM.8.1","includeHeader":false,"includeChainsAndRules":true}"#,
            None,
        );
        assert!(idx_v1.contains("@ROM.8.1") && idx_v1.contains("Union in Christ.") && !idx_v1.contains("@ROM.8.28") && !idx_v1.contains("chain gospel"));
        let idx_ref_merged = ref_store.query_json(
            &format!(
                r#"{{"op":"composeActiveRaw","scopeKind":"ref","scopeRef":"ROM.8.1","order":"canonical","files":[{{"name":"study.leaf","source":{}}},{{"name":"geneva.leaf","layerKey":"k:geneva"}}]}}"#,
                {
                    let mut esc = String::new();
                    push_json_escaped(&mut esc, ref_doc);
                    esc
                }
            ),
            None,
        );
        assert!(idx_ref_merged.contains("Union in Christ.") && idx_ref_merged.contains("Geneva commentary.") && !idx_ref_merged.contains("@ROM.8.28") && !idx_ref_merged.contains("chain gospel"));

        let spliced = mutations::splice_scoped_script(
            ref_doc,
            "ref",
            "ROM.8.28",
            "@ROM.8.28\n  note:\n    Updated providence note.",
        );
        assert!(spliced.contains("Updated providence note.") && spliced.contains("Union in Christ.") && spliced.contains("Chapter overview.") && spliced.contains("chain gospel"));

        // 6. send_artifact_to_leaf preserves original author/source, tags, date, verified & dedupes
        let send_note = mutations::send_artifact_to_leaf(
            personal,
            &SendArtifactRequest {
                kind: "note",
                ref_str: "ROM.8.1",
                text: Some("There is therefore now no condemnation."),
                to: None,
                bidirectional: false,
                rel: None,
                style: None,
                quote: None,
                tr: None,
                tags: vec!["#reformed".into()],
                by: Some("source:john-calvin"),
                date: Some("2026-12-19"),
                verified_by: Some("human:dylan"),
                verified_date: Some("2026-12-19"),
                origin_file: Some("john-calvin.leaf"),
                ..SendArtifactRequest::default()
            },
        );
        assert!(send_note.added);
        let reparsed = parse_document(&send_note.source);
        assert!(
            reparsed.diagnostics.is_empty(),
            "send_artifact_to_leaf must emit zero-diagnostic canonical .leaf: {:?}",
            reparsed.diagnostics
        );
        let sent_notes: Vec<_> = reparsed
            .artifacts
            .iter()
            .filter_map(|a| match a {
                Artifact::Note { ref_str, text, tags, blame, .. }
                    if ref_str == "ROM.8.1" && text.contains("no condemnation") =>
                {
                    Some((tags, blame))
                }
                _ => None,
            })
            .collect();
        assert_eq!(sent_notes.len(), 1);
        assert_eq!(sent_notes[0].1.by, "source:john-calvin");
        assert_eq!(sent_notes[0].1.verified_by.as_deref(), Some("human:dylan"));
        assert!(sent_notes[0].0.contains(&"#reformed".to_string()));
        assert!(sent_notes[0].0.contains(&"#john-calvin".to_string()));

        // Idempotent duplicate send returns added = false
        let dup_send = mutations::send_artifact_to_leaf(
            &send_note.source,
            &SendArtifactRequest {
                kind: "note",
                ref_str: "ROM.8.1",
                text: Some("There is therefore now no condemnation."),
                to: None,
                bidirectional: false,
                rel: None,
                style: None,
                quote: None,
                tr: None,
                tags: vec!["#reformed".into()],
                by: Some("source:john-calvin"),
                date: Some("2026-12-19"),
                verified_by: Some("human:dylan"),
                verified_date: Some("2026-12-19"),
                origin_file: Some("john-calvin.leaf"),
                ..SendArtifactRequest::default()
            },
        );
        assert!(!dup_send.added);
        assert_eq!(dup_send.source, send_note.source);

        // Sending an xref preserves bidirectional arrow, rel, and source attribution
        let send_xref = mutations::send_artifact_to_leaf(
            personal,
            &SendArtifactRequest {
                kind: "xref",
                ref_str: "ROM.8.1",
                text: None,
                to: Some("GAL.5.1"),
                bidirectional: true,
                rel: Some("parallel"),
                style: None,
                quote: None,
                tr: None,
                tags: vec![],
                by: Some("source:tsk"),
                date: None,
                verified_by: None,
                verified_date: None,
                origin_file: Some("tsk.leaf"),
                ..SendArtifactRequest::default()
            },
        );
        assert!(send_xref.added);

        // Sending a curated rule copies it cleanly with source attribution and deduplicates idempotently
        let send_rule = mutations::send_artifact_to_leaf(
            personal,
            &SendArtifactRequest {
                kind: "rule",
                ref_str: "",
                rule_name: Some("Spirit (G4151)"),
                where_expr: Some("ref in ROM and strongs = G4151"),
                style: Some("blue"),
                tags: vec!["#spirit".into()],
                by: Some("source:interleaf"),
                origin_file: Some("romans-spirit-flesh.leaf"),
                ..SendArtifactRequest::default()
            },
        );
        assert!(send_rule.added);
        let reparsed_rule = parse_document(&send_rule.source);
        assert!(
            reparsed_rule.diagnostics.is_empty(),
            "send_artifact_to_leaf(rule) must emit zero-diagnostic canonical .leaf: {:?}",
            reparsed_rule.diagnostics
        );
        assert_eq!(reparsed_rule.rules.len(), 1);
        assert_eq!(reparsed_rule.rules[0].name, "Spirit (G4151)");
        assert_eq!(reparsed_rule.rules[0].blame.by, "source:interleaf");
        assert_eq!(reparsed_rule.rules[0].style.as_deref(), Some("blue"));
        assert_eq!(reparsed_rule.rules[0].tags, vec!["#spirit".to_string()]);
        let dup_rule = mutations::send_artifact_to_leaf(
            &send_rule.source,
            &SendArtifactRequest {
                kind: "rule",
                ref_str: "",
                rule_name: Some("Spirit (G4151)"),
                where_expr: Some("ref in ROM and strongs = G4151"),
                style: Some("blue"),
                tags: vec!["#spirit".into()],
                by: Some("rule:spirit-g4151"),
                origin_file: Some("romans-spirit-flesh.leaf"),
                ..SendArtifactRequest::default()
            },
        );
        assert!(!dup_rule.added);
        assert_eq!(dup_rule.source, send_rule.source);
        let reparsed_xref = parse_document(&send_xref.source);
        assert!(reparsed_xref.diagnostics.is_empty());
        assert!(send_xref.source.contains("xref <-> GAL.5.1 [rel parallel, by source:tsk]"));
    }

    #[cfg(feature = "full")]
    #[test]
    fn has_question_predicate_across_targets_rules_and_edge_cases() {
        // 1. Direct text_has_question edge cases (human questions vs. URLs & uncertainty glosses)
        for yes in [
            "Why does Paul say no condemnation here?",
            "- Contrast slavery with adoption.\n- What keeps us praying like slaves instead of heirs?",
            "Paul asks, \"Who shall separate us from the love of Christ?\"",
            "(Is this really true?)",
            "**Why does Paul wait until v. 15?**",
            "Why does Paul shift in ch. 7? Compare [[ROM.8.1]].",
            "Pourquoi Paul dit-il cela ?",
            "¿Por qué?",
            "なぜですか？",
            "Wait — what??",
        ] {
            assert!(query::text_has_question(yes), "expected question match for: {yes}");
        }
        for no in [
            "Plain margin observation with no question.",
            "Written from Corinth (~57 AD (?)) before visiting Rome.",
            "Written ~57 AD(?) in Corinth.",
            "Possibly written by Apollos [?].",
            "Possibly written by Apollos[?].",
            "Date uncertain ( ? ).",
            "See https://interleaf.bible/?ref=ROM.8&tab=study",
            "Compare example.com/read?v=1&tr=BSB",
            "- ?",
            "???",
        ] {
            assert!(!query::text_has_question(no), "unexpected question match for: {no}");
        }

        // 2. End-to-end query evaluation across notes, artifacts, verses, chapters, and rules
        let src = r#"
title "Romans 8 Study Prep"
v11n eng
by human:dylan

@ROM.8.1
  mark gold "no condemnation"
  note: #romans-study
    - Forensic acquittal shifts Paul out of ch. 7's defeat.
    - Why does Paul open ch. 8 with a courtroom verdict?
  note: #background
    Written from Corinth (~57 AD (?)) — see https://interleaf.bible/?ref=ROM.8.1.

@ROM.8.15
  note: #romans-study
    - What keeps us praying like slaves instead of heirs?
      - Compare [[GAL.4.6]].

@PSA.23.1
  note:
    Shepherd metaphor echoes Ezekiel 34.

rule "Auto-tag study questions" [by human:dylan]
  where kind = note and has question
  tag #question

rule "Highlight verses with study questions" [by human:dylan]
  where has question
  mark blue #study-q
"#;
        let doc = parse_document(src);
        assert!(doc.diagnostics.is_empty(), "unexpected diagnostics: {:?}", doc.diagnostics);

        assert!(validate_where_expr("has question").is_ok());
        assert!(validate_where_expr("has no question").is_ok());
        assert!(validate_where_expr("not has question").is_ok());

        // Targetless shorthand lift
        assert_eq!(lift_query("has question").as_deref(), Some("notes where has question"));
        assert_eq!(
            lift_query("ref in ROM.8 and has question").as_deref(),
            Some("notes where ref in ROM.8 and has question")
        );
        assert_eq!(lift_query("has no question").as_deref(), Some("notes where has no question"));

        // notes target: evaluates per-note (distinguishes the two notes on @ROM.8.1!)
        let q_notes = evaluate_query("notes where has question", &doc);
        assert!(q_notes.ok && q_notes.items.len() == 2);
        assert_eq!(q_notes.items[0].ref_str, "ROM.8.1");
        assert_eq!(q_notes.items[1].ref_str, "ROM.8.15");

        let non_q_rom8 = evaluate_query("notes where ref in ROM.8 and has no question", &doc);
        assert!(non_q_rom8.ok && non_q_rom8.items.len() == 1);
        assert_eq!(non_q_rom8.items[0].ref_str, "ROM.8.1");
        assert!(non_q_rom8.items[0].snippet.contains("57 AD"));

        let not_has_q = evaluate_query("notes where not has question", &doc);
        assert!(not_has_q.ok && not_has_q.items.len() == 2);

        // artifacts target: returns ONLY notes containing questions (not the mark on ROM.8.1)
        let q_arts = evaluate_query("artifacts where has question", &doc);
        assert!(q_arts.ok && q_arts.items.len() == 2);
        assert!(q_arts.items.iter().all(|i| i.kind == "note"));

        // chapters target: O(1) DocRefIndex lookup
        let q_chaps = evaluate_query("chapters where ref in ROM and has question", &doc);
        assert!(q_chaps.ok && q_chaps.items.len() == 1 && q_chaps.items[0].ref_str == "ROM.8");
        let no_q_chaps = evaluate_query("chapters where ref in ROM and has no question", &doc);
        assert!(no_q_chaps.ok && no_q_chaps.items.len() == 15);

        // verses target + computed mark rule
        let corpus = vec![
            CorpusVerse::simple("ROM.8.1".into(), "There is therefore now no condemnation.".into()),
            CorpusVerse::simple("ROM.8.2".into(), "The law of the Spirit of life.".into()),
            CorpusVerse::simple("ROM.8.15".into(), "You received a Spirit of adoption.".into()),
            CorpusVerse::simple("PSA.23.1".into(), "The LORD is my shepherd.".into()),
        ];
        let q_verses = evaluate_query_with_corpus("verses where has question", &doc, Some(&corpus));
        assert!(q_verses.ok && q_verses.items.len() == 2);
        assert_eq!(q_verses.items[0].ref_str, "ROM.8.1");
        assert_eq!(q_verses.items[1].ref_str, "ROM.8.15");

        let index = CorpusIndex::from_verses(corpus);
        let computed_marks = evaluate_rules_with_corpus(&doc, "BSB", Some(&index));
        assert_eq!(computed_marks.len(), 2);
        assert_eq!(computed_marks[0].ref_str, "ROM.8.1");
        assert_eq!(computed_marks[1].ref_str, "ROM.8.15");

        // tag rule using `has question`
        let tagged_q = evaluate_query("notes where tag = #question", &doc);
        assert!(tagged_q.ok && tagged_q.items.len() == 2);

        // IntelliSense completion offers `question` after `has ` and `has no `
        let res_has = complete_leaf(&IntelliSenseRequest {
            mode: IntelliSenseMode::Query,
            text: "notes where has q".into(),
            cursor_utf16: 17,
            active_actor: "human:dylan".into(),
            ..IntelliSenseRequest::default()
        });
        assert!(res_has.items.iter().any(|i| i.label == "question"));
        let res_has_no = complete_leaf(&IntelliSenseRequest {
            mode: IntelliSenseMode::Query,
            text: "notes where has no q".into(),
            cursor_utf16: 20,
            active_actor: "human:dylan".into(),
            ..IntelliSenseRequest::default()
        });
        assert!(res_has_no.items.iter().any(|i| i.label == "question"));
    }

    #[cfg(feature = "full")]
    #[test]
    fn structured_ops_preserve_comments_order_and_proposed_via_items() {
        let src = concat!(
            "# Top header comment\n",
            "title \"My Study\"\n",
            "v11n eng\n",
            "by human:dylan\n",
            "date 2026-10-01\n\n",
            "# Favorite section comment\n",
            "@ISA.52.13-53.2\n",
            "  mark gold #servant # inline note\n\n",
            "@4MA.1.1-3\n",
            "  note: #deuterocanon\n",
            "    Reason over passions.\n\n",
            "@ROM.8.1\n",
            "  mark blue \"no condemnation\" [tr BSB]\n",
            "  note: #capture [by human:dylan, via tool:capture, date 2026-10-01]\n",
            "    Handwritten margin note.\n",
        );

        let payload = concat!(
            "{\"op\":\"applyStructuredOps\",\"actor\":\"human:dylan\",\"todayIso\":\"2026-10-02\",\"source\":",
            "\"# Top header comment\\ntitle \\\"My Study\\\"\\nv11n eng\\nby human:dylan\\ndate 2026-10-01\\n\\n# Favorite section comment\\n@ISA.52.13-53.2\\n  mark gold #servant # inline note\\n\\n@4MA.1.1-3\\n  note: #deuterocanon\\n    Reason over passions.\\n\\n@ROM.8.1\\n  mark blue \\\"no condemnation\\\" [tr BSB]\\n  note: #capture [by human:dylan, via tool:capture, date 2026-10-01]\\n    Handwritten margin note.\\n\",",
            "\"ops\":[",
            "{\"op\":\"library.rename\",\"name\":\"Romans & Isaiah\"},",
            "{\"op\":\"mark.set\",\"refs\":[\"ISA.52.13-53.2\"],\"style\":\"green\"},",
            "{\"op\":\"mark.remove\",\"refs\":[\"ISA.52.15\"]},",
            "{\"op\":\"note.set\",\"ref\":\"ROM.8.1\",\"text\":\"Verified personal note.\",\"tags\":[\"#Study/Rom:8\"]},",
            "{\"op\":\"read.set\",\"refs\":[\"ROM.8\"],\"plan\":\"Year Plan\"},",
            "{\"op\":\"xref.add\",\"from\":\"ROM.8.1\",\"to\":\"ISA.53.5\",\"bidirectional\":true,\"rel\":\"fulfills\"}",
            "]}"
        );
        let raw_out = apply_mutation_json(payload);
        let parsed_out = parse_json(&raw_out).expect("valid JSON");
        assert_eq!(parsed_out.get("error").and_then(JsonVal::as_str), None);
        assert_eq!(parsed_out.get("changed").and_then(JsonVal::as_bool), Some(true));
        assert_eq!(
            parsed_out.get("libraryName").and_then(JsonVal::as_str),
            Some("Romans & Isaiah")
        );
        let next = parsed_out.get("source").and_then(JsonVal::as_str).unwrap();
        let doc = parse_document(next);
        assert!(
            doc.diagnostics.iter().all(|d| d.severity != "error"),
            "unexpected errors: {:?}\n{}",
            doc.diagnostics,
            next
        );
        assert!(next.contains("# Top header comment"), "lost top comment:\n{next}");
        assert!(next.contains("# Favorite section comment"), "lost section comment:\n{next}");
        assert!(next.contains("title \"Romans & Isaiah\""), "title not updated:\n{next}");
        assert!(next.contains("@4MA.1.1-3"), "lost DC block:\n{next}");
        assert!(next.contains("via tool:capture"), "lost proposed capture note:\n{next}");
        assert!(next.contains("Handwritten margin note."), "lost capture note text:\n{next}");
        assert!(next.contains("Verified personal note."), "missing new note:\n{next}");
        assert!(next.contains("#study-rom-8"), "tag not normalized:\n{next}");
        assert!(next.contains("mark blue \"no condemnation\""), "phrase mark clobbered:\n{next}");
        assert!(next.contains("@ISA.52.13\n  mark green #servant"), "split range missing 52.13:\n{next}");
        assert!(next.contains("@ISA.52.14\n  mark green #servant"), "split range missing 52.14:\n{next}");
        assert!(!next.contains("@ISA.52.15"), "52.15 should be removed:\n{next}");
        assert!(next.contains("@ISA.53.1\n  mark green #servant"), "split range missing 53.1:\n{next}");
        assert!(next.contains("@ISA.53.2\n  mark green #servant"), "split range missing 53.2:\n{next}");
        assert!(next.contains("xref <-> ISA.53.5"), "missing xref:\n{next}");
        assert!(next.contains("read 2026-10-02 [plan \"Year Plan\"]"), "missing read:\n{next}");

        // Invalid ref returns structured error without modifying document
        let bad = parse_json(&apply_mutation_json(
            "{\"op\":\"applyStructuredOps\",\"source\":\"by human:dylan\\n\",\"ops\":[{\"op\":\"mark.set\",\"refs\":[\"MAT.99.1\"],\"style\":\"gold\"}]}",
        ))
        .unwrap();
        assert!(bad.get("error").and_then(JsonVal::as_str).is_some());
        assert_eq!(bad.get("changed").and_then(JsonVal::as_bool), Some(false));

        // Original comments preserved when replacing a mark in-place
        let inline_out = parse_json(&apply_mutation_json(&format!(
            "{{\"op\":\"applyStructuredOps\",\"actor\":\"human:dylan\",\"todayIso\":\"2026-10-01\",\"source\":{},\"ops\":[{{\"op\":\"mark.set\",\"refs\":[\"ISA.52.13-53.2\"],\"style\":\"blue\"}}]}}",
            {
                let mut s = String::new();
                push_json_escaped(&mut s, src);
                s
            }
        )))
        .unwrap();
        let inline_src = inline_out.get("source").and_then(JsonVal::as_str).unwrap();
        assert!(inline_src.contains("mark blue #servant # inline note"), "inline comment lost:\n{inline_src}");
    }

    #[cfg(feature = "full")]
    #[test]
    fn red_team_p0_blame_proposal_workspace_and_query_lockdown() {
        // 1. Illegal [verified ai:...] & malformed by/via fail CLOSED to "proposed" + emit E005/E003/E002.
        let p_bad_ver = parse_document(
            "by ai:claude-sonnet\n@ROM.8.1\n  mark blue \"no condemnation\" [verified ai:gemini-4-neon, status verified]\n",
        );
        assert!(p_bad_ver.diagnostics.iter().any(|d| d.code == "E005"));
        assert!(p_bad_ver.diagnostics.iter().any(|d| d.code == "E003"));
        let Artifact::Mark { blame, .. } = &p_bad_ver.artifacts[0] else {
            panic!("expected mark");
        };
        assert_eq!(blame.status, "proposed", "illegal AI verifier must fail closed");

        let p_bad_by = parse_document("by human:dylan\n@ROM.8.1\n  mark gold [by ai:bad/id]\n");
        assert!(p_bad_by.diagnostics.iter().any(|d| d.code == "E002"));
        let Artifact::Mark { blame: b_by, .. } = &p_bad_by.artifacts[0] else {
            panic!("expected mark");
        };
        assert_eq!(b_by.status, "proposed", "invalid by actor must fail closed");

        let p_bad_via = parse_document("by human:dylan\n@ROM.8.1\n  mark gold [via tool:bad/id]\n");
        assert!(p_bad_via.diagnostics.iter().any(|d| d.code == "E002"));
        let Artifact::Mark { blame: b_via, .. } = &p_bad_via.artifacts[0] else {
            panic!("expected mark");
        };
        assert_eq!(b_via.status, "proposed", "invalid via actor must fail closed");

        // 2. Top-level `status verified` before `by tool:capture` or `by ai:*` emits E003.
        let p_hdr_order = parse_document("status verified\nby tool:capture\n@ROM.8.1\n  mark gold\n");
        assert!(p_hdr_order.diagnostics.iter().any(|d| d.code == "E003"));

        // 3. workspace.rs grouping never collapses human xrefs/reads with `via` or `extra_meta` lines.
        let grp_src = "by human:dylan\n@ROM.8.1\n  xref -> ROM.5.1\n  xref -> ISA.53.5 [via ai:gemini-4-neon, custom y]\n  read 2026-12-19\n  read 2026-12-20 [via tool:capture]\n";
        let ordered = order_document(grp_src, OrderMode::Canonical);
        assert!(ordered.contains("xref -> ROM.5.1\n"), "human xref must stay separate:\n{ordered}");
        assert!(ordered.contains("via ai:gemini-4-neon"), "via must survive order_document:\n{ordered}");
        assert!(ordered.contains("custom y"), "extra_meta must survive order_document:\n{ordered}");
        assert!(ordered.contains("read 2026-12-19\n"), "human read must stay separate:\n{ordered}");
        assert!(ordered.contains("read 2026-12-20 [via tool:capture]"), "via read must stay separate:\n{ordered}");

        // 4. merge_blame never demotes a verified direct human mark with a `via` proposed duplicate.
        let direct_src = "by human:dylan\n@ROM.8.1\n  mark gold\n";
        let capture_src = "by human:dylan\n@ROM.8.1\n  mark gold [via tool:capture]\n";
        let merged = merge_leaf_for_sync(direct_src, capture_src, None);
        let merged_doc = parse_document(&merged.merged);
        let Artifact::Mark { blame: mb, .. } = &merged_doc.artifacts[0] else {
            panic!("expected mark");
        };
        assert_eq!(mb.status, "verified", "direct human mark must not be demoted:\n{}", merged.merged);
        assert_eq!(mb.via, None, "direct human mark must not inherit unverified via:\n{}", merged.merged);

        // 5. Unverified AI/tool tag rules never pollute trusted human notes; verified tag rules do.
        let rule_doc = parse_document(
            "by human:dylan\n@ROM.8.1\n  note: #grace\n    No condemnation.\n\nrule \"AI Unverified\" [by ai:claude]\n  where ref in ROM.8\n  tag #ai-leak\n\nrule \"AI Verified\" [by ai:claude, verified human:dylan 2026-12-20]\n  where ref in ROM.8\n  tag #verified-tag\n",
        );
        let applied = apply_tag_rules(&rule_doc);
        let Artifact::Note { tags, .. } = &applied.artifacts[0] else {
            panic!("expected note");
        };
        assert!(!tags.iter().any(|t| t == "#ai-leak"), "unverified tag rule leaked onto human note: {tags:?}");
        assert!(tags.iter().any(|t| t == "#verified-tag"), "verified tag rule did not apply: {tags:?}");

        // 6. Query engine: actor = tool, order by via, has ai matches via ai:*, has unverified scoped per artifact.
        let q_doc = parse_document(
            "by human:dylan\n@ROM.8.1\n  note: #trusted\n    Human note.\n  mark gold [by tool:capture]\n  mark blue [via ai:gemini]\n",
        );
        let q_tool = evaluate_query("artifacts where actor = tool", &q_doc);
        assert!(q_tool.ok && q_tool.items.len() == 1, "actor = tool failed: {:?}", q_tool.error);
        let q_via_ord = evaluate_query("artifacts where ref in ROM.8 order by via", &q_doc);
        assert!(q_via_ord.ok && q_via_ord.items.len() == 3, "order by via failed: {:?}", q_via_ord.error);
        let q_has_ai = evaluate_query("artifacts where has ai", &q_doc);
        assert!(q_has_ai.ok && q_has_ai.items.len() == 1, "has ai should match only via ai:* artifact: {:?}", q_has_ai.items);
        let q_unver = evaluate_query("notes where has unverified", &q_doc);
        assert!(q_unver.ok && q_unver.items.is_empty(), "verified note must not match has unverified via sibling mark: {:?}", q_unver.items);

        // 7. Single-source validate_proposal_fragment covers artifacts, chains, rules, tool:, and via.
        assert!(validate_proposal_fragment("by ai:claude\n@ROM.8.1\n  mark gold\n").ok);
        assert!(validate_proposal_fragment("by tool:capture\n@ROM.8.1\n  mark gold\n").ok);
        assert!(validate_proposal_fragment("by human:dylan\n@ROM.8.1\n  note: [via tool:capture]\n    OCR margin note.\n").ok);
        assert!(!validate_proposal_fragment("by human:dylan\n@ROM.8.1\n  mark gold\n").ok);
        assert!(!validate_proposal_fragment("by ai:claude\n@ROM.8.1\n  mark gold [verified human:dylan 2026-12-20]\n").ok);
        let forged_chain = validate_proposal_fragment(
            "by ai:claude\nchain \"Forged\" [by human:dylan, verified human:dylan 2026-12-20]\n  GEN.3.15 -> ROM.8.1\n",
        );
        assert!(!forged_chain.ok && forged_chain.kind == "forbidden_actor");
        let forged_rule = validate_proposal_fragment(
            "by ai:claude\nrule \"Forged\" [by human:dylan]\n  where ref in ROM.8\n  mark gold\n",
        );
        assert!(!forged_rule.ok && forged_rule.kind == "forbidden_actor");
    }

    #[cfg(feature = "full")]
    #[test]
    fn red_team_p1_parser_refs_mutations_merge_atlas_and_query() {
        // 1. Quote-state-aware smart quotes (BSB ROM.8.15) & plan escaping & invalid rel/tr preservation.
        let bsb_src = "title \"Paul’s “No Condemnation” Gospel\"\nby human:dylan\n\n@ROM.8.15\n  mark underline \"by whom we cry, “Abba! Father!”\"\n  read 2026-12-19 [plan \"Read \\\"Romans\\\"\", rel bogus, tr x]\n";
        let p_bsb = parse_document(bsb_src);
        assert!(
            p_bsb.diagnostics.iter().all(|d| d.severity != "error"),
            "interior smart quotes / escaped plan must parse without errors: {:?}",
            p_bsb.diagnostics
        );
        let fmt_bsb = format_document(bsb_src);
        assert_eq!(format_document(&fmt_bsb), fmt_bsb, "formatter must be idempotent");
        assert!(fmt_bsb.contains("plan \"Read \\\"Romans\\\"\""), "plan quote not escaped:\n{fmt_bsb}");
        assert!(fmt_bsb.contains("rel bogus") && fmt_bsb.contains("tr x"), "invalid meta rewritten:\n{fmt_bsb}");
        assert!(!fmt_bsb.contains("unknown rel") && !fmt_bsb.contains("invalid tr"), "prose leaked into meta:\n{fmt_bsb}");

        // 2. Tabs vs spaces & inline comments & escaped \\" & [ratio 1/2] # comment.
        let tab_src = "by human:dylan\n@ROM.8.1\n\tnote:\n\t\tBody\n  mark gold \"path\\\\\" # keep [status verified]\n  mark blue [ratio 1/2] # trailing\n";
        let p_tab = parse_document(tab_src);
        assert_eq!(p_tab.artifacts.len(), 3, "tab-indented note must not swallow sibling marks: {:?}", p_tab.artifacts);
        let fmt_tab = format_document(tab_src);
        assert!(fmt_tab.contains("# keep [status verified]"), "inline comment bracket mutated:\n{fmt_tab}");
        assert!(fmt_tab.contains("[ratio 1/2] # trailing"), "unquoted / broke comment:\n{fmt_tab}");

        // 3. Single-chapter refs, Esth alias, Psalm 151 round-trip, ROM.8-8.4 rejection, nested [[...]].
        assert_eq!(parse_ref("Jude 5").map(|r| r.canonical), Some("JUD.1.5".into()));
        assert_eq!(parse_ref("Jude 24-25").map(|r| r.canonical), Some("JUD.1.24-25".into()));
        assert_eq!(parse_ref("Phlm 1-5").map(|r| r.canonical), Some("PHM.1.1-5".into()));
        assert_eq!(parse_ref("Obad 3").map(|r| r.canonical), Some("OBA.1.3".into()));
        assert_eq!(parse_ref("2 John 6").map(|r| r.canonical), Some("2JN.1.6".into()));
        assert_eq!(parse_ref("3 John 4").map(|r| r.canonical), Some("3JN.1.4".into()));
        assert_eq!(parse_ref("JUD.1").map(|r| r.canonical), Some("JUD.1".into()));
        assert_eq!(parse_ref("Esth 4:14").map(|r| r.canonical), Some("EST.4.14".into()));
        assert_eq!(parse_ref(&human_ref_label("PS2.1.1")).map(|r| r.canonical), Some("PS2.1.1".into()));
        assert!(parse_ref("ROM.8-8.4").is_none(), "mixed chapter-to-verse range must reject");
        assert_eq!(extract_inline_refs("[[[ROM.8.1]]]"), vec!["ROM.8.1".to_string()]);
        assert_eq!(extract_inline_refs("[[draft and [[ROM.8.1]]"), vec!["ROM.8.1".to_string()]);

        // 4. Inline # comments & quoted commas in verify_line, update_note_lines, batch_apply_lines, delete_lines.
        let mut_src = "by human:dylan\n\n@GEN.1.1\n  mark gold\n\n@ROM.8.1\n  mark blue\n\n  note: #grace [by ai:claude, via tool:capture, plan \"Daily, verified plan\"] # review\n    Draft note.\n";
        let verified = verify_line(mut_src, 9, "human:dylan", "2026-12-20");
        assert!(verified.contains("plan \"Daily, verified plan\", verified human:dylan 2026-12-20] # review"), "verify_line mangled comment/comma:\n{verified}");
        let edited_note = update_note_lines(mut_src, 9, 10, "Edited body.");
        assert!(edited_note.contains("[by ai:claude, via tool:capture, plan \"Daily, verified plan\"] # review"), "update_note_lines lost meta/comment:\n{edited_note}");
        let del_mark = delete_lines(mut_src, 7, 7);
        assert!(del_mark.contains("@ROM.8.1"), "delete_lines must not delete @ROM.8.1 when blank line separates child:\n{del_mark}");

        // 5. LeafSpanIndex indexes all chapters of @ROM.5-8.
        let span_src = "by human:dylan\n\n@ROM.5-8\n  note:\n    Justification.\n";
        let span_idx = LeafSpanIndex::build(span_src.to_string());
        let ch7 = span_idx.extract_scoped("chapter", "ROM.7", false, false);
        assert!(ch7.text.contains("Justification."), "LeafSpanIndex missed chapter 7 of @ROM.5-8:\n{}", ch7.text);

        // 6. 3-way sync merge defers on local parse error & preserves unrelated notes (no len==1 bypass).
        let base_s = "by human:dylan\n\n@ROM.8.1\n  note: #a\n    First distinct theological reflection on justification.\n";
        let remote_s = "by human:dylan\n\n@ROM.8.1\n  note: #a\n    First distinct theological reflection on justification.\n\n@JHN.3.16\n  mark gold\n";
        let broken_local = "by human:dylan\n\n@ROM.8.99\n  mark gold\n";
        let sync_err = merge_leaf_for_sync(broken_local, remote_s, Some(base_s));
        assert_eq!(sync_err.strategy, "local-parse-error-deferred");
        assert_eq!(sync_err.merged, broken_local);

        // 7. Query engine: ref in Wisdom, curly apostrophe text contains & word =, verified ~ "on", file = path/a.leaf.
        let corpus = vec![
            CorpusVerse { ref_str: "PSA.23.1".into(), text: "The LORD is my shepherd.".into(), translations: Default::default(), strongs: vec![], entities: vec![] },
            CorpusVerse { ref_str: "ROM.8.33".into(), text: "Who will bring any charge against God’s elect?".into(), translations: Default::default(), strongs: vec![], entities: vec![] },
        ];
        let q_doc = parse_document("by human:dylan\n@ROM.8.1\n  mark gold [by ai:claude]\n");
        let q_wis = evaluate_query_with_corpus("verses where ref in Wisdom", &q_doc, Some(&corpus));
        assert!(q_wis.ok && q_wis.items.len() == 1 && q_wis.items[0].ref_str == "PSA.23.1", "ref in Wisdom failed: {:?}", q_wis.items);
        let q_ch_wis = evaluate_query("chapters where ref in Wisdom", &q_doc);
        assert!(q_ch_wis.ok && q_ch_wis.items.iter().any(|i| i.ref_str == "PSA.23") && !q_ch_wis.items.iter().any(|i| i.ref_str.starts_with("WIS.")), "chapters ref in Wisdom collided with WIS");
        let q_apos = evaluate_query_with_corpus("verses where ref in ROM.8 and text contains \"God's\"", &q_doc, Some(&corpus));
        assert!(q_apos.ok && q_apos.items.len() == 1, "curly apostrophe text contains failed");
        let q_word_s = evaluate_query_with_corpus("verses where word = \"s\"", &q_doc, Some(&corpus));
        assert!(q_word_s.ok && q_word_s.items.is_empty(), "word = s must not match God's");
        let q_word_gods = evaluate_query_with_corpus("verses where word = \"God's\"", &q_doc, Some(&corpus));
        assert!(q_word_gods.ok && q_word_gods.items.len() == 1, "word = God's must match God’s");
        let q_ver_on = evaluate_query("marks where verified ~ \"on\"", &q_doc);
        assert!(q_ver_on.ok && q_ver_on.items.is_empty(), "verified ~ on must not match literal 'none'");
        let q_file = parse_top_level_query("notes where file = notes/romans.leaf order by ref");
        assert!(q_file.is_ok() && q_file.as_ref().unwrap().order_by.as_ref().map(|o| o.field.as_str()) == Some("ref"), "unquoted / broke order by: {q_file:?}");

        // 8. Atlas handles @REF # comment, via tool:capture (proposed), and AI note [[REF]] provenance.
        let atlas_src = "by human:dylan\n\n@ROM.8.1 # key passage\n  note: [via tool:capture]\n    See [[ISA.53.5]].\n";
        let atlas_json = build_leaf_atlas_json(atlas_src, 60);
        assert!(atlas_json.contains("ROM.8.1") && atlas_json.contains("ISA.53.5"), "atlas dropped @REF # comment: {atlas_json}");
        assert!(atlas_json.contains("\"p\":\"a\""), "atlas should mark unverified via tool:capture as proposed 'a': {atlas_json}");
    }

    #[cfg(feature = "full")]
    #[test]
    fn spaced_and_named_actors_roundtrip_and_invariants() {
        // 1. Canonical quoted named actors across header, inline by, verified, chain, and rule
        let src = concat!(
            "title \"Romans 8 — Family Study\"\n",
            "v11n eng\n",
            "by human:\"Dylan Shade\"\n",
            "date 2026-12-20\n\n",
            "@ROM.8.1\n",
            "  mark blue \"no condemnation\" #justification [tr BSB]\n",
            "  xref -> ISA.53.5 [rel fulfills, by ai:claude-sonnet-4, verified human:\"Dylan Shade\" 2026-12-20]\n",
            "  note: #grace [by source:\"Lewis, C. S.\", date 2026-12-19]\n",
            "    Grace does not annul justice.\n",
            "  note: [by group:\"Men's Thursday\"]\n",
            "    Discussed with Søren's reading.\n\n",
            "chain \"Seed\" [rel fulfills, by human:\"Grandpa Joe\"]\n",
            "  GEN.3.15 -> ROM.8.3\n"
        );
        let parsed = parse_document(src);
        assert!(parsed.diagnostics.is_empty(), "expected zero diagnostics: {:?}", parsed.diagnostics);
        assert_eq!(parsed.header.by.as_deref(), Some("human:Dylan Shade"));
        assert_eq!(parsed.artifacts.len(), 5); // mark, xref, 2 notes, 1 chain xref
        if let Artifact::Xref { blame, .. } = &parsed.artifacts[1] {
            assert_eq!(blame.by, "ai:claude-sonnet-4");
            assert_eq!(blame.status, "verified");
            assert_eq!(blame.verified_by.as_deref(), Some("human:Dylan Shade"));
            assert_eq!(blame.verified_date.as_deref(), Some("2026-12-20"));
        } else {
            panic!("expected xref");
        }
        if let Artifact::Note { blame, .. } = &parsed.artifacts[2] {
            assert_eq!(blame.by, "source:Lewis, C. S.");
            assert_eq!(blame.actor_kind, ActorKind::Source);
        } else {
            panic!("expected source note");
        }
        if let Artifact::Note { blame, .. } = &parsed.artifacts[3] {
            assert_eq!(blame.by, "group:Men's Thursday");
            assert_eq!(blame.actor_kind, ActorKind::Group);
        } else {
            panic!("expected group note");
        }
        assert_eq!(parsed.chains[0].blame.by, "human:Grandpa Joe");

        // 2. Formatting and serialization are idempotent and preserve canonical quoting
        let fmt1 = format_document(src);
        let fmt2 = format_document(&fmt1);
        assert_eq!(fmt1, fmt2, "format_document must be idempotent for spaced actors");
        assert!(fmt1.contains("by human:\"Dylan Shade\""));
        assert!(fmt1.contains("verified human:\"Dylan Shade\" 2026-12-20"));
        assert!(fmt1.contains("by source:\"Lewis, C. S.\""));

        let ordered = order_document(src, OrderMode::Canonical);
        assert_eq!(ordered, order_document(&ordered, OrderMode::Canonical));
        assert!(ordered.contains("by human:\"Dylan Shade\""));
        assert!(ordered.contains("by source:\"Lewis, C. S.\""));

        // 3. Lenient unquoted top-level/bracket `by` and outer-quoted `"human:Dylan Shade"` normalize via fmt
        let lenient = "by human:Dylan Shade\n@ROM.8.1\n  mark gold [by \"source:C. S. Lewis\"]\n  xref -> ISA.53.5 [by ai:claude, verified \"human:Dylan Shade\" 2026-12-20]\n";
        let p_len = parse_document(lenient);
        assert!(p_len.diagnostics.is_empty(), "lenient spaced actors failed: {:?}", p_len.diagnostics);
        assert_eq!(p_len.header.by.as_deref(), Some("human:Dylan Shade"));
        let fmt_len = format_document(lenient);
        assert!(fmt_len.contains("by human:\"Dylan Shade\"\n"), "fmt should quote header:\n{fmt_len}");
        assert!(fmt_len.contains("[by source:\"C. S. Lewis\"]"), "fmt should normalize outer quotes:\n{fmt_len}");
        assert!(fmt_len.contains("verified human:\"Dylan Shade\" 2026-12-20"), "fmt should normalize verified:\n{fmt_len}");
        assert_eq!(fmt_len, format_document(&fmt_len));

        // 4. Ambiguity & red-team boundaries stay strictly locked down
        // Unquoted spaces in `verified` must NOT swallow a bad date into a surname
        let bad_ver = parse_document("by ai:claude\n@ROM.8.1\n  mark gold [verified human:Dylan Shade 2026-12-20]\n");
        assert!(bad_ver.diagnostics.iter().any(|d| d.code == "W004"), "unquoted spaced verified must warn W004: {:?}", bad_ver.diagnostics);
        if let Artifact::Mark { blame, .. } = &bad_ver.artifacts[0] {
            assert_eq!(blame.status, "proposed", "malformed verified must fail closed to proposed");
        }
        // AI & tool actors still forbid spaces and slashes
        let bad_ai = parse_document("by human:dylan\n@ROM.8.1\n  mark gold [by ai:\"claude 4\"]\n");
        assert!(bad_ai.diagnostics.iter().any(|d| d.code == "E002"), "AI actor with space must emit E002");
        let bad_slash = parse_document("by human:\"bad/name\"\n@ROM.8.1\n  mark gold\n");
        assert!(bad_slash.diagnostics.iter().any(|d| d.code == "E002"), "human actor with slash must emit E002");

        // 5. Query engine matches both `human:"Dylan Shade"` and `"human:Dylan Shade"` and wildcards
        let q1 = evaluate_query("artifacts where by = human:\"Dylan Shade\"", &parsed);
        assert!(q1.ok && q1.items.len() == 1, "by = human:\"Dylan Shade\" failed: {:?}", q1.error);
        let q2 = evaluate_query("artifacts where by = \"human:Dylan Shade\"", &parsed);
        assert!(q2.ok && q2.items.len() == 1, "by = \"human:Dylan Shade\" failed: {:?}", q2.error);
        let q3 = evaluate_query("artifacts where verified = human:\"Dylan Shade\"", &parsed);
        assert!(q3.ok && q3.items.len() == 1, "verified = human:\"Dylan Shade\" failed: {:?}", q3.error);
        let q4 = evaluate_query("notes where by in (source:\"Lewis, C. S.\", group:\"Men's Thursday\")", &parsed);
        assert!(q4.ok && q4.items.len() == 2, "by in (...) with comma/apostrophe failed: {:?} len={}", q4.error, q4.items.len());
        let q5 = evaluate_query("artifacts where by = human:\"Dylan Shade\" order by ref asc", &parsed);
        assert!(q5.ok && q5.items.len() == 1, "spaced actor before order by failed: {:?}", q5.error);

        // 6. Mutations: sanitize_author_slug, heirloom update_human_header_actor, verify_line, apply_gui_mark
        assert_eq!(sanitize_author_slug("  Dylan   Shade  "), "Dylan Shade");
        assert_eq!(sanitize_author_slug("human:\"Dylan Shade\""), "Dylan Shade");
        assert_eq!(sanitize_author_slug("Flannery O'Connor"), "Flannery O'Connor");
        assert_eq!(sanitize_author_slug("Søren Kierkegaard"), "Søren Kierkegaard");
        assert_eq!(sanitize_author_slug("dylan"), "dylan");
        assert_eq!(sanitize_author_slug("   ---   "), "");

        let dad_study = "by human:\"Grandpa Joe\"\n\n@ROM.8.1\n  mark gold\n";
        let inherited = update_human_header_actor(dad_study, "human:Dylan Shade");
        assert!(inherited.starts_with("by human:\"Dylan Shade\"\n"), "header not quoted:\n{inherited}");
        assert!(inherited.contains("[by human:\"Grandpa Joe\"]"), "heirloom stamp missing quotes:\n{inherited}");
        let p_inh = parse_document(&inherited);
        assert!(p_inh.diagnostics.is_empty(), "inherited spaced study had errors: {:?}", p_inh.diagnostics);

        let renamed = update_document_title(
            "title \"Old\" # series\nv11n eng\nby human:dylan\n\n@ROM.8.1\n  mark gold\n",
            "Paul's \"Grace\" \\ Peace",
        );
        let renamed_doc = parse_document(&renamed);
        assert!(renamed_doc.diagnostics.is_empty(), "update_document_title errors: {:?}", renamed_doc.diagnostics);
        assert_eq!(renamed_doc.header.title.as_deref(), Some("Paul's \"Grace\" \\ Peace"));
        assert!(renamed.contains("# series"));

        let inserted = update_document_title("@ROM.8.1\n  mark gold\n", "Romans Study");
        assert!(inserted.starts_with("title \"Romans Study\"\n\n@ROM.8.1"));
        assert_eq!(parse_document(&inserted).header.title.as_deref(), Some("Romans Study"));

        let cleared = update_document_title(&inserted, "   ");
        assert_eq!(parse_document(&cleared).header.title, None);

        let via_json = apply_mutation_json(
            r#"{"op":"updateDocumentTitle","source":"v11n eng\nby human:dylan\n","title":"Sermon Prep"}"#,
        );
        assert_eq!(parse_document(&via_json).header.title.as_deref(), Some("Sermon Prep"));

        let ai_doc = "by human:\"Dylan Shade\"\n\n@ROM.8.1\n  xref -> ISA.53.5 [by ai:claude-sonnet-4]\n";
        let verified = verify_line(ai_doc, 4, "human:Dylan Shade", "2026-12-20");
        assert!(verified.contains("verified human:\"Dylan Shade\" 2026-12-20"), "verify_line failed:\n{verified}");
        assert!(parse_document(&verified).diagnostics.is_empty());

        let marked = apply_gui_mark_dated(ai_doc, "ROM.8.2", "gold", "human:Pastor Mark", Some("2026-12-20"));
        assert!(marked.contains("[by human:\"Pastor Mark\", date 2026-12-20]"), "apply_gui_mark failed:\n{marked}");
        assert!(parse_document(&marked).diagnostics.is_empty());

        // 7. Atlas recognizes quoted human actor & verification provenance
        let atlas_json = build_leaf_atlas_json(src, 60);
        assert!(atlas_json.contains("Dylan Shade") && atlas_json.contains("\"p\":\"h\""), "atlas missed spaced actor: {atlas_json}");
    }

    #[cfg(feature = "full")]
    #[test]
    fn slice_leaf_for_share_isolates_tags_strips_drafts_and_guards_corpus() {
        let src = r#"title "Personal Study"
v11n eng
by human:"Pastor Mark"
date 2026-12-21

@ROM.8.28
  mark gold #romans-2027
  note: #romans-2027
    God works all things together for the good of those who love him.
  note: #prayer
    Private prayer request that must never leak to church live link.

@JHN.3.16
  note: #devotional
    Private devotional note in another book.

:::
Unfinished private draft scratchpad
:::
"#;

        // 1. Tag slice on shared verse emits ONLY #romans-2027, zero #prayer leak, zero drafts
        let tag_slice = slice_leaf_for_share(src, "query", "#romans-2027", Some("Romans — Spring 2027"), true, None);
        assert!(tag_slice.ok, "tag slice failed: {:?}", tag_slice.error);
        assert_eq!(tag_slice.title, "Romans — Spring 2027");
        assert_eq!(tag_slice.artifact_count, 2);
        assert_eq!(tag_slice.book_count, 1);
        assert!(tag_slice.leaf_source.contains("title \"Romans — Spring 2027\""));
        assert!(tag_slice.leaf_source.contains("God works all things together"));
        assert!(!tag_slice.leaf_source.contains("Private prayer request"), "private #prayer leaked:\n{}", tag_slice.leaf_source);
        assert!(!tag_slice.leaf_source.contains("Private devotional"), "other book leaked:\n{}", tag_slice.leaf_source);
        assert!(!tag_slice.leaf_source.contains("Unfinished private draft"), "draft block leaked:\n{}", tag_slice.leaf_source);
        assert!(parse_document(&tag_slice.leaf_source).diagnostics.is_empty());

        // 2. Book slice includes ROM only, strips drafts
        let book_slice = slice_leaf_for_share(src, "book", "ROM", None, false, None);
        assert!(book_slice.ok, "book slice failed: {:?}", book_slice.error);
        assert_eq!(book_slice.artifact_count, 3);
        assert!(!book_slice.leaf_source.contains("JHN.3.16"));
        assert!(!book_slice.leaf_source.contains("Unfinished private draft"));

        // 3. Empty live slice (allow_empty=true) emits valid header-only .leaf
        let empty_live = slice_leaf_for_share(src, "query", "#week-1", Some("Week 1 Preview"), true, None);
        assert!(empty_live.ok, "empty live slice should succeed when allow_empty=true: {:?}", empty_live.error);
        assert_eq!(empty_live.artifact_count, 0);
        assert!(empty_live.leaf_source.contains("title \"Week 1 Preview\""));
        assert!(parse_document(&empty_live.leaf_source).diagnostics.is_empty());

        // 4. Corpus-backed queries rejected cleanly without corpus
        let strongs_slice = slice_leaf_for_share(src, "query", "G4151", None, true, None);
        assert!(!strongs_slice.ok);
        let text_slice = slice_leaf_for_share(src, "query", "verses where text ~ \"grace\"", None, true, None);
        assert!(!text_slice.ok);

        // 5. JSON mutation dispatch works identically
        let mut escaped_src = String::new();
        crate::json::push_json_escaped(&mut escaped_src, src);
        let raw = format!(
            "{{\"op\":\"sliceForShare\",\"source\":{escaped_src},\"scopeKind\":\"query\",\"scopeRef\":\"#romans-2027\",\"titleOverride\":\"Romans Live\",\"allowEmpty\":true}}"
        );
        let json_out = apply_mutation_json(&raw);
        assert!(json_out.contains("\"ok\":true") && json_out.contains("Romans Live") && !json_out.contains("Private prayer request"));
    }

    #[cfg(feature = "full")]
    #[test]
    fn slice_selected_artifacts_picks_lines_preserves_provenance_and_tags() {
        let src = r#"title "Harvous notes"
v11n eng
by human:"Derek Castelli"
date 2026-12-21

@GEN.1.1-2
  mark gold
  note: #creation [date 2026-06-20]
    In the beginning God created.
  read 2026-06-20

@ROM.8.1
  note "No condemnation."
  -> JHN.3.16 [rel see]

chain "Creation to New Creation" [rel parallel]
  GEN.1.1 -> REV.21.1
"#;
        let parsed = parse_document(src);
        let gen_note_line = parsed
            .artifacts
            .iter()
            .find_map(|a| match a {
                Artifact::Note { line, ref_str, .. } if ref_str == "GEN.1.1-2" => Some(*line),
                _ => None,
            })
            .expect("GEN note line");
        let chain_line = parsed.chains.first().expect("chain").line;

        // 1. Empty selection yields empty string
        assert_eq!(slice_selected_artifacts(src, &[], &[]), "");

        // 2. Picking only 1 note + 1 chain excludes unselected marks, reads, and other notes
        let sliced = slice_selected_artifacts(
            src,
            &[gen_note_line, chain_line],
            &["#harvous".to_string()],
        );
        assert!(sliced.contains("In the beginning God created."));
        assert!(sliced.contains("#harvous"));
        assert!(sliced.contains("Creation to New Creation"));
        assert!(!sliced.contains("No condemnation."));
        assert!(!sliced.contains("mark gold"));
        assert!(!sliced.contains("read 2026-06-20"));
        assert!(parse_document(&sliced).diagnostics.is_empty());

        // 3. Merging sliced subset into another user's study preserves Derek's authorship
        let target = "title \"My Study\"\nv11n eng\nby human:\"Dylan Shade\"\n\n@PSA.23.1\n  note \"The Lord is my shepherd.\"\n";
        let merged = combine_documents_to_source(
            &[
                LeafSourceFile {
                    name: "study.leaf".to_string(),
                    source: target.to_string(),
                },
                LeafSourceFile {
                    name: "harvous.leaf".to_string(),
                    source: sliced,
                },
            ],
            &CombineOptions {
                extra_tags: Vec::new(),
                dedupe: true,
                order: OrderMode::Canonical,
                ..CombineOptions::default()
            },
        );
        assert!(merged.source.contains("The Lord is my shepherd."));
        assert!(merged.source.contains("In the beginning God created."));
        assert!(merged.source.contains("Derek Castelli"));
        assert!(!merged.source.contains("No condemnation."));

        // 4. JSON mutation dispatch works symmetrically for WASM & C-FFI
        let mut escaped_src = String::new();
        crate::json::push_json_escaped(&mut escaped_src, src);
        let raw = format!(
            "{{\"op\":\"sliceSelectedArtifacts\",\"source\":{escaped_src},\"lines\":[{gen_note_line}],\"extraTags\":[\"#picked\"]}}"
        );
        let dispatched = apply_mutation_json(&raw);
        assert!(dispatched.contains("In the beginning God created."));
        assert!(dispatched.contains("#picked"));
        assert!(!dispatched.contains("No condemnation."));
    }

    #[test]
    fn combine_with_via_mediates_human_and_verified_artifacts_into_valid_proposals() {
        let src = concat!(
            "title \"Stamped Study\"\n",
            "v11n eng\n",
            "by human:dylan\n\n",
            "@ROM.8.1\n",
            "  mark gold \"no condemnation\" [verified human:dylan 2026-12-20]\n",
            "  note: #grace [verified human:dylan 2026-12-20]\n",
            "    Forensic acquittal in Christ.\n",
            "  xref -> JHN.3.18 (parallel) [by ai:claude, verified human:dylan 2026-12-21]\n",
        );
        let mediated = combine_documents_to_source(
            &[LeafSourceFile {
                name: "stamped.leaf".to_string(),
                source: src.to_string(),
            }],
            &CombineOptions {
                by: Some("human:dylan".to_string()),
                via: Some("tool:email".to_string()),
                extra_tags: vec!["#sermon".to_string()],
                dedupe: true,
                order: OrderMode::Canonical,
                ..CombineOptions::default()
            },
        );
        assert!(mediated.source.contains("via tool:email"));
        assert!(mediated.source.contains("#sermon"));
        assert!(!mediated.source.contains("verified "));
        let check = validate_proposal_fragment(&mediated.source);
        assert!(
            check.ok,
            "mediated combine output must pass validate_proposal_fragment, got: {:?}\n{}",
            check.error, mediated.source
        );
    }

    #[test]
    fn two_way_union_preserves_established_header_and_adopts_placeholder_actor() {
        let personal = concat!(
            "title \"Personal\"\n",
            "v11n eng\n",
            "by human:\"dylan shade\"\n",
            "date 2026-12-20\n\n",
            "@HAG.1.6\n",
            "  note: [date 2026-12-18]\n",
            "    It doesn't matter how hard you work, when you're working against the LORD\n",
        );
        let offline_scratch = concat!(
            "v11n eng\n",
            "by human:reader\n",
            "date 2026-12-26\n\n",
            "@JHN.3.16\n",
            "  mark gold\n",
        );

        for (lhs, rhs) in [(offline_scratch, personal), (personal, offline_scratch)] {
            let res = crate::workspace::merge_leaf_for_sync(lhs, rhs, None);
            assert!(
                res.merged.contains("title \"Personal\""),
                "2-way union must preserve title \"Personal\":\n{}",
                res.merged
            );
            assert!(
                res.merged.contains("by human:\"dylan shade\""),
                "2-way union must preserve real human actor over placeholder:\n{}",
                res.merged
            );
            assert!(
                res.merged.contains("date 2026-12-20"),
                "2-way union must preserve established header date:\n{}",
                res.merged
            );
            assert!(
                !res.merged.contains("by human:reader"),
                "placeholder offline entries must adopt real owner actor without [by human:reader]:\n{}",
                res.merged
            );
            assert!(
                !res.merged.contains("[by human:\"dylan shade\""),
                "existing personal entries must never be polluted with hoisted [by ...] attrs:\n{}",
                res.merged
            );
            assert!(res.merged.contains("@JHN.3.16\n  mark gold"));
        }
    }

    #[cfg(feature = "full")]
    #[test]
    fn scan_refs_in_text_extracts_plain_citations_without_english_false_positives() {
        let header_hits =
            crate::refs::scan_refs_in_text("John15 Pastor Jared Stamey #abide", true);
        assert_eq!(header_hits.len(), 1);
        assert_eq!(header_hits[0].parsed.canonical, "JHN.15");

        let prose_hits = crate::refs::scan_refs_in_text(
            "- Exodus 4:11-12 the Lord commands us to GO. Psalm 73:26, God is our strength, and 1 John 5:3.",
            false,
        );
        let canons: Vec<&str> = prose_hits.iter().map(|h| h.parsed.canonical.as_str()).collect();
        assert_eq!(canons, vec!["EXO.4.11-12", "PSA.73.26", "1JN.5.3"]);

        // Zero false positives on ordinary English prose, names, street numbers, and ambiguous abbreviations.
        let traps = [
            "Remember to email Mark about Tuesday's meeting",
            "Pick up dry cleaning on 5th street at 4pm",
            "This is 5 minutes from bar 2 and sir 3",
            "What happens between verses 11 and 13",
            "John 15 3 points to remember",
        ];
        for trap in traps {
            assert!(
                crate::refs::scan_refs_in_text(trap, false).is_empty(),
                "false positive in prose mode on: {trap}"
            );
        }
        assert!(
            crate::refs::scan_refs_in_text("This is 5 minutes from bar 2 and est 4", true)
                .is_empty(),
            "ambiguous short abbreviations must not match in chapter-only mode"
        );
    }

    #[cfg(feature = "full")]
    #[test]
    fn recent_anchor_lands_just_beneath_last_valid_artifact_above_trailing_drafts() {
        // 1. No drafts -> end of file, has_trailing_drafts = false
        let plain = "by human:dylan\n\n@ROM.8.1\n  note \"No condemnation\" [date 2026-12-29]\n";
        let a_plain = recent_anchor(plain);
        assert_eq!(a_plain.utf16_offset, plain.encode_utf16().count());
        assert!(!a_plain.has_trailing_drafts);

        // 2. Single trailing standalone draft with blank line -> blank line right beneath last valid artifact
        let one_draft = "by human:dylan\n\n@ROM.8.1\n  note \"No condemnation\" [date 2026-12-29]\n\n:::\nRough sermon notes\n:::\n";
        let a_one = recent_anchor(one_draft);
        assert!(a_one.has_trailing_drafts);
        assert_eq!(a_one.line, 5);
        assert_eq!(
            &one_draft[..a_one.utf16_offset],
            "by human:dylan\n\n@ROM.8.1\n  note \"No condemnation\" [date 2026-12-29]\n"
        );
        assert_eq!(&one_draft[a_one.utf16_offset..], "\n:::\nRough sermon notes\n:::\n");

        // 3. No blank line before draft -> end of last valid artifact line (never on ::: line)
        let tight = "by human:dylan\n\n@ROM.8.1\n  note \"Tight\"\n:::\nDraft\n:::\n";
        let a_tight = recent_anchor(tight);
        assert!(a_tight.has_trailing_drafts);
        assert_eq!(a_tight.line, 4);
        assert_eq!(&tight[..a_tight.utf16_offset], "by human:dylan\n\n@ROM.8.1\n  note \"Tight\"");

        // 4. Draft in middle + valid artifact + multiple trailing drafts -> above bottommost drafts
        let multi = "by human:dylan\n\n:::\nEarly draft\n:::\n\n@ROM.8.1\n  note: #grace\n    Line 1\n    Line 2\n\n::: #sermon\nDraft A\n:::\n\n:::\nDraft B\n:::\n";
        let a_multi = recent_anchor(multi);
        assert!(a_multi.has_trailing_drafts);
        assert_eq!(a_multi.line, 11);
        assert!(multi[..a_multi.utf16_offset].ends_with("    Line 2\n"));
        assert!(multi[a_multi.utf16_offset..].starts_with("\n::: #sermon\n"));

        // 5. Indented draft inside last @REF block -> beneath last valid statement, above indented draft
        let indented = "by human:dylan\n\n@ROM.8.1\n  note \"Valid\"\n\n  :::\n  Indented draft\n  :::\n";
        let a_ind = recent_anchor(indented);
        assert!(a_ind.has_trailing_drafts);
        assert_eq!(a_ind.line, 5);
        assert!(indented[a_ind.utf16_offset..].starts_with("\n  :::\n"));

        // 6. Draft-only @REF block at bottom -> beneath last valid artifact, above draft-only @REF
        let draft_ref = "by human:dylan\n\n@ROM.8.1\n  mark gold\n\n@JHN.3.16\n  :::\n  Unconverted\n  :::\n";
        let a_dref = recent_anchor(draft_ref);
        assert!(a_dref.has_trailing_drafts);
        assert_eq!(a_dref.line, 5);
        assert!(draft_ref[a_dref.utf16_offset..].starts_with("\n@JHN.3.16\n"));

        // 7. Unclosed trailing draft fence -> still lands above the unclosed draft
        let unclosed = "by human:dylan\n\n@ROM.8.1\n  mark gold\n\n:::\nStill typing...";
        let a_unclosed = recent_anchor(unclosed);
        assert!(a_unclosed.has_trailing_drafts);
        assert_eq!(a_unclosed.line, 5);

        // 8. Header + draft only (zero valid artifacts) -> beneath header, above draft
        let hdr_only = "title \"Study\"\nby human:dylan\n\n:::\nFirst rough draft\n:::\n";
        let a_hdr = recent_anchor(hdr_only);
        assert!(a_hdr.has_trailing_drafts);
        assert_eq!(a_hdr.line, 3);
        assert_eq!(&hdr_only[..a_hdr.utf16_offset], "title \"Study\"\nby human:dylan\n");

        // 9. Scoped draft-only slice (no header) -> offset 0, line 1
        let slice_only = "::: ROM.8\nRough thoughts\n:::\n";
        let a_slice = recent_anchor(slice_only);
        assert!(a_slice.has_trailing_drafts);
        assert_eq!(a_slice.utf16_offset, 0);
        assert_eq!(a_slice.line, 1);

        // 10. Non-BMP UTF-16 characters produce exact UTF-16 offset
        let emoji = "by human:dylan\n\n@ROM.8.1\n  note \"Grace \u{1F54A}\"\n\n:::\nDraft\n:::\n";
        let a_emoji = recent_anchor(emoji);
        let expected_prefix = "by human:dylan\n\n@ROM.8.1\n  note \"Grace \u{1F54A}\"\n";
        assert_eq!(a_emoji.utf16_offset, expected_prefix.encode_utf16().count());
        assert!(a_emoji.has_trailing_drafts);

        // 11. Literal ::: inside a multi-line note body is NOT a trailing draft
        let literal_colons = "by human:dylan\n\n@ROM.8.1\n  note:\n    Literal ::: inside note prose\n";
        let a_lit = recent_anchor(literal_colons);
        assert!(!a_lit.has_trailing_drafts);
        assert_eq!(a_lit.utf16_offset, literal_colons.encode_utf16().count());

        // 12. JSON dispatcher op returns matching payload
        let json = apply_mutation_json(&format!(
            "{{\"op\":\"recentAnchor\",\"source\":\"{}\"}}",
            one_draft.replace('\\', "\\\\").replace('"', "\\\"").replace('\n', "\\n")
        ));
        assert!(json.contains("\"hasTrailingDrafts\":true"));
        assert!(json.contains("\"line\":5"));
    }

    #[cfg(feature = "full")]
    #[test]
    fn drafts_stay_beneath_new_artifacts_rules_chains_splices_and_ordering() {
        let base = "by human:dylan\n\n@ROM.8.1\n  note \"Existing\" [date 2026-12-20]\n\n:::\nRough sermon thoughts\n:::\n";

        // 1. Inserting a new @REF block keeps trailing standalone draft beneath
        let with_new_ref = insert_into_ref_block(base, "JHN.3.16", "  note \"For God so loved\" [date 2026-12-29]");
        assert!(
            with_new_ref.find("@JHN.3.16").unwrap() < with_new_ref.find(":::").unwrap(),
            "new @REF block must land above trailing draft:\n{with_new_ref}"
        );
        assert!(
            with_new_ref.find("@ROM.8.1").unwrap() < with_new_ref.find("@JHN.3.16").unwrap(),
            "new @REF block must land beneath prior valid artifact:\n{with_new_ref}"
        );

        // 2. Inserting into an existing @REF with an indented draft keeps indented draft beneath
        let with_indented = "by human:dylan\n\n@ROM.8.1\n  note \"Existing\"\n\n  :::\n  Indented draft\n  :::\n";
        let added_stmt = insert_into_ref_block(with_indented, "ROM.8.1", "  mark gold");
        assert!(
            added_stmt.find("mark gold").unwrap() < added_stmt.find("  :::").unwrap(),
            "new statement inside @REF must land above indented draft:\n{added_stmt}"
        );

        // 3. Adding a new @REF when prior @REF owns an indented draft must NOT split prior @REF from its draft
        let with_both = "by human:dylan\n\n@ROM.8.1\n  note \"Existing\"\n\n  :::\n  Owned by ROM.8.1\n  :::\n\n:::\nStandalone draft\n:::\n";
        let added_other = insert_into_ref_block(with_both, "JHN.3.16", "  mark gold");
        assert!(
            added_other.find("Owned by ROM.8.1").unwrap() < added_other.find("@JHN.3.16").unwrap()
                && added_other.find("@JHN.3.16").unwrap() < added_other.find("Standalone draft").unwrap(),
            "new @REF must keep @ROM.8.1's indented draft intact while staying above standalone draft:\n{added_other}"
        );

        // 4. Adding a new rule and chain keeps trailing draft beneath
        let with_rule = apply_rule(base, "Grace", "tag = #grace", "gold", "human:dylan", &[]);
        assert!(
            with_rule.find("rule \"Grace\"").unwrap() < with_rule.find(":::").unwrap(),
            "new rule must land above trailing draft:\n{with_rule}"
        );
        let with_chain = append_ref_to_chain(base, "Redemption", "ROM.8.1", "human:dylan");
        assert!(
            with_chain.find("chain \"Redemption\"").unwrap() < with_chain.find(":::").unwrap(),
            "new chain must land above trailing draft:\n{with_chain}"
        );

        // 5. Draft-only @REF block stays beneath newly inserted @REF and canonical chains/rules
        let with_draft_ref = "by human:dylan\n\n@ROM.8.1\n  mark gold\n\n@PSA.23.1\n  :::\n  Draft-only ref\n  :::\n";
        let inserted_above_draft_ref = insert_into_ref_block(with_draft_ref, "JHN.3.16", "  mark blue");
        assert!(
            inserted_above_draft_ref.find("@JHN.3.16").unwrap()
                < inserted_above_draft_ref.find("@PSA.23.1").unwrap(),
            "new valid @REF must land above trailing draft-only @REF:\n{inserted_above_draft_ref}"
        );

        let with_rule_and_draft_ref =
            "by human:dylan\n\n@ROM.8.1\n  mark gold\n\nrule \"Grace\"\n  where tag = #grace\n  mark gold\n\n@PSA.23.1\n  :::\n  Draft-only ref\n  :::\n\n:::\nStandalone\n:::\n";
        let ordered_canon = order_document(with_rule_and_draft_ref, OrderMode::Canonical);
        assert!(
            ordered_canon.find("rule \"Grace\"").unwrap() < ordered_canon.find("@PSA.23.1").unwrap()
                && ordered_canon.find("@PSA.23.1").unwrap() < ordered_canon.find("Standalone").unwrap(),
            "draft-only @REF and standalone drafts must stay beneath rules in Canonical order:\n{ordered_canon}"
        );

        // 6. Scoped splice for a brand-new chapter lands above trailing draft-only @REF
        let spliced = splice_scoped_script(with_draft_ref, "chapter", "JHN.3", "@JHN.3.16\n  mark blue");
        assert!(
            spliced.find("@JHN.3.16").unwrap() < spliced.find("@PSA.23.1").unwrap(),
            "scoped splice must land above trailing draft-only @REF:\n{spliced}"
        );
    }

    #[test]
    fn unicode_tags_combining_actors_and_book_aliases() {
        // 1. normalize_tag preserves Unicode letters/accents and strips apostrophes
        assert_eq!(normalize_tag("Café").as_deref(), Some("#café"));
        assert_eq!(normalize_tag("Ünïcode").as_deref(), Some("#ünïcode"));
        assert_eq!(normalize_tag("God’s Word!").as_deref(), Some("#gods-word"));
        assert_eq!(normalize_tag("God's Word!").as_deref(), Some("#gods-word"));
        assert_eq!(normalize_tag("은혜").as_deref(), Some("#은혜"));
        assert_eq!(normalize_tag("gnädig").as_deref(), Some("#gnädig"));
        assert_eq!(normalize_tag("123").as_deref(), Some("#t-123"));
        assert_eq!(normalize_tag("   !!!   "), None);

        // 2. Parser + query accept Unicode tags and NFD / Devanagari combining-mark names
        let src = "by human:\"Jose\u{0301}\"\n\n@ROM.8.1\n  mark gold #은혜 #gnädig #café [by human:\"हर्ष\"]\n  note: #은혜\n    Grace note.\n";
        let doc = parse_document(src);
        assert!(
            doc.diagnostics.is_empty(),
            "expected zero diagnostics, got: {:?}",
            doc.diagnostics
        );
        assert_eq!(doc.artifacts.len(), 2);
        #[cfg(feature = "full")]
        {
            let q = evaluate_query_with_corpus("artifacts where tag = #은혜", &doc, None);
            assert!(q.error.is_none(), "unexpected query error: {:?}", q.error);
            assert_eq!(q.items.len(), 2);
            let q_ci = evaluate_query_with_corpus("marks where tag = #GNÄDIG", &doc, None);
            assert!(q_ci.error.is_none(), "unexpected query error: {:?}", q_ci.error);
            assert_eq!(q_ci.items.len(), 1);
        }
        assert_eq!(format_document(src), format_document(&format_document(src)));

        // Leading bare combining mark without a letter must still be rejected
        let bad_actor = "by human:\"\u{0301}\"\n@ROM.8.1\n  mark gold\n";
        assert!(parse_document(bad_actor).diagnostics.iter().any(|d| d.code == "E002"));

        // 3. Common book aliases, Roman numerals, and ordinal prefixes
        for (raw, expected) in [
            ("Song of Songs 2:1", "SNG.2.1"),
            ("I John 4:8", "1JN.4.8"),
            ("1st John 4:8", "1JN.4.8"),
            ("1st. John 4:8", "1JN.4.8"),
            ("II Corinthians 5:17", "2CO.5.17"),
            ("2nd Cor 5:17", "2CO.5.17"),
            ("III John 4", "3JN.1.4"),
            ("3rd John 4", "3JN.1.4"),
            ("IV Maccabees 1:1", "4MA.1.1"),
            ("4th Macc 1:1", "4MA.1.1"),
            ("Revelations 3:20", "REV.3.20"),
            ("Song of Songs", "SNG"),
            ("1st John", "1JN"),
            ("I John", "1JN"),
        ] {
            let parsed = parse_ref(raw).unwrap_or_else(|| panic!("expected parse_ref({raw:?}) to succeed"));
            assert_eq!(parsed.canonical, expected, "raw={raw:?}");
        }
        assert!(parse_ref("I 4:8").is_none());
        assert_eq!(parse_ref("Is 53:5").unwrap().canonical, "ISA.53.5");
    }

    #[cfg(feature = "full")]
    #[test]
    fn read_tags_and_header_date_stamp_guard() {
        // 1. `read` supports optional trailing `#tags` alongside single/multi dates and `[plan "...", tr ...]`
        let tagged_read = "by human:dylan\n\n@HAG.2\n  read 2027-01-01 #mens-bstudy\n  read 2026-12-15, 2027-01-01 #z #a [plan \"Church 2027\", tr ESV]\n";
        let doc = parse_document(tagged_read);
        assert!(doc.diagnostics.is_empty(), "tagged read must parse cleanly: {:?}", doc.diagnostics);
        assert_eq!(doc.artifacts.len(), 3);
        match &doc.artifacts[0] {
            Artifact::Read { date, tags, plan, .. } => {
                assert_eq!(date, "2027-01-01");
                assert_eq!(tags, &vec!["#mens-bstudy".to_string()]);
                assert_eq!(plan, &None);
            }
            other => panic!("expected Read, got {other:?}"),
        }
        match &doc.artifacts[1] {
            Artifact::Read { date, tags, plan, tr, .. } => {
                assert_eq!(date, "2026-12-15");
                assert_eq!(tags, &vec!["#z".to_string(), "#a".to_string()]);
                assert_eq!(plan.as_deref(), Some("Church 2027"));
                assert_eq!(tr.as_deref(), Some("ESV"));
            }
            other => panic!("expected Read, got {other:?}"),
        }
        match &doc.artifacts[2] {
            Artifact::Read { date, tags, .. } => {
                assert_eq!(date, "2027-01-01");
                assert_eq!(tags, &vec!["#z".to_string(), "#a".to_string()]);
            }
            other => panic!("expected Read, got {other:?}"),
        }
        let formatted = format_document(tagged_read);
        assert!(
            formatted.contains("  read 2026-12-15, 2027-01-01 #a #z [plan \"Church 2027\", tr ESV]"),
            "formatter must sort/dedupe read tags idempotently:\n{formatted}"
        );
        assert_eq!(format_document(&formatted), formatted);
        let serialized = serialize_document(&doc);
        assert!(serialized.contains("  read 2027-01-01 #mens-bstudy\n"), "serialize must emit read tags:\n{serialized}");
        assert!(
            serialized.contains("  read 2026-12-15, 2027-01-01 #a #z [plan \"Church 2027\", tr ESV]\n"),
            "serialize must group multi-date read tags:\n{serialized}"
        );

        // Invalid read shapes still emit E019 / E018
        let no_date_doc = parse_document("by human:dylan\n\n@HAG.2\n  read #mens-bstudy\n");
        assert!(no_date_doc.diagnostics.iter().any(|d| d.code == "E019"));
        let bad_tag_doc = parse_document("by human:dylan\n\n@HAG.2\n  read 2027-01-01 #123\n");
        assert!(bad_tag_doc.diagnostics.iter().any(|d| d.code == "E018"));

        // Queries + rule tag + sync merge + batch tag mutations work on tagged reads
        let q_reads = evaluate_query("reads where tag = #mens-bstudy", &doc);
        assert_eq!(q_reads.items.len(), 1);
        assert_eq!(q_reads.items[0].ref_str, "HAG.2");
        let q_arts = evaluate_query("artifacts where tag = #mens-bstudy", &doc);
        assert_eq!(q_arts.items.len(), 1);
        let q_chaps = evaluate_query("chapters where has tag", &doc);
        assert_eq!(q_chaps.items.len(), 1);
        assert_eq!(q_chaps.items[0].ref_str, "HAG.2");

        let with_rule = "by human:dylan\n\n@HAG.2\n  read 2027-01-01 #mens-bstudy\n\nrule \"Auto\"\n  where ref in HAG.2\n  tag #auto\n";
        let rule_doc = apply_tag_rules(&parse_document(with_rule));
        match &rule_doc.artifacts[0] {
            Artifact::Read { computed_tags, .. } => {
                assert_eq!(computed_tags, &vec!["#auto".to_string()]);
            }
            other => panic!("expected Read, got {other:?}"),
        }

        // apply_gui_read must not append an untagged date onto a tagged read line
        let with_extra_read = apply_gui_read(
            "by human:dylan\n\n@HAG.2\n  read 2027-01-01 #mens-bstudy\n",
            "HAG.2",
            "2027-01-02",
            None,
            "human:dylan",
        );
        assert!(
            with_extra_read.contains("  read 2027-01-01 #mens-bstudy\n")
                && with_extra_read.contains("  read 2027-01-02\n"),
            "untagged read must not clobber/attach to tagged read line:\n{with_extra_read}"
        );

        // Batch addTag/removeTag work on read lines
        let added = batch_apply_lines(
            "by human:dylan\n\n@HAG.2\n  read 2027-01-01\n",
            &[4],
            "addTag",
            "#mens-bstudy",
            "human:dylan",
            None,
        );
        assert!(added.contains("  read 2027-01-01 #mens-bstudy\n"), "batch addTag on read:\n{added}");
        let removed = batch_apply_lines(&added, &[4], "removeTag", "#mens-bstudy", "human:dylan", None);
        assert!(removed.contains("  read 2027-01-01\n") && !removed.contains("#mens-bstudy"), "batch removeTag on read:\n{removed}");

        // 3-way sync merge preserves & unions read tags
        let base_sync = "by human:dylan\n\n@HAG.2\n  read 2027-01-01 #mens-bstudy\n";
        let local_sync = "by human:dylan\n\n@HAG.2\n  read 2027-01-01 #mens-bstudy #winter\n";
        let remote_sync = "by human:dylan\n\n@HAG.2\n  read 2027-01-01 #mens-bstudy #group\n";
        let merged = merge_leaf_for_sync(local_sync, remote_sync, Some(base_sync));
        assert!(
            merged.merged.contains("  read 2027-01-01 #group #mens-bstudy #winter\n"),
            "3-way sync merge must union read tags:\n{}",
            merged.merged
        );

        // 2. Stamping a line with the exact `header.date` is a no-op (prevents redundant stamp/elide churn)
        let with_hdr_date = "by human:dylan\ndate 2027-01-01\n\n@HAG.1.1\n  mark gold \"on the first day\" [by human:dylanshade]\n";
        assert_eq!(
            stamp_statement_line_date(with_hdr_date, 5, "2027-01-01"),
            with_hdr_date,
            "stamp_statement_line_date must not redundantly stamp header.date"
        );

        // 3. Bootstrapping a blank study via apply_structured_ops omits a file-level `date` header
        let ops_json = parse_json(r#"[{"op":"mark.set","refs":["HAG.1.1"],"style":"gold","date":"2027-01-01"}]"#).unwrap();
        let ops = ops_json.as_arr().unwrap();
        let res = apply_structured_ops("", ops, "human:dylan", "2027-01-01");
        assert!(res.error.is_none(), "unexpected error: {:?}", res.error);
        assert!(
            !res.source.lines().any(|l| l.starts_with("date ")),
            "fresh personal study must not emit top-level date header:\n{}",
            res.source
        );
        assert!(
            res.source.contains("mark gold [date 2027-01-01]"),
            "explicit statement date must remain visible:\n{}",
            res.source
        );

        // 4. Wire-quoted spaced actor matching header `by human:"dylan shade"` must NEVER stamp redundant `[by ...]`
        //    and must match existing marks/reads/rules for toggle/dedupe/upsert.
        let spaced_base = "by human:\"dylan shade\"\n";
        let wire_actor = "human:\"dylan shade\"";
        let with_mark = apply_gui_mark_dated(spaced_base, "HAG.2.9", "gold", wire_actor, Some("2027-01-01"));
        assert!(
            with_mark.contains("mark gold [date 2027-01-01]") && !with_mark.contains("[by "),
            "apply_gui_mark_dated must not stamp redundant [by ...] for matching spaced actor:\n{with_mark}"
        );
        let toggled_off = apply_gui_mark_dated(&with_mark, "HAG.2.9", "gold", wire_actor, Some("2027-01-01"));
        assert!(
            !toggled_off.contains("mark gold"),
            "apply_gui_mark_dated must toggle off existing mark for wire-quoted spaced actor:\n{toggled_off}"
        );
        let with_phrase = apply_gui_phrase_mark_dated(spaced_base, "HAG.2.9", "gold", "future promise", wire_actor, Some("BSB"), Some("2027-01-01"));
        assert!(
            !with_phrase.contains("[by "),
            "apply_gui_phrase_mark_dated must not stamp redundant [by ...]:\n{with_phrase}"
        );
        let with_xref = apply_gui_xref_dated(spaced_base, "HAG.2.9", "MAT.6.34", wire_actor, false, None, Some("2027-01-01"));
        assert!(
            !with_xref.contains("[by "),
            "apply_gui_xref_dated must not stamp redundant [by ...]:\n{with_xref}"
        );
        let with_read = apply_gui_read(spaced_base, "HAG.2", "2027-01-01", None, wire_actor);
        assert!(
            !with_read.contains("[by "),
            "apply_gui_read must not stamp redundant [by ...]:\n{with_read}"
        );
        assert_eq!(
            apply_gui_read(&with_read, "HAG.2", "2027-01-01", None, wire_actor),
            with_read,
            "apply_gui_read must dedupe identical date for wire-quoted spaced actor"
        );
        let with_rule = apply_rule(spaced_base, "Promise", "ref in HAG.2", "gold", wire_actor, &["#promise".into()]);
        assert!(
            !with_rule.contains("[by "),
            "apply_rule must not stamp redundant [by ...]:\n{with_rule}"
        );
        let with_chain = append_ref_to_chain(spaced_base, "Temple", "HAG.2.9", wire_actor);
        assert!(
            !with_chain.contains("[by "),
            "append_ref_to_chain must not stamp redundant [by ...]:\n{with_chain}"
        );

        // 5. Single-source apply_inline_input handles prose notes, tags, mark, xref, read, chain, and spaced actor cleanly
        let inline_note = apply_inline_input(spaced_base, "HAG.2.14", "Why is the work defiled? #mens-bstudy", wire_actor, "2027-01-01");
        assert!(
            inline_note.contains("  note: #mens-bstudy [date 2027-01-01]\n    Why is the work defiled?") && !inline_note.contains("[by "),
            "apply_inline_input must emit clean note: without redundant [by ...]:\n{inline_note}"
        );
        let inline_prose_note = apply_inline_input(spaced_base, "HAG.2.9", "Note that God calls us to work today.", wire_actor, "2027-01-01");
        assert!(
            inline_prose_note.contains("    Note that God calls us to work today."),
            "apply_inline_input must preserve natural English starting with 'Note that...':\n{inline_prose_note}"
        );
        let inline_xref = apply_inline_input(spaced_base, "HAG.2.9", "-> mat 6:34 [rel parallel]", wire_actor, "2027-01-01");
        assert!(
            inline_xref.contains("  xref -> MAT.6.34 [rel parallel, date 2027-01-01]") && !inline_xref.contains("[by "),
            "apply_inline_input must normalize arrow-led xref:\n{inline_xref}"
        );
        let inline_mark = apply_inline_input(spaced_base, "HAG.2.9", "mark yellow \"future promise\" #hope", wire_actor, "2027-01-01");
        assert!(
            inline_mark.contains("  mark gold \"future promise\" #hope [date 2027-01-01]") && !inline_mark.contains("[by "),
            "apply_inline_input must normalize mark alias + phrase + tag:\n{inline_mark}"
        );
        let inline_read = apply_inline_input(spaced_base, "HAG.2", "/read today", wire_actor, "2027-01-01");
        assert!(
            inline_read.contains("  read 2027-01-01") && !inline_read.contains("[by "),
            "apply_inline_input must handle /read today cleanly:\n{inline_read}"
        );
    }

    #[test]
    fn styleless_mark_parse_format_serialize_and_guards() {
        let src = "by human:dylan\n\n@ROM.8.28\n  mark #comfort #memory [date 2027-01-01]\n  mark none #은혜 #alpha\n";
        let doc = parse_document(src);
        assert!(doc.diagnostics.is_empty(), "unexpected diagnostics: {:?}", doc.diagnostics);
        assert_eq!(doc.artifacts.len(), 2);
        match &doc.artifacts[0] {
            Artifact::Mark { style, quote, tags, .. } => {
                assert_eq!(style, "none");
                assert!(quote.is_none());
                assert_eq!(tags, &vec!["#comfort".to_string(), "#memory".to_string()]);
            }
            other => panic!("expected styleless mark, got {other:?}"),
        }
        match &doc.artifacts[1] {
            Artifact::Mark { style, tags, .. } => {
                assert_eq!(style, "none");
                assert_eq!(tags, &vec!["#은혜".to_string(), "#alpha".to_string()]);
            }
            other => panic!("expected styleless mark, got {other:?}"),
        }

        // Formatter canonicalizes `mark none #z #a` -> `mark #a #z` idempotently
        let formatted = format_document(src);
        assert!(
            formatted.contains("  mark #comfort #memory [date 2027-01-01]\n  mark #alpha #은혜\n"),
            "formatted:\n{formatted}"
        );
        assert_eq!(format_document(&formatted), formatted);

        // Serializer omits "none" and round-trips cleanly
        let serialized = serialize_document(&doc);
        assert!(!serialized.contains("mark none"), "serialized:\n{serialized}");
        assert!(serialized.contains("  mark #comfort #memory [date 2027-01-01]"), "serialized:\n{serialized}");
        assert!(parse_document(&serialized).diagnostics.is_empty());

        // Reject tagless `mark none`, quoted `mark none "foo"`, invalid tag `mark #123`, and rule `mark none`
        for (bad, code) in [
            ("by human:dylan\n@ROM.8.28\n  mark none\n", "E011"),
            ("by human:dylan\n@ROM.8.28\n  mark none \"all things\" #providence\n", "E011"),
            ("by human:dylan\n@ROM.8.28\n  mark #123\n", "E018"),
            ("by human:dylan\nrule \"Bad\"\n  where ref in ROM.8\n  mark none #grace\n", "E011"),
        ] {
            let p = parse_document(bad);
            assert!(
                p.diagnostics.iter().any(|d| d.code == code),
                "expected {code} for {bad:?}, got {:?}",
                p.diagnostics
            );
            assert!(p.artifacts.is_empty(), "broken mark must not emit artifact: {bad:?}");
        }

        #[cfg(feature = "full")]
        {
            let mixed = "by human:dylan\n\n@ROM.8.1\n  mark gold #justification\n\n@ROM.8.28\n  mark #memory #providence\n";
            let mdoc = parse_document(mixed);
            let q_none = evaluate_query_with_corpus("marks where style = none", &mdoc, None);
            assert!(q_none.error.is_none(), "{:?}", q_none.error);
            assert_eq!(q_none.items.len(), 1);
            assert_eq!(q_none.items[0].ref_str, "ROM.8.28");

            let q_styled = evaluate_query_with_corpus("marks where style != none", &mdoc, None);
            assert!(q_styled.error.is_none(), "{:?}", q_styled.error);
            assert_eq!(q_styled.items.len(), 1);
            assert_eq!(q_styled.items[0].ref_str, "ROM.8.1");

            let q_tag = evaluate_query_with_corpus("artifacts where tag = #memory", &mdoc, None);
            assert!(q_tag.error.is_none(), "{:?}", q_tag.error);
            assert_eq!(q_tag.items.len(), 1);

            let corpus = vec![
                CorpusVerse { ref_str: "ROM.8.1".into(), text: "No condemnation.".into(), translations: vec![], strongs: vec![], entities: vec![] },
                CorpusVerse { ref_str: "ROM.8.28".into(), text: "All things work together.".into(), translations: vec![], strongs: vec![], entities: vec![] },
            ];
            let q_has_mark = evaluate_query_with_corpus("verses where has mark", &mdoc, Some(&corpus));
            assert_eq!(q_has_mark.items.len(), 2);
            let q_has_hl = evaluate_query_with_corpus("verses where has highlight", &mdoc, Some(&corpus));
            assert_eq!(q_has_hl.items.len(), 1);
            assert_eq!(q_has_hl.items[0].ref_str, "ROM.8.1");
            let q_has_tag = evaluate_query_with_corpus("verses where has tag", &mdoc, Some(&corpus));
            assert_eq!(q_has_tag.items.len(), 2);

            // Toggling a visual highlight on a verse with a styleless mark must never clobber the tags
            let with_gold = apply_gui_mark_dated(mixed, "ROM.8.28", "gold", "human:dylan", None);
            assert!(
                with_gold.contains("mark #memory #providence") && with_gold.contains("mark gold"),
                "apply_gui_mark must preserve styleless mark:\n{with_gold}"
            );
            let toggled_off = apply_gui_mark_dated(&with_gold, "ROM.8.28", "gold", "human:dylan", None);
            assert!(
                toggled_off.contains("mark #memory #providence") && !toggled_off.contains("@ROM.8.28\n  mark gold"),
                "toggling gold off must preserve styleless mark:\n{toggled_off}"
            );

            // Batch removeTag removing the final tag on a styleless mark must delete the line cleanly
            let single = "by human:dylan\n\n@ROM.8.28\n  mark #memory\n";
            let removed = batch_apply_lines(single, &[4], "removeTag", "#memory", "human:dylan", None);
            assert!(
                !removed.contains("mark") && parse_document(&removed).diagnostics.is_empty(),
                "removing last tag from styleless mark must not leave bare mark:\n{removed}"
            );
        }
    }
}
