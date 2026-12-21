//! Zero-dependency verification suite implementing the Old Growth verification funnel:
//!   1. Type-Seal  -> `#![forbid(unsafe_code)]` at crate root
//!   2. Exhaust    -> 100% Cartesian enumeration of finite state machines (blame, v11n, styles)
//!   3. Law-Fuzz   -> Seeded deterministic xorshift64 adversarial UTF-8 & grammar generator
//!                    verifying universal black-box laws (totality, idempotence, round-trips,
//!                    order/scope algebra, and 3-way merge / scoped splice conservation)
//!   4. Vector-Pin -> Any counterexample discovered graduates into `vectors/v0.1.json`.

use std::cmp::Ordering;

#[cfg(feature = "full")]
use crate::intellisense::{complete_leaf, IntelliSenseMode, IntelliSenseRequest};
use crate::json::parse_json;
#[cfg(feature = "full")]
use crate::mutations::{
    apply_diagnostic_fix, extract_scoped_script, splice_scoped_script, stamp_statement_line_date,
    update_human_header_actor,
};
use crate::parser::{
    canonical_mark_style, format_document, parse_document, parsed_document_from_json,
    validate_proposal_fragment, validate_where_expr, ActorKind, Artifact,
};
use crate::phrase::{find_phrase_spans_utf16, find_phrase_spans_utf8};
#[cfg(feature = "full")]
use crate::query::{evaluate_query, parse_top_level_query};
use crate::refs::{
    classify_ref_scope, compare_canonical_ref, extract_inline_refs, human_ref_label, lookup_book,
    parse_ref, parse_ref_canonical, ref_in_scope, ref_overlaps, BOOKS,
};
use crate::v11n_eng::{eng_book_verse_counts, eng_max_verse};
use crate::where_syntax::{parse_where_ast, SimpleRegex};
#[cfg(feature = "full")]
use crate::workspace::has_semantic_leaf_changes;
use crate::workspace::merge_leaf_for_sync;
#[cfg(feature = "full")]
use crate::describe_leaf_commit;

/// Minimal deterministic PRNG (zero external crates, reproducible across platforms).
struct Rng(u64);

impl Rng {
    fn new(seed: u64) -> Self {
        Self(if seed == 0 { 0x9E37_79B9_7F4A_7C15 } else { seed })
    }

    fn next_u64(&mut self) -> u64 {
        let mut x = self.0;
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        self.0 = x;
        x
    }

    fn usize(&mut self, bound: usize) -> usize {
        (self.next_u64() as usize) % bound
    }

    fn pick<'a, T>(&mut self, slice: &'a [T]) -> &'a T {
        &slice[self.usize(slice.len())]
    }

    fn coin(&mut self, num: usize, den: usize) -> bool {
        self.usize(den) < num
    }
}

/// Deterministic delta-debugging shrinker (zero external deps, only invoked on failure paths).
/// Reduces any failing UTF-8 input by lines and Unicode scalar chunks to a minimal reproducer
/// ready to pin into Layer 4 (`vectors/v0.1.json`).
fn shrink_str(input: &str, still_fails: impl Fn(&str) -> bool) -> String {
    let mut best = input.to_string();
    if best.contains('\n') {
        let mut lines: Vec<String> = best.split_inclusive('\n').map(str::to_string).collect();
        let mut n = 2usize;
        while lines.len() >= 2 {
            let chunk = lines.len().div_ceil(n);
            let mut reduced = false;
            let mut i = 0usize;
            while i < lines.len() {
                let end = (i + chunk).min(lines.len());
                let mut cand = String::new();
                for (j, l) in lines.iter().enumerate() {
                    if j < i || j >= end {
                        cand.push_str(l);
                    }
                }
                if still_fails(&cand) {
                    best = cand;
                    lines = best.split_inclusive('\n').map(str::to_string).collect();
                    n = n.saturating_sub(1).max(2);
                    reduced = true;
                    break;
                }
                i = end;
            }
            if !reduced {
                if n >= lines.len() {
                    break;
                }
                n = (n * 2).min(lines.len());
            }
        }
    }

    let mut chars: Vec<char> = best.chars().collect();
    let mut n = 2usize;
    while !chars.is_empty() {
        let chunk = chars.len().div_ceil(n);
        let mut reduced = false;
        let mut i = 0usize;
        while i < chars.len() {
            let end = (i + chunk).min(chars.len());
            let cand: String = chars[..i].iter().chain(&chars[end..]).collect();
            if still_fails(&cand) {
                chars = cand.chars().collect();
                best = cand;
                n = n.saturating_sub(1).max(2);
                reduced = true;
                break;
            }
            i = end;
        }
        if !reduced {
            if n >= chars.len() {
                break;
            }
            n = (n * 2).min(chars.len());
        }
    }
    best
}

// =============================================================================
// LAYER 2: EXHAUSTIVE FINITE STATE PROOFS (100% Cartesian coverage)
// =============================================================================

#[test]
fn exhaustive_strict_blame_matrix() {
    let actors: &[(&str, ActorKind)] = &[
        ("human:dylan", ActorKind::Human),
        ("source:tsk", ActorKind::Source),
        ("ai:claude-sonnet", ActorKind::Ai),
        ("group:elders", ActorKind::Group),
        ("rule:grace-pass", ActorKind::Rule),
        ("tool:capture", ActorKind::Tool),
    ];
    let verifiers: &[Option<(&str, bool)>] = &[
        None,
        Some(("human:reviewer", true)),
        Some(("source:tsk", false)),
        Some(("ai:gemini", false)),
        Some(("group:elders", false)),
        Some(("rule:r1", false)),
        Some(("tool:capture", false)),
    ];

    let mut cases_checked = 0usize;
    for &(actor_str, ref actor_kind) in actors {
        for &verifier in verifiers {
            for &claims_verified in &[false, true] {
                for &via_header in &[false, true] {
                    cases_checked += 1;
                    let mut meta_parts: Vec<String> = Vec::new();
                    if !via_header {
                        meta_parts.push(format!("by {actor_str}"));
                    }
                    if let Some((v_str, _)) = verifier {
                        meta_parts.push(format!("verified {v_str} 2026-12-19"));
                    }
                    if claims_verified {
                        meta_parts.push("status verified".to_string());
                    }
                    let header_by = if via_header { actor_str } else { "human:owner" };
                    let bracket = if meta_parts.is_empty() {
                        String::new()
                    } else {
                        format!(" [{}]", meta_parts.join(", "))
                    };
                    let doc_src = format!("by {header_by}\n@ROM.8.1\n  mark gold{bracket}\n");
                    let parsed = parse_document(&doc_src);
                    assert_eq!(parsed.artifacts.len(), 1, "expected 1 mark for:\n{doc_src}");

                    let Artifact::Mark { blame, .. } = &parsed.artifacts[0] else {
                        panic!("expected Mark artifact");
                    };
                    assert_eq!(&blame.actor_kind, actor_kind);

                    let has_verifier = verifier.is_some();
                    let verifier_is_human = matches!(verifier, Some((_, true)));
                    let has_e003 = parsed.diagnostics.iter().any(|d| d.code == "E003");
                    let has_e005 = parsed.diagnostics.iter().any(|d| d.code == "E005");

                    let requires_verify = matches!(actor_kind, ActorKind::Ai | ActorKind::Tool);

                    // Law 1 & 2: Unverified AI/tool ALWAYS resolves to "proposed", never "verified"
                    // (even when paired with an illegal non-human verifier like `verified ai:...`).
                    if requires_verify && !verifier_is_human {
                        assert_eq!(blame.status, "proposed", "unverified AI/tool leaked verified:\n{doc_src}");
                    }
                    // Law 3: Non-AI/tool actors ALWAYS resolve to "verified".
                    if !requires_verify {
                        assert_eq!(blame.status, "verified", "non-AI/tool unexpectedly proposed:\n{doc_src}");
                    }
                    // Law 4: Human verifier ALWAYS resolves to "verified" without E003/E005.
                    if verifier_is_human {
                        assert_eq!(blame.status, "verified", "human-verified not verified:\n{doc_src}");
                        assert!(!has_e003, "unexpected E003 with human verifier:\n{doc_src}");
                        assert!(!has_e005, "unexpected E005 with human verifier:\n{doc_src}");
                    }
                    // Law 5 (E005): Any non-human verifier ALWAYS emits E005.
                    if has_verifier && !verifier_is_human {
                        assert!(has_e005, "missing E005 for non-human verifier:\n{doc_src}");
                    } else {
                        assert!(!has_e005, "spurious E005:\n{doc_src}");
                    }
                    // Law 6 (E003): Unverified AI/tool claiming `status verified` ALWAYS emits E003
                    // (including when paired with an illegal non-human verifier).
                    if requires_verify && claims_verified && !verifier_is_human {
                        assert!(has_e003, "missing E003 for AI/tool claiming status verified:\n{doc_src}");
                    } else {
                        assert!(!has_e003, "spurious E003:\n{doc_src}");
                    }
                }
            }
        }
    }
    assert_eq!(cases_checked, 168);

    // Law 7: `via` mediation separates human authorship (`by`) from automated placement/OCR (`via`).
    let mediated_src = "\
by human:dylan
@PRO.16.9
  note: [via tool:capture, date 2026-12-20]
    Plans are good, but ultimately it's God who establishes our steps.
@1CO.10.23
  note: [via ai:cf-gemma-4-26b, date 2026-12-20]
    We like laws, but laws don't require faith.
@ROM.8.1
  note: [via source:youversion, date 2026-12-20]
    Anchor verse from Sunday.
";
    let mediated = parse_document(mediated_src);
    assert!(mediated.diagnostics.is_empty(), "unexpected diags: {:?}", mediated.diagnostics);
    assert_eq!(mediated.artifacts.len(), 3);
    if let Artifact::Note { blame, .. } = &mediated.artifacts[0] {
        assert_eq!(blame.by, "human:dylan");
        assert_eq!(blame.actor_kind, ActorKind::Human);
        assert_eq!(blame.via.as_deref(), Some("tool:capture"));
        assert_eq!(blame.status, "proposed");
    } else {
        panic!("expected Note");
    }
    if let Artifact::Note { blame, .. } = &mediated.artifacts[1] {
        assert_eq!(blame.by, "human:dylan");
        assert_eq!(blame.via.as_deref(), Some("ai:cf-gemma-4-26b"));
        assert_eq!(blame.status, "proposed");
    } else {
        panic!("expected Note");
    }
    if let Artifact::Note { blame, .. } = &mediated.artifacts[2] {
        assert_eq!(blame.by, "human:dylan");
        assert_eq!(blame.via.as_deref(), Some("source:youversion"));
        assert_eq!(blame.status, "verified");
    } else {
        panic!("expected Note");
    }
    // Verifying preserves both `by human:dylan` and `via tool:capture` while transitioning to verified
    #[cfg(feature = "full")]
    {
        let verified_src = crate::verify_line(mediated_src, 3, "human:dylan", "2026-12-20");
        assert!(verified_src.contains("[via tool:capture, date 2026-12-20, verified human:dylan 2026-12-20]"));
        let verified_doc = parse_document(&verified_src);
        assert!(verified_doc.diagnostics.is_empty());
        if let Artifact::Note { blame, .. } = &verified_doc.artifacts[0] {
            assert_eq!(blame.by, "human:dylan");
            assert_eq!(blame.via.as_deref(), Some("tool:capture"));
            assert_eq!(blame.status, "verified");
            assert_eq!(blame.verified_by.as_deref(), Some("human:dylan"));
        } else {
            panic!("expected Note");
        }
        // Formatting round-trips `via` idempotently
        let fmt1 = crate::format_document(&verified_src);
        assert_eq!(fmt1, crate::format_document(&fmt1));
        assert!(fmt1.contains("[via tool:capture, verified human:dylan 2026-12-20, date 2026-12-20]"));
    }
    #[cfg(not(feature = "full"))]
    {
        let fmt1 = crate::format_document(mediated_src);
        assert_eq!(fmt1, crate::format_document(&fmt1));
        assert!(fmt1.contains("[via tool:capture, date 2026-12-20]"));
    }
    // Invalid `via` emits E002; unverified `via tool:*` claiming `status verified` emits E003
    let bad_via = parse_document("by human:dylan\n@ROM.8.1\n  note: [via bogus]\n    Hi\n");
    assert!(bad_via.diagnostics.iter().any(|d| d.code == "E002"));
    let spoof_via = parse_document("by human:dylan\n@ROM.8.1\n  note: [via tool:capture, status verified]\n    Hi\n");
    assert!(spoof_via.diagnostics.iter().any(|d| d.code == "E003"));
}

#[test]
fn exhaustive_v11n_books_and_style_aliases() {
    // 1. All 85 books, all 264 aliases, all 1,406 chapters exact boundary verification.
    let mut total_chapters = 0usize;
    for (idx, book) in BOOKS.iter().enumerate() {
        assert_eq!(book.order, idx, "book.order mismatch for {}", book.code);
        assert_eq!(lookup_book(book.code).map(|b| b.order), Some(idx));
        assert_eq!(lookup_book(&book.code.to_ascii_lowercase()).map(|b| b.order), Some(idx));
        assert_eq!(lookup_book(book.name).map(|b| b.order), Some(idx));
        assert_eq!(lookup_book(&format!("{}.", book.name)).map(|b| b.order), Some(idx));
        for &alias in book.aliases {
            assert_eq!(
                lookup_book(alias).map(|b| b.order),
                Some(idx),
                "alias '{alias}' failed for {}",
                book.code
            );
            assert_eq!(
                lookup_book(&alias.to_ascii_uppercase()).map(|b| b.order),
                Some(idx),
                "UPPER alias '{alias}' failed for {}",
                book.code
            );
        }

        let counts = eng_book_verse_counts(book.code).expect("missing verse counts");
        assert_eq!(counts.len(), book.chapters as usize);
        assert!(eng_max_verse(book.code, 0).is_none());
        assert!(eng_max_verse(book.code, book.chapters + 1).is_none());
        assert!(parse_ref(&format!("{}.0.1", book.code)).is_none());
        assert!(parse_ref(&format!("{}.{}.1", book.code, book.chapters + 1)).is_none());

        for ch in 1..=book.chapters {
            total_chapters += 1;
            let max_v = eng_max_verse(book.code, ch).expect("valid chapter");
            assert!(max_v >= 1);
            let first = format!("{}.{}.1", book.code, ch);
            let last = format!("{}.{}.{}", book.code, ch, max_v);
            assert_eq!(parse_ref_canonical(&first).as_deref(), Some(first.as_str()));
            assert_eq!(parse_ref_canonical(&last).as_deref(), Some(last.as_str()));
            assert!(parse_ref(&format!("{}.{}.0", book.code, ch)).is_none());
            assert!(parse_ref(&format!("{}.{}.{}", book.code, ch, max_v + 1)).is_none());
        }
    }
    assert_eq!(BOOKS.len(), 85);
    assert_eq!(total_chapters, 1406);

    // 2. All 22 mark style aliases -> idempotence under canonical_mark_style across casings.
    let style_aliases = [
        "gold", "yellow", "amber", "blue", "cyan", "teal", "green", "olive", "sage",
        "pink", "red", "rose", "crimson", "purple", "violet", "lavender", "orange", "peach",
        "underline", "u", "ul", "under",
    ];
    for alias in style_aliases {
        let variants = [
            alias.to_string(),
            alias.to_ascii_uppercase(),
            format!("  {alias}  "),
        ];
        for v in variants {
            let canon = canonical_mark_style(&v).expect("valid alias");
            assert_eq!(canonical_mark_style(canon), Some(canon), "style not idempotent: {canon}");
        }
    }
}

// =============================================================================
// LAYER 3: SEEDED DETERMINISTIC LAW-FUZZING (5 Universal Algebraic Laws)
// =============================================================================

fn gen_valid_ref(rng: &mut Rng) -> String {
    let book = rng.pick(BOOKS);
    let mode = rng.usize(5);
    if mode == 0 {
        return book.code.to_string();
    }
    let ch = (rng.usize(book.chapters as usize) + 1) as u16;
    if mode == 1 {
        return format!("{}.{}", book.code, ch);
    }
    let max_v = eng_max_verse(book.code, ch).unwrap_or(1);
    let v1 = (rng.usize(max_v as usize) + 1) as u16;
    match mode {
        2 => format!("{}.{}.{}", book.code, ch, v1),
        3 => {
            let v2 = v1 + (rng.usize((max_v - v1 + 1) as usize) as u16);
            if v2 == v1 {
                format!("{}.{}.{}", book.code, ch, v1)
            } else {
                format!("{}.{}.{}-{}", book.code, ch, v1, v2)
            }
        }
        _ => {
            let ch2 = ch + (rng.usize((book.chapters - ch + 1).min(3) as usize) as u16);
            if ch2 == ch {
                format!("{}.{}.{}", book.code, ch, v1)
            } else {
                let max_v2 = eng_max_verse(book.code, ch2).unwrap_or(1);
                let v2 = (rng.usize(max_v2 as usize) + 1) as u16;
                format!("{}.{}.{}-{}.{}", book.code, ch, v1, ch2, v2)
            }
        }
    }
}

#[test]
fn law_fuzz_bcv_order_scope_and_overlap_algebra() {
    let mut rng = Rng::new(0x1E4F_BC01_2026_0001);
    let refs: Vec<String> = (0..300).map(|_| gen_valid_ref(&mut rng)).collect();

    for r in &refs {
        let parsed = parse_ref(r).expect("generated ref must parse");
        // Law: canonicalization is idempotent.
        assert_eq!(parse_ref(&parsed.canonical), Some(parsed.clone()));
        assert_eq!(parse_ref_canonical(&parsed.canonical).as_deref(), Some(parsed.canonical.as_str()));
        // Law: ordering is reflexive.
        assert_eq!(compare_canonical_ref(r, r), Ordering::Equal);
        // Law: every valid ref is in scope of itself, its book, its testament, and its section.
        assert!(ref_in_scope(r, r), "self-scope failed for {r}");
        let book = lookup_book(&parsed.book).unwrap();
        assert!(ref_in_scope(r, book.code), "book-scope failed for {r}");
        assert!(ref_in_scope(r, book.testament), "testament-scope failed for {r}");
        assert!(ref_in_scope(r, book.section), "section-scope failed for {r}");
    }

    for _ in 0..1000 {
        let a = rng.pick(&refs);
        let b = rng.pick(&refs);
        let c = rng.pick(&refs);

        // Law: ordering is antisymmetric.
        assert_eq!(
            compare_canonical_ref(a, b),
            compare_canonical_ref(b, a).reverse(),
            "antisymmetry failed for ({a}, {b})"
        );
        // Law: ordering is transitive.
        let ab = compare_canonical_ref(a, b);
        let bc = compare_canonical_ref(b, c);
        if ab != Ordering::Greater && bc != Ordering::Greater {
            assert_ne!(
                compare_canonical_ref(a, c),
                Ordering::Greater,
                "transitivity failed for ({a}, {b}, {c})"
            );
        }
        // Law: overlap is symmetric.
        assert_eq!(
            ref_overlaps(a, b),
            ref_overlaps(b, a),
            "overlap symmetry failed for ({a}, {b})"
        );
    }
}

fn gen_structured_leaf_doc(rng: &mut Rng) -> String {
    let actors = ["human:dylan", "Human:Dylan", "ai:claude-sonnet", "source:tsk", "group:study"];
    let styles = ["gold", "yellow", "blue", "Teal", "red", "u", "underline", "purple"];
    let rels = ["quotes", "alludes", "fulfills", "parallel", "contrasts", "see"];
    let tags = ["#grace", "#law", "#spirit", "#gospel", "#hope", "#covenant"];
    let prose = [
        "No condemnation in Christ — see [[ROM.5.1]]",
        "Hebrew חֶסֶד and Greek ἀγάπη with “smart quotes”",
        "Path [not meta] and https://route.bible/ROM.8.1#v1",
        "Escaped \\\"quote\\\" and backslash \\\\ check",
        "Emoji 📖 and em-dash — inside prose",
    ];

    let mut out = String::new();
    if rng.coin(3, 4) {
        out.push_str(&format!("title \"Study {} — ἀγάπη\"\n", rng.usize(999)));
    }
    if rng.coin(1, 2) {
        out.push_str("v11n eng\n");
    }
    out.push_str(&format!("by {}\n", rng.pick(&actors)));
    if rng.coin(1, 2) {
        out.push_str("date 2026-12-19\n");
    }
    out.push('\n');

    let block_count = 1 + rng.usize(6);
    for _ in 0..block_count {
        match rng.usize(8) {
            0 => {
                // Chain block
                let r1 = gen_valid_ref(rng);
                let r2 = gen_valid_ref(rng);
                let r3 = gen_valid_ref(rng);
                out.push_str(&format!(
                    "chain \"Thread {}\" [rel {}]\n  {} -> {} => {}\n\n",
                    rng.usize(99),
                    rng.pick(&rels),
                    r1,
                    r2,
                    r3
                ));
            }
            1 => {
                // Rule block
                out.push_str(&format!(
                    "rule \"Rule {}\"\n  where text contains \"grace\" and in NT\n  mark {} {}\n  tag {} {}\n\n",
                    rng.usize(99),
                    rng.pick(&styles),
                    rng.pick(&tags),
                    rng.pick(&tags),
                    rng.pick(&tags)
                ));
            }
            2 => {
                // Closed fenced draft block (W007 staging fence, preserved verbatim by fmt)
                let p1 = rng.pick(&prose);
                out.push_str(&format!("::: Rom 8 {}\n{}\n\n  indented draft line\n:::\n\n", rng.pick(&tags), p1));
            }
            _ => {
                // @REF block
                let anchor = gen_valid_ref(rng);
                if rng.coin(1, 4) {
                    out.push_str("# Leading block comment\n");
                }
                out.push_str(&format!("@{anchor}\n"));
                let stmts = 1 + rng.usize(5);
                for _ in 0..stmts {
                    let meta = if rng.coin(1, 3) {
                        format!(" [by {}, date 2026-12-19]", rng.pick(&actors))
                    } else {
                        String::new()
                    };
                    match rng.usize(6) {
                        0 => {
                            let st = rng.pick(&styles);
                            let t1 = rng.pick(&tags);
                            let t2 = rng.pick(&tags);
                            if rng.coin(1, 2) {
                                out.push_str(&format!("  mark {st} \"quoted phrase\" {t2} {t1}{meta}\n"));
                            } else {
                                out.push_str(&format!("  hl {st} {t2} {t1}{meta}\n"));
                            }
                        }
                        1 => {
                            let arrow = if rng.coin(1, 2) { "->" } else { "<->" };
                            let t1 = gen_valid_ref(rng);
                            let t2 = gen_valid_ref(rng);
                            let rel = rng.pick(&rels);
                            if rng.coin(1, 2) {
                                out.push_str(&format!("  xref {arrow} {t1}, {t2} [rel {rel}]\n"));
                            } else {
                                out.push_str(&format!("  {arrow} {t1} [rel {rel}]\n"));
                            }
                        }
                        2 => {
                            let t1 = rng.pick(&tags);
                            let p1 = rng.pick(&prose);
                            let p2 = rng.pick(&prose);
                            out.push_str(&format!("  note: {t1}{meta}\n    {p1}\n\n    {p2}\n"));
                        }
                        3 => {
                            // Legacy inline note auto-converted by formatter
                            let t1 = rng.pick(&tags);
                            out.push_str(&format!("  note \"Legacy inline note — [[JHN.3.16]]\" {t1}{meta}\n"));
                        }
                        4 => {
                            // Shorthand bullet note
                            let p1 = rng.pick(&prose);
                            out.push_str(&format!("  - {p1}\n    - nested bullet\n"));
                        }
                        _ => {
                            out.push_str(&format!(
                                "  read 2026-12-18, 2026-12-19 [plan \"Bible in a Year\", tr bsb]\n"
                            ));
                        }
                    }
                }
                out.push('\n');
            }
        }
    }
    out
}

#[test]
fn law_fuzz_leaf_formatter_idempotence_and_json_roundtrip() {
    let mut rng = Rng::new(0x1E4F_F047_2026_0002);
    for case_id in 0..400 {
        let doc = gen_structured_leaf_doc(&mut rng);
        let parsed = parse_document(&doc);

        // Law: to_json() ALWAYS emits valid JSON that round-trips through parsed_document_from_json.
        let json = parsed.to_json();
        let val = parse_json(&json)
            .unwrap_or_else(|e| panic!("invalid JSON on case {case_id}: {e}\ndoc:\n{doc}\njson:\n{json}"));
        let rehydrated = parsed_document_from_json(&val);
        assert_eq!(rehydrated.artifacts.len(), parsed.artifacts.len(), "artifact count drift on case {case_id}");
        assert_eq!(rehydrated.chains.len(), parsed.chains.len(), "chain count drift on case {case_id}");
        assert_eq!(rehydrated.rules.len(), parsed.rules.len(), "rule count drift on case {case_id}");

        // Law: format_document is strictly idempotent: fmt(fmt(x)) == fmt(x).
        let fmt1 = format_document(&doc);
        let fmt2 = format_document(&fmt1);
        if fmt1 != fmt2 {
            let minimal = shrink_str(&doc, |c| {
                let a = format_document(c);
                format_document(&a) != a
            });
            panic!(
                "formatter not idempotent on case {case_id}:\n--- minimal ({} B -> {} B) ---\n{minimal:?}\n--- fmt1 ---\n{fmt1}\n--- fmt2 ---\n{fmt2}",
                doc.len(),
                minimal.len()
            );
        }

        // Law: formatted output parses cleanly into valid JSON and diffing never panics.
        let parsed_fmt = parse_document(&fmt1);
        let json_fmt = parsed_fmt.to_json();
        assert!(parse_json(&json_fmt).is_ok(), "invalid JSON after format on case {case_id}");
        #[cfg(feature = "full")]
        let _ = describe_leaf_commit(Some(&doc), &fmt1, "study.leaf");
    }
}

fn gen_adversarial_utf8(rng: &mut Rng) -> String {
    const TOKENS: &[&str] = &[
        "@", "#", "\"", "\\", "[", "]", ":", ".", "-", "/", "{", "}", "(", ")", ",", ":::", "```",
        "|", "&", "~", "=", ">", "<", " ", "\t", "\n", "\r\n", "\0", "\x07", "\x1f",
        "é", "İ", "\u{0307}", "\u{00A0}", "—", "–", "“", "”", "→", "↔", "חֶסֶד", "ἀγάπη", "ς", "📖", "🙏🏽",
        "by", "mark", "xref", "note:", "note", "read", "chain", "rule", "where",
        "ROM.8.1", "PS2", "S3Y", "1CO", "text", "matches", "and", "or", "not",
        "has", "question", "[[JHN.3.16]]", "human:a", "ai:b", "verified", "rel",
        "plan", "tr", "status", "999999", "0", "1", "a{999}", "((a+)+)",
    ];
    let len = rng.usize(24);
    let mut s = String::with_capacity(len * 4);
    for _ in 0..len {
        s.push_str(rng.pick(TOKENS));
    }
    s
}

#[test]
fn law_fuzz_adversarial_utf8_totality_across_all_entry_points() {
    let mut rng = Rng::new(0x1E4F_AD7E_2026_0003);
    #[cfg(feature = "full")]
    let sample_doc = parse_document(
        "by human:dylan\n@ROM.8.1\n  mark gold \"no condemnation\" #grace\n  note:\n    See [[JHN.3.16]]?\n",
    );

    for case_id in 0..1000 {
        let s = gen_adversarial_utf8(&mut rng);

        // 1. Parser + JSON round-trip totality
        let parsed = parse_document(&s);
        let json = parsed.to_json();
        if parse_json(&json).is_err() {
            let minimal = shrink_str(&s, |c| parse_json(&parse_document(c).to_json()).is_err());
            panic!(
                "to_json produced invalid JSON on adversarial case {case_id}: orig={s:?} minimal={minimal:?}"
            );
        }

        // 2. Formatter totality + idempotence even on adversarial garbage
        let f1 = format_document(&s);
        let f2 = format_document(&f1);
        if f1 != f2 {
            let minimal = shrink_str(&s, |c| {
                let a = format_document(c);
                format_document(&a) != a
            });
            panic!(
                "formatter not idempotent on adversarial case {case_id}: orig={s:?} minimal={minimal:?}"
            );
        }

        // 3. Refs & inline refs totality
        let _ = parse_ref(&s);
        let _ = parse_ref_canonical(&s);
        let _ = human_ref_label(&s);
        let _ = classify_ref_scope(&s);
        let _ = extract_inline_refs(&s);

        // 4. Query & regex validator totality (must never panic or blow up)
        let _ = validate_where_expr(&s);
        let _ = parse_where_ast(&s);
        #[cfg(feature = "full")]
        {
            let _ = parse_top_level_query(&s);
            let _ = evaluate_query(&s, &sample_doc);
        }

        // 5. JSON parser totality
        let _ = parse_json(&s);

        // 6. IntelliSense & Legend totality at arbitrary UTF-16 carets (including mid-surrogate & OOB)
        #[cfg(feature = "full")]
        {
            let utf16_len = s.encode_utf16().count();
            let probe_cursors = [0, utf16_len / 2, utf16_len, utf16_len.saturating_add(3)];
            let cursor = *rng.pick(&probe_cursors);
            let mode = *rng.pick(&[
                IntelliSenseMode::Script,
                IntelliSenseMode::Inline,
                IntelliSenseMode::Query,
            ]);
            let req = IntelliSenseRequest {
                mode,
                text: s.clone(),
                cursor_utf16: cursor,
                manual: rng.coin(1, 2),
                current_chapter: Some("ROM.8".to_string()),
                ..IntelliSenseRequest::default()
            };
            let res = complete_leaf(&req);
            assert!(parse_json(&res.to_json()).is_ok(), "invalid intellisense JSON on case {case_id}");
        }

        // 7. Line-mutation helpers & phrase matcher totality on adversarial UTF-8
        #[cfg(feature = "full")]
        {
            let _ = stamp_statement_line_date(&s, 1, "2026-12-19");
            let _ = update_human_header_actor(&s, "human:dylan");
            let _ = apply_diagnostic_fix(&s, "E007", 1, "human:dylan");
        }
        let q_probe = gen_adversarial_utf8(&mut rng);
        let _ = find_phrase_spans_utf8(&s, &q_probe, true);
        let _ = find_phrase_spans_utf16(&s, &q_probe, true);
        let _ = validate_proposal_fragment(&s);
        #[cfg(feature = "full")]
        {
            let conv = crate::convert::convert_draft_blocks(&s, None, None, "BSB", "2026-12-20");
            assert!(parse_json(&conv.to_json()).is_ok(), "invalid convert JSON on case {case_id}");
        }
    }

    // Pinned Layer-4 counterexamples discovered by RED TEAMER & Law-Fuzz:
    // 0a. Multi-char lowercasing (İ U+0130 -> i + U+0307) overlapping UTF-8 byte spans must never panic.
    let _ = find_phrase_spans_utf16("\u{0307}\u{0130}i", "\u{0307}i", true);
    // 0b. Leading non-ASCII whitespace (NBSP) in Query IntelliSense must never panic on byte slice.
    #[cfg(feature = "full")]
    {
        let nbsp_req = IntelliSenseRequest {
            mode: IntelliSenseMode::Query,
            text: "\u{00A0}\u{00A0}\u{00A0}notes ".to_string(),
            cursor_utf16: 9,
            manual: true,
            current_chapter: Some("ROM.8".to_string()),
            ..IntelliSenseRequest::default()
        };
        let nbsp_res = complete_leaf(&nbsp_req);
        assert!(parse_json(&nbsp_res.to_json()).is_ok());
        assert!(!nbsp_res.items.is_empty(), "leading NBSP query should still suggest clauses");
    }
    // 1. Multi-byte smart quote at byte boundary inside top-level query keyword matching.
    #[cfg(feature = "full")]
    {
        let _ = parse_top_level_query("marks ”where in NT");
        let _ = evaluate_query("marks ”where in NT", &sample_doc);
    }
    // 2. Non-space arrow after `xref` and arrow inside quoted `mark` text preserve formatter idempotence.
    for tricky in [
        "xref↔note1CO>note:by,-)question|\"((a+)+)1CO",
        "“\"”",
        "by human:dylan\n\n@ROM.8.1\n  mark gold \"from death->life\" #grace [date 2026-12-19]\n",
    ] {
        let a = format_document(tricky);
        let b = format_document(&a);
        assert_eq!(a, b, "pinned idempotence regression failed for: {tricky:?}");
    }
    let mark_arrow = format_document(
        "by human:dylan\n\n@ROM.8.1\n  mark gold \"from death->life\" #grace [date 2026-12-19]\n",
    );
    assert!(
        mark_arrow.contains("\"from death->life\""),
        "formatter corrupted arrow inside mark quote:\n{mark_arrow}"
    );
}

#[test]
fn law_fuzz_three_way_merge_and_scoped_splice_conservation() {
    let mut rng = Rng::new(0x1E4F_3E96_2026_0004);

    for case_id in 0..100 {
        let base = format_document(&gen_structured_leaf_doc(&mut rng));

        // Law 1: Identical local & remote merge is a strict no-op.
        let same = merge_leaf_for_sync(&base, &base, Some(&base));
        assert!(!same.changed, "identical sync merge unexpectedly changed on case {case_id}");
        assert_eq!(same.merged, base);

        // Law 2: Local-only edit against unchanged remote preserves local & produces idempotent .leaf.
        let local_added = format!("{base}\n@JHN.3.16\n  mark gold #love\n");
        let local_only = merge_leaf_for_sync(&local_added, &base, Some(&base));
        let merged_doc = parse_document(&local_only.merged);
        assert!(
            merged_doc.artifacts.iter().any(|a| matches!(a, Artifact::Mark { ref_str, .. } if ref_str == "JHN.3.16")),
            "local-only mark dropped in merge on case {case_id}"
        );
        let mf1 = format_document(&local_only.merged);
        let mf2 = format_document(&mf1);
        assert_eq!(mf1, mf2);

        // Law 3: Scoped extract + untouched splice preserves semantic equivalence.
        #[cfg(feature = "full")]
        {
            let scoped = format!(
                "by human:dylan\n\n@GEN.1.1\n  mark blue #creation\n\n@ROM.8.1\n  mark gold \"no condemnation\" #grace\n  note: #study\n    Line one ({case_id})\n\n@JHN.3.16\n  xref -> ROM.5.8 [rel parallel]\n"
            );
            let slice = extract_scoped_script(&scoped, "chapter", "ROM.8");
            let spliced = splice_scoped_script(&scoped, "chapter", "ROM.8", &slice.text);
            assert!(
                !has_semantic_leaf_changes(&scoped, &spliced),
                "untouched scoped extract+splice introduced semantic diff on case {case_id}:\n--- orig ---\n{scoped}\n--- spliced ---\n{spliced}"
            );
        }
    }

    // Law 4: Explicit 3-way tombstone preservation (local deletes GEN.1.1 while remote adds JHN.3.16).
    let base = "by human:dylan\n\n@GEN.1.1\n  mark blue #creation\n\n@ROM.8.1\n  mark gold #grace\n";
    let local = "by human:dylan\n\n@ROM.8.1\n  mark gold #grace\n";
    let remote = "by human:dylan\n\n@GEN.1.1\n  mark blue #creation\n\n@ROM.8.1\n  mark gold #grace\n\n@JHN.3.16\n  mark pink #love\n";
    let merged = merge_leaf_for_sync(local, remote, Some(base));
    let parsed = parse_document(&merged.merged);
    assert!(
        !parsed.artifacts.iter().any(|a| matches!(a, Artifact::Mark { ref_str, .. } if ref_str == "GEN.1.1")),
        "3-way merge resurrected locally deleted GEN.1.1:\n{}",
        merged.merged
    );
    assert!(
        parsed.artifacts.iter().any(|a| matches!(a, Artifact::Mark { ref_str, .. } if ref_str == "JHN.3.16")),
        "3-way merge dropped remote JHN.3.16:\n{}",
        merged.merged
    );
    assert!(
        parsed.artifacts.iter().any(|a| matches!(a, Artifact::Mark { ref_str, .. } if ref_str == "ROM.8.1")),
        "3-way merge dropped shared ROM.8.1:\n{}",
        merged.merged
    );
}

#[test]
fn bounded_depth_and_complexity_guards_reject_adversarial_inputs() {
    // 1. JSON nesting depth guard (arrays & objects)
    let deep_arr = format!("{}{}", "[".repeat(500), "]".repeat(500));
    let err_arr = parse_json(&deep_arr).expect_err("deep JSON array must fail cleanly");
    assert!(err_arr.contains("depth"), "unexpected JSON array error: {err_arr}");

    let deep_obj = format!("{{\"a\":{}}}", "{\"a\":".repeat(500) + "0" + &"}".repeat(500));
    let err_obj = parse_json(&deep_obj).expect_err("deep JSON object must fail cleanly");
    assert!(err_obj.contains("depth"), "unexpected JSON object error: {err_obj}");

    let ok_arr = format!("{}{}", "[".repeat(64), "]".repeat(64));
    assert!(parse_json(&ok_arr).is_ok(), "moderate JSON nesting (64) must remain valid");

    // 2. Where-expression paren depth, unary `not` depth, and clause-count bounds
    let deep_where = format!("{}book = GEN{}", "(".repeat(200), ")".repeat(200));
    let err_where = parse_where_ast(&deep_where).expect_err("deep where parens must fail cleanly");
    assert!(err_where.contains("depth"), "unexpected where depth error: {err_where}");

    let deep_not = format!("{}book = GEN", "not ".repeat(200));
    let err_not = parse_where_ast(&deep_not).expect_err("deep where `not` chain must fail cleanly");
    assert!(err_not.contains("depth"), "unexpected where `not` error: {err_not}");

    let long_and = format!("{}book = GEN", "book = GEN and ".repeat(600));
    let err_and = parse_where_ast(&long_and).expect_err("excessive where clause chain must fail cleanly");
    assert!(err_and.contains("complexity"), "unexpected where complexity error: {err_and}");

    let ok_where = format!("{}book = GEN{}", "(".repeat(16), ")".repeat(16));
    assert!(parse_where_ast(&ok_where).is_ok(), "moderate where nesting (16) must remain valid");

    // Reachable end-to-end via `.leaf` rule parsing -> clean E016 diagnostic, zero panic/trap
    let leaf_rule = format!("by human:dylan\nrule \"r\"\n  where {deep_where}\n  mark gold\n");
    let doc = parse_document(&leaf_rule);
    assert!(
        doc.diagnostics.iter().any(|d| d.code == "E016"),
        "deep rule where expression must emit E016 diagnostic"
    );

    // 3. Regex paren depth, postfix quantifier depth, and nested brace-quantifier AST bomb
    let deep_re = format!("{}a{}", "(".repeat(200), ")".repeat(200));
    let err_re = SimpleRegex::compile(&deep_re, "").expect_err("deep regex parens must fail cleanly");
    assert!(err_re.contains("depth"), "unexpected regex depth error: {err_re}");

    let deep_quant = format!("a{}", "?".repeat(200));
    let err_q = SimpleRegex::compile(&deep_quant, "").expect_err("deep postfix quantifiers must fail cleanly");
    assert!(err_q.contains("depth"), "unexpected regex quantifier depth error: {err_q}");

    // 32-byte exponential AST bomb: 64^4 = 16,777,216 nodes without parse-time budget guard.
    let bomb = "((((a{64}){64}){64}){64})";
    let err_bomb = SimpleRegex::compile(bomb, "").expect_err("nested brace bomb must fail before AST cloning");
    assert!(err_bomb.contains("complexity"), "unexpected regex bomb error: {err_bomb}");

    // Legitimate nested regex & long epsilon-chain NFA matching remain accurate (iterative add_state)
    let ok_re = SimpleRegex::compile("((a|b){4}){4}", "").expect("valid nested regex");
    assert!(ok_re.is_match("abababababababab"));
    assert!(!ok_re.is_match("abab"));

    let eps_chain = format!("{}z", "(?:|)".repeat(300));
    let eps_re = SimpleRegex::compile(&eps_chain, "").expect("valid epsilon chain");
    assert!(eps_re.is_match("z"));
    assert!(!eps_re.is_match("y"));
}

#[test]
fn counterexample_shrinker_minimizes_failing_inputs() {
    let noisy = "by human:dylan\n@GEN.1.1\n  mark gold #ok\n@ROM.8.1\n  note: חֶסֶד prefix xref↔boom suffix 📖\n@REV.22.21\n  mark blue\n";
    let shrunk = shrink_str(noisy, |cand| cand.contains("xref↔"));
    assert_eq!(shrunk, "xref↔");
    assert!(shrunk.len() < noisy.len() / 10);
}
