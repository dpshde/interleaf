//! Single-source offline deterministic converter for column-0 fenced draft blocks
//! (`::: [optional ref / #tags] ... :::`) into canonical `.leaf` `@REF` proposals.
//!
//! Zero external crates (`std` only), exposed symmetrically via WASM, C-FFI, npm, Swift, and Go:
//! - Explicit refs (`Rom 8:28 - ...`, `Proverbs 16:9:`, `@ROM.8.1`, `v. 9`, `[[REF]]`) snap
//!   deterministically via `parse_ref`.
//! - Explicit cross-references (`cf. Rom 5:1`, `see Isa 53:5`, `-> GAL.2.16`, `<-> JHN.3.18`)
//!   emit `xref` lines anchored to the active passage.
//! - Unreferenced notes/paraphrases ground offline via `v6-Det` (`SearchEngineCache` + `CorpusIndex`)
//!   with battle-tested score, margin, and content-word overlap guards so non-Scripture lines
//!   stay safely inside a kept `::: ... :::` fence rather than hallucinating a bogus verse.
//! - Every emitted artifact carries `[via tool:convert, date YYYY-MM-DD]` so strict Rust provenance
//!   marks it `proposed` for one-key human verification in Proposal Triage.

use crate::bridge::SearchEngineCache;
use crate::json::{push_json_escaped, push_json_usize};
use crate::parser::{
    draft_fence_open, format_document, is_draft_fence_close_with, parse_document,
};
use crate::query::CorpusIndex;
use crate::refs::{extract_inline_refs, lookup_book, parse_ref, ref_in_scope, ParsedRef};
use crate::search::ScriptureSearchHit;
use crate::workspace::normalize_tag;
use std::collections::{BTreeSet, HashSet};

#[derive(Debug, Clone)]
pub struct ConvertDraftResult {
    pub source: String,
    pub preview: String,
    pub converted_blocks: usize,
    pub converted_artifacts: usize,
    pub remaining_blocks: usize,
    pub changed: bool,
}

impl ConvertDraftResult {
    pub fn to_json(&self) -> String {
        let mut out = String::with_capacity(self.source.len() + self.preview.len() + 192);
        out.push_str("{\"source\":");
        push_json_escaped(&mut out, &self.source);
        out.push_str(",\"preview\":");
        push_json_escaped(&mut out, &self.preview);
        out.push_str(",\"convertedBlocks\":");
        push_json_usize(&mut out, self.converted_blocks);
        out.push_str(",\"convertedArtifacts\":");
        push_json_usize(&mut out, self.converted_artifacts);
        out.push_str(",\"remainingBlocks\":");
        push_json_usize(&mut out, self.remaining_blocks);
        out.push_str(",\"changed\":");
        out.push_str(if self.changed { "true" } else { "false" });
        out.push('}');
        out
    }
}

const OVERLAP_STOPWORDS: &[&str] = &[
    "about", "after", "again", "all", "also", "and", "any", "are", "been", "before", "being",
    "between", "bit", "but", "buy", "can", "could", "day", "did", "does", "even", "every", "feel",
    "feels", "felt", "few", "for", "from", "gas", "get", "god", "got", "had", "has", "have", "her",
    "here", "him", "himself", "his", "how", "into", "its", "just", "know", "let", "life", "like",
    "literally", "lol", "lord", "made", "make", "makes", "man", "may", "mom", "more", "most",
    "much", "never", "new", "not", "now", "off", "old", "one", "only", "other", "our", "ours",
    "out", "over", "own", "put", "really", "said", "say", "says", "see", "seem", "seems", "she",
    "should", "show", "shows", "some", "still", "such", "than", "that", "the", "their", "them",
    "then", "there", "these", "they", "thing", "things", "think", "this", "those", "through",
    "too", "two", "use", "very", "want", "was", "way", "were", "what", "when", "where", "which",
    "while", "who", "why", "will", "with", "without", "would", "yet", "you", "your",
];

fn is_overlap_stopword(w: &str) -> bool {
    OVERLAP_STOPWORDS.binary_search(&w).is_ok()
}

fn extract_content_words(text: &str) -> HashSet<String> {
    let mut out = HashSet::new();
    let mut cur = String::new();
    for ch in text.chars() {
        if ch.is_ascii_alphanumeric() {
            cur.push(ch.to_ascii_lowercase());
        } else if !cur.is_empty() {
            if cur.len() >= 3 && !is_overlap_stopword(&cur) {
                out.insert(std::mem::take(&mut cur));
            } else {
                cur.clear();
            }
        }
    }
    if cur.len() >= 3 && !is_overlap_stopword(&cur) {
        out.insert(cur);
    }
    out
}

fn count_verse_content_overlap(query: &str, verse_text: &str) -> usize {
    let q_words = extract_content_words(query);
    let v_words = extract_content_words(verse_text);
    let mut hits = 0usize;
    for w in &q_words {
        if v_words.contains(w) {
            hits += 1;
            continue;
        }
        if w.len() >= 5 {
            let prefix = &w[..5];
            if v_words.iter().any(|vw| vw.starts_with(prefix)) {
                hits += 1;
            }
        }
    }
    hits
}

fn same_local_passage(a: &ScriptureSearchHit, b: &ScriptureSearchHit) -> bool {
    a.book == b.book && a.chapter.abs_diff(b.chapter) <= 1 && a.verse.abs_diff(b.verse) <= 3
}

fn word_count(s: &str) -> usize {
    s.split_whitespace().count()
}

fn is_valid_iso_date(s: &str) -> bool {
    let b = s.as_bytes();
    if b.len() != 10 || b[4] != b'-' || b[7] != b'-' {
        return false;
    }
    b[0..4].iter().all(u8::is_ascii_digit)
        && b[5..7].iter().all(u8::is_ascii_digit)
        && b[8..10].iter().all(u8::is_ascii_digit)
}

#[derive(Debug, Clone)]
struct FenceHint {
    raw: String,
    scope: Option<ParsedRef>,
    tags: Vec<String>,
}

fn parse_fence_hint(raw_hint: &str) -> FenceHint {
    let trimmed = raw_hint.trim();
    let mut tags_set = BTreeSet::new();
    let mut ref_tokens: Vec<&str> = Vec::new();
    for tok in trimmed.split_whitespace() {
        if tok.starts_with('#') {
            if let Some(t) = normalize_tag(tok) {
                tags_set.insert(t);
            }
        } else {
            let cleaned = tok.strip_prefix('@').unwrap_or(tok);
            if !cleaned.is_empty() {
                ref_tokens.push(cleaned);
            }
        }
    }
    let scope_candidate = ref_tokens.join(" ");
    let scope = if scope_candidate.is_empty() {
        None
    } else {
        parse_ref(&scope_candidate)
    };
    FenceHint {
        raw: trimmed.to_string(),
        scope,
        tags: tags_set.into_iter().collect(),
    }
}

fn is_verse_level(r: &ParsedRef) -> bool {
    r.verse_start.is_some()
}

/// Resolves relative verse notation (`v. 9`, `v9`, `vv. 1-4`, `verse 9`) inside an active chapter.
fn parse_relative_verse_ref(raw: &str, active_ctx: Option<&ParsedRef>) -> Option<ParsedRef> {
    let ctx = active_ctx?;
    let ch = ctx.chapter?;
    let s = raw.trim();
    let low = s.to_ascii_lowercase();
    let rest = if let Some(r) = low.strip_prefix("verses ") {
        &s[7..].get(..r.len())?
    } else if let Some(r) = low.strip_prefix("verse ") {
        &s[6..].get(..r.len())?
    } else if let Some(r) = low.strip_prefix("vv.") {
        &s[3..].get(..r.len())?
    } else if let Some(r) = low.strip_prefix("vv ") {
        &s[3..].get(..r.len())?
    } else if let Some(r) = low.strip_prefix("v.") {
        &s[2..].get(..r.len())?
    } else if let Some(r) = low.strip_prefix("v ") {
        &s[2..].get(..r.len())?
    } else if low.starts_with('v') && s.len() >= 2 && s.as_bytes()[1].is_ascii_digit() {
        &s[1..]
    } else {
        return None;
    };
    let num_part = rest.trim().replace(['\u{2013}', '\u{2014}'], "-");
    if num_part.is_empty()
        || !num_part
            .bytes()
            .all(|b| b.is_ascii_digit() || b == b'-')
    {
        return None;
    }
    parse_ref(&format!("{}.{}.{}", ctx.book, ch, num_part))
}

fn parse_ref_or_relative(raw: &str, active_ctx: Option<&ParsedRef>) -> Option<ParsedRef> {
    let cleaned = raw
        .trim()
        .trim_start_matches('@')
        .trim_matches(|c: char| matches!(c, '(' | ')' | '[' | ']' | ':' | ';' | '.'));
    if cleaned.is_empty() {
        return None;
    }
    let norm = cleaned.replace(['\u{2013}', '\u{2014}'], "-");
    if let Some(p) = parse_ref(&norm) {
        return Some(p);
    }
    parse_relative_verse_ref(&norm, active_ctx)
}

/// Checks if a standalone line is a pure passage header (e.g., `Rom 8:1`, `@PRO.16.9 #wisdom`, `v. 9`).
fn parse_standalone_ref_header(
    line: &str,
    active_ctx: Option<&ParsedRef>,
) -> Option<(ParsedRef, Vec<String>)> {
    let trimmed = line.trim().trim_end_matches(':').trim();
    if trimmed.is_empty() {
        return None;
    }
    let mut tags = BTreeSet::new();
    let mut ref_parts = Vec::new();
    for tok in trimmed.split_whitespace() {
        if tok.starts_with('#') {
            if let Some(t) = normalize_tag(tok) {
                tags.insert(t);
            }
        } else {
            ref_parts.push(tok);
        }
    }
    if ref_parts.is_empty() || ref_parts.len() > 5 {
        return None;
    }
    let candidate = ref_parts.join(" ");
    let parsed = parse_ref_or_relative(&candidate, active_ctx)?;
    Some((parsed, tags.into_iter().collect()))
}

/// Splits a line with an explicit leading Scripture reference prefix:
/// - `Rom 8:28 - All things work together for good`
/// - `Proverbs 16:9: Plans are good, God establishes our steps`
/// - `JHN.3.16 — God so loved the world`
/// - `(Rom 8:1) There is now no condemnation`
/// - `v. 9 - The heart of man plans his way`
fn split_leading_ref_prefix(
    line: &str,
    active_ctx: Option<&ParsedRef>,
) -> Option<(ParsedRef, String)> {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Some(inner) = trimmed.strip_prefix('(') {
        if let Some(close) = inner.find(')') {
            let head = &inner[..close];
            let tail = inner[close + 1..].trim_start_matches([' ', '\t', '-', ':', '\u{2013}', '\u{2014}']).trim();
            if !tail.is_empty() {
                if let Some(p) = parse_ref_or_relative(head, active_ctx) {
                    return Some((p, tail.to_string()));
                }
            }
        }
    }
    let seps: &[&str] = &[" — ", " – ", " - ", ": ", " | ", "\t", "—", "–"];
    let mut best: Option<(usize, usize)> = None;
    for sep in seps {
        if let Some(pos) = trimmed.find(sep) {
            if pos > 0 && pos <= 42 {
                if best.map_or(true, |(bp, _)| pos < bp) {
                    best = Some((pos, sep.len()));
                }
            }
        }
    }
    if let Some((pos, sep_len)) = best {
        let head = trimmed[..pos].trim();
        let tail = trimmed[pos + sep_len..].trim();
        if !tail.is_empty() {
            if let Some(p) = parse_ref_or_relative(head, active_ctx) {
                return Some((p, tail.to_string()));
            }
        }
    }
    None
}

#[derive(Debug, Clone)]
struct ParsedXrefLine {
    bidirectional: bool,
    rel: &'static str,
    targets: Vec<String>,
}

fn parse_explicit_xref_line(line: &str, active_ctx: Option<&ParsedRef>) -> Option<ParsedXrefLine> {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return None;
    }
    let stripped_bullet = trimmed
        .strip_prefix("- ")
        .or_else(|| trimmed.strip_prefix("* "))
        .map(str::trim)
        .unwrap_or(trimmed);
    let low = stripped_bullet.to_ascii_lowercase();

    let (bidir, rel, rest): (bool, &'static str, &str) = if let Some(r) = stripped_bullet.strip_prefix("xref ") {
        let r = r.trim();
        if let Some(t) = r.strip_prefix("<->") {
            (true, "see", t)
        } else if let Some(t) = r.strip_prefix("->") {
            (false, "see", t)
        } else {
            return None;
        }
    } else if let Some(t) = stripped_bullet.strip_prefix("<->") {
        (true, "see", t)
    } else if let Some(t) = stripped_bullet.strip_prefix("<=>") {
        (true, "see", t)
    } else if let Some(t) = stripped_bullet.strip_prefix('\u{2194}') {
        (true, "see", t)
    } else if let Some(t) = stripped_bullet.strip_prefix("->") {
        (false, "see", t)
    } else if let Some(t) = stripped_bullet.strip_prefix("=>") {
        (false, "see", t)
    } else if let Some(t) = stripped_bullet.strip_prefix('\u{2192}') {
        (false, "see", t)
    } else if low.starts_with("cf. ") || low.starts_with("cf ") || low.starts_with("cf:") {
        let off = if low.starts_with("cf. ") { 4 } else { 3 };
        (false, "see", &stripped_bullet[off..])
    } else if low.starts_with("see also ") {
        (false, "see", &stripped_bullet[9..])
    } else if low.starts_with("see: ") {
        (false, "see", &stripped_bullet[5..])
    } else if low.starts_with("see ") {
        (false, "see", &stripped_bullet[4..])
    } else if low.starts_with("compare ") {
        (false, "parallel", &stripped_bullet[8..])
    } else if low.starts_with("parallel: ") || low.starts_with("parallel ") {
        let off = if low.starts_with("parallel: ") { 10 } else { 9 };
        (false, "parallel", &stripped_bullet[off..])
    } else if low.starts_with("quotes ") {
        (false, "quotes", &stripped_bullet[7..])
    } else if low.starts_with("alludes to ") {
        (false, "alludes", &stripped_bullet[11..])
    } else if low.starts_with("fulfills ") {
        (false, "fulfills", &stripped_bullet[9..])
    } else if low.starts_with("contrasts with ") {
        (false, "contrasts", &stripped_bullet[15..])
    } else if low.starts_with("contrasts ") {
        (false, "contrasts", &stripped_bullet[10..])
    } else {
        return None;
    };

    let clean_rest = rest.trim().trim_end_matches('.');
    if clean_rest.is_empty() {
        return None;
    }
    let mut targets = Vec::new();
    for seg in clean_rest.split([',', ';']) {
        let s = seg.trim();
        if s.is_empty() {
            continue;
        }
        let parsed = parse_ref_or_relative(s, active_ctx)?;
        if !targets.contains(&parsed.canonical) {
            targets.push(parsed.canonical);
        }
    }
    if targets.is_empty() {
        None
    } else {
        Some(ParsedXrefLine {
            bidirectional: bidir,
            rel,
            targets,
        })
    }
}

fn split_inline_allusion(text: &str) -> Option<(&str, &str, &'static str)> {
    let low = text.to_ascii_lowercase();
    let markers: &[(&str, &'static str)] = &[
        ("which reminds me of ", "alludes"),
        ("reminds me of ", "alludes"),
        ("alludes to ", "alludes"),
        ("contrasts with ", "contrasts"),
        ("parallels ", "parallel"),
        ("similar to ", "parallel"),
        ("echoes ", "alludes"),
        ("just like ", "parallel"),
    ];
    for &(pat, rel) in markers {
        if let Some(idx) = low.find(pat) {
            if idx == 0 || !low.as_bytes()[idx - 1].is_ascii_alphanumeric() {
                let clause = text[idx + pat.len()..].trim();
                let before = text[..idx].trim().trim_end_matches([',', ';', '-', '\u{2014}']).trim();
                if word_count(clause) >= 4 && word_count(before) >= 4 {
                    return Some((before, clause, rel));
                }
            }
        }
    }
    None
}

fn search_ground_global(
    query: &str,
    corpus: &CorpusIndex,
    search: &mut SearchEngineCache,
    active_tr: &str,
    for_xref: bool,
) -> Option<String> {
    if word_count(query) < 3 {
        return None;
    }
    let res = search.search_response(corpus, query, active_tr, 8, false);
    let top1 = res.results.first()?;
    let top2 = res.results.get(1);
    let ratio = match top2 {
        Some(t2) if t2.score > 0.0 => top1.score / t2.score,
        _ => 9.9,
    };
    let overlap = count_verse_content_overlap(query, &top1.text);
    let near_same = top2.is_some_and(|t2| same_local_passage(top1, t2));

    if res.pack_loaded {
        if for_xref {
            let strong_entity = top1.score >= 90.0 && ratio >= 1.5 && overlap >= 1;
            let strong_text = top1.score >= 55.0
                && (ratio >= 1.4 || near_same || top1.score >= 95.0)
                && overlap >= 2;
            if strong_entity || strong_text {
                return Some(top1.canonical_ref.clone());
            }
        } else {
            let strong_entity = top1.score >= 100.0 && ratio >= 2.0 && overlap >= 1;
            let strong_text = overlap >= 2
                && ((top1.score >= 52.0 && (ratio >= 1.5 || near_same || top1.score >= 120.0))
                    || (top1.score >= 32.0 && ratio >= 1.4));
            if strong_entity || strong_text {
                return Some(top1.canonical_ref.clone());
            }
        }
    } else {
        // Pure-corpus BM25 fallback when SearchPackV3 is not yet hydrated
        if overlap >= 2 && top1.score >= 18.0 && (ratio >= 1.35 || near_same) {
            return Some(top1.canonical_ref.clone());
        }
    }
    None
}

fn search_refine_in_scope(
    query: &str,
    scope: &ParsedRef,
    corpus: &CorpusIndex,
    search: &mut SearchEngineCache,
    active_tr: &str,
) -> Option<String> {
    if is_verse_level(scope) || word_count(query) < 3 {
        return None;
    }
    let book_name = lookup_book(&scope.book).map(|b| b.name).unwrap_or(&scope.book);
    let scoped_query = match (scope.chapter, scope.end_chapter) {
        (Some(ch), None) => format!("{book_name} {ch} {query}"),
        (Some(ch), Some(end_ch)) if ch == end_ch => format!("{book_name} {ch} {query}"),
        _ => format!("{book_name} {query}"),
    };
    let res = search.search_response(corpus, &scoped_query, active_tr, 15, false);
    let in_scope: Vec<&ScriptureSearchHit> = res
        .results
        .iter()
        .filter(|h| ref_in_scope(&h.canonical_ref, &scope.canonical))
        .collect();
    let s1 = *in_scope.first()?;
    let s2 = in_scope.get(1).copied();
    let ratio = match s2 {
        Some(t2) if t2.score > 0.0 => s1.score / t2.score,
        _ => 2.0,
    };
    let overlap = count_verse_content_overlap(query, &s1.text);
    if res.pack_loaded {
        if overlap >= 1 && ((s1.score >= 22.0 && ratio >= 1.22) || s1.score >= 55.0) {
            return Some(s1.canonical_ref.clone());
        }
    } else if overlap >= 1 && ((s1.score >= 12.0 && ratio >= 1.22) || s1.score >= 30.0) {
        return Some(s1.canonical_ref.clone());
    }
    None
}

enum DraftItem {
    Paragraph(Vec<String>),
    Bullet(String),
}

fn split_draft_body_into_items(body_lines: &[&str]) -> Vec<DraftItem> {
    let mut items = Vec::new();
    let mut cur_para: Vec<String> = Vec::new();

    let flush_para = |para: &mut Vec<String>, out: &mut Vec<DraftItem>| {
        if !para.is_empty() {
            out.push(DraftItem::Paragraph(std::mem::take(para)));
        }
    };

    for &raw in body_lines {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            flush_para(&mut cur_para, &mut items);
            continue;
        }
        let is_bullet = (trimmed.starts_with("- ") || trimmed.starts_with("* "))
            && !trimmed[2..].trim().is_empty();
        if is_bullet {
            flush_para(&mut cur_para, &mut items);
            items.push(DraftItem::Bullet(raw.trim_end().to_string()));
            continue;
        }
        // Standalone ref header, explicit ref-prefixed line, or explicit xref line stands alone
        let is_standalone_special = parse_standalone_ref_header(trimmed, None).is_some()
            || split_leading_ref_prefix(trimmed, None).is_some()
            || parse_explicit_xref_line(trimmed, None).is_some();
        if is_standalone_special {
            flush_para(&mut cur_para, &mut items);
            items.push(DraftItem::Paragraph(vec![raw.trim_end().to_string()]));
            continue;
        }
        cur_para.push(raw.trim_end().to_string());
    }
    flush_para(&mut cur_para, &mut items);
    items
}

#[derive(Debug, Clone)]
enum EmittedStmt {
    Note {
        ref_str: String,
        tags: Vec<String>,
        lines: Vec<String>,
    },
    Xref {
        from: String,
        bidirectional: bool,
        rel: &'static str,
        targets: Vec<String>,
    },
}

fn format_convert_meta(rel: Option<&str>, today_iso: &str, header_date: Option<&str>) -> String {
    let mut parts: Vec<String> = Vec::new();
    if let Some(r) = rel {
        if r != "see" {
            parts.push(format!("rel {r}"));
        }
    }
    parts.push("via tool:convert".to_string());
    if is_valid_iso_date(today_iso) && header_date != Some(today_iso) {
        parts.push(format!("date {today_iso}"));
    }
    format!(" [{}]", parts.join(", "))
}

fn merge_tag_slices(a: &[String], b: &[String]) -> Vec<String> {
    let mut set = BTreeSet::new();
    for t in a.iter().chain(b.iter()) {
        if let Some(norm) = normalize_tag(t) {
            set.insert(norm);
        }
    }
    set.into_iter().collect()
}

fn render_emitted_statements(
    stmts: &[EmittedStmt],
    today_iso: &str,
    header_date: Option<&str>,
) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut current_ref: Option<&str> = None;

    for stmt in stmts {
        match stmt {
            EmittedStmt::Note { ref_str, tags, lines } => {
                if current_ref != Some(ref_str.as_str()) {
                    if !out.is_empty() {
                        out.push(String::new());
                    }
                    out.push(format!("@{ref_str}"));
                    current_ref = Some(ref_str.as_str());
                }
                let tag_str = if tags.is_empty() {
                    String::new()
                } else {
                    format!(" {}", tags.join(" "))
                };
                let meta = format_convert_meta(None, today_iso, header_date);
                out.push(format!("  note:{tag_str}{meta}"));
                for ln in lines {
                    if ln.trim().is_empty() {
                        out.push(String::new());
                    } else {
                        out.push(format!("    {}", ln.trim_end()));
                    }
                }
            }
            EmittedStmt::Xref {
                from,
                bidirectional,
                rel,
                targets,
            } => {
                if current_ref != Some(from.as_str()) {
                    if !out.is_empty() {
                        out.push(String::new());
                    }
                    out.push(format!("@{from}"));
                    current_ref = Some(from.as_str());
                }
                let arrow = if *bidirectional { "<->" } else { "->" };
                let meta = format_convert_meta(Some(rel), today_iso, header_date);
                out.push(format!("  xref {arrow} {}{meta}", targets.join(", ")));
            }
        }
    }
    out
}

/// Converts all closed column-0 `::: ... :::` draft blocks in `source` into proposed
/// `@REF` statements (`[via tool:convert, date YYYY-MM-DD]`) using explicit reference parsing
/// and optional offline `v6-Det` Scripture search (`corpus` + `search`).
///
/// Unclosed fences (`E017`) and low-confidence non-Scripture lines are never dropped or
/// hallucinated; unmatched lines remain safely inside a kept draft fence.
pub fn convert_draft_blocks(
    source: &str,
    corpus: Option<&CorpusIndex>,
    search: Option<&mut SearchEngineCache>,
    active_tr: &str,
    today_iso: &str,
) -> ConvertDraftResult {
    convert_draft_blocks_with_hint(source, corpus, search, active_tr, today_iso, "")
}

/// Same as [`convert_draft_blocks`], with an optional fallback passage/#tag `default_hint`
/// (e.g. `"Rom 8 #sermon"`) applied when a draft block omits its own scope hint, and returning
/// a compact `preview` snippet containing only the newly proposed `@REF` blocks and remaining
/// unmatched `:::` draft blocks for preview-before-apply confirmation sheets.
pub fn convert_draft_blocks_with_hint(
    source: &str,
    corpus: Option<&CorpusIndex>,
    mut search: Option<&mut SearchEngineCache>,
    active_tr: &str,
    today_iso: &str,
    default_hint: &str,
) -> ConvertDraftResult {
    let parsed_doc = parse_document(source);
    let header_date = parsed_doc.header.date.as_deref();
    let tr = if active_tr.trim().is_empty() {
        "BSB"
    } else {
        active_tr.trim()
    };
    let global_hint = parse_fence_hint(default_hint);

    let raw_lines: Vec<&str> = source
        .split('\n')
        .map(|l| l.strip_suffix('\r').unwrap_or(l))
        .collect();

    let mut out_lines: Vec<String> = Vec::with_capacity(raw_lines.len() + 16);
    let mut preview_lines: Vec<String> = Vec::new();
    let mut converted_blocks = 0usize;
    let mut converted_artifacts = 0usize;
    let mut remaining_blocks = 0usize;
    let mut any_changed = false;

    let mut in_note = false;
    let mut note_indent = 0usize;
    let mut preceding_ref: Option<ParsedRef> = None;

    let mut i = 0usize;
    while i < raw_lines.len() {
        let raw = raw_lines[i];
        let trimmed = raw.trim();
        let indent = crate::parser::leading_indent_cols(raw);

        if in_note {
            if trimmed.is_empty() {
                let mut next_ind = 0usize;
                for later in &raw_lines[i + 1..] {
                    if !later.trim().is_empty() {
                        next_ind = crate::parser::leading_indent_cols(later);
                        break;
                    }
                }
                if next_ind > note_indent {
                    out_lines.push(raw.to_string());
                    i += 1;
                    continue;
                }
                in_note = false;
            } else if indent > note_indent {
                out_lines.push(raw.to_string());
                i += 1;
                continue;
            } else {
                in_note = false;
            }
        }

        if let Some((open_indent, fence_len, raw_hint)) = draft_fence_open(raw) {
            // Find matching closing fence (indent <= open_indent and >= opening colon count)
            let mut close_idx: Option<usize> = None;
            let mut j = i + 1;
            while j < raw_lines.len() {
                if is_draft_fence_close_with(raw_lines[j], open_indent, fence_len) {
                    close_idx = Some(j);
                    break;
                }
                j += 1;
            }
            let Some(end_idx) = close_idx else {
                // Unclosed fence (E017): leave untouched mid-typing
                while i < raw_lines.len() {
                    out_lines.push(raw_lines[i].to_string());
                    i += 1;
                }
                break;
            };

            let body_lines = &raw_lines[i + 1..end_idx];
            let block_hint = parse_fence_hint(raw_hint);
            let effective_scope = block_hint.scope.clone().or_else(|| global_hint.scope.clone());
            let effective_tags = merge_tag_slices(&block_hint.tags, &global_hint.tags);
            let items = split_draft_body_into_items(body_lines);

            // Empty fence -> tidy away cleanly
            if items.is_empty() {
                converted_blocks += 1;
                any_changed = true;
                i = end_idx + 1;
                continue;
            }

            let mut active_ref: Option<ParsedRef> = effective_scope.clone().or_else(|| preceding_ref.clone());
            let mut section_ref: Option<ParsedRef> = None;
            let mut section_tags: Vec<String> = Vec::new();
            let mut emitted: Vec<EmittedStmt> = Vec::new();
            let mut unmatched_chunks: Vec<Vec<String>> = Vec::new();

            for item in items {
                let (item_lines, is_bullet) = match item {
                    DraftItem::Paragraph(ls) => (ls, false),
                    DraftItem::Bullet(b) => (vec![b], true),
                };
                let joined = item_lines.join("\n");
                let first_trimmed = item_lines[0].trim();

                // 1. Standalone ref heading (single-line)
                if !is_bullet && item_lines.len() == 1 {
                    if let Some((parsed_ref, extra_tags)) =
                        parse_standalone_ref_header(first_trimmed, active_ref.as_ref())
                    {
                        section_ref = Some(parsed_ref.clone());
                        active_ref = Some(parsed_ref);
                        section_tags = extra_tags;
                        continue;
                    }
                }

                // 2. Explicit cross-reference line (`cf. Rom 5:1`, `-> ISA.53.5`)
                if item_lines.len() == 1 {
                    if let Some(xref) = parse_explicit_xref_line(first_trimmed, active_ref.as_ref())
                    {
                        if let Some(ref from_ctx) = active_ref {
                            let targets: Vec<String> = xref
                                .targets
                                .into_iter()
                                .filter(|t| t != &from_ctx.canonical)
                                .collect();
                            if !targets.is_empty() {
                                emitted.push(EmittedStmt::Xref {
                                    from: from_ctx.canonical.clone(),
                                    bidirectional: xref.bidirectional,
                                    rel: xref.rel,
                                    targets,
                                });
                                continue;
                            }
                        }
                    }
                }

                // 3. Explicit leading ref prefix (`Rom 8:28 - ...`, `Proverbs 16:9: ...`, `v. 9 - ...`)
                if let Some((parsed_ref, first_body)) =
                    split_leading_ref_prefix(first_trimmed, active_ref.as_ref())
                {
                    let mut note_lines = vec![first_body];
                    for rest in &item_lines[1..] {
                        note_lines.push(rest.trim().to_string());
                    }
                    let tags = merge_tag_slices(&effective_tags, &section_tags);
                    active_ref = Some(parsed_ref.clone());
                    emitted.push(EmittedStmt::Note {
                        ref_str: parsed_ref.canonical,
                        tags,
                        lines: note_lines,
                    });
                    continue;
                }

                // Prepare prose query text (strip leading bullet marker for search only; keep text verbatim)
                let query_raw = if is_bullet {
                    joined
                        .trim_start()
                        .strip_prefix("- ")
                        .or_else(|| joined.trim_start().strip_prefix("* "))
                        .unwrap_or(&joined)
                        .trim()
                } else {
                    joined.trim()
                };

                // Optional inline allusion extraction (`"... which reminds me of ..."`)
                let mut main_query = query_raw;
                let mut inline_xref: Option<(String, &'static str)> = None;
                if let (Some(c), Some(s)) = (corpus, search.as_deref_mut()) {
                    if let Some((before, clause, rel)) = split_inline_allusion(query_raw) {
                        if let Some(xref_ref) = search_ground_global(clause, c, s, tr, true) {
                            inline_xref = Some((xref_ref, rel));
                            main_query = before;
                        }
                    }
                }

                // 4. Resolve anchor ref: explicit `[[REF]]` -> explicit section ref -> fence scope -> v6-Det global
                let mut resolved_ref: Option<String> = None;

                let inline_refs = extract_inline_refs(query_raw);
                if let Some(first_inline) = inline_refs.first() {
                    if let Some(p) = parse_ref(first_inline) {
                        resolved_ref = Some(p.canonical);
                    }
                }

                if resolved_ref.is_none() {
                    if let Some(ref sref) = section_ref {
                        if !is_verse_level(sref) {
                            if let (Some(c), Some(s)) = (corpus, search.as_deref_mut()) {
                                resolved_ref = search_refine_in_scope(main_query, sref, c, s, tr);
                            }
                        }
                        if resolved_ref.is_none() {
                            resolved_ref = Some(sref.canonical.clone());
                        }
                    }
                }

                if resolved_ref.is_none() {
                    if let Some(ref fscope) = effective_scope {
                        if is_verse_level(fscope) {
                            resolved_ref = Some(fscope.canonical.clone());
                        } else {
                            if let (Some(c), Some(s)) = (corpus, search.as_deref_mut()) {
                                resolved_ref =
                                    search_refine_in_scope(main_query, fscope, c, s, tr);
                            }
                            if resolved_ref.is_none() {
                                resolved_ref = Some(fscope.canonical.clone());
                            }
                        }
                    }
                }

                if resolved_ref.is_none() {
                    if let (Some(c), Some(s)) = (corpus, search.as_deref_mut()) {
                        resolved_ref = search_ground_global(main_query, c, s, tr, false);
                    }
                }

                if let Some(canon_ref) = resolved_ref {
                    if let Some(p) = parse_ref(&canon_ref) {
                        active_ref = Some(p);
                    }
                    let tags = merge_tag_slices(&effective_tags, &section_tags);
                    let note_lines: Vec<String> = if is_bullet {
                        vec![item_lines[0].trim().to_string()]
                    } else {
                        item_lines.iter().map(|l| l.trim_end().to_string()).collect()
                    };
                    emitted.push(EmittedStmt::Note {
                        ref_str: canon_ref.clone(),
                        tags,
                        lines: note_lines,
                    });
                    if let Some((xref_target, xref_rel)) = inline_xref {
                        if xref_target != canon_ref {
                            emitted.push(EmittedStmt::Xref {
                                from: canon_ref,
                                bidirectional: false,
                                rel: xref_rel,
                                targets: vec![xref_target],
                            });
                        }
                    }
                } else {
                    unmatched_chunks.push(item_lines);
                }
            }

            if !emitted.is_empty() {
                converted_blocks += 1;
                converted_artifacts += emitted.len();
                any_changed = true;
                let rendered = render_emitted_statements(&emitted, today_iso, header_date);
                if !preview_lines.is_empty() {
                    preview_lines.push(String::new());
                }
                preview_lines.extend(rendered.iter().cloned());
                out_lines.extend(rendered);
                if let Some(last) = emitted.last() {
                    let last_ref = match last {
                        EmittedStmt::Note { ref_str, .. } => ref_str,
                        EmittedStmt::Xref { from, .. } => from,
                    };
                    preceding_ref = parse_ref(last_ref);
                }
            }

            if !unmatched_chunks.is_empty() {
                remaining_blocks += 1;
                if !emitted.is_empty() {
                    out_lines.push(String::new());
                }
                if !preview_lines.is_empty() {
                    preview_lines.push(String::new());
                }
                let mut safe_len = fence_len.max(3);
                for chunk in &unmatched_chunks {
                    for ln in chunk {
                        let c = ln.bytes().take_while(|&b| b == b':').count();
                        if c >= safe_len && ln[c..].trim().is_empty() {
                            safe_len = c + 1;
                        }
                    }
                }
                let fence_delim = ":".repeat(safe_len);
                let open_line = if block_hint.raw.is_empty() {
                    fence_delim.clone()
                } else {
                    format!("{fence_delim} {}", block_hint.raw)
                };
                out_lines.push(open_line.clone());
                preview_lines.push(open_line);
                for (ci, chunk) in unmatched_chunks.iter().enumerate() {
                    if ci > 0 {
                        out_lines.push(String::new());
                        preview_lines.push(String::new());
                    }
                    for ln in chunk {
                        out_lines.push(ln.clone());
                        preview_lines.push(ln.clone());
                    }
                }
                out_lines.push(fence_delim.clone());
                preview_lines.push(fence_delim);
            }

            i = end_idx + 1;
            continue;
        }

        // Track preceding `@REF` and `note:` blocks outside fences
        if indent == 0 {
            if let Some(raw_ref) = trimmed.strip_prefix('@') {
                let norm = raw_ref.split(" #").next().unwrap_or(raw_ref).trim();
                preceding_ref = parse_ref(norm);
            } else if trimmed.starts_with("chain ") || trimmed.starts_with("rule ") {
                preceding_ref = None;
            }
        } else {
            let low = trimmed.to_ascii_lowercase();
            if low == "note:" || low.starts_with("note: ") || low.starts_with("note :") {
                in_note = true;
                note_indent = indent;
            }
        }

        out_lines.push(raw.to_string());
        i += 1;
    }

    let preview = if preview_lines.is_empty() {
        String::new()
    } else {
        format_document(&preview_lines.join("\n"))
    };

    if !any_changed {
        return ConvertDraftResult {
            source: source.to_string(),
            preview,
            converted_blocks: 0,
            converted_artifacts: 0,
            remaining_blocks,
            changed: false,
        };
    }

    let formatted = format_document(&out_lines.join("\n"));
    let changed = formatted != source;
    ConvertDraftResult {
        source: formatted,
        preview,
        converted_blocks,
        converted_artifacts,
        remaining_blocks,
        changed,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::parser::Artifact;

    fn mini_corpus() -> CorpusIndex {
        let tsv = "\
PRO.16.9\tA man's heart plans his course, but the LORD determines his steps.\tA man's heart deviseth his way: but the LORD directeth his steps.
ROM.8.1\tTherefore there is now no condemnation for those who are in Christ Jesus.\tThere is therefore now no condemnation to them which are in Christ Jesus.
ROM.8.28\tAnd we know that God works all things together for the good of those who love Him, who are called according to His purpose.\tAnd we know that all things work together for good to them that love God.
PSA.23.1\tThe LORD is my shepherd; I shall not want.\tThe LORD is my shepherd; I shall not want.
JHN.3.16\tFor God so loved the world that He gave His one and only Son, that everyone who believes in Him shall not perish but have eternal life.\tFor God so loved the world, that he gave his only begotten Son.
1SA.17.47\tAnd all those assembled here will know that it is not by sword or spear that the LORD saves; for the battle is the LORD's, and He will give all of you into our hands.\tFor the battle is the LORD's.
";
        CorpusIndex::from_tsv(tsv)
    }

    #[test]
    fn converts_explicit_refs_xrefs_hinted_fences_and_unreferenced_prose_offline() {
        let corpus = mini_corpus();
        let mut search = SearchEngineCache::new();
        let src = "\
by human:dylan

:::
There is now no condemnation for those who are in Christ Jesus.
cf. Rom 5:1, John 3:18

Buy groceries and call dentist Tuesday.
:::

::: Prov 16 #sermon
- A man's heart plans his course, but God determines his steps.
:::
";
        let res = convert_draft_blocks(src, Some(&corpus), Some(&mut search), "BSB", "2026-12-20");
        assert!(res.changed);
        assert_eq!(res.converted_blocks, 2);
        assert_eq!(res.remaining_blocks, 1);
        assert!(res.converted_artifacts >= 3, "got:\n{}", res.source);

        // Grounded prose + xref under ROM.8.1 and hinted PRO.16.9
        assert!(res.source.contains("@ROM.8.1\n  note: [via tool:convert, date 2026-12-20]"), "src:\n{}", res.source);
        assert!(res.source.contains("  xref -> ROM.5.1, JHN.3.18 [via tool:convert, date 2026-12-20]"), "src:\n{}", res.source);
        assert!(res.source.contains("@PRO.16.9\n  note: #sermon [via tool:convert, date 2026-12-20]"), "src:\n{}", res.source);
        // Errand stays safely inside remaining fence — zero hallucination, zero data loss!
        assert!(res.source.contains(":::\nBuy groceries and call dentist Tuesday.\n:::"), "src:\n{}", res.source);

        // Every converted artifact resolves to status "proposed" under strict provenance!
        let parsed = parse_document(&res.source);
        assert!(parsed.diagnostics.iter().all(|d| d.severity != "error"), "diags: {:?}", parsed.diagnostics);
        assert!(parsed.diagnostics.iter().any(|d| d.code == "W007"));
        for a in &parsed.artifacts {
            let blame = match a {
                Artifact::Note { blame, .. } | Artifact::Xref { blame, .. } => blame,
                _ => continue,
            };
            assert_eq!(blame.by, "human:dylan");
            assert_eq!(blame.via.as_deref(), Some("tool:convert"));
            assert_eq!(blame.status, "proposed");
        }
    }

    #[test]
    fn preserves_indented_fence_inside_note_and_leaves_unclosed_fence_alone() {
        let src = "\
by human:dylan

@ROM.8.1
  note:
    Example inside a note:
    :::
    not a draft block
    :::

:::
Unclosed typing in progress
";
        let res = convert_draft_blocks(src, None, None, "BSB", "2026-12-20");
        assert!(!res.changed);
        assert_eq!(res.converted_blocks, 0);
        assert_eq!(res.source, src);
    }

    #[test]
    fn resolves_explicit_ref_headers_relative_verses_and_empty_fence_cleanup() {
        let src = "\
by human:dylan

:::
Rom 8:28 - All things work together for good.
v. 1 - No condemnation in Christ Jesus.
cf. Gal 2:16
:::

:::
:::
";
        let res = convert_draft_blocks(src, None, None, "BSB", "2026-12-20");
        assert!(res.changed);
        assert_eq!(res.converted_blocks, 2);
        assert_eq!(res.remaining_blocks, 0);
        assert!(res.source.contains("@ROM.8.28\n  note: [via tool:convert, date 2026-12-20]\n    All things work together for good."), "src:\n{}", res.source);
        assert!(res.source.contains("@ROM.8.1\n  note: [via tool:convert, date 2026-12-20]\n    No condemnation in Christ Jesus.\n  xref -> GAL.2.16 [via tool:convert, date 2026-12-20]"), "src:\n{}", res.source);
        let parsed = parse_document(&res.source);
        assert!(parsed.diagnostics.is_empty(), "diags: {:?}", parsed.diagnostics);
    }

    #[test]
    fn draft_fences_enforce_diagnostics_proposals_sync_merge_and_scoped_splice() {
        use crate::mutations::{extract_scoped_script, splice_scoped_script};
        use crate::parser::validate_proposal_fragment;
        use crate::workspace::{
            canonicalize_document, has_semantic_leaf_changes, merge_leaf_for_sync, order_document,
            OrderMode,
        };

        // 1. Closed fence emits W007 warning (zero errors) and zero unanchored artifacts; verse ref colons in header work
        let closed = "by human:dylan\n\n@ROM.8.1\n  mark gold\n\n::: Prov 16:9 #sermon\nPlans are good.\n:::\n";
        let doc = parse_document(closed);
        assert!(doc.diagnostics.iter().all(|d| d.severity != "error"), "diags: {:?}", doc.diagnostics);
        assert!(doc.diagnostics.iter().any(|d| d.code == "W007"));
        assert_eq!(doc.artifacts.len(), 1);
        let conv_hinted = convert_draft_blocks(closed, None, None, "BSB", "2026-12-20");
        assert!(conv_hinted.source.contains("@PRO.16.9\n  note: #sermon [via tool:convert, date 2026-12-20]"), "src:\n{}", conv_hinted.source);

        // 2. Unclosed fence emits E017 error so 3-way sync defers safely mid-typing
        let unclosed = "by human:dylan\n\n:::\nHalf typed note\n";
        let udoc = parse_document(unclosed);
        assert!(udoc.diagnostics.iter().any(|d| d.severity == "error" && d.code == "E017"));
        let deferred = merge_leaf_for_sync(unclosed, closed, Some("by human:dylan\n"));
        assert_eq!(deferred.strategy, "local-parse-error-deferred");
        assert_eq!(deferred.merged, unclosed);

        // 3. validate_proposal_fragment rejects W007 so agents cannot push unconverted fences
        let bad_prop = "by ai:claude\n\n:::\nUnconverted\n:::\n";
        let pv = validate_proposal_fragment(bad_prop);
        assert!(!pv.ok);
        assert_eq!(pv.kind, "strict_meta");

        // 4. order_document, canonicalize_document, has_semantic_leaf_changes, and scoped splice preserve closed fences
        let without_fence = "by human:dylan\n\n@ROM.8.1\n  mark gold\n";
        assert!(has_semantic_leaf_changes(without_fence, closed));
        assert!(order_document(closed, OrderMode::Canonical).contains("::: Prov 16:9 #sermon\nPlans are good.\n:::"));
        assert!(canonicalize_document(closed).contains("::: Prov 16:9 #sermon\nPlans are good.\n:::"));
        let slice = extract_scoped_script(closed, "chapter", "ROM.8");
        let spliced = splice_scoped_script(closed, "chapter", "ROM.8", &slice.text);
        assert!(spliced.contains("::: Prov 16:9 #sermon\nPlans are good.\n:::"), "spliced:\n{spliced}");

        // 5. 3-way sync preserves newly added draft fence and respects conversion/deletion
        let remote_added = "by human:dylan\n\n@ROM.8.1\n  mark gold\n\n@JHN.3.16\n  mark blue\n";
        let merged_keep = merge_leaf_for_sync(closed, remote_added, Some(without_fence));
        assert!(merged_keep.merged.contains("::: Prov 16:9 #sermon\nPlans are good.\n:::"), "merged:\n{}", merged_keep.merged);
        assert!(merged_keep.merged.contains("@JHN.3.16"), "merged:\n{}", merged_keep.merged);

        // Once local converts the fence (removes it from local while remote still has old base fence + new mark),
        // 3-way sync MUST NOT resurrect the converted draft fence!
        let local_converted = "by human:dylan\n\n@ROM.8.1\n  mark gold\n\n@PRO.16.9\n  note: #sermon [via tool:convert]\n    Plans are good.\n";
        let remote_with_old_fence = "by human:dylan\n\n@ROM.8.1\n  mark gold\n\n@JHN.3.16\n  mark blue\n\n::: Prov 16:9 #sermon\nPlans are good.\n:::\n";
        let merged_conv = merge_leaf_for_sync(local_converted, remote_with_old_fence, Some(closed));
        assert!(!merged_conv.merged.contains("::: Prov 16:9 #sermon"), "converted fence resurrected:\n{}", merged_conv.merged);
        assert!(merged_conv.merged.contains("@PRO.16.9"), "merged:\n{}", merged_conv.merged);
        assert!(merged_conv.merged.contains("@JHN.3.16"), "merged:\n{}", merged_conv.merged);
    }

    #[test]
    fn arbitrary_text_inside_draft_fences_is_silent_and_untouched() {
        use crate::intellisense::{complete_leaf, IntelliSenseMode, IntelliSenseRequest};
        use crate::mutations::stamp_statement_line_date;

        // Standard ::: fence holds markdown ``` code blocks directly; :::: fence holds literal ::: lines too
        let wild = "\
by human:dylan

::::
date today
@rom 8 1
  mark gold \"unclosed quote [broken
  note: arbitrary text
```rust
fn main() { println!(\"hello\"); }
```
:::
::::
";
        let doc = parse_document(wild);
        assert!(doc.diagnostics.iter().all(|d| d.severity != "error"), "diags: {:?}", doc.diagnostics);
        assert_eq!(doc.diagnostics.iter().filter(|d| d.code == "W007").count(), 1);
        assert_eq!(doc.artifacts.len(), 0);

        // Formatter preserves every line inside 4-colon fence verbatim & idempotently
        let f1 = format_document(wild);
        let f2 = format_document(&f1);
        assert_eq!(f1, f2);
        assert!(f1.contains("```rust\nfn main()"), "fmt corrupted markdown fence:\n{f1}");
        assert!(f1.contains("\n:::\n::::"), "fmt corrupted nested ::::\n{f1}");

        // Enter / date-stamping NEVER mutates any line on or inside a draft fence
        for ln in 3..=12 {
            assert_eq!(
                stamp_statement_line_date(wild, ln, "2026-12-20"),
                wild,
                "stamp_statement_line_date mutated draft fence line {ln}"
            );
        }

        // Empty auto-closed fence emits zero diagnostics (Convert button stays calm until text is added)
        let empty_fence = "by human:dylan\n\n:::\n\n:::\n";
        assert!(
            parse_document(empty_fence).diagnostics.is_empty(),
            "empty closed draft fence should stay quiet"
        );

        // IntelliSense stays 100% silent inside a draft fence (even on keyword/ref triggers)
        let probe = "by human:dylan\n\n:::\nmark ";
        let req = IntelliSenseRequest {
            mode: IntelliSenseMode::Script,
            text: probe.to_string(),
            cursor_utf16: probe.encode_utf16().count(),
            manual: true,
            current_chapter: Some("ROM.8".to_string()),
            ..IntelliSenseRequest::default()
        };
        assert!(complete_leaf(&req).items.is_empty(), "IntelliSense must stay silent inside draft fence");

        // Preview snippet contains ONLY the newly converted statements + remaining unmatched draft,
        // and fallback `default_hint` grounds unhinted drafts cleanly without mutating untouched blocks.
        let unhinted = "by human:dylan\n\n@GEN.1.1\n  mark gold\n\n:::\nSermon takeaway on perseverance.\n:::\n";
        let no_hint = convert_draft_blocks_with_hint(unhinted, None, None, "BSB", "2026-12-20", "");
        assert!(!no_hint.changed);
        assert_eq!(no_hint.remaining_blocks, 1);
        assert!(no_hint.preview.contains("Sermon takeaway on perseverance."));
        assert!(!no_hint.preview.contains("@GEN.1.1"), "preview must exclude unrelated existing blocks");

        let with_hint = convert_draft_blocks_with_hint(unhinted, None, None, "BSB", "2026-12-20", "Rom 8:28 #sermon");
        assert!(with_hint.changed);
        assert_eq!(with_hint.converted_blocks, 1);
        assert_eq!(with_hint.remaining_blocks, 0);
        assert!(with_hint.preview.contains("@ROM.8.28"));
        assert!(with_hint.preview.contains("#sermon"));
        assert!(!with_hint.preview.contains("@GEN.1.1"), "preview must stay focused on converted drafts");
        assert!(with_hint.source.contains("@GEN.1.1") && with_hint.source.contains("@ROM.8.28"));

        // Accidentally auto-indented `  :::` after a `note:` block (common on mobile Return)
        // must parse cleanly as W007 (never E015), normalize to column 0 on fmt, and convert.
        let indented_ios = "\
by human:dylan

@HAG.1.14
  mark gold #mens-bstudy
  note: [date 2026-12-18]
    - Does He do so for us? How?

  :::
  testin
  :::
";
        let idoc = parse_document(indented_ios);
        assert!(idoc.diagnostics.iter().all(|d| d.severity != "error"), "indented ::: must not error: {:?}", idoc.diagnostics);
        assert!(idoc.diagnostics.iter().any(|d| d.code == "W007"), "indented ::: must emit W007");
        let ifmt1 = format_document(indented_ios);
        let ifmt2 = format_document(&ifmt1);
        assert_eq!(ifmt1, ifmt2, "indented ::: fmt must be idempotent");
        assert!(ifmt1.contains("\n:::\n  testin\n:::"), "fmt should normalize fence to col 0:\n{ifmt1}");
        let iconv = convert_draft_blocks_with_hint(indented_ios, None, None, "BSB", "2026-12-20", "Hag 1");
        assert!(iconv.changed);
        assert!(iconv.preview.contains("@HAG.1\n  note: [via tool:convert, date 2026-12-20]\n    testin"), "got:\n{}", iconv.preview);

        // Hinted draft fence stays visible in Chapter scope
        let hinted_chapter = "by human:dylan\n\n@HAG.1.14\n  mark gold\n\n::: Hag 1 #sermon\ntestin\n:::\n";
        let hslice = crate::mutations::extract_scoped_script(hinted_chapter, "chapter", "HAG.1");
        assert!(hslice.text.contains("::: Hag 1 #sermon\ntestin\n:::"), "hinted draft should match chapter scope:\n{}", hslice.text);
    }
}
