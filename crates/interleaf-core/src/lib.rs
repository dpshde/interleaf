pub mod importers;
pub mod parser;
pub mod query;
pub mod refs;
pub mod v11n_eng;
pub mod workspace;

pub use importers::{
    detect_import_format, import_to_leaf, map_color_to_style, normalize_date,
    normalize_external_ref, ImportOptions, ImportResult,
};
pub use parser::{
    format_document, parse_actor, parse_document, validate_where_expr, ActorKind, Artifact, Blame,
    ChainDef, Diagnostic, DocHeader, ParsedDocument, RuleDef,
};
pub use query::{
    evaluate_query, parse_top_level_query, parse_where_ast, QueryOrderBy, QueryResult,
    QueryResultItem,
};
pub use refs::{
    classify_ref_scope, compare_canonical_ref, extract_inline_refs, human_ref_label, lookup_book,
    parse_ref, ref_in_scope, ref_overlaps, BookMeta, ParsedRef, BOOKS,
};
pub use v11n_eng::eng_max_verse;
pub use workspace::{
    collect_leaf_paths, combine_documents_to_source, merge_documents, normalize_tag,
    tag_from_filename, CombineOptions, CombineResult, LeafSourceFile,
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
        assert!(parse_ref("ROM.99.1").is_none());
    }

    #[test]
    fn strict_blame_enforced() {
        let missing = parse_document("@ROM.8.1\n  mark gold\n");
        assert!(missing.diagnostics.iter().any(|d| d.code == "E001"));

        let bad_actor = parse_document("by dylan\n@ROM.8.1\n  mark gold\n");
        assert!(bad_actor.diagnostics.iter().any(|d| d.code == "E002"));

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
    }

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
        let unread_rom = evaluate_query("chapters where ref in ROM and has != read", &doc);
        assert!(unread_rom.ok && unread_rom.items.len() == 15); // 16 chapters minus ROM.8
        let read_rom = evaluate_query("chapters where ref in ROM and has = read", &doc);
        assert!(read_rom.ok && read_rom.items.len() == 1 && read_rom.items[0].ref_str == "ROM.8");
        let backlinked_ch = evaluate_query("chapters where ref in GAL.4 and has = xref", &doc);
        assert!(backlinked_ch.ok && backlinked_ch.items.len() == 1); // via <-> bidirectional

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

        let q_tsk = evaluate_query("artifacts where file = tsk.leaf", &merged);
        assert!(q_tsk.ok && q_tsk.items.len() == 2);
        assert_eq!(q_tsk.items[0].source_file.as_deref(), Some("tsk.leaf"));

        let q_gb = evaluate_query("artifacts group by file order by file asc", &merged);
        assert!(q_gb.ok && q_gb.items[0].group_key == "ai-drafts.leaf");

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
    fn importers_markdown_csv_youversion_logos_tsk() {
        let md = "---\ntags: [romans, paul]\ndate: 2026-12-10\n---\n## Romans 8:1-2 (ESV)\n> \"no condemnation\"\n- Answers [[ROM.5.16]] #grace\n";
        let md_res = import_to_leaf(
            md,
            &ImportOptions {
                filename: Some("romans-notes.md".into()),
                by: Some("human:dylan".into()),
                ..Default::default()
            },
        );
        assert_eq!(md_res.format, "markdown");
        assert_eq!(md_res.imported_marks, 1);
        assert_eq!(md_res.imported_notes, 1);
        assert!(parse_document(&md_res.source).diagnostics.iter().all(|d| d.severity != "error"));

        let csv = "Reference,Color,Highlight,Note,Tags,Translation,Date\n\"Romans 8:1\",Yellow,\"no condemnation\",\"Acquittal\",\"justification, gospel\",BSB,2026-12-15\n\"Isa 52:13-53:12\",Blue,\"\",\"Fourth Servant Song\",servant,ESV,12/14/2026\n";
        let csv_res = import_to_leaf(
            csv,
            &ImportOptions {
                filename: Some("readwise.csv".into()),
                extra_tags: vec!["#readwise".into()],
                ..Default::default()
            },
        );
        assert_eq!(csv_res.format, "csv");
        assert_eq!(csv_res.imported_marks, 2);
        assert_eq!(csv_res.imported_notes, 2);
        assert!(csv_res.source.contains("@ISA.52.13-53.12") && csv_res.source.contains("#readwise"));
        assert!(parse_document(&csv_res.source).diagnostics.iter().all(|d| d.severity != "error"));

        let yv = r#"{"highlights":[{"references":["ROM.8.1","ROM.8.2"],"color":"ffd54f","version_abbreviation":"ESV","created_dt":"2025-09-02T14:22:01Z","quote":"There is therefore now no condemnation"}],"notes":[{"human_reference":"Ps 23:1-3","content":"Shepherd psalm.","created_dt":"2026-01-10T08:00:00Z"}]}"#;
        let yv_res = import_to_leaf(
            yv,
            &ImportOptions {
                filename: Some("youversion-export.json".into()),
                extra_tags: vec!["#youversion".into()],
                ..Default::default()
            },
        );
        assert_eq!(yv_res.format, "youversion");
        assert_eq!(yv_res.imported_marks, 1);
        assert_eq!(yv_res.imported_notes, 1);
        assert!(yv_res.source.contains("@ROM.8.1-2") && yv_res.source.contains("@PSA.23.1-3"));
        assert!(parse_document(&yv_res.source).diagnostics.iter().all(|d| d.severity != "error"));

        let logos = "Bible: Romans 8:15-17\nHighlight: Blue\nNotebook: Adoption\nCreated: Dec 15, 2026\nNote: Spirit of adoption cries Abba, Father.\n";
        let logos_res = import_to_leaf(
            logos,
            &ImportOptions {
                filename: Some("logos.txt".into()),
                ..Default::default()
            },
        );
        assert_eq!(logos_res.format, "logos");
        assert_eq!(logos_res.imported_notes, 1);
        assert!(logos_res.source.contains("@ROM.8.15-17") && logos_res.source.contains("#adoption"));

        let tsk = "From Verse\tTo Verse\tVotes\nGen.1.1\tJhn.1.1-Jhn.1.3\t180\nRom.8.1\tIsa.52.13-Isa.53.12\t42\nRom.8.1\tGen.1.2\t3\n";
        let tsk_res = import_to_leaf(
            tsk,
            &ImportOptions {
                filename: Some("cross_references.txt".into()),
                min_votes: 20,
                ..Default::default()
            },
        );
        assert_eq!(tsk_res.format, "tsk");
        assert_eq!(tsk_res.imported_xrefs, 2);
        assert_eq!(tsk_res.skipped, 1);
        assert!(tsk_res.source.contains("by source:tsk") && tsk_res.source.contains("JHN.1.1-3") && tsk_res.source.contains("ISA.52.13-53.12"));
        assert!(parse_document(&tsk_res.source).diagnostics.iter().all(|d| d.severity != "error"));
    }
}
