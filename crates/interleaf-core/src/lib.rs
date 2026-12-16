pub mod parser;
pub mod refs;
pub mod v11n_eng;

pub use parser::{
    format_document, parse_actor, parse_document, validate_where_expr, ActorKind, Artifact, Blame,
    ChainDef, Diagnostic, DocHeader, ParsedDocument, RuleDef,
};
pub use refs::{lookup_book, parse_ref, BookMeta, ParsedRef, BOOKS};
pub use v11n_eng::eng_max_verse;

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
        assert!(validate_where_expr("ref in ROM and text ~ /grace").is_err());
        assert!(validate_where_expr("ref in ROM and strongs =").is_err());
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
}
