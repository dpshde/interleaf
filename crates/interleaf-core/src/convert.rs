//! Single-source offline deterministic converter for fenced draft containers
//! (`::: [optional ref / #tags] ... :::` at column 0 for standalone drafts, or indented
//! `  ::: ... :::` inside an `@REF` block for block-owned cross-references & notes).
//!
//! Zero external crates (`std` only), exposed symmetrically via WASM, C-FFI, npm, Swift, and Go:
//! - Explicit refs (`Rom 8:28 - ...`, `Proverbs 16:9:`, `@ROM.8.1`, `v. 9`, `[[REF]]`) snap
//!   deterministically via `parse_ref`.
//! - Explicit cross-references (`cf. Rom 5:1`, `see Isa 53:5`, `-> GAL.2.16`, `<-> JHN.3.18`)
//!   emit `xref` lines anchored to the active passage.
//! - Completed reading logs (`Today I read 1sam 18-21`, `Read Rom 8 yesterday`,
//!   `Finished reading Gen 1-3 on Dec 14`, `1sam 18-21: read today`) emit `read YYYY-MM-DD`
//!   touch logs without misclassifying future plans or study commentary.
//! - Indented `  :::` blocks owned by `@REF` (or explicitly hinted blocks) use passage geometry:
//!   clauses matching verses outside the active passage emit `xref ->` on `@REF`, while
//!   same-passage matches and original commentary emit `note:` on `@REF` (with optional
//!   `keep_prose` toggle to also preserve raw prose as a `note:`).
//! - Standalone column-0 `:::` blocks emit `mark` for a single bare verse quote/paraphrase,
//!   `xref ->` for connected bare paraphrases, `note:` + `xref <->` for multi-verse reflections,
//!   and keep low-confidence / non-Scripture lines safely inside `::: ... :::`.
//! - Every emitted artifact carries `[via tool:convert, date YYYY-MM-DD]` so strict Rust provenance
//!   marks it `proposed` for one-key human verification in Proposal Triage.

use crate::bridge::SearchEngineCache;
use crate::extract::{ExtractBorder, ExtractRole};
use crate::json::{push_json_escaped, push_json_opt_str, push_json_str_array, push_json_usize};
use crate::mutations::resolve_natural_date;
use crate::parser::{
    draft_fence_open, format_document, is_draft_fence_close_with, parse_document,
};
use crate::query::CorpusIndex;
use crate::refs::{
    expand_read_ref_by_chapter, extract_inline_refs, lookup_book, parse_ref, ref_in_scope,
    scan_refs_in_text, ParsedRef,
};
use crate::search::ScriptureSearchHit;
use crate::workspace::normalize_tag;
use std::collections::{BTreeSet, HashSet};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConvertParaphraseLink {
    pub from_ref: String,
    pub to_ref: String,
    pub rel: &'static str,
    pub paraphrase: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConvertEvidenceCandidate {
    pub ref_str: String,
    pub text: String,
    pub reason: String,
    pub kind: &'static str, // "pericope" | "facet" | "search" | "contrast"
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConvertFocusedDraft {
    pub line: usize,
    pub end_line: usize,
    pub text: String,
    pub tags: Vec<String>,
    pub owner_ref: Option<String>,
    pub hint: Option<String>,
    pub date: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConvertEvidenceSelection {
    pub ref_str: String,
    pub rel: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConvertArtifactPreview {
    pub index: usize,
    pub kind: &'static str, // "mark" | "note" | "xref" | "read"
    pub ref_str: String,
    pub preview: String,
}

#[derive(Debug, Clone, Default)]
pub struct ConvertDraftOptions<'a> {
    pub default_hint: &'a str,
    pub keep_prose: bool,
    pub target_line: Option<usize>,
    pub draft_text: Option<&'a str>,
    pub anchor_ref: Option<&'a str>,
    pub evidence_refs: &'a [ConvertEvidenceSelection],
    pub human_anchored: bool,
    pub selected_artifacts: Option<&'a [usize]>,
    pub date_override: Option<&'a str>,
}

#[derive(Debug, Clone)]
pub struct ConvertDraftResult {
    pub source: String,
    pub preview: String,
    pub converted_blocks: usize,
    pub converted_artifacts: usize,
    pub remaining_blocks: usize,
    pub changed: bool,
    pub has_elided_prose: bool,
    pub paraphrase_links: Vec<ConvertParaphraseLink>,
    pub evidence_candidates: Vec<ConvertEvidenceCandidate>,
    pub focused_draft: Option<ConvertFocusedDraft>,
    pub artifacts: Vec<ConvertArtifactPreview>,
    pub effective_date: Option<String>,
}

fn push_paraphrase_link(
    links: &mut Vec<ConvertParaphraseLink>,
    from_ref: &str,
    to_ref: &str,
    rel: &'static str,
    paraphrase: &str,
) {
    let trimmed = paraphrase
        .trim()
        .trim_start_matches("- ")
        .trim_start_matches("* ")
        .trim();
    if trimmed.is_empty() || from_ref.is_empty() || to_ref.is_empty() || from_ref == to_ref {
        return;
    }
    if links.iter().any(|l| {
        l.from_ref == from_ref && l.to_ref == to_ref && l.paraphrase == trimmed
    }) {
        return;
    }
    links.push(ConvertParaphraseLink {
        from_ref: from_ref.to_string(),
        to_ref: to_ref.to_string(),
        rel,
        paraphrase: trimmed.to_string(),
    });
}

/// Finds `needle` inside `haystack` treating any contiguous whitespace run (including `\n`
/// line wraps) in either string as equivalent, returning the exact UTF-8 `(start, end)` byte
/// range in `haystack`.
fn find_ws_flexible_span(haystack: &str, needle: &str) -> Option<(usize, usize)> {
    let words: Vec<&str> = needle.split_whitespace().collect();
    if words.is_empty() {
        return None;
    }
    let first = words[0];
    let mut search_from = 0usize;
    while let Some(rel) = haystack[search_from..].find(first) {
        let start = search_from + rel;
        let mut cursor = start + first.len();
        let mut matched = true;
        for w in &words[1..] {
            let ws_len: usize = haystack[cursor..]
                .chars()
                .take_while(|c| c.is_whitespace())
                .map(char::len_utf8)
                .sum();
            if ws_len == 0 {
                matched = false;
                break;
            }
            cursor += ws_len;
            if !haystack[cursor..].starts_with(*w) {
                matched = false;
                break;
            }
            cursor += w.len();
        }
        if matched {
            return Some((start, cursor));
        }
        search_from = start + first.len().max(1);
    }
    None
}

/// Appends inline ` [[TARGET]]` right after each recognized paraphrase clause in `lines`
/// (placing it before trailing sentence punctuation `.`, `!`, `?`, `;`, `:` so wrapped prose
/// stays natural, and skipping if `[[TARGET]]` is already present).
fn annotate_note_lines_with_wikilinks(
    lines: Vec<String>,
    ties: &[(&str, &str)],
) -> Vec<String> {
    if lines.is_empty() || ties.is_empty() {
        return lines;
    }
    let mut buf = lines.join("\n");
    let mut insertions: Vec<(usize, String)> = Vec::new();
    for &(phrase_raw, target_ref) in ties {
        let phrase = phrase_raw
            .trim()
            .trim_start_matches("- ")
            .trim_start_matches("* ")
            .trim();
        if phrase.is_empty() || target_ref.is_empty() {
            continue;
        }
        let marker = format!("[[{target_ref}]]");
        if buf.contains(&marker) {
            continue;
        }
        let Some((_start, end)) = find_ws_flexible_span(&buf, phrase) else {
            continue;
        };
        let mut insert_pos = end;
        if let Some(last_ch) = buf[..end].chars().next_back() {
            if matches!(last_ch, '.' | '!' | '?' | ';' | ':') {
                let before_punct = end - last_ch.len_utf8();
                let prev_is_quote = buf[..before_punct]
                    .chars()
                    .next_back()
                    .is_some_and(|c| matches!(c, '"' | '\u{201d}' | '\''));
                if !prev_is_quote {
                    insert_pos = before_punct;
                }
            }
        }
        if !insertions.iter().any(|(_, m)| m == &marker) {
            insertions.push((insert_pos, marker));
        }
    }
    if insertions.is_empty() {
        return lines;
    }
    crate::sort::sort_by(&mut insertions[..], |a, b| b.0.cmp(&a.0));
    for (pos, marker) in insertions {
        let needs_space = pos > 0
            && buf[..pos]
                .chars()
                .next_back()
                .is_some_and(|c| !c.is_whitespace());
        let tag = if needs_space {
            format!(" {marker}")
        } else {
            marker
        };
        buf.insert_str(pos, &tag);
    }
    buf.split('\n').map(str::to_string).collect()
}

impl ConvertDraftResult {
    pub fn to_json(&self) -> String {
        let mut out = String::with_capacity(
            self.source.len() + self.preview.len() + self.paraphrase_links.len() * 96 + 256,
        );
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
        out.push_str(",\"hasElidedProse\":");
        out.push_str(if self.has_elided_prose { "true" } else { "false" });
        out.push_str(",\"paraphraseLinks\":[");
        for (idx, link) in self.paraphrase_links.iter().enumerate() {
            if idx > 0 {
                out.push(',');
            }
            out.push_str("{\"fromRef\":");
            push_json_escaped(&mut out, &link.from_ref);
            out.push_str(",\"toRef\":");
            push_json_escaped(&mut out, &link.to_ref);
            out.push_str(",\"rel\":");
            push_json_escaped(&mut out, link.rel);
            out.push_str(",\"paraphrase\":");
            push_json_escaped(&mut out, &link.paraphrase);
            out.push('}');
        }
        out.push_str("],\"evidenceCandidates\":[");
        for (idx, cand) in self.evidence_candidates.iter().enumerate() {
            if idx > 0 {
                out.push(',');
            }
            out.push_str("{\"ref\":");
            push_json_escaped(&mut out, &cand.ref_str);
            out.push_str(",\"text\":");
            push_json_escaped(&mut out, &cand.text);
            out.push_str(",\"reason\":");
            push_json_escaped(&mut out, &cand.reason);
            out.push_str(",\"kind\":");
            push_json_escaped(&mut out, cand.kind);
            out.push('}');
        }
        out.push_str("],\"focusedDraft\":");
        match self.focused_draft {
            Some(ref fd) => {
                out.push_str("{\"line\":");
                push_json_usize(&mut out, fd.line);
                out.push_str(",\"endLine\":");
                push_json_usize(&mut out, fd.end_line);
                out.push_str(",\"text\":");
                push_json_escaped(&mut out, &fd.text);
                out.push_str(",\"tags\":");
                push_json_str_array(&mut out, &fd.tags);
                out.push_str(",\"ownerRef\":");
                push_json_opt_str(&mut out, fd.owner_ref.as_deref());
                out.push_str(",\"hint\":");
                push_json_opt_str(&mut out, fd.hint.as_deref());
                out.push_str(",\"date\":");
                push_json_opt_str(&mut out, fd.date.as_deref());
                out.push('}');
            }
            None => out.push_str("null"),
        }
        out.push_str(",\"effectiveDate\":");
        push_json_opt_str(&mut out, self.effective_date.as_deref());
        out.push_str(",\"artifacts\":[");
        for (idx, art) in self.artifacts.iter().enumerate() {
            if idx > 0 {
                out.push(',');
            }
            out.push_str("{\"index\":");
            push_json_usize(&mut out, art.index);
            out.push_str(",\"kind\":");
            push_json_escaped(&mut out, art.kind);
            out.push_str(",\"ref\":");
            push_json_escaped(&mut out, &art.ref_str);
            out.push_str(",\"preview\":");
            push_json_escaped(&mut out, &art.preview);
            out.push('}');
        }
        out.push_str("]}");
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

fn ascii_words(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    for ch in text.chars() {
        if ch.is_ascii_alphanumeric() {
            cur.push(ch.to_ascii_lowercase());
        } else if !cur.is_empty() {
            out.push(std::mem::take(&mut cur));
        }
    }
    if !cur.is_empty() {
        out.push(cur);
    }
    out
}

fn extract_content_words(text: &str) -> HashSet<String> {
    ascii_words(text)
        .into_iter()
        .filter(|w| w.len() >= 3 && !is_overlap_stopword(w))
        .collect()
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

/// Longest consecutive normalized word run shared verbatim between `query` and `verse_text`.
/// Rescues famous short verses built from common words (`"can do all things through Christ"`,
/// `"be still and know that I am God"`) without loosening false-positive guards on noise lines.
fn max_verbatim_ngram(query: &str, verse_text: &str) -> usize {
    let qw = ascii_words(query);
    let vw = ascii_words(verse_text);
    let mut best = 0usize;
    for i in 0..qw.len() {
        for j in 0..vw.len() {
            let mut k = 0usize;
            while i + k < qw.len() && j + k < vw.len() && qw[i + k] == vw[j + k] {
                k += 1;
            }
            if k > best {
                best = k;
            }
        }
    }
    best
}

fn cardinal_digit_word(tok: &str) -> Option<&'static str> {
    match tok {
        "2" => Some("two"),
        "3" => Some("three"),
        "4" => Some("four"),
        "5" => Some("five"),
        "6" => Some("six"),
        "7" => Some("seven"),
        "8" => Some("eight"),
        "9" => Some("nine"),
        "10" => Some("ten"),
        "11" => Some("eleven"),
        "12" => Some("twelve"),
        "20" => Some("twenty"),
        "30" => Some("thirty"),
        "40" => Some("forty"),
        "50" => Some("fifty"),
        "60" => Some("sixty"),
        "70" => Some("seventy"),
        "80" => Some("eighty"),
        "90" => Some("ninety"),
        "100" => Some("hundred"),
        _ => None,
    }
}

/// Orthographic digit folding for search scoring ONLY (never mutates emitted `.leaf` prose):
/// expands standalone Arabic numerals (`3 times` -> `three times`, `5 loaves` -> `five loaves`)
/// when not adjacent to Bible book/chapter/verse designators, matching spelled-out Bible text.
fn expand_cardinal_digits(raw: &str) -> String {
    let s = raw.trim();
    let tokens: Vec<&str> = s.split_whitespace().collect();
    let mut changed = false;
    let mut out: Vec<String> = Vec::with_capacity(tokens.len());
    for (idx, &tok) in tokens.iter().enumerate() {
        let trimmed_tok = tok.trim_matches(|c: char| !c.is_ascii_alphanumeric());
        if tok == trimmed_tok {
            if let Some(word) = cardinal_digit_word(trimmed_tok) {
                let prev = idx
                    .checked_sub(1)
                    .map(|p| tokens[p].trim_matches(|c: char| !c.is_ascii_alphanumeric()).to_ascii_lowercase());
                let prev2 = idx
                    .checked_sub(2)
                    .map(|p| tokens[p].trim_matches(|c: char| !c.is_ascii_alphanumeric()).to_ascii_lowercase());
                let next = tokens
                    .get(idx + 1)
                    .map(|n| n.trim_matches(|c: char| !c.is_ascii_alphabetic()).to_ascii_lowercase());
                let prev_is_ref_cue = prev.as_deref().is_some_and(|p| {
                    matches!(p, "chapter" | "ch" | "verse" | "verses" | "v" | "vv")
                        || lookup_book(p).is_some()
                        || prev2
                            .as_deref()
                            .is_some_and(|p2| lookup_book(&format!("{p2} {p}")).is_some())
                });
                let next_is_book = next.as_deref().is_some_and(|n| {
                    lookup_book(n).is_some() || lookup_book(&format!("{trimmed_tok} {n}")).is_some()
                });
                if !prev_is_ref_cue && !next_is_book {
                    out.push(word.to_string());
                    changed = true;
                    continue;
                }
            }
        }
        out.push(tok.to_string());
    }
    if changed {
        out.join(" ")
    } else {
        s.to_string()
    }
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
    title: Option<String>,
    date: Option<String>,
}

fn parse_fence_hint(raw_hint: &str) -> FenceHint {
    let trimmed = raw_hint.trim();
    let (body_no_meta, bracket_date) = crate::parser::split_fence_hint_date(trimmed);
    let date = bracket_date
        .filter(|d| is_valid_iso_date(d))
        .map(str::to_string);
    let mut tags_set = BTreeSet::new();
    let mut non_tag_tokens: Vec<&str> = Vec::new();
    for tok in body_no_meta.split_whitespace() {
        if tok.starts_with('#') {
            if let Some(t) = normalize_tag(tok) {
                tags_set.insert(t);
            }
        } else if !tok.is_empty() {
            non_tag_tokens.push(tok);
        }
    }
    let non_tag = non_tag_tokens.join(" ");
    let direct_candidate = non_tag.trim().strip_prefix('@').unwrap_or(non_tag.trim());
    let (scope, title) = if direct_candidate.is_empty() {
        (None, None)
    } else if let Some(p) = parse_ref(direct_candidate) {
        (Some(p), None)
    } else {
        let scanned = scan_refs_in_text(&non_tag, true);
        if let Some(first) = scanned.into_iter().next() {
            let before = non_tag[..first.byte_start].trim();
            let after = non_tag[first.byte_end..].trim();
            let raw_title = match (before.is_empty(), after.is_empty()) {
                (true, true) => String::new(),
                (false, true) => before.to_string(),
                (true, false) => after.to_string(),
                (false, false) => format!("{before} {after}"),
            };
            let cleaned_title = raw_title
                .trim_matches(|c: char| {
                    c.is_whitespace() || matches!(c, '-' | '\u{2013}' | '\u{2014}' | ':' | '|' | ',')
                })
                .trim();
            let title_opt = (!cleaned_title.is_empty()).then(|| cleaned_title.to_string());
            (Some(first.parsed), title_opt)
        } else {
            (None, Some(non_tag))
        }
    };
    FenceHint {
        raw: trimmed.to_string(),
        scope,
        tags: tags_set.into_iter().collect(),
        title,
        date,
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
    let stripped_bullet = strip_outline_marker(trimmed);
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

#[derive(Debug, Clone, PartialEq, Eq)]
enum ReadDateCue {
    EffectiveToday,
    Raw(String),
}

#[derive(Debug, Clone)]
struct ParsedReadLog {
    refs: Vec<ParsedRef>,
    date_cue: ReadDateCue,
    plan: Option<String>,
    tr: Option<String>,
    has_completed_marker: bool,
}

#[inline]
fn strip_ascii_prefix_ci<'a>(s: &'a str, pat: &str) -> Option<&'a str> {
    if s.len() >= pat.len()
        && s.is_char_boundary(pat.len())
        && s.as_bytes()[..pat.len()].eq_ignore_ascii_case(pat.as_bytes())
    {
        Some(&s[pat.len()..])
    } else {
        None
    }
}

#[inline]
fn strip_ascii_word_prefix_ci<'a>(s: &'a str, pat: &str) -> Option<&'a str> {
    let rest = strip_ascii_prefix_ci(s, pat)?;
    match rest.chars().next() {
        None => Some(rest),
        Some(c) if c.is_whitespace() || matches!(c, ',' | ':' | ';') => Some(rest),
        _ => None,
    }
}

#[inline]
fn strip_ascii_word_suffix_ci<'a>(s: &'a str, pat: &str) -> Option<&'a str> {
    let idx = s.len().checked_sub(pat.len())?;
    if !s.is_char_boundary(idx)
        || !s.as_bytes()[idx..].eq_ignore_ascii_case(pat.as_bytes())
    {
        return None;
    }
    let before = &s[..idx];
    match before.chars().next_back() {
        None => Some(before),
        Some(c) if c.is_whitespace() || matches!(c, ',' | ';' | '(') => Some(before),
        _ => None,
    }
}

fn trim_read_lead_sep(s: &str) -> &str {
    let mut cur = s.trim_start_matches([' ', '\t', ',', ':', ';']);
    for dash in ["— ", "– ", "- "] {
        if let Some(r) = cur.strip_prefix(dash) {
            cur = r.trim_start();
            break;
        }
    }
    cur.trim_start()
}

fn parse_known_bible_tr(tok: &str) -> Option<&'static str> {
    let clean = tok.trim_matches(|c: char| matches!(c, '(' | ')' | '.' | ','));
    if clean.len() < 3 || clean.len() > 8 || !clean.is_ascii() {
        return None;
    }
    match clean.to_ascii_uppercase().as_str() {
        "BSB" => Some("BSB"),
        "ESV" => Some("ESV"),
        "KJV" => Some("KJV"),
        "NKJV" => Some("NKJV"),
        "NIV" => Some("NIV"),
        "NLT" => Some("NLT"),
        "NASB" => Some("NASB"),
        "NASB95" => Some("NASB95"),
        "CSB" => Some("CSB"),
        "HCSB" => Some("HCSB"),
        "LSB" => Some("LSB"),
        "NET" => Some("NET"),
        "WEB" => Some("WEB"),
        "YLT" => Some("YLT"),
        "ASV" => Some("ASV"),
        "RSV" => Some("RSV"),
        "NRSV" => Some("NRSV"),
        "NRSVUE" => Some("NRSVUE"),
        "MSG" => Some("MSG"),
        "AMP" => Some("AMP"),
        "CEB" => Some("CEB"),
        "CEV" => Some("CEV"),
        "GNT" => Some("GNT"),
        "GNV" => Some("GNV"),
        "LEB" => Some("LEB"),
        "MEV" => Some("MEV"),
        "NABRE" => Some("NABRE"),
        "DRB" => Some("DRB"),
        "LXX" => Some("LXX"),
        "SBLGNT" => Some("SBLGNT"),
        "WLC" => Some("WLC"),
        _ => None,
    }
}

fn resolve_read_date_cue(
    cand: &str,
    probe_today: &str,
    has_ref_date: bool,
) -> Option<ReadDateCue> {
    let trimmed = cand.trim().trim_matches([',', ':', ';']);
    if trimmed.is_empty() {
        return None;
    }
    if trimmed.eq_ignore_ascii_case("today") || trimmed.eq_ignore_ascii_case("now") {
        return has_ref_date.then_some(ReadDateCue::EffectiveToday);
    }
    let has_explicit_year = trimmed
        .split(|c: char| !c.is_ascii_digit())
        .any(|d| d.len() == 4);
    if !has_ref_date && !has_explicit_year {
        return None;
    }
    let base = if is_valid_iso_date(probe_today) {
        probe_today
    } else {
        "2026-01-01"
    };
    resolve_natural_date(trimmed, base).map(|_| ReadDateCue::Raw(trimmed.to_string()))
}

fn strip_weekday_prefix(s: &str) -> &str {
    for wd in [
        "wednesday", "thursday", "saturday", "tuesday", "monday", "friday", "sunday",
        "thurs", "thur", "tues", "wed", "thu", "tue", "mon", "fri", "sat", "sun",
    ] {
        if let Some(r) = strip_ascii_word_prefix_ci(s, wd) {
            return r.trim_start_matches([',', ' ', '\t']);
        }
    }
    s
}

fn whitespace_token_spans(s: &str) -> Vec<(usize, usize)> {
    let mut spans = Vec::new();
    let mut start: Option<usize> = None;
    for (idx, ch) in s.char_indices() {
        if ch.is_whitespace() {
            if let Some(st) = start.take() {
                spans.push((st, idx));
            }
        } else if start.is_none() {
            start = Some(idx);
        }
    }
    if let Some(st) = start {
        spans.push((st, s.len()));
    }
    spans
}

fn strip_leading_read_temporal<'a>(
    s: &'a str,
    probe_today: &str,
    has_ref_date: bool,
) -> Option<(ReadDateCue, &'a str)> {
    let trimmed = s.trim_start();
    if has_ref_date {
        for phrase in [
            "earlier today",
            "this morning",
            "this afternoon",
            "this evening",
            "just now",
            "today",
            "tonight",
        ] {
            if let Some(rest) = strip_ascii_word_prefix_ci(trimmed, phrase) {
                let rem = trim_read_lead_sep(rest);
                if !rem.is_empty() {
                    return Some((ReadDateCue::EffectiveToday, rem));
                }
            }
        }
        for phrase in [
            "yesterday morning",
            "yesterday afternoon",
            "yesterday evening",
            "last night",
            "yesterday",
        ] {
            if let Some(rest) = strip_ascii_word_prefix_ci(trimmed, phrase) {
                let rem = trim_read_lead_sep(rest);
                if !rem.is_empty() {
                    return Some((ReadDateCue::Raw("yesterday".to_string()), rem));
                }
            }
        }
    }

    let after_on = strip_ascii_word_prefix_ci(trimmed, "on")
        .map(str::trim_start)
        .unwrap_or(trimmed);
    let date_start = strip_weekday_prefix(after_on);
    let spans = whitespace_token_spans(date_start);
    for win in [3usize, 2, 1] {
        if spans.len() > win {
            let end_b = spans[win - 1].1;
            let cand = &date_start[..end_b];
            if let Some(cue) = resolve_read_date_cue(cand, probe_today, has_ref_date) {
                let rem = trim_read_lead_sep(&date_start[end_b..]);
                if !rem.is_empty() {
                    return Some((cue, rem));
                }
            }
        }
    }
    None
}

fn parse_trailing_read_bracket<'a>(
    s: &'a str,
    probe_today: &str,
    has_ref_date: bool,
) -> Option<(&'a str, Option<ReadDateCue>, Option<String>, Option<String>)> {
    let trimmed = s.trim_end();
    if !trimmed.ends_with(']') || trimmed.ends_with("]]") {
        return None;
    }
    let open = trimmed.rfind('[')?;
    if open > 0 && trimmed.as_bytes()[open - 1] == b'[' {
        return None;
    }
    let inner = trimmed[open + 1..trimmed.len() - 1].trim();
    if inner.is_empty() {
        return None;
    }
    if let Some(tr_only) = parse_known_bible_tr(inner) {
        return Some((trimmed[..open].trim_end(), None, None, Some(tr_only.to_string())));
    }

    let mut segs: Vec<&str> = Vec::new();
    let mut in_q = false;
    let mut esc = false;
    let mut start = 0usize;
    for (idx, ch) in inner.char_indices() {
        if esc {
            esc = false;
            continue;
        }
        if ch == '\\' && in_q {
            esc = true;
            continue;
        }
        if ch == '"' {
            in_q = !in_q;
            continue;
        }
        if ch == ',' && !in_q {
            segs.push(inner[start..idx].trim());
            start = idx + 1;
        }
    }
    if in_q {
        return None;
    }
    segs.push(inner[start..].trim());

    let mut date_cue: Option<ReadDateCue> = None;
    let mut plan: Option<String> = None;
    let mut tr: Option<String> = None;
    let mut idx = 0usize;
    while idx < segs.len() {
        let seg = segs[idx];
        if seg.is_empty() {
            idx += 1;
            continue;
        }
        if let Some(rest) = strip_ascii_word_prefix_ci(seg, "plan") {
            let v = rest.trim();
            let unq = if v.len() >= 2 && v.starts_with('"') && v.ends_with('"') {
                v[1..v.len() - 1].trim()
            } else {
                v
            };
            if unq.is_empty() {
                return None;
            }
            plan = Some(unq.replace("\\\"", "\"").replace("\\\\", "\\"));
            idx += 1;
        } else if let Some(rest) = strip_ascii_word_prefix_ci(seg, "tr")
            .or_else(|| strip_ascii_word_prefix_ci(seg, "translation"))
        {
            let code = rest.trim();
            if code.len() < 2
                || code.len() > 12
                || !code
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
            {
                return None;
            }
            tr = Some(code.to_ascii_uppercase());
            idx += 1;
        } else if let Some(rest) = strip_ascii_word_prefix_ci(seg, "date") {
            let cand = rest.trim();
            if idx + 1 < segs.len()
                && segs[idx + 1].len() == 4
                && segs[idx + 1].bytes().all(|b| b.is_ascii_digit())
            {
                let combined = format!("{cand}, {}", segs[idx + 1]);
                if let Some(cue) = resolve_read_date_cue(&combined, probe_today, has_ref_date) {
                    date_cue = Some(cue);
                    idx += 2;
                    continue;
                }
            }
            date_cue = Some(resolve_read_date_cue(cand, probe_today, has_ref_date)?);
            idx += 1;
        } else if strip_ascii_word_prefix_ci(seg, "via").is_some() {
            idx += 1;
        } else {
            return None;
        }
    }
    Some((trimmed[..open].trim_end(), date_cue, plan, tr))
}

fn strip_trailing_read_modifiers<'a>(
    mut rem: &'a str,
    probe_today: &str,
    has_ref_date: bool,
    date_cue: &mut Option<ReadDateCue>,
    plan: &mut Option<String>,
    tr: &mut Option<String>,
) -> (&'a str, bool) {
    let mut saw_temporal = false;
    for _ in 0..3 {
        let cur = rem.trim_end().trim_end_matches([',', ';']).trim_end();
        if cur.is_empty() {
            break;
        }

        // 1. Trailing parenthesized translation: `1sam 18-21 (ESV)`
        if tr.is_none() && cur.ends_with(')') {
            if let Some(open) = cur.rfind('(') {
                if open > 0 && cur.len() - open <= 12 {
                    if let Some(code) = parse_known_bible_tr(&cur[open + 1..cur.len() - 1]) {
                        *tr = Some(code.to_string());
                        rem = cur[..open].trim_end();
                        continue;
                    }
                }
            }
        }

        // 2. Trailing `in [the] <TR>`: `1sam 18-21 in ESV`
        if tr.is_none() {
            let spans = whitespace_token_spans(cur);
            if spans.len() >= 3 {
                let last_sp = spans[spans.len() - 1];
                if let Some(code) = parse_known_bible_tr(&cur[last_sp.0..last_sp.1]) {
                    let prev_sp = spans[spans.len() - 2];
                    let prev_tok = &cur[prev_sp.0..prev_sp.1];
                    if prev_tok.eq_ignore_ascii_case("in") {
                        *tr = Some(code.to_string());
                        rem = cur[..prev_sp.0].trim_end();
                        continue;
                    }
                    if prev_tok.eq_ignore_ascii_case("the") && spans.len() >= 4 {
                        let prev2_sp = spans[spans.len() - 3];
                        if cur[prev2_sp.0..prev2_sp.1].eq_ignore_ascii_case("in") {
                            *tr = Some(code.to_string());
                            rem = cur[..prev2_sp.0].trim_end();
                            continue;
                        }
                    }
                }
            }
        }

        // 3. Trailing quoted plan: `for "Church 2026" plan` / `for plan "Church 2026"`
        if plan.is_none() {
            if let Some(before_plan) = strip_ascii_word_suffix_ci(cur, "plan") {
                let bp = strip_ascii_word_suffix_ci(before_plan.trim_end(), "reading")
                    .unwrap_or(before_plan)
                    .trim_end();
                if bp.ends_with('"') {
                    if let Some(open_q) = bp[..bp.len() - 1].rfind('"') {
                        let p_name = bp[open_q + 1..bp.len() - 1].trim();
                        let head = bp[..open_q].trim_end();
                        let head = strip_ascii_word_suffix_ci(head, "the")
                            .or_else(|| strip_ascii_word_suffix_ci(head, "my"))
                            .unwrap_or(head)
                            .trim_end();
                        if !p_name.is_empty() {
                            if let Some(stripped) = strip_ascii_word_suffix_ci(head, "for")
                                .or_else(|| strip_ascii_word_suffix_ci(head, "in"))
                            {
                                *plan = Some(p_name.to_string());
                                rem = stripped.trim_end();
                                continue;
                            }
                        }
                    }
                }
            } else if cur.ends_with('"') {
                if let Some(open_q) = cur[..cur.len() - 1].rfind('"') {
                    let p_name = cur[open_q + 1..cur.len() - 1].trim();
                    let head = cur[..open_q].trim_end();
                    if !p_name.is_empty() {
                        if let Some(before_kw) = strip_ascii_word_suffix_ci(head, "plan") {
                            let before_prep = strip_ascii_word_suffix_ci(before_kw.trim_end(), "for")
                                .or_else(|| strip_ascii_word_suffix_ci(before_kw.trim_end(), "in"))
                                .unwrap_or(before_kw);
                            *plan = Some(p_name.to_string());
                            rem = before_prep.trim_end();
                            continue;
                        }
                    }
                }
            }
        }

        // 4. Trailing relative temporal phrase (`today`, `yesterday`, `this morning`, `tonight`)
        if date_cue.is_none() && has_ref_date {
            let mut matched_rel = false;
            for phrase in [
                "earlier today",
                "this morning",
                "this afternoon",
                "this evening",
                "just now",
                "today",
                "tonight",
            ] {
                if let Some(before) = strip_ascii_word_suffix_ci(cur, phrase) {
                    let b = before.trim_end();
                    if !b.is_empty() {
                        *date_cue = Some(ReadDateCue::EffectiveToday);
                        saw_temporal = true;
                        rem = b;
                        matched_rel = true;
                        break;
                    }
                }
            }
            if matched_rel {
                continue;
            }
            for phrase in [
                "yesterday morning",
                "yesterday afternoon",
                "yesterday evening",
                "last night",
                "yesterday",
            ] {
                if let Some(before) = strip_ascii_word_suffix_ci(cur, phrase) {
                    let b = before.trim_end();
                    if !b.is_empty() {
                        *date_cue = Some(ReadDateCue::Raw("yesterday".to_string()));
                        saw_temporal = true;
                        rem = b;
                        matched_rel = true;
                        break;
                    }
                }
            }
            if matched_rel {
                continue;
            }
        }

        // 5. Trailing `on [Weekday,] <date>` or bare ISO / month-first date (`Dec 14[, 2026]`, `2026-12-14`)
        if date_cue.is_none() {
            let spans = whitespace_token_spans(cur);
            let mut matched_dt = false;
            for idx in (1..spans.len()).rev() {
                let tok = &cur[spans[idx].0..spans[idx].1];
                if tok.eq_ignore_ascii_case("on") && spans.len() - idx <= 5 {
                    let after_on = strip_weekday_prefix(cur[spans[idx].1..].trim_start());
                    if let Some(cue) = resolve_read_date_cue(after_on, probe_today, has_ref_date) {
                        let before = cur[..spans[idx].0].trim_end();
                        if !before.is_empty() {
                            *date_cue = Some(cue);
                            saw_temporal = true;
                            rem = before;
                            matched_dt = true;
                            break;
                        }
                    }
                }
            }
            if matched_dt {
                continue;
            }

            // Bare trailing ISO date (`YYYY-M-D`) or month-first date (`Dec 14` / `Dec 14, 2026`)
            for win in [3usize, 2, 1] {
                if spans.len() > win {
                    let first_sp = spans[spans.len() - win];
                    let first_tok = &cur[first_sp.0..first_sp.1];
                    let allow_bare = if win == 1 {
                        first_tok.len() >= 8
                            && first_tok.as_bytes()[..4].iter().all(u8::is_ascii_digit)
                    } else {
                        first_tok
                            .as_bytes()
                            .first()
                            .is_some_and(u8::is_ascii_alphabetic)
                    };
                    if allow_bare {
                        let cand = &cur[first_sp.0..];
                        if let Some(cue) = resolve_read_date_cue(cand, probe_today, has_ref_date) {
                            let before = cur[..first_sp.0].trim_end();
                            if !before.is_empty() {
                                *date_cue = Some(cue);
                                saw_temporal = true;
                                rem = before;
                                matched_dt = true;
                                break;
                            }
                        }
                    }
                }
            }
            if matched_dt {
                continue;
            }
        }

        break;
    }
    (rem.trim(), saw_temporal)
}

fn normalize_read_range_connectors(raw: &str) -> String {
    let dash_norm = raw.replace(['\u{2013}', '\u{2014}'], "-");
    let toks: Vec<&str> = dash_norm.split_whitespace().collect();
    if toks.len() < 3 {
        return dash_norm;
    }
    let mut out: Vec<String> = Vec::with_capacity(toks.len());
    let mut i = 0usize;
    while i < toks.len() {
        if i + 2 < toks.len()
            && (toks[i + 1].eq_ignore_ascii_case("through")
                || toks[i + 1].eq_ignore_ascii_case("thru")
                || toks[i + 1].eq_ignore_ascii_case("to"))
            && toks[i].as_bytes().last().is_some_and(u8::is_ascii_digit)
            && toks[i + 2].as_bytes().first().is_some_and(u8::is_ascii_digit)
        {
            let next_is_numbered_book = i + 3 < toks.len()
                && lookup_book(&format!(
                    "{} {}",
                    toks[i + 2],
                    toks[i + 3].trim_matches(|c: char| !c.is_ascii_alphabetic())
                ))
                .is_some();
            if !next_is_numbered_book {
                out.push(format!("{}-{}", toks[i], toks[i + 2]));
                i += 3;
                continue;
            }
        }
        out.push(toks[i].to_string());
        i += 1;
    }
    out.join(" ")
}

fn split_on_and_amp(chunk: &str) -> Vec<&str> {
    let mut out = Vec::new();
    let spans = whitespace_token_spans(chunk);
    if spans.is_empty() {
        return out;
    }
    let mut seg_start = spans[0].0;
    for sp in &spans {
        let tok = &chunk[sp.0..sp.1];
        if tok.eq_ignore_ascii_case("and") || tok == "&" {
            let left = chunk[seg_start..sp.0].trim();
            if !left.is_empty() {
                out.push(left);
            }
            seg_start = sp.1;
        }
    }
    let tail = chunk[seg_start..].trim();
    if !tail.is_empty() {
        out.push(tail);
    }
    out
}

fn push_or_coalesce_read_ref(out: &mut Vec<ParsedRef>, next: ParsedRef) {
    if let Some(prev) = out.last_mut() {
        if prev.canonical == next.canonical {
            return;
        }
        if prev.book == next.book && prev.verse_start.is_none() && next.verse_start.is_none() {
            if let (Some(p_start), Some(n_start)) = (prev.chapter, next.chapter) {
                let p_end = prev.end_chapter.unwrap_or(p_start);
                let n_end = next.end_chapter.unwrap_or(n_start);
                if p_end.saturating_add(1) == n_start {
                    if let Some(merged) = parse_ref(&format!("{}.{p_start}-{n_end}", prev.book)) {
                        *prev = merged;
                        return;
                    }
                }
            }
        }
    }
    out.push(next);
}

fn parse_read_passage_list(
    raw: &str,
    scope_ctx: Option<&ParsedRef>,
    allow_empty_in_scope: bool,
) -> Option<Vec<ParsedRef>> {
    let trimmed = raw.trim().trim_end_matches('.');
    if trimmed.is_empty() {
        return if allow_empty_in_scope {
            scope_ctx.cloned().map(|sc| vec![sc])
        } else {
            None
        };
    }
    if let Some(sc) = scope_ctx {
        let deictic = matches!(
            trimmed.to_ascii_lowercase().as_str(),
            "this"
                | "it"
                | "this chapter"
                | "these chapters"
                | "this passage"
                | "this book"
                | "this psalm"
        );
        if deictic {
            return Some(vec![sc.clone()]);
        }
    }

    let norm = normalize_read_range_connectors(trimmed);
    let mut out: Vec<ParsedRef> = Vec::new();

    for comma_piece in norm.split([',', ';']) {
        let mut piece = comma_piece.trim();
        if piece.is_empty() {
            continue;
        }
        if let Some(r) = strip_ascii_word_prefix_ci(piece, "and") {
            piece = r.trim_start();
        } else if let Some(r) = piece.strip_prefix('&') {
            piece = r.trim_start();
        }
        if piece.is_empty() {
            continue;
        }

        // Preserve books whose canonical name contains "and" (e.g. "Bel and the Dragon 1")
        let sub_pieces: Vec<&str> = if parse_ref_or_relative(piece, scope_ctx).is_some() {
            vec![piece]
        } else {
            split_on_and_amp(piece)
        };
        if sub_pieces.is_empty() {
            return None;
        }

        for sub in sub_pieces {
            let mut cand = sub.trim();
            for lead in ["the book of", "book of", "all of"] {
                if let Some(r) = strip_ascii_word_prefix_ci(cand, lead) {
                    cand = r.trim_start();
                    break;
                }
            }
            if let Some(parsed) = parse_ref_or_relative(cand, scope_ctx) {
                push_or_coalesce_read_ref(&mut out, parsed);
                continue;
            }
            // Bare chapter continuation after a same-book chapter ref (`1 Sam 18 and 19`, `1 Sam 18, 19, 20-21`)
            let mut bare_ch = cand;
            for ch_kw in ["chapters", "chapter", "ch.", "ch"] {
                if let Some(r) = strip_ascii_word_prefix_ci(bare_ch, ch_kw) {
                    bare_ch = r.trim_start();
                    break;
                }
            }
            if !bare_ch.is_empty()
                && bare_ch.bytes().all(|b| b.is_ascii_digit() || b == b'-')
            {
                if let Some(prev) = out.last() {
                    if prev.verse_start.is_none() && prev.chapter.is_some() {
                        if let Some(cont) = parse_ref(&format!("{}.{bare_ch}", prev.book)) {
                            push_or_coalesce_read_ref(&mut out, cont);
                            continue;
                        }
                    }
                }
            }
            return None;
        }
    }

    if out.is_empty() {
        None
    } else {
        Some(out)
    }
}

/// Deterministically parses a completed reading-log statement inside a `::: ... :::` draft block
/// using strict 100%-token consumption so future plans (`Tomorrow I will read ...`), negated lines
/// (`I haven't read ...`), subordinate reflections (`When I read 1 Sam 18, I noticed ...`), and
/// Scripture quotes (`Have you not read what David did ...`) never misfire as `read` logs.
#[inline(never)]
fn parse_read_log_line(
    line: &str,
    scope_ctx: Option<&ParsedRef>,
    probe_today: &str,
    has_ref_date: bool,
) -> Option<ParsedReadLog> {
    let mut s = line.trim();
    if s.is_empty() {
        return None;
    }
    if let Some(r) = s.strip_prefix("- ").or_else(|| s.strip_prefix("* ")) {
        s = r.trim_start();
    }

    let mut date_cue: Option<ReadDateCue> = None;
    let mut plan: Option<String> = None;
    let mut tr: Option<String> = None;
    if let Some((before_br, br_date, br_plan, br_tr)) =
        parse_trailing_read_bracket(s, probe_today, has_ref_date)
    {
        s = before_br;
        date_cue = br_date;
        plan = br_plan;
        tr = br_tr;
    }

    s = s.trim_end_matches(['.', '!', ';']).trim();
    if s.is_empty() {
        return None;
    }

    let finalize_cue = |cue: Option<ReadDateCue>| -> Option<ReadDateCue> {
        match cue {
            Some(c) => Some(c),
            None if has_ref_date => Some(ReadDateCue::EffectiveToday),
            None => None,
        }
    };

    // 1. Scoped bare `.leaf` `read` / `read <date>` inside an owned or hinted `:::` block
    if scope_ctx.is_some() {
        if s.eq_ignore_ascii_case("read") {
            let final_cue = finalize_cue(date_cue)?;
            return Some(ParsedReadLog {
                refs: vec![scope_ctx.unwrap().clone()],
                date_cue: final_cue,
                plan,
                tr,
                has_completed_marker: true,
            });
        }
        if let Some(after_read) = strip_ascii_word_prefix_ci(s, "read") {
            let dt_raw = after_read.trim();
            if let Some(cue) = resolve_read_date_cue(dt_raw, probe_today, has_ref_date) {
                return Some(ParsedReadLog {
                    refs: vec![scope_ctx.unwrap().clone()],
                    date_cue: date_cue.unwrap_or(cue),
                    plan,
                    tr,
                    has_completed_marker: true,
                });
            }
        }
    }

    // 2. Passage-first shorthand (`1sam 18-21: read today`, `Rom 8 - read yesterday`, `1sam 18-21 read`)
    if let Some((pref_ref, tail)) = split_leading_ref_prefix(s, scope_ctx) {
        let t = tail.trim();
        if t.eq_ignore_ascii_case("read") {
            let final_cue = finalize_cue(date_cue)?;
            return Some(ParsedReadLog {
                refs: vec![pref_ref],
                date_cue: final_cue,
                plan,
                tr,
                has_completed_marker: true,
            });
        }
        if let Some(after_read) = strip_ascii_word_prefix_ci(t, "read") {
            let mut rem_mod = after_read.trim();
            if !rem_mod.is_empty() {
                if let Some(cue) = resolve_read_date_cue(rem_mod, probe_today, has_ref_date) {
                    return Some(ParsedReadLog {
                        refs: vec![pref_ref],
                        date_cue: Some(date_cue.unwrap_or(cue))?,
                        plan,
                        tr,
                        has_completed_marker: true,
                    });
                }
                let sentinel = format!("_ {rem_mod}");
                let (leftover, _) = strip_trailing_read_modifiers(
                    &sentinel,
                    probe_today,
                    has_ref_date,
                    &mut date_cue,
                    &mut plan,
                    &mut tr,
                );
                rem_mod = leftover.strip_prefix('_').unwrap_or(leftover).trim();
                if rem_mod.is_empty() {
                    let final_cue = finalize_cue(date_cue)?;
                    return Some(ParsedReadLog {
                        refs: vec![pref_ref],
                        date_cue: final_cue,
                        plan,
                        tr,
                        has_completed_marker: true,
                    });
                }
            }
        }
    }
    if let Some(before_read) = strip_ascii_word_suffix_ci(s, "read") {
        if let Some(refs) = parse_read_passage_list(before_read, scope_ctx, false) {
            let final_cue = finalize_cue(date_cue)?;
            return Some(ParsedReadLog {
                refs,
                date_cue: final_cue,
                plan,
                tr,
                has_completed_marker: true,
            });
        }
    }

    // 3. Optional leading temporal phrase (`Today`, `Yesterday`, `This morning`, `On Dec 14, 2026`)
    let mut saw_leading_temporal = false;
    let mut cur = s;
    if let Some((lead_cue, after_temp)) = strip_leading_read_temporal(cur, probe_today, has_ref_date)
    {
        if date_cue.is_none() {
            date_cue = Some(lead_cue);
        }
        saw_leading_temporal = true;
        cur = after_temp;
    }

    // 3b. Journal heading form (`Reading: 1sam 18-21`, `Today's reading: 1sam 18-21`, `Morning reading: Ps 23`)
    {
        let mut h = cur;
        let mut heading_cue: Option<ReadDateCue> = None;
        if let Some(r) = strip_ascii_word_prefix_ci(h, "today's")
            .or_else(|| strip_ascii_word_prefix_ci(h, "todays"))
        {
            if has_ref_date {
                heading_cue = Some(ReadDateCue::EffectiveToday);
                h = r.trim_start();
            }
        } else if let Some(r) = strip_ascii_word_prefix_ci(h, "yesterday's")
            .or_else(|| strip_ascii_word_prefix_ci(h, "yesterdays"))
        {
            if has_ref_date {
                heading_cue = Some(ReadDateCue::Raw("yesterday".to_string()));
                h = r.trim_start();
            }
        }
        for adj in ["morning", "evening", "daily", "bible"] {
            if let Some(r) = strip_ascii_word_prefix_ci(h, adj) {
                h = r.trim_start();
                break;
            }
        }
        if let Some(after_reading) = strip_ascii_prefix_ci(h, "reading") {
            let trimmed_ar = after_reading.trim_start();
            if let Some(body) = trimmed_ar
                .strip_prefix(':')
                .or_else(|| trimmed_ar.strip_prefix('-'))
                .or_else(|| trimmed_ar.strip_prefix('\u{2014}'))
                .or_else(|| trimmed_ar.strip_prefix('\u{2013}'))
            {
                if date_cue.is_none() {
                    date_cue = heading_cue;
                }
                let (core, _) = strip_trailing_read_modifiers(
                    body.trim(),
                    probe_today,
                    has_ref_date,
                    &mut date_cue,
                    &mut plan,
                    &mut tr,
                );
                if let Some(refs) = parse_read_passage_list(core, scope_ctx, false) {
                    let final_cue = finalize_cue(date_cue)?;
                    return Some(ParsedReadLog {
                        refs,
                        date_cue: final_cue,
                        plan,
                        tr,
                        has_completed_marker: true,
                    });
                }
            }
        }
    }

    // 4. Natural clause: `[I|We] [have|'ve] [just] <read|read through|reread|finished [reading]|completed [reading]> <PassageList> [modifiers]`
    let mut saw_subject_or_aux = false;
    for subj in [
        "i've just",
        "ive just",
        "i have just",
        "we've just",
        "weve just",
        "we have just",
        "i\u{2019}ve just",
        "we\u{2019}ve just",
        "i've",
        "ive",
        "i\u{2019}ve",
        "i have",
        "we've",
        "weve",
        "we\u{2019}ve",
        "we have",
        "i just",
        "we just",
        "just",
        "i",
        "we",
    ] {
        if let Some(r) = strip_ascii_word_prefix_ci(cur, subj) {
            cur = r.trim_start();
            saw_subject_or_aux = true;
            break;
        }
    }

    let mut verb_is_explicit_completion = false;
    let mut after_verb: Option<&str> = None;
    for (verb, is_comp) in [
        ("finished reading", true),
        ("completed reading", true),
        ("read through", false),
        ("read thru", false),
        ("re-read", true),
        ("reread", true),
        ("finished", true),
        ("completed", true),
        ("read", false),
    ] {
        if let Some(r) = strip_ascii_word_prefix_ci(cur, verb) {
            verb_is_explicit_completion = is_comp;
            after_verb = Some(r.trim_start());
            break;
        }
    }
    let rem = after_verb?;
    let (core, saw_trailing_temporal) = strip_trailing_read_modifiers(
        rem,
        probe_today,
        has_ref_date,
        &mut date_cue,
        &mut plan,
        &mut tr,
    );
    let refs = parse_read_passage_list(core, scope_ctx, false)?;
    let final_cue = finalize_cue(date_cue)?;
    let has_completed_marker = saw_leading_temporal
        || saw_trailing_temporal
        || saw_subject_or_aux
        || verb_is_explicit_completion;

    Some(ParsedReadLog {
        refs,
        date_cue: final_cue,
        plan,
        tr,
        has_completed_marker,
    })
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

#[derive(Debug, Clone)]
struct GlobalGroundHit {
    canonical_ref: String,
    pure_paraphrase: bool,
    verbatim_ng: usize,
    local_overlap: usize,
}

/// Returns `true` when `text` contains a quoted phrase alongside original commentary outside the
/// quotes (e.g. `"Abide in me" The branch is held up by the vine.`), which must never be elided
/// into a bare `mark`.
fn has_commentary_outside_quotes(text: &str) -> bool {
    let mut in_quote = false;
    let mut saw_quote = false;
    let mut outside = String::new();
    for ch in text.chars() {
        if matches!(ch, '"' | '\u{201c}' | '\u{201d}') {
            if ch == '\u{201c}' {
                in_quote = true;
                saw_quote = true;
            } else if ch == '\u{201d}' {
                in_quote = false;
            } else {
                in_quote = !in_quote;
                if in_quote {
                    saw_quote = true;
                }
            }
            outside.push(' ');
        } else if !in_quote {
            outside.push(ch);
        }
    }
    saw_quote && extract_content_words(&outside).len() >= 2
}

fn search_ground_global_info(
    query: &str,
    corpus: &CorpusIndex,
    search: &mut SearchEngineCache,
    active_tr: &str,
    for_xref: bool,
) -> Option<GlobalGroundHit> {
    if word_count(query) < 3 {
        return None;
    }
    let norm_q = expand_cardinal_digits(query);
    let res = search.search_response(corpus, &norm_q, active_tr, 8, false);
    let mut best_idx = 0usize;
    let mut top1_ng = res
        .results
        .first()
        .map(|h| max_verbatim_ngram(&norm_q, &h.text))
        .unwrap_or(0);
    for (idx, h) in res.results.iter().enumerate().skip(1).take(4) {
        if h.score >= 40.0 {
            let ng = max_verbatim_ngram(&norm_q, &h.text);
            if ng >= 5 && ng >= top1_ng + 3 {
                best_idx = idx;
                top1_ng = ng;
            }
        }
    }
    let top1 = res.results.get(best_idx)?;
    let top2 = res
        .results
        .iter()
        .enumerate()
        .find(|(i, _)| *i != best_idx)
        .map(|(_, h)| h);
    let ratio = match top2 {
        Some(t2) if t2.score > 0.0 => top1.score / t2.score,
        _ => 9.9,
    };
    let overlap = count_verse_content_overlap(&norm_q, &top1.text);
    let near_same = top2.is_some_and(|t2| same_local_passage(top1, t2));
    let verbatim_ng = top1_ng;

    let accepted = if res.pack_loaded {
        let strong_verbatim = top1.score >= 52.0
            && (verbatim_ng >= 6 && overlap >= 2
                || ((ratio >= 1.5 || near_same || top1.score >= 120.0)
                    && ((overlap >= 1 && verbatim_ng >= 4) || verbatim_ng >= 6)));
        if for_xref {
            let strong_entity = top1.score >= 90.0 && ratio >= 1.5 && overlap >= 1;
            let strong_text = top1.score >= 55.0
                && (ratio >= 1.4 || near_same || top1.score >= 95.0)
                && overlap >= 2;
            strong_entity || strong_text || strong_verbatim
        } else {
            let strong_entity = top1.score >= 100.0 && ratio >= 2.0 && overlap >= 1;
            let strong_text = overlap >= 2
                && ((top1.score >= 52.0 && (ratio >= 1.5 || near_same || top1.score >= 120.0))
                    || (top1.score >= 32.0 && ratio >= 1.4)
                    || (top1.score >= 38.0 && ratio >= 1.36 && res.confidence >= 8.0));
            strong_entity || strong_text || strong_verbatim
        }
    } else {
        // Pure-corpus BM25 fallback when SearchPackV3 is not yet hydrated
        (overlap >= 2 || (overlap >= 1 && verbatim_ng >= 4))
            && top1.score >= 18.0
            && (ratio >= 1.35 || near_same)
    };
    if !accepted {
        return None;
    }

    // Measure pure paraphrase vs original commentary using existing overlap + pericope context
    // (strict noise-trap gates already ran above; here we fold stems/4-char roots like
    // `hoped`/`hope` and `hunger`/`hungry` across translations).
    let q_cw = extract_content_words(&norm_q);
    let mut local_text = top1.text.clone();
    for h in res.results.iter().skip(1) {
        if same_local_passage(top1, h) {
            local_text.push(' ');
            local_text.push_str(&h.text);
        }
    }
    let v_cw = extract_content_words(&local_text);
    let local_overlap = q_cw
        .iter()
        .filter(|w| {
            v_cw.contains(*w)
                || v_cw.iter().any(|vw| {
                    simple_word_root(w) == simple_word_root(vw)
                        || (w.len() >= 5 && vw.len() >= 5 && w[..4] == vw[..4])
                })
        })
        .count();
    let q_content = q_cw.len();
    // Reject ultra-short generic slogans (`"I believe in Jesus."`, `"I believe he rose again."`)
    // that share <= 2 common words without a strong verbatim phrase or high entity score.
    if q_content <= 2 && verbatim_ng < 4 && top1.score < 85.0 {
        return None;
    }
    let extra_content = q_content.saturating_sub(local_overlap);
    let pure_paraphrase = !has_commentary_outside_quotes(query)
        && ((verbatim_ng >= 5 && extra_content <= 3)
            || (q_content > 0 && local_overlap * 2 >= q_content && extra_content <= 3));

    Some(GlobalGroundHit {
        canonical_ref: top1.canonical_ref.clone(),
        pure_paraphrase,
        verbatim_ng,
        local_overlap,
    })
}

fn search_ground_global(
    query: &str,
    corpus: &CorpusIndex,
    search: &mut SearchEngineCache,
    active_tr: &str,
    for_xref: bool,
) -> Option<String> {
    search_ground_global_info(query, corpus, search, active_tr, for_xref).map(|h| h.canonical_ref)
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
    let norm_q = expand_cardinal_digits(query);
    let book_name = lookup_book(&scope.book).map(|b| b.name).unwrap_or(&scope.book);
    let scoped_query = match (scope.chapter, scope.end_chapter) {
        (Some(ch), None) => format!("{book_name} {ch} {norm_q}"),
        (Some(ch), Some(end_ch)) if ch == end_ch => format!("{book_name} {ch} {norm_q}"),
        _ => format!("{book_name} {norm_q}"),
    };
    let res = search.search_response(corpus, &scoped_query, active_tr, 15, false);
    let in_scope: Vec<&ScriptureSearchHit> = res
        .results
        .iter()
        .filter(|h| ref_in_scope(&h.canonical_ref, &scope.canonical))
        .collect();
    let s1 = *in_scope.first()?;
    if count_verse_content_overlap(&norm_q, &s1.text) == 0 {
        return None;
    }
    let (floor, strong) = if res.pack_loaded { (22.0, 55.0) } else { (12.0, 30.0) };
    if s1.score < floor {
        return None;
    }
    // Competitors that keep the top verse from clearing the `ratio >= 1.22` dominance gate.
    let comp_floor = s1.score / 1.22;
    let comps: Vec<&ScriptureSearchHit> = in_scope[1..]
        .iter()
        .copied()
        .filter(|h| h.score > comp_floor)
        .collect();
    if comps.is_empty() {
        return Some(s1.canonical_ref.clone());
    }
    let spans_chapters = match scope.chapter {
        None => true,
        Some(ch) => scope.end_chapter.is_some_and(|e| e != ch),
    };
    if !spans_chapters {
        return (s1.score >= strong).then(|| s1.canonical_ref.clone());
    }

    // Multi-chapter / whole-book scope is an anchor, not a destination: snap ambiguous clauses to
    // the winning local pericope cluster among competitive hits (`<= 6` verses apart), else to
    // the top verse / chapter, instead of parking them on the literal fence range (`1SA.18-21`).
    let mut contenders: Vec<&ScriptureSearchHit> = Vec::with_capacity(1 + comps.len());
    contenders.push(s1);
    contenders.extend(comps.iter().copied());
    let mut best_cluster: Option<(f64, &str, u16, u16, u16, usize)> = None;
    for &seed in &contenders {
        let mut sum = 0.0f64;
        let mut lo = seed.verse;
        let mut hi = seed.verse;
        let mut count = 0usize;
        for &h in &contenders {
            if h.book == seed.book && h.chapter == seed.chapter && h.verse.abs_diff(seed.verse) <= 6
            {
                sum += h.score;
                lo = lo.min(h.verse);
                hi = hi.max(h.verse);
                count += 1;
            }
        }
        let replace = match best_cluster {
            None => true,
            Some((best_sum, _, _, _, _, _)) => sum > best_sum + 1e-4,
        };
        if replace {
            best_cluster = Some((sum, seed.book.as_str(), seed.chapter, lo, hi, count));
        }
    }
    if let Some((_, book, chapter, lo, hi, count)) = best_cluster {
        let has_outside = contenders
            .iter()
            .any(|h| h.book != book || h.chapter != chapter || h.verse < lo || h.verse > hi);
        if count >= 2 && (!has_outside || s1.score >= strong) {
            return parse_ref(&format!("{book}.{chapter}.{lo}-{hi}")).map(|p| p.canonical);
        }
    }
    if s1.score >= strong {
        return Some(s1.canonical_ref.clone());
    }
    // Only snap to a chapter when every competitor agrees on it; a split vote across chapters
    // stays on the broader scope rather than guessing the wrong chapter.
    if comps.iter().all(|h| h.book == s1.book && h.chapter == s1.chapter) {
        return parse_ref(&format!("{}.{}", s1.book, s1.chapter)).map(|p| p.canonical);
    }
    None
}

enum DraftItem {
    Paragraph(Vec<String>),
    Bullet(Vec<String>),
}

#[derive(Debug, Clone, Copy)]
struct OutlineMarker {
    depth: usize,
    body_offset: usize,
}

/// Format-agnostic outline marker detector covering Markdown (`-`, `*`, indented sub-bullets),
/// shorthand multi-dash (`--`, `---`), Unicode bullets (`•`, `◦`, `▪`, `‣`), and ordered lists
/// (`1.`, `2)`, `a)`, indented `a.`), while leaving `v. 9` / `cf.` / `*emphasis*` untouched.
fn parse_outline_marker(raw: &str) -> Option<OutlineMarker> {
    let indent_cols = crate::parser::leading_indent_cols(raw);
    let ws_bytes = raw.len() - raw.trim_start().len();
    let trimmed = &raw[ws_bytes..];
    if trimmed.is_empty() {
        return None;
    }
    let bytes = trimmed.as_bytes();
    if bytes[0] == b'-' || bytes[0] == b'*' {
        let mark = bytes[0];
        let count = bytes.iter().take_while(|&&b| b == mark).count();
        if count <= 4 && bytes.get(count).is_some_and(|b| b.is_ascii_whitespace()) {
            let rest = &trimmed[count..];
            let after = rest.trim_start();
            if !after.is_empty() {
                let after_ws = rest.len() - after.len();
                return Some(OutlineMarker {
                    depth: indent_cols + (count - 1) * 2,
                    body_offset: ws_bytes + count + after_ws,
                });
            }
        }
    }
    let first_ch = trimmed.chars().next()?;
    if matches!(
        first_ch,
        '\u{2022}' | '\u{25e6}' | '\u{25aa}' | '\u{2023}' | '\u{2013}' | '\u{2014}'
    ) {
        let rest = &trimmed[first_ch.len_utf8()..];
        if rest.starts_with(char::is_whitespace) {
            let after = rest.trim_start();
            if !after.is_empty() {
                let bonus = if matches!(first_ch, '\u{25e6}' | '\u{25aa}' | '\u{2023}') {
                    2
                } else {
                    0
                };
                let after_ws = rest.len() - after.len();
                return Some(OutlineMarker {
                    depth: indent_cols + bonus,
                    body_offset: ws_bytes + first_ch.len_utf8() + after_ws,
                });
            }
        }
    }
    let mut num_len = 0usize;
    while num_len < 2 && bytes.get(num_len).is_some_and(|b| b.is_ascii_digit()) {
        num_len += 1;
    }
    let alpha_marker = num_len == 0 && bytes[0].is_ascii_alphabetic();
    let prefix_len = if num_len > 0 {
        num_len
    } else if alpha_marker {
        1
    } else {
        0
    };
    if prefix_len > 0
        && bytes.get(prefix_len).is_some_and(|&b| b == b'.' || b == b')')
        && bytes
            .get(prefix_len + 1)
            .is_some_and(|b| b.is_ascii_whitespace())
    {
        let sep = bytes[prefix_len];
        // Guard against `v. 9` (relative verse) and initials like `C. S. Lewis` at col 0.
        let alpha_ok = !alpha_marker
            || (!(matches!(bytes[0], b'v' | b'V') && sep == b'.')
                && (sep == b')' || indent_cols > 0 || bytes[0].is_ascii_lowercase()));
        if alpha_ok {
            let rest = &trimmed[prefix_len + 1..];
            let after = rest.trim_start();
            if !after.is_empty() {
                let bonus = if alpha_marker { 2 } else { 0 };
                let after_ws = rest.len() - after.len();
                return Some(OutlineMarker {
                    depth: indent_cols + bonus,
                    body_offset: ws_bytes + prefix_len + 1 + after_ws,
                });
            }
        }
    }
    None
}

fn strip_outline_marker(line: &str) -> &str {
    match parse_outline_marker(line) {
        Some(m) => line[m.body_offset..].trim(),
        None => line.trim(),
    }
}

fn dedent_lines(lines: Vec<String>) -> Vec<String> {
    let min_indent = lines
        .iter()
        .filter(|l| !l.trim().is_empty())
        .map(|l| crate::parser::leading_indent_cols(l))
        .min()
        .unwrap_or(0);
    if min_indent == 0 {
        return lines.into_iter().map(|l| l.trim_end().to_string()).collect();
    }
    lines
        .into_iter()
        .map(|l| {
            let mut cols = 0usize;
            let mut cut = 0usize;
            for (idx, ch) in l.char_indices() {
                if cols >= min_indent {
                    break;
                }
                if ch == ' ' {
                    cols += 1;
                    cut = idx + 1;
                } else if ch == '\t' {
                    cols += 2;
                    cut = idx + 1;
                } else {
                    break;
                }
            }
            l[cut..].trim_end().to_string()
        })
        .collect()
}

fn split_draft_body_into_items(body_lines: &[&str]) -> Vec<DraftItem> {
    let mut items = Vec::new();
    let mut cur_para: Vec<String> = Vec::new();
    let mut cur_bullet: Option<(usize, usize, Vec<String>)> = None;

    let flush_para = |para: &mut Vec<String>, out: &mut Vec<DraftItem>| {
        if !para.is_empty() {
            out.push(DraftItem::Paragraph(std::mem::take(para)));
        }
    };
    let flush_bullet = |bul: &mut Option<(usize, usize, Vec<String>)>, out: &mut Vec<DraftItem>| {
        if let Some((_, _, ls)) = bul.take() {
            if !ls.is_empty() {
                out.push(DraftItem::Bullet(ls));
            }
        }
    };

    let dummy_ctx = ParsedRef {
        book: "GEN".to_string(),
        chapter: Some(1),
        end_chapter: None,
        verse_start: None,
        verse_end: None,
        canonical: "GEN.1".to_string(),
    };
    for &raw in body_lines {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            flush_para(&mut cur_para, &mut items);
            flush_bullet(&mut cur_bullet, &mut items);
            continue;
        }
        let indent = crate::parser::leading_indent_cols(raw);
        let marker = parse_outline_marker(raw);

        if let Some((root_depth, root_indent, ref mut blines)) = cur_bullet {
            let is_child_bullet = marker.is_some_and(|m| m.depth > root_depth);
            let is_indented_child = marker.is_none()
                && indent > root_indent
                && parse_standalone_ref_header(trimmed, Some(&dummy_ctx)).is_none();
            if is_child_bullet || is_indented_child {
                blines.push(raw.trim_end().to_string());
                continue;
            }
            flush_bullet(&mut cur_bullet, &mut items);
        }

        if let Some(m) = marker {
            flush_para(&mut cur_para, &mut items);
            cur_bullet = Some((m.depth, indent, vec![raw.trim_end().to_string()]));
            continue;
        }

        // Standalone ref header, explicit/relative ref-prefixed line, explicit xref, or read-log line stands alone
        let is_standalone_special = parse_standalone_ref_header(trimmed, Some(&dummy_ctx)).is_some()
            || split_leading_ref_prefix(trimmed, Some(&dummy_ctx)).is_some()
            || parse_explicit_xref_line(trimmed, Some(&dummy_ctx)).is_some()
            || parse_read_log_line(trimmed, Some(&dummy_ctx), "2026-01-01", true).is_some();
        if is_standalone_special {
            flush_para(&mut cur_para, &mut items);
            items.push(DraftItem::Paragraph(vec![raw.trim_end().to_string()]));
            continue;
        }
        cur_para.push(raw.trim_end().to_string());
    }
    flush_para(&mut cur_para, &mut items);
    flush_bullet(&mut cur_bullet, &mut items);
    items
}

fn ends_with_sentence_abbrev(piece: &str) -> bool {
    let Some(before_dot) = piece.trim_end().strip_suffix('.') else {
        return false;
    };
    let tail = before_dot
        .rsplit(|c: char| !c.is_ascii_alphabetic())
        .next()
        .unwrap_or("");
    if tail.is_empty() {
        return false;
    }
    let low = tail.to_ascii_lowercase();
    matches!(
        low.as_str(),
        "cf" | "v"
            | "vv"
            | "ch"
            | "st"
            | "mr"
            | "mrs"
            | "dr"
            | "ps"
            | "gen"
            | "rom"
            | "isa"
            | "sam"
            | "cor"
            | "pet"
            | "tim"
            | "thess"
    )
}

/// Quote-safe sentence splitter: never breaks inside `"..."` or `“...”`, respects common
/// Scripture abbreviations (`cf.`, `v.`, `Rom.`), and preserves verbatim substrings.
fn split_sentences_quote_safe(text: &str) -> Vec<&str> {
    let chars: Vec<(usize, char)> = text.char_indices().collect();
    let n = chars.len();
    let mut out: Vec<&str> = Vec::new();
    let mut start_byte = 0usize;
    let mut in_double_quote = false;
    let mut idx = 0usize;

    let try_split_at = |end_idx: usize, start_b: usize| -> Option<(usize, usize)> {
        if end_idx >= n || !chars[end_idx].1.is_whitespace() {
            return None;
        }
        let end_byte = chars[end_idx].0;
        let piece = text[start_b..end_byte].trim();
        if piece.is_empty() || ends_with_sentence_abbrev(piece) {
            return None;
        }
        let mut next_idx = end_idx;
        while next_idx < n && chars[next_idx].1.is_whitespace() {
            next_idx += 1;
        }
        if next_idx >= n {
            return None;
        }
        let nc = chars[next_idx].1;
        if nc.is_uppercase()
            || nc.is_ascii_digit()
            || matches!(nc, '"' | '\u{201c}' | '\u{2018}' | '(')
        {
            Some((end_byte, next_idx))
        } else {
            None
        }
    };

    while idx < n {
        let (_, ch) = chars[idx];
        if matches!(ch, '"' | '\u{201c}' | '\u{201d}') {
            let was_in = in_double_quote;
            if ch == '\u{201c}' {
                in_double_quote = true;
            } else if ch == '\u{201d}' {
                in_double_quote = false;
            } else {
                in_double_quote = !in_double_quote;
            }
            if was_in
                && !in_double_quote
                && idx > 0
                && matches!(chars[idx - 1].1, '.' | '!' | '?')
            {
                if let Some((end_b, next_idx)) = try_split_at(idx + 1, start_byte) {
                    out.push(text[start_byte..end_b].trim());
                    start_byte = chars[next_idx].0;
                    idx = next_idx;
                    continue;
                }
            }
            idx += 1;
            continue;
        }
        if in_double_quote {
            idx += 1;
            continue;
        }
        if matches!(ch, '.' | '!' | '?') {
            let mut end_idx = idx + 1;
            while end_idx < n && matches!(chars[end_idx].1, '"' | '\u{201d}' | ')') {
                if matches!(chars[end_idx].1, '"' | '\u{201d}') {
                    in_double_quote = false;
                }
                end_idx += 1;
            }
            if let Some((end_b, next_idx)) = try_split_at(end_idx, start_byte) {
                out.push(text[start_byte..end_b].trim());
                start_byte = chars[next_idx].0;
                idx = next_idx;
                continue;
            }
        }
        idx += 1;
    }

    let tail = text[start_byte..].trim();
    if !tail.is_empty() {
        out.push(tail);
    }
    out
}

const DISCOURSE_PIVOTS: &[&str] = &[
    "on another note",
    "also remember",
    "also note",
    "and also",
    "oh and",
];

fn match_pivot_at(text: &str, byte_pos: usize) -> Option<&'static str> {
    let rest = &text[byte_pos..];
    for &pivot in DISCOURSE_PIVOTS {
        if rest.len() >= pivot.len() && rest.is_char_boundary(pivot.len()) {
            let head = &rest[..pivot.len()];
            if head.eq_ignore_ascii_case(pivot) {
                let after_ok = match rest[pivot.len()..].chars().next() {
                    None => true,
                    Some(c) => !c.is_alphanumeric(),
                };
                if after_ok {
                    return Some(pivot);
                }
            }
        }
    }
    None
}

/// Splits unpunctuated voice / rough run-on notes on explicit topic-shift pivots
/// (`"and also"`, `"oh and"`, `"on another note"`, `"also remember"`, `"also note"`)
/// outside quotes while keeping 100% of verbatim text intact.
fn split_discourse_pivots(text: &str) -> Vec<(&str, bool)> {
    let trimmed = text.trim();
    if trimmed.len() <= 55 {
        return if trimmed.is_empty() {
            Vec::new()
        } else {
            vec![(trimmed, false)]
        };
    }

    let mut out: Vec<(&str, bool)> = Vec::new();
    let mut seg_start = 0usize;
    let mut seg_from_pivot = false;
    let mut in_double_quote = false;
    let mut prev_ws = false;

    for (byte_idx, ch) in trimmed.char_indices() {
        if matches!(ch, '"' | '\u{201c}' | '\u{201d}') {
            if ch == '\u{201c}' {
                in_double_quote = true;
            } else if ch == '\u{201d}' {
                in_double_quote = false;
            } else {
                in_double_quote = !in_double_quote;
            }
            prev_ws = false;
            continue;
        }
        if ch.is_whitespace() {
            prev_ws = true;
            continue;
        }
        if !in_double_quote && prev_ws && byte_idx > seg_start {
            if match_pivot_at(trimmed, byte_idx).is_some() {
                let left = trimmed[seg_start..byte_idx].trim();
                let right = trimmed[byte_idx..].trim();
                if word_count(left) >= 4 && word_count(right) >= 4 {
                    out.push((left, seg_from_pivot));
                    seg_start = byte_idx;
                    seg_from_pivot = true;
                }
            }
        }
        prev_ws = false;
    }

    let tail = trimmed[seg_start..].trim();
    if !tail.is_empty() {
        out.push((tail, seg_from_pivot));
    }
    out
}

/// Closed-class English pronouns and conjunctions that grammatically continue a preceding thought.
fn is_dependent_continuation(sentence: &str) -> bool {
    let first = sentence
        .trim()
        .split(|c: char| !c.is_ascii_alphabetic() && c != '\'' && c != '\u{2019}')
        .next()
        .unwrap_or("")
        .to_ascii_lowercase();
    matches!(
        first.as_str(),
        "and" | "but" | "so" | "yet" | "or" | "nor" | "because" | "however" | "therefore"
            | "instead" | "otherwise" | "still" | "then" | "hence" | "thus"
            | "this" | "that" | "these" | "those" | "it" | "its" | "it's" | "it\u{2019}s"
            | "he" | "him" | "his" | "she" | "her" | "they" | "them" | "their"
            | "there" | "here" | "which" | "who"
    )
}

fn simple_word_root(w: &str) -> &str {
    for suffix in ["ning", "ting", "ping", "ming", "ing", "ied", "ed", "es", "s"] {
        if let Some(stem) = w.strip_suffix(suffix) {
            if stem.len() >= 4 {
                return stem;
            }
        }
    }
    w
}

fn shares_content_stem(a: &str, b: &str) -> bool {
    let aw = extract_content_words(a);
    let bw = extract_content_words(b);
    aw.iter().any(|w| {
        if bw.contains(w) {
            return true;
        }
        let rw = simple_word_root(w);
        bw.iter()
            .any(|o| rw == simple_word_root(o) || (w.len() >= 5 && o.starts_with(&w[..5])))
    })
}

/// Extracts an unambiguous ISO `YYYY-MM-DD` date from a `DateMeta` span that may contain
/// multiple metadata lines (`Subject: ...\nDate: Nov 14, 2026`), prefixes (`Date:`, `Sent:`,
/// `Written:`, `On `), leading weekdays (`Mon,`), or trailing notebook titles / timestamps.
fn extract_date_from_meta_text(raw: &str, today_iso: &str) -> Option<String> {
    for raw_line in raw.lines() {
        let mut s = raw_line.trim();
        if s.is_empty() {
            continue;
        }
        for prefix in ["date:", "sent:", "written:", "updated:", "on "] {
            if s.len() >= prefix.len() && s[..prefix.len()].eq_ignore_ascii_case(prefix) {
                s = s[prefix.len()..].trim();
                break;
            }
        }
        // Strip leading weekday (`Mon,`, `Tuesday,`, `Wed `)
        let toks: Vec<&str> = s.split_whitespace().collect();
        let start_idx = if let Some(first) = toks.first() {
            let f = first.trim_end_matches(',').to_ascii_lowercase();
            if matches!(
                f.as_str(),
                "mon" | "monday" | "tue" | "tues" | "tuesday" | "wed" | "wednesday"
                    | "thu" | "thur" | "thurs" | "thursday" | "fri" | "friday"
                    | "sat" | "saturday" | "sun" | "sunday"
            ) {
                1
            } else {
                0
            }
        } else {
            0
        };
        let rest_toks = &toks[start_idx..];
        if rest_toks.is_empty() {
            continue;
        }
        let cleaned = rest_toks.join(" ");
        if let Some(iso) = resolve_natural_date(&cleaned, today_iso) {
            return Some(iso);
        }
        // Try leading 3-token, 2-token, or 1-token windows (handles `Nov 14, 2026 — Notes` or RFC-2822 times)
        for win in [3usize, 2, 1] {
            if rest_toks.len() >= win {
                let cand = rest_toks[..win].join(" ");
                let cand = cand.trim_end_matches(|c: char| matches!(c, ',' | ';' | '—' | '-'));
                if let Some(iso) = resolve_natural_date(cand, today_iso) {
                    return Some(iso);
                }
            }
        }
    }
    None
}

/// Defense-in-depth guard: returns `true` when `text` shares at least 2 distinct content stems
/// with the active Scripture passage's verse text (e.g. a casual personal reflection naming
/// Jonah + plant under `@JON.4.9`, or slipped + arrogant under `@PSA.73.2-3`), preventing
/// false-positive `noise` drops from ever discarding a real study note.
fn line_echoes_active_scope(
    text: &str,
    scope: &ParsedRef,
    corpus: &CorpusIndex,
    tr: &str,
) -> bool {
    let q_words = extract_content_words(text);
    if q_words.len() < 2 {
        return false;
    }
    let refs = crate::refs::expand_ref_to_verses(&scope.canonical);
    if refs.is_empty() {
        return false;
    }
    let mut passage_stems: BTreeSet<String> = BTreeSet::new();
    for r in refs.iter().take(30) {
        if let Some(&idx) = corpus.by_ref.get(r) {
            if let Some(v) = corpus.verses.get(idx) {
                for w in extract_content_words(v.text_for(tr)) {
                    passage_stems.insert(simple_word_root(&w).to_string());
                }
                for ent in &v.entities {
                    for w in extract_content_words(ent) {
                        passage_stems.insert(simple_word_root(&w).to_string());
                    }
                }
            }
        }
    }
    if passage_stems.is_empty() {
        return false;
    }
    let mut matched: BTreeSet<&str> = BTreeSet::new();
    for w in &q_words {
        let rw = simple_word_root(w);
        if passage_stems.contains(rw) {
            matched.insert(rw);
            if matched.len() >= 2 {
                return true;
            }
        }
    }
    false
}

struct DraftClause {
    text: String,
    from_pivot: bool,
    ml_noise: bool,
    ml_commentary: bool,
    ml_cont: bool,
}

fn split_paragraph_into_clauses(item_lines: &[String]) -> Vec<DraftClause> {
    let joined = item_lines
        .iter()
        .map(|l| l.trim())
        .filter(|l| !l.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    let mut clauses: Vec<DraftClause> = Vec::new();
    for sent in split_sentences_quote_safe(&joined) {
        for (part, from_pivot) in split_discourse_pivots(sent) {
            if !part.is_empty() {
                clauses.push(DraftClause {
                    text: part.to_string(),
                    from_pivot,
                    ml_noise: false,
                    ml_commentary: false,
                    ml_cont: false,
                });
            }
        }
    }
    clauses
}

#[derive(Debug, Clone)]
enum ClauseAnchor {
    None,
    /// Verse matched inside the active scope or explicitly via `[[REF]]` (commentary note).
    SameScope(String),
    /// Verse matched *outside* an active scope (`@REF` owner or hint) -> cross-passage `xref`.
    CrossPassageXref {
        target: String,
        pure_paraphrase: bool,
    },
    /// Standalone verse match (no active scope), carrying whether the clause is a pure paraphrase.
    Standalone {
        ref_str: String,
        pure_paraphrase: bool,
    },
}

#[derive(Debug, Clone)]
struct ClauseResolution {
    anchor: ClauseAnchor,
    inline_xref: Option<(String, &'static str, String)>,
}

/// Resolves a single prose clause using pure passage geometry:
/// - When `scope_ctx` is active (indented `  :::` inside `@REF` or explicit passage hint):
///   same-passage matches emit notes (`SameScope`), while matches *outside* `scope_ctx` emit
///   cross-passage `xref`s (`CrossPassageXref`).
/// - When standalone (column-0 `:::` with no scope): returns `Standalone` with pure-paraphrase
///   classification so bare quotes become `mark`/`xref` rather than parroted notes.
fn resolve_clause(
    query_raw: &str,
    scope_ctx: Option<&ParsedRef>,
    corpus: Option<&CorpusIndex>,
    search: &mut Option<&mut SearchEngineCache>,
    tr: &str,
) -> ClauseResolution {
    let mut main_query = query_raw;
    let mut inline_xref: Option<(String, &'static str, String)> = None;
    if let (Some(c), Some(s)) = (corpus, search.as_deref_mut()) {
        if let Some((before, xclause, rel)) = split_inline_allusion(query_raw) {
            if let Some(xref_ref) = search_ground_global(xclause, c, s, tr, true) {
                inline_xref = Some((xref_ref, rel, xclause.trim().to_string()));
                main_query = before;
            }
        }
    }
    if let Some(first_inline) = extract_inline_refs(query_raw).first() {
        if let Some(p) = parse_ref(first_inline) {
            return ClauseResolution {
                anchor: ClauseAnchor::SameScope(p.canonical),
                inline_xref,
            };
        }
    }
    let anchor = if let (Some(c), Some(s)) = (corpus, search.as_deref_mut()) {
        if let Some(sc) = scope_ctx {
            if !is_verse_level(sc) {
                if let Some(refined) = search_refine_in_scope(main_query, sc, c, s, tr) {
                    return ClauseResolution {
                        anchor: ClauseAnchor::SameScope(refined),
                        inline_xref,
                    };
                }
            }
            if let Some(g) = search_ground_global_info(main_query, c, s, tr, false) {
                if !ref_in_scope(&g.canonical_ref, &sc.canonical) {
                    let same_chapter_bleed = is_verse_level(sc)
                        && parse_ref(&g.canonical_ref).is_some_and(|p| {
                            p.book == sc.book && sc.chapter.is_some() && p.chapter == sc.chapter
                        });
                    if same_chapter_bleed {
                        ClauseAnchor::None
                    } else {
                        ClauseAnchor::CrossPassageXref {
                            target: g.canonical_ref,
                            pure_paraphrase: g.pure_paraphrase,
                        }
                    }
                } else if !is_verse_level(sc) {
                    ClauseAnchor::SameScope(g.canonical_ref)
                } else {
                    ClauseAnchor::None
                }
            } else {
                ClauseAnchor::None
            }
        } else if let Some(g) = search_ground_global_info(main_query, c, s, tr, false) {
            ClauseAnchor::Standalone {
                ref_str: g.canonical_ref,
                pure_paraphrase: g.pure_paraphrase,
            }
        } else {
            ClauseAnchor::None
        }
    } else {
        ClauseAnchor::None
    };
    ClauseResolution { anchor, inline_xref }
}

enum ClauseGroup {
    Anchored {
        ref_str: String,
        texts: Vec<String>,
        xrefs: Vec<(String, &'static str, String)>,
        pure_paraphrase: bool,
        from_pivot: bool,
    },
    Unmatched(Vec<String>),
}

#[derive(Debug, Clone)]
enum EmittedStmt {
    Mark {
        ref_str: String,
        style: &'static str,
        tags: Vec<String>,
    },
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
    Read {
        ref_str: String,
        date_cue: ReadDateCue,
        plan: Option<String>,
        tr: Option<String>,
    },
}

fn format_convert_meta(
    rel: Option<&str>,
    today_iso: &str,
    header_date: Option<&str>,
    mediated: bool,
) -> String {
    let mut parts: Vec<String> = Vec::new();
    if let Some(r) = rel {
        if r != "see" {
            parts.push(format!("rel {r}"));
        }
    }
    if mediated {
        parts.push("via tool:convert".to_string());
    }
    if is_valid_iso_date(today_iso) && header_date != Some(today_iso) {
        parts.push(format!("date {today_iso}"));
    }
    if parts.is_empty() {
        String::new()
    } else {
        format!(" [{}]", parts.join(", "))
    }
}

fn canonical_evidence_rel(raw: &str) -> &'static str {
    match raw.trim().to_ascii_lowercase().as_str() {
        "quotes" => "quotes",
        "alludes" => "alludes",
        "fulfills" => "fulfills",
        "parallel" => "parallel",
        "contrasts" => "contrasts",
        _ => "see",
    }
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
    initial_ref: Option<&str>,
    mediated: bool,
) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut current_ref: Option<&str> = initial_ref;

    for stmt in stmts {
        match stmt {
            EmittedStmt::Mark { ref_str, style, tags } => {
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
                let meta = format_convert_meta(None, today_iso, header_date, mediated);
                out.push(format!("  mark {style}{tag_str}{meta}"));
            }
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
                let meta = format_convert_meta(None, today_iso, header_date, mediated);
                out.push(format!("  note:{tag_str}{meta}"));
                for ln in lines {
                    for sub in ln.split('\n') {
                        if sub.trim().is_empty() {
                            out.push(String::new());
                        } else {
                            out.push(format!("    {}", sub.trim_end()));
                        }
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
                let meta = format_convert_meta(Some(rel), today_iso, header_date, mediated);
                out.push(format!("  xref {arrow} {}{meta}", targets.join(", ")));
            }
            EmittedStmt::Read {
                ref_str,
                date_cue,
                plan,
                tr,
            } => {
                let effective_base = if is_valid_iso_date(today_iso) {
                    Some(today_iso)
                } else {
                    header_date.filter(|d| is_valid_iso_date(d))
                };
                let resolved_date = match date_cue {
                    ReadDateCue::EffectiveToday => match effective_base {
                        Some(d) => d.to_string(),
                        None => continue,
                    },
                    ReadDateCue::Raw(raw_dt) => {
                        let base = effective_base.unwrap_or("2026-01-01");
                        match resolve_natural_date(raw_dt, base) {
                            Some(iso) => iso,
                            None => continue,
                        }
                    }
                };
                if current_ref != Some(ref_str.as_str()) {
                    if !out.is_empty() {
                        out.push(String::new());
                    }
                    out.push(format!("@{ref_str}"));
                    current_ref = Some(ref_str.as_str());
                }
                let mut meta_parts: Vec<String> = Vec::with_capacity(2);
                if let Some(p) = plan {
                    meta_parts.push(format!(
                        "plan \"{}\"",
                        p.replace('\\', "\\\\").replace('"', "\\\"")
                    ));
                }
                if let Some(t) = tr {
                    meta_parts.push(format!("tr {t}"));
                }
                if meta_parts.is_empty() {
                    out.push(format!("  read {resolved_date}"));
                } else {
                    out.push(format!("  read {resolved_date} [{}]", meta_parts.join(", ")));
                }
            }
        }
    }
    out
}

const CLAIM_GLUE_WORDS: &[&str] = &[
    "against", "always", "because", "begin", "begins", "cannot", "cause", "causes", "claim",
    "come", "comes", "depend", "depends", "end", "ends", "exclusive", "exclusively", "first",
    "follow", "followed", "following", "follows", "idea", "lead", "leads", "mean", "means",
    "must", "often", "others", "ourselves", "people", "person", "precede", "precedes", "produce",
    "produces", "require", "requires", "someone", "sometimes", "start", "starts", "themselves",
    "therefore", "thought", "toward", "towards", "true", "truly",
];

fn is_claim_glue_word(w: &str) -> bool {
    CLAIM_GLUE_WORDS.binary_search(&w).is_ok()
}

fn concept_stems_for(term: &str) -> Vec<String> {
    let low = term.to_ascii_lowercase();
    let preset: &[&str] = match low.as_str() {
        "compassion" | "compassionate" | "pity" | "mercy" | "merciful" => {
            &["compassion", "pity", "merciful", "mercy", "love your enemies"]
        }
        "prayer" | "pray" | "praying" | "prayed" | "intercession" | "intercede" => {
            &["pray", "interced", "petition", "ask the lord"]
        }
        "forgive" | "forgiveness" | "forgiving" | "forgiven" => &["forgiv", "pardon"],
        "grace" | "gracious" => &["grace", "gracious"],
        "faith" | "believe" | "belief" | "trust" => &["faith", "believ", "trust"],
        "humility" | "humble" | "meek" | "meekness" => &["humbl", "humility", "meek"],
        "repent" | "repentance" => &["repent"],
        "suffering" | "suffer" | "affliction" | "trial" => &["suffer", "afflict", "trial"],
        "peace" | "peaceful" => &["peace"],
        "hope" => &["hope"],
        "joy" | "rejoice" | "gladness" => &["joy", "rejoic"],
        "anger" | "angry" | "wrath" => &["anger", "angry", "wrath"],
        "fear" | "afraid" | "anxious" | "anxiety" => &["fear", "afraid", "anxious"],
        "pride" | "proud" | "arrogant" => &["pride", "proud", "haughty", "arrogant"],
        "love" | "loving" => &["love", "loving", "beloved"],
        "enemy" | "enemies" | "persecute" | "persecution" => &["enem", "persecut"],
        "justice" | "righteous" | "righteousness" => &["just", "righteous"],
        "wisdom" | "wise" => &["wisdom", "wise"],
        "obedience" | "obey" => &["obey", "obedien"],
        "temptation" | "tempt" => &["tempt"],
        "patience" | "patient" | "perseverance" | "endurance" => {
            &["patien", "persever", "endur"]
        }
        _ => &[],
    };
    if !preset.is_empty() {
        return preset.iter().map(|s| (*s).to_string()).collect();
    }
    let mut stem = low.as_str();
    for suf in ["ation", "ness", "ment", "ing", "ies", "ed", "ly", "es", "s"] {
        if stem.len() >= suf.len() + 4 && stem.ends_with(suf) {
            stem = &stem[..stem.len() - suf.len()];
            break;
        }
    }
    vec![stem.to_string()]
}

fn first_stem_pos(lower_haystack: &str, stems: &[String]) -> Option<usize> {
    let mut best: Option<usize> = None;
    for st in stems {
        if st.len() < 3 {
            continue;
        }
        let mut from = 0usize;
        while let Some(rel) = lower_haystack[from..].find(st.as_str()) {
            let start = from + rel;
            let boundary_ok = start == 0
                || !lower_haystack.as_bytes()[start - 1].is_ascii_alphanumeric();
            if boundary_ok {
                best = Some(best.map_or(start, |b| b.min(start)));
                break;
            }
            from = start + 1;
        }
    }
    best
}

fn text_matches_any_stem(lower_haystack: &str, stems: &[String]) -> bool {
    first_stem_pos(lower_haystack, stems).is_some()
}

/// Transparent whole-counsel biblical tension pairs: when a draft concentrates on one pole,
/// surfaces 1–2 balancing passages via deterministic offline `urim-search` (never overrides
/// the primary anchor; skips any pole already present in the user's draft facets).
fn tension_poles_for(term: &str) -> &'static [(&'static str, &'static str, &'static [&'static str])] {
    let low = term.to_ascii_lowercase();
    match low.as_str() {
        "faith" | "believe" | "belief" | "trust" => &[
            ("works & obedience", "faith without deeds works dead", &["work", "deed", "obey"]),
        ],
        "works" | "deeds" | "obedience" | "obey" | "law" => &[
            ("grace & faith", "saved by grace through faith not works", &["grace", "faith"]),
        ],
        "grace" | "gracious" => &[
            ("holiness & obedience", "continue in sin grace abound obey", &["obey", "holin", "deed"]),
        ],
        "compassion" | "compassionate" | "pity" | "mercy" | "merciful" => &[
            ("justice & truth", "do justice love mercy righteousness truth", &["just", "judg", "righteous"]),
        ],
        "justice" | "judgment" | "judge" | "righteous" | "righteousness" => &[
            ("mercy & compassion", "mercy triumphs over judgment compassionate", &["mercy", "compassion", "pity"]),
        ],
        "anger" | "angry" | "wrath" => &[
            ("patience & self-control", "be angry do not sin slow to anger", &["patien", "slow to anger", "gentle"]),
        ],
        "patience" | "patient" | "gentle" | "gentleness" | "meek" | "meekness" => &[
            ("boldness & rebuke", "rebuke sharply speak boldly zeal", &["rebuk", "bold", "zeal"]),
        ],
        "humility" | "humble" | "submission" | "submit" => &[
            ("courage & boldness", "bold as a lion obey God rather than men", &["bold", "courag"]),
        ],
        "pride" | "proud" | "arrogant" | "boast" => &[
            ("humility & boasting in the Lord", "boast in the Lord opposes the proud humble", &["humbl", "humility"]),
        ],
        "prayer" | "pray" | "praying" | "prayed" | "intercession" | "intercede" => &[
            ("action & obedience", "doers of the word not hearers only", &["doer", "deed", "work"]),
        ],
        "suffering" | "suffer" | "affliction" | "trial" | "grief" | "sorrow" => &[
            ("joy & hope", "count it all joy suffering produces perseverance hope", &["joy", "rejoic", "hope"]),
        ],
        "joy" | "rejoice" | "gladness" => &[
            ("lament & weeping", "weep with those who weep mourn blessed", &["weep", "mourn", "lament"]),
        ],
        "peace" | "peaceful" => &[
            ("spiritual conflict & truth", "not come to bring peace but a sword armor of God", &["sword", "war", "stand firm"]),
        ],
        "fear" | "afraid" | "anxious" | "anxiety" => &[
            ("courage & fear of the Lord", "fear of the Lord beginning of wisdom do not be afraid", &["courag", "wisdom", "trust"]),
        ],
        "forgive" | "forgiveness" | "forgiving" | "forgiven" => &[
            ("repentance & rebuke", "if your brother sins rebuke him repent forgive", &["rebuk", "repent"]),
        ],
        "love" | "loving" => &[
            ("truth & discipline", "speaking the truth in love whom the Lord loves disciplines", &["truth", "disciplin", "rebuk"]),
        ],
        "wisdom" | "wise" => &[
            ("humility & cross", "wisdom of this world foolishness cross", &["foolish", "humbl", "cross"]),
        ],
        "silence" | "silent" | "quiet" => &[
            ("speaking truth", "time to be silent and a time to speak", &["speak", "proclaim", "rebuk"]),
        ],
        "wealth" | "rich" | "money" | "prosperity" => &[
            ("contentment & generosity", "love of money contentment rich in good deeds", &["content", "generous", "poor"]),
        ],
        "doubt" | "doubting" | "unbelief" => &[
            ("faith & honest cry", "I believe help my unbelief", &["believ", "faith", "trust"]),
        ],
        "revenge" | "vengeance" | "enemy" | "enemies" => &[
            ("love & mercy toward enemies", "love your enemies repay evil with blessing", &["love", "bless", "mercy"]),
        ],
        "hope" => &[
            ("present endurance", "hope that is seen is not hope wait patiently", &["endur", "patien", "wait"]),
        ],
        "temptation" | "tempt" => &[
            ("way of escape & endurance", "way of escape resist the devil steadfast", &["escape", "resist", "steadfast"]),
        ],
        "repent" | "repentance" => &[
            ("kindness & assurance", "God's kindness leads to repentance no condemnation", &["kindness", "grace", "condemnation"]),
        ],
        _ => &[],
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
struct ClaimOrdering {
    /// Facet index expected FIRST by the user's claim
    expected_first: usize,
    /// Facet index expected SECOND by the user's claim
    expected_second: usize,
}

fn has_whole_word(lower_haystack: &str, word: &str) -> bool {
    let mut from = 0usize;
    while let Some(rel) = lower_haystack[from..].find(word) {
        let start = from + rel;
        let end = start + word.len();
        let before_ok = start == 0
            || !lower_haystack.as_bytes()[start - 1].is_ascii_alphanumeric();
        let after_ok = end == lower_haystack.len()
            || !lower_haystack.as_bytes()[end].is_ascii_alphanumeric();
        if before_ok && after_ok {
            return true;
        }
        from = start + 1;
    }
    false
}

fn has_exclusive_claim_marker(draft_low: &str) -> bool {
    const MARKERS: &[&str] = &[
        "exclusively",
        "exclusive",
        "only",
        "always",
        "never",
        "cannot",
        "solely",
        "must",
        "without",
        "alone",
    ];
    MARKERS.iter().any(|m| has_whole_word(draft_low, m))
}

fn detect_claim_ordering(
    draft_low: &str,
    facets: &[(String, String, Vec<String>)],
) -> Option<ClaimOrdering> {
    if facets.len() < 2 {
        return None;
    }
    let pos0 = first_stem_pos(draft_low, &facets[0].2)?;
    let pos1 = first_stem_pos(draft_low, &facets[1].2)?;
    let (subj, obj, lo, hi) = if pos0 < pos1 {
        (0usize, 1usize, pos0, pos1)
    } else {
        (1usize, 0usize, pos1, pos0)
    };
    let between = &draft_low[lo..hi];
    const SECOND_FIRST_VERBS: &[&str] = &[
        "follows",
        "follow",
        "followed",
        "after",
        "requires",
        "require",
        "depends",
        "depend",
        "comes from",
        "come from",
        "flows from",
        "begins with",
        "starts with",
        "born of",
    ];
    if SECOND_FIRST_VERBS.iter().any(|v| has_whole_word(between, v)) {
        return Some(ClaimOrdering {
            expected_first: obj,
            expected_second: subj,
        });
    }
    const FIRST_FIRST_VERBS: &[&str] = &[
        "precedes",
        "precede",
        "before",
        "produces",
        "produce",
        "causes",
        "cause",
        "leads to",
        "lead to",
        "brings",
        "creates",
    ];
    if FIRST_FIRST_VERBS.iter().any(|v| has_whole_word(between, v)) {
        return Some(ClaimOrdering {
            expected_first: subj,
            expected_second: obj,
        });
    }
    None
}

fn extract_evidence_facets(draft: &ConvertFocusedDraft) -> Vec<(String, String, Vec<String>)> {
    // Returns (display_label, v6det_query, stems)
    let mut facets: Vec<(String, String, Vec<String>)> = Vec::new();
    let mut push_facet = |label: String, query: String, raw_term: &str| {
        if facets.len() >= 4 {
            return;
        }
        let stems = concept_stems_for(raw_term);
        if stems.is_empty() {
            return;
        }
        let dup = facets.iter().any(|(_, q, existing)| {
            q.eq_ignore_ascii_case(&query)
                || existing.iter().any(|es| stems.iter().any(|ns| es == ns))
        });
        if !dup {
            facets.push((label, query, stems));
        }
    };

    for tag in &draft.tags {
        let bare = tag.trim_start_matches('#').trim();
        if bare.len() < 3 {
            continue;
        }
        let query = bare.replace(['-', '_', '/'], " ");
        let primary = query.split_whitespace().next().unwrap_or(bare);
        push_facet(tag.clone(), query.clone(), primary);
    }

    for word in ascii_words(&draft.text) {
        if word.len() < 4 || is_overlap_stopword(&word) || is_claim_glue_word(&word) {
            continue;
        }
        push_facet(word.clone(), word.clone(), &word);
    }

    facets
}

fn chapter_key_of_ref(ref_str: &str) -> Option<(String, u16, u16)> {
    let p = parse_ref(ref_str)?;
    Some((p.book, p.chapter?, p.verse_start?))
}

fn collect_evidence_candidates(
    focused: Option<&ConvertFocusedDraft>,
    hint_raw: &str,
    global_hint: &FenceHint,
    corpus: Option<&CorpusIndex>,
    search: &mut Option<&mut SearchEngineCache>,
    active_tr: &str,
) -> Vec<ConvertEvidenceCandidate> {
    let (Some(corpus), Some(cache)) = (corpus, search.as_deref_mut()) else {
        return Vec::new();
    };

    // 1. Live Scripture search mode when the hint box holds non-ref search words
    let search_words: Vec<&str> = hint_raw
        .split_whitespace()
        .filter(|tok| !tok.starts_with('#'))
        .collect();
    let search_query = search_words.join(" ");
    if !search_query.is_empty() && global_hint.scope.is_none() {
        let resp = cache.search_response(corpus, &search_query, active_tr, 8, false);
        let mut out = Vec::with_capacity(resp.results.len());
        let mut seen = HashSet::new();
        for hit in resp.results {
            if seen.insert(hit.canonical_ref.clone()) {
                let text = corpus
                    .get(&hit.canonical_ref)
                    .map(|v| v.text_for(active_tr).to_string())
                    .unwrap_or(hit.text);
                out.push(ConvertEvidenceCandidate {
                    ref_str: hit.canonical_ref,
                    text,
                    reason: format!("Search: {search_query}"),
                    kind: "search",
                });
            }
        }
        return out;
    }

    let Some(draft) = focused else {
        return Vec::new();
    };

    let facets = extract_evidence_facets(draft);
    if facets.is_empty() {
        let fallback_q = draft.text.trim();
        if fallback_q.is_empty() {
            return Vec::new();
        }
        let resp = cache.search_response(corpus, fallback_q, active_tr, 6, false);
        return resp
            .results
            .into_iter()
            .map(|hit| {
                let text = corpus
                    .get(&hit.canonical_ref)
                    .map(|v| v.text_for(active_tr).to_string())
                    .unwrap_or(hit.text);
                ConvertEvidenceCandidate {
                    ref_str: hit.canonical_ref,
                    text,
                    reason: "Related passage".to_string(),
                    kind: "facet",
                }
            })
            .collect();
    }

    // 2. Run offline urim-search per facet (sub-millisecond, ranked by BM25 + prominence)
    let mut facet_hits: Vec<Vec<ScriptureSearchHit>> = Vec::with_capacity(facets.len());
    for (_, query, _) in &facets {
        let resp = cache.search_response(corpus, query, active_tr, 24, true);
        facet_hits.push(resp.results);
    }

    let draft_low = draft.text.to_ascii_lowercase();
    let claim_order = detect_claim_ordering(&draft_low, &facets);
    let is_exclusive_claim = has_exclusive_claim_marker(&draft_low);

    // 3. Detect same-chapter ±3-verse pericope co-occurrences across distinct facets,
    //    separating supporting pericopes from reverse-order contrasts on directional claims.
    struct ScoredPericope {
        score: f64,
        ref_str: String,
        chapter_key: (String, u16),
        text: String,
        reason: String,
        is_reverse_contrast: bool,
    }
    let mut pericopes: Vec<ScoredPericope> = Vec::new();
    let mut reverse_pericopes: Vec<ScoredPericope> = Vec::new();
    if facets.len() >= 2 && !corpus.verses.is_empty() {
        for (fi, hits) in facet_hits.iter().enumerate() {
            let stems_a = &facets[fi].2;
            for hit in hits {
                let Some((book_a, ch_a, v_a)) = chapter_key_of_ref(&hit.canonical_ref) else {
                    continue;
                };
                let Some(&idx) = corpus.by_ref.get(&hit.canonical_ref) else {
                    continue;
                };
                if idx >= corpus.verses.len() {
                    continue;
                }
                let hit_low = corpus.verses[idx].text_for(active_tr).to_ascii_lowercase();
                let Some(pos_a_in_verse) = first_stem_pos(&hit_low, stems_a) else {
                    continue;
                };
                let lo = idx.saturating_sub(3);
                let hi = (idx + 3).min(corpus.verses.len() - 1);
                for (fj, (label_b, _, stems_b)) in facets.iter().enumerate() {
                    if fj == fi {
                        continue;
                    }
                    let mut best_match_v: Option<(usize, u16, bool, usize)> = None;
                    for j in lo..=hi {
                        let cv = &corpus.verses[j];
                        let Some((book_b, ch_b, v_b)) = chapter_key_of_ref(&cv.ref_str) else {
                            continue;
                        };
                        if book_b != book_a || ch_b != ch_a || v_a.abs_diff(v_b) > 3 {
                            continue;
                        }
                        let text_low = cv.text_for(active_tr).to_ascii_lowercase();
                        if let Some(pos_b_in_verse) = first_stem_pos(&text_low, stems_b) {
                            let same_verse = j == idx;
                            if same_verse || best_match_v.is_none() {
                                best_match_v = Some((j, v_b, same_verse, pos_b_in_verse));
                                if same_verse {
                                    break;
                                }
                            }
                        }
                    }
                    if let Some((match_idx, v_b, same_verse, pos_b_in_verse)) = best_match_v {
                        let (canon_ref, snippet) = if same_verse {
                            (
                                hit.canonical_ref.clone(),
                                corpus.verses[idx].text_for(active_tr).to_string(),
                            )
                        } else {
                            let v_lo = v_a.min(v_b);
                            let v_hi = v_a.max(v_b);
                            let span_ref = format!("{book_a}.{ch_a}.{v_lo}-{v_hi}");
                            let (t1, t2) = if v_a <= v_b {
                                (
                                    corpus.verses[idx].text_for(active_tr),
                                    corpus.verses[match_idx].text_for(active_tr),
                                )
                            } else {
                                (
                                    corpus.verses[match_idx].text_for(active_tr),
                                    corpus.verses[idx].text_for(active_tr),
                                )
                            };
                            let gap = if v_a.abs_diff(v_b) > 1 { " … " } else { " " };
                            (span_ref, format!("{t1}{gap}{t2}"))
                        };
                        let bonus = if same_verse { 35.0 } else { 22.0 };
                        let pop_bonus = (hit.pop as f64) * 0.2;

                        // Determine which facet appears first in the Scripture text itself
                        let (first_fi, second_fi) = if v_a < v_b {
                            (fi, fj)
                        } else if v_b < v_a {
                            (fj, fi)
                        } else if pos_a_in_verse <= pos_b_in_verse {
                            (fi, fj)
                        } else {
                            (fj, fi)
                        };
                        let is_reverse = claim_order.is_some_and(|ord| {
                            first_fi == ord.expected_second && second_fi == ord.expected_first
                        });
                        let reason = if is_reverse {
                            format!("Reverse order · {} → {}", facets[first_fi].0, facets[second_fi].0)
                        } else if fi < fj {
                            format!("{} + {}", facets[fi].0, label_b)
                        } else {
                            format!("{} + {}", label_b, facets[fi].0)
                        };
                        let entry = ScoredPericope {
                            score: hit.score + bonus + pop_bonus,
                            ref_str: canon_ref,
                            chapter_key: (book_a.clone(), ch_a),
                            text: snippet,
                            reason,
                            is_reverse_contrast: is_reverse,
                        };
                        if is_reverse {
                            reverse_pericopes.push(entry);
                        } else {
                            pericopes.push(entry);
                        }
                    }
                }
            }
        }
    }

    let cmp_pericope = |a: &ScoredPericope, b: &ScoredPericope| {
        b.score
            .partial_cmp(&a.score)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.ref_str.cmp(&b.ref_str))
    };
    crate::sort::sort_by(&mut pericopes[..], cmp_pericope);
    crate::sort::sort_by(&mut reverse_pericopes[..], cmp_pericope);

    let mut out: Vec<ConvertEvidenceCandidate> = Vec::with_capacity(8);
    let mut seen_refs: HashSet<String> = HashSet::new();
    let mut seen_chapters: HashSet<(String, u16)> = HashSet::new();

    for p in pericopes {
        if out.len() >= 4 {
            break;
        }
        if !seen_chapters.insert(p.chapter_key) {
            continue;
        }
        if seen_refs.insert(p.ref_str.clone()) {
            out.push(ConvertEvidenceCandidate {
                ref_str: p.ref_str,
                text: p.text,
                reason: p.reason,
                kind: "pericope",
            });
        }
    }

    // 4. Collect up to 2 contrasting / tension witnesses so the reader weighs the full biblical
    //    spectrum alongside supporting witnesses:
    //    (a) reverse-order pericopes on directional claims (e.g. compassion -> prayer vs "follows prayer")
    //    (b) single-pole counter-witnesses on exclusive claims (e.g. compassion without prayer)
    //    (c) curated whole-counsel biblical tension pairs via offline urim-search
    let mut contrast_out: Vec<ConvertEvidenceCandidate> = Vec::with_capacity(2);
    let mut contrast_chapters: HashSet<(String, u16)> = seen_chapters.clone();

    // 4a. Reverse-order pericopes first (highest structural signal)
    for p in reverse_pericopes {
        if contrast_out.len() >= 2 {
            break;
        }
        if !p.is_reverse_contrast {
            continue;
        }
        if !contrast_chapters.insert(p.chapter_key) {
            continue;
        }
        if seen_refs.insert(p.ref_str.clone()) {
            contrast_out.push(ConvertEvidenceCandidate {
                ref_str: p.ref_str,
                text: p.text,
                reason: p.reason,
                kind: "contrast",
            });
        }
    }

    // 4b. Exclusive-claim single-pole counter-witness (primary subject without required condition)
    if contrast_out.len() < 2 && is_exclusive_claim && facets.len() >= 2 && !corpus.verses.is_empty() {
        let (subj_idx, req_idx) = match claim_order {
            Some(ord) => (ord.expected_second, ord.expected_first),
            None => (0usize, 1usize),
        };
        let req_stems = &facets[req_idx].2;
        for hit in &facet_hits[subj_idx] {
            if contrast_out.len() >= 2 {
                break;
            }
            let Some((book_h, ch_h, _)) = chapter_key_of_ref(&hit.canonical_ref) else {
                continue;
            };
            let Some(&hit_idx) = corpus.by_ref.get(&hit.canonical_ref) else {
                continue;
            };
            if hit_idx >= corpus.verses.len() {
                continue;
            }
            let hit_low = corpus.verses[hit_idx].text_for(active_tr).to_ascii_lowercase();
            if !text_matches_any_stem(&hit_low, &facets[subj_idx].2) {
                continue;
            }
            let lo = hit_idx.saturating_sub(3);
            let hi = (hit_idx + 3).min(corpus.verses.len() - 1);
            let req_present_nearby = (lo..=hi).any(|j| {
                let cv = &corpus.verses[j];
                let Some((b_j, c_j, _)) = chapter_key_of_ref(&cv.ref_str) else {
                    return false;
                };
                b_j == book_h
                    && c_j == ch_h
                    && text_matches_any_stem(&cv.text_for(active_tr).to_ascii_lowercase(), req_stems)
            });
            if req_present_nearby {
                continue;
            }
            if !contrast_chapters.insert((book_h, ch_h)) {
                continue;
            }
            if seen_refs.insert(hit.canonical_ref.clone()) {
                let text = corpus.verses[hit_idx].text_for(active_tr).to_string();
                contrast_out.push(ConvertEvidenceCandidate {
                    ref_str: hit.canonical_ref.clone(),
                    text,
                    reason: format!("Without {} · {}", facets[req_idx].0, facets[subj_idx].0),
                    kind: "contrast",
                });
                break;
            }
        }
    }

    // 4c. Curated whole-counsel biblical tension poles via offline urim-search
    if contrast_out.len() < 2 {
        let mut seen_poles: HashSet<&'static str> = HashSet::new();
        for (label, query, _) in &facets {
            if contrast_out.len() >= 2 {
                break;
            }
            let bare = label.trim_start_matches('#').trim();
            let key = bare.split(|c: char| c == '-' || c == '_' || c.is_whitespace()).next().unwrap_or(bare);
            let poles = tension_poles_for(key);
            let poles = if poles.is_empty() {
                tension_poles_for(query.split_whitespace().next().unwrap_or(query))
            } else {
                poles
            };
            for &(pole_label, pole_query, pole_stems) in poles {
                if contrast_out.len() >= 2 {
                    break;
                }
                if !seen_poles.insert(pole_label) {
                    continue;
                }
                // Skip if the user's draft already engages this balancing pole directly
                let pole_already_in_draft = pole_stems
                    .iter()
                    .any(|st| text_matches_any_stem(&draft_low, &[(*st).to_string()]));
                if pole_already_in_draft {
                    continue;
                }
                let resp = cache.search_response(corpus, pole_query, active_tr, 8, false);
                for hit in resp.results {
                    let chap_key = chapter_key_of_ref(&hit.canonical_ref).map(|(b, c, _)| (b, c));
                    if let Some(ck) = chap_key.clone() {
                        if contrast_chapters.contains(&ck) {
                            continue;
                        }
                    }
                    if seen_refs.insert(hit.canonical_ref.clone()) {
                        if let Some(ck) = chap_key {
                            contrast_chapters.insert(ck);
                        }
                        let text = corpus
                            .get(&hit.canonical_ref)
                            .map(|v| v.text_for(active_tr).to_string())
                            .unwrap_or(hit.text);
                        contrast_out.push(ConvertEvidenceCandidate {
                            ref_str: hit.canonical_ref,
                            text,
                            reason: format!("Tension · {pole_label}"),
                            kind: "contrast",
                        });
                        break;
                    }
                }
            }
        }
    }

    // 5. Round-robin supporting single-facet witnesses (leaving room for contrast witnesses)
    let support_budget = 8usize.saturating_sub(contrast_out.len());
    let mut cursors = vec![0usize; facets.len()];
    let mut progressed = true;
    while out.len() < support_budget && progressed {
        progressed = false;
        for fi in 0..facets.len() {
            if out.len() >= support_budget {
                break;
            }
            while cursors[fi] < facet_hits[fi].len() {
                let hit = &facet_hits[fi][cursors[fi]];
                cursors[fi] += 1;
                if !seen_refs.insert(hit.canonical_ref.clone()) {
                    continue;
                }
                let text = corpus
                    .get(&hit.canonical_ref)
                    .map(|v| v.text_for(active_tr).to_string())
                    .unwrap_or_else(|| hit.text.clone());
                out.push(ConvertEvidenceCandidate {
                    ref_str: hit.canonical_ref.clone(),
                    text,
                    reason: facets[fi].0.clone(),
                    kind: "facet",
                });
                progressed = true;
                break;
            }
        }
    }

    out.extend(contrast_out);
    out
}

/// Converts all closed `::: ... :::` draft blocks (both column-0 standalone and indented
/// `  :::` blocks owned by an `@REF`) into proposed `.leaf` statements (`[via tool:convert]`).
pub fn convert_draft_blocks(
    source: &str,
    corpus: Option<&CorpusIndex>,
    search: Option<&mut SearchEngineCache>,
    active_tr: &str,
    today_iso: &str,
) -> ConvertDraftResult {
    convert_draft_blocks_with_options(source, corpus, search, active_tr, today_iso, "", false)
}

/// Same as [`convert_draft_blocks`], with an optional fallback passage/#tag `default_hint`
/// (e.g. `"Rom 8 #sermon"`).
pub fn convert_draft_blocks_with_hint(
    source: &str,
    corpus: Option<&CorpusIndex>,
    search: Option<&mut SearchEngineCache>,
    active_tr: &str,
    today_iso: &str,
    default_hint: &str,
) -> ConvertDraftResult {
    convert_draft_blocks_with_options(
        source,
        corpus,
        search,
        active_tr,
        today_iso,
        default_hint,
        false,
    )
}

/// Full offline draft converter supporting live `default_hint` override and `keep_prose` toggle
/// (when `true`, preserves verbatim draft prose as a `note:` even when clauses distilled into
/// cross-passage `xref`s or standalone `mark`s).
pub fn convert_draft_blocks_with_options(
    source: &str,
    corpus: Option<&CorpusIndex>,
    search: Option<&mut SearchEngineCache>,
    active_tr: &str,
    today_iso: &str,
    default_hint: &str,
    keep_prose: bool,
) -> ConvertDraftResult {
    convert_draft_blocks_with_request(
        source,
        corpus,
        search,
        active_tr,
        today_iso,
        &ConvertDraftOptions {
            default_hint,
            keep_prose,
            ..ConvertDraftOptions::default()
        },
    )
}

/// Unified offline converter + Berean Evidence Workbench supporting targeted single-draft
/// conversion (`target_line`), live draft text edits (`draft_text`), explicit primary `@REF`
/// anchoring + multi-witness `xref`s (`anchor_ref` + `evidence_refs`), and offline facet/pericope
/// `evidence_candidates` retrieval when a draft holds an unanchored theological claim.
pub fn convert_draft_blocks_with_request(
    source: &str,
    corpus: Option<&CorpusIndex>,
    mut search: Option<&mut SearchEngineCache>,
    active_tr: &str,
    today_iso: &str,
    opts: &ConvertDraftOptions<'_>,
) -> ConvertDraftResult {
    let default_hint = opts.default_hint;
    let keep_prose = opts.keep_prose;
    let parsed_doc = parse_document(source);
    let header_date = parsed_doc.header.date.as_deref();
    let tr = if active_tr.trim().is_empty() {
        "BSB"
    } else {
        active_tr.trim()
    };
    let global_hint = parse_fence_hint(default_hint);
    let explicit_anchor = opts
        .anchor_ref
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .and_then(|s| parse_ref(s.trim_start_matches('@').trim()));
    let explicit_date_override = opts
        .date_override
        .map(str::trim)
        .filter(|d| is_valid_iso_date(d));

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
    let mut has_elided_prose = false;
    let mut paraphrase_links: Vec<ConvertParaphraseLink> = Vec::new();
    let mut focused_draft: Option<ConvertFocusedDraft> = None;
    let mut focused_effective_date: Option<String> = None;
    let mut result_artifacts: Vec<ConvertArtifactPreview> = Vec::new();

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
            let open_line_1based = i + 1;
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

            // When targeting a specific draft line (e.g. tapped from Omnibox), leave other fences untouched.
            if let Some(target_line) = opts.target_line {
                if open_line_1based != target_line {
                    for line in &raw_lines[i..=end_idx] {
                        out_lines.push((*line).to_string());
                    }
                    i = end_idx + 1;
                    continue;
                }
            }

            let is_targeted_block = opts.target_line == Some(open_line_1based);
            let block_hint = parse_fence_hint(raw_hint);
            let in_block_owner: Option<ParsedRef> = if open_indent > 0 {
                preceding_ref.clone()
            } else {
                None
            };
            let effective_tags = merge_tag_slices(&block_hint.tags, &global_hint.tags);

            let override_lines_owned: Vec<String> = if let Some(ov) = opts.draft_text {
                if is_targeted_block || opts.target_line.is_none() {
                    ov.replace("\r\n", "\n")
                        .split('\n')
                        .map(str::to_string)
                        .collect()
                } else {
                    Vec::new()
                }
            } else {
                Vec::new()
            };
            let body_lines_vec: Vec<&str> = if !override_lines_owned.is_empty() {
                override_lines_owned.iter().map(String::as_str).collect()
            } else {
                raw_lines[i + 1..end_idx].to_vec()
            };
            let body_lines: &[&str] = &body_lines_vec;
            let raw_clean_text: String = {
                let mut ls: Vec<&str> = body_lines.iter().map(|l| l.trim()).collect();
                while ls.first().is_some_and(|l| l.is_empty()) {
                    ls.remove(0);
                }
                while ls.last().is_some_and(|l| l.is_empty()) {
                    ls.pop();
                }
                ls.join("\n")
            };

            // Explicit human-picked multi-witness anchoring (Evidence Workbench):
            // Anchor note at `anchor_ref` + attach all picked `evidence_refs` grouped by `rel`.
            if let Some(ref picked_anchor) = explicit_anchor {
                if is_targeted_block || focused_draft.is_none() {
                    let wb_effective_today = explicit_date_override
                        .or(block_hint.date.as_deref())
                        .unwrap_or(today_iso);
                    let wb_date_opt = is_valid_iso_date(wb_effective_today)
                        .then(|| wb_effective_today.to_string());
                    if focused_effective_date.is_none() {
                        focused_effective_date = wb_date_opt.clone();
                    }
                    if focused_draft.is_none() {
                        focused_draft = Some(ConvertFocusedDraft {
                            line: open_line_1based,
                            end_line: end_idx + 1,
                            text: raw_clean_text.clone(),
                            tags: effective_tags.clone(),
                            owner_ref: in_block_owner.as_ref().map(|r| r.canonical.clone()),
                            hint: block_hint.scope.as_ref().map(|r| r.canonical.clone()),
                            date: wb_date_opt,
                        });
                    }
                    if !raw_clean_text.is_empty() || !opts.evidence_refs.is_empty() {
                        let mut emitted: Vec<EmittedStmt> = Vec::new();
                        if !raw_clean_text.is_empty() {
                            let note_lines: Vec<String> =
                                raw_clean_text.split('\n').map(str::to_string).collect();
                            emitted.push(EmittedStmt::Note {
                                ref_str: picked_anchor.canonical.clone(),
                                tags: effective_tags.clone(),
                                lines: note_lines,
                            });
                        }
                        let mut rel_order: Vec<&'static str> = Vec::new();
                        let mut rel_buckets: Vec<(&'static str, Vec<String>)> = Vec::new();
                        let mut seen_ev: HashSet<String> = HashSet::new();
                        seen_ev.insert(picked_anchor.canonical.clone());
                        for ev in opts.evidence_refs {
                            let Some(parsed_ev) =
                                parse_ref(ev.ref_str.trim().trim_start_matches('@').trim())
                            else {
                                continue;
                            };
                            if !seen_ev.insert(parsed_ev.canonical.clone()) {
                                continue;
                            }
                            let rel = canonical_evidence_rel(&ev.rel);
                            if !rel_order.contains(&rel) {
                                rel_order.push(rel);
                                rel_buckets.push((rel, vec![parsed_ev.canonical]));
                            } else if let Some((_, bucket)) =
                                rel_buckets.iter_mut().find(|(r, _)| *r == rel)
                            {
                                bucket.push(parsed_ev.canonical);
                            }
                        }
                        for (rel, targets) in rel_buckets {
                            if !targets.is_empty() {
                                emitted.push(EmittedStmt::Xref {
                                    from: picked_anchor.canonical.clone(),
                                    bidirectional: false,
                                    rel,
                                    targets,
                                });
                            }
                        }

                        if !emitted.is_empty() {
                            converted_blocks += 1;
                            converted_artifacts += emitted.len();
                            any_changed = true;
                            let mediated = !opts.human_anchored;
                            let preview_rendered = render_emitted_statements(
                                &emitted,
                                wb_effective_today,
                                header_date,
                                None,
                                mediated,
                            );
                            let out_initial = in_block_owner.as_ref().map(|r| r.canonical.as_str());
                            let out_rendered = render_emitted_statements(
                                &emitted,
                                wb_effective_today,
                                header_date,
                                out_initial,
                                mediated,
                            );
                            if !preview_lines.is_empty() {
                                preview_lines.push(String::new());
                            }
                            preview_lines.extend(preview_rendered);
                            out_lines.extend(out_rendered);
                            preceding_ref = Some(picked_anchor.clone());
                            i = end_idx + 1;
                            continue;
                        }
                    }
                }
            }

            // Pre-formatted canonical `.leaf` staged inside `:::` (e.g. Quick Capture Draft
            // containing `@REF` + `xref`/`note:` and/or `chain "..."`) promotes verbatim.
            if explicit_anchor.is_none() && opts.selected_artifacts.is_none() {
                let first_non_empty = body_lines
                    .iter()
                    .map(|l| l.trim())
                    .find(|l| !l.is_empty());
                if let Some(first) = first_non_empty {
                    let looks_canonical = first.starts_with('@')
                        || first
                            .to_ascii_lowercase()
                            .starts_with("chain \"");
                    if looks_canonical {
                        let raw_body = body_lines.join("\n");
                        let wrapped = format!("by human:draft\n\n{raw_body}\n");
                        let inner_doc = parse_document(&wrapped);
                        let has_errors = inner_doc
                            .diagnostics
                            .iter()
                            .any(|d| d.severity == "error");
                        let item_count = inner_doc
                            .artifacts
                            .iter()
                            .filter(|a| !matches!(a, crate::parser::Artifact::Xref { from_chain: true, .. }))
                            .count()
                            + inner_doc.chains.len();
                        if !has_errors && item_count > 0 && inner_doc.drafts.is_empty() {
                            let formatted = crate::parser::format_document(&wrapped);
                            let promoted: Vec<String> = formatted
                                .lines()
                                .skip_while(|l| {
                                    let t = l.trim();
                                    t.is_empty() || t.starts_with("by ")
                                })
                                .map(str::to_string)
                                .collect();
                            if !promoted.is_empty() {
                                converted_blocks += 1;
                                converted_artifacts += item_count;
                                any_changed = true;
                                if !preview_lines.is_empty() {
                                    preview_lines.push(String::new());
                                }
                                preview_lines.extend(promoted.iter().cloned());
                                out_lines.extend(promoted);
                                i = end_idx + 1;
                                continue;
                            }
                        }
                    }
                }
            }

            // Indentation is ownership: indented `  :::` inside `@REF` belongs to that `@REF`
            // unless overridden by an explicit fence hint (`::: Rom 8`) or live Preview hint.
            let effective_scope = block_hint
                .scope
                .clone()
                .or_else(|| global_hint.scope.clone())
                .or_else(|| in_block_owner.clone());
            let mut items = split_draft_body_into_items(body_lines);

            // Empty fence -> tidy away cleanly
            if items.is_empty() {
                converted_blocks += 1;
                any_changed = true;
                i = end_idx + 1;
                continue;
            }

            // Preserve trailing fence header metadata (e.g., speaker/title in
            // `:::John15 Pastor Jared Stamey #abide`) on the scoped block so it is never lost.
            if effective_scope.is_some() {
                if let Some(ref hint_title) = block_hint.title {
                    let merge_into_first = match items.first() {
                        Some(DraftItem::Paragraph(ls)) if ls.len() == 1 => {
                            let f = ls[0].trim();
                            word_count(f) <= 8
                                && parse_standalone_ref_header(f, effective_scope.as_ref()).is_none()
                                && split_leading_ref_prefix(f, effective_scope.as_ref()).is_none()
                                && parse_explicit_xref_line(f, effective_scope.as_ref()).is_none()
                                && scan_refs_in_text(f, false).is_empty()
                        }
                        _ => false,
                    };
                    if merge_into_first {
                        if let Some(DraftItem::Paragraph(ls)) = items.first_mut() {
                            ls.insert(0, hint_title.clone());
                        }
                    } else {
                        items.insert(0, DraftItem::Paragraph(vec![hint_title.clone()]));
                    }
                }
            }

            if is_targeted_block && focused_draft.is_none() {
                let init_date = explicit_date_override
                    .or(block_hint.date.as_deref())
                    .filter(|d| is_valid_iso_date(d))
                    .map(str::to_string);
                focused_draft = Some(ConvertFocusedDraft {
                    line: open_line_1based,
                    end_line: end_idx + 1,
                    text: raw_clean_text.clone(),
                    tags: effective_tags.clone(),
                    owner_ref: in_block_owner.as_ref().map(|r| r.canonical.clone()),
                    hint: block_hint.scope.as_ref().map(|r| r.canonical.clone()),
                    date: init_date,
                });
            }

            struct DraftItemRecord {
                raw_lines: Vec<String>,
                is_section_header: bool,
                is_date_meta: bool,
                active_header_idx: Option<usize>,
                governing_ref_before: Option<String>,
                emitted_start: usize,
                emitted_end: usize,
                unmatched_start: usize,
                unmatched_end: usize,
            }

            let mut active_ref: Option<ParsedRef> =
                effective_scope.clone().or_else(|| preceding_ref.clone());
            let mut explicit_active_ref: Option<ParsedRef> = None;
            let mut section_ref: Option<ParsedRef> = None;
            let mut section_tags: Vec<String> = Vec::new();
            let mut block_date_override: Option<String> = None;
            let mut emitted: Vec<EmittedStmt> = Vec::new();
            let mut unmatched_chunks: Vec<Vec<String>> = Vec::new();
            let mut item_records: Vec<DraftItemRecord> = Vec::new();
            let mut current_section_header_idx: Option<usize> = None;

            for (item_idx, item) in items.into_iter().enumerate() {
                if let Some(prev) = item_records.last_mut() {
                    prev.emitted_end = emitted.len();
                    prev.unmatched_end = unmatched_chunks.len();
                }
                let raw_item_lines: Vec<String> = match &item {
                    DraftItem::Paragraph(ls) | DraftItem::Bullet(ls) => ls.clone(),
                };
                item_records.push(DraftItemRecord {
                    raw_lines: raw_item_lines,
                    is_section_header: false,
                    is_date_meta: false,
                    active_header_idx: current_section_header_idx,
                    governing_ref_before: active_ref.as_ref().map(|r| r.canonical.clone()),
                    emitted_start: emitted.len(),
                    emitted_end: emitted.len(),
                    unmatched_start: unmatched_chunks.len(),
                    unmatched_end: unmatched_chunks.len(),
                });
                let (raw_lines_item, is_bullet) = match item {
                    DraftItem::Paragraph(ls) => (ls, false),
                    DraftItem::Bullet(ls) => (dedent_lines(ls), true),
                };
                // Extract explicit `cf.` / `->` child lines nested inside a multi-line bullet
                // subtree so they emit as structured `xref`s anchored to the parent bullet's verse.
                let mut embedded_xrefs: Vec<ParsedXrefLine> = Vec::new();
                let item_lines: Vec<String> = if is_bullet && raw_lines_item.len() > 1 {
                    let mut kept = Vec::with_capacity(raw_lines_item.len());
                    for (li, ln) in raw_lines_item.into_iter().enumerate() {
                        if li > 0 {
                            if let Some(xr) = parse_explicit_xref_line(ln.trim(), active_ref.as_ref())
                            {
                                embedded_xrefs.push(xr);
                                continue;
                            }
                        }
                        kept.push(ln);
                    }
                    kept
                } else {
                    raw_lines_item
                };
                let flush_embedded_xrefs = |emitted: &mut Vec<EmittedStmt>, from_ref: &str| {
                    for xr in &embedded_xrefs {
                        let targets: Vec<String> = xr
                            .targets
                            .iter()
                            .filter(|t| t.as_str() != from_ref)
                            .cloned()
                            .collect();
                        if !targets.is_empty() {
                            emitted.push(EmittedStmt::Xref {
                                from: from_ref.to_string(),
                                bidirectional: xr.bidirectional,
                                rel: xr.rel,
                                targets,
                            });
                        }
                    }
                };
                let joined = item_lines.join("\n");
                let first_trimmed = item_lines[0].trim();

                // 1. Standalone ref heading (single-line)
                if !is_bullet && item_lines.len() == 1 {
                    if let Some((parsed_ref, extra_tags)) =
                        parse_standalone_ref_header(first_trimmed, active_ref.as_ref())
                    {
                        item_records[item_idx].is_section_header = true;
                        current_section_header_idx = Some(item_idx);
                        section_ref = Some(parsed_ref.clone());
                        explicit_active_ref = Some(parsed_ref.clone());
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

                let has_ref_date = explicit_date_override.is_some()
                    || block_date_override.is_some()
                    || block_hint.date.is_some()
                    || is_valid_iso_date(today_iso)
                    || header_date.is_some_and(is_valid_iso_date);
                let probe_today = explicit_date_override
                    .or(block_date_override.as_deref())
                    .or(block_hint.date.as_deref())
                    .or_else(|| is_valid_iso_date(today_iso).then_some(today_iso))
                    .or_else(|| header_date.filter(|d| is_valid_iso_date(d)))
                    .unwrap_or("2026-01-01");

                // 2a. Standalone explicit date line inside a draft body (e.g. `Oct 19, 2026`,
                //     `2026-12-20`, or `Date: Sun, 06 Sep 2026 ...`), resolved deterministically
                //     even without the ML extract pack.
                if !is_bullet && item_lines.len() == 1 && first_trimmed.bytes().any(|b| b.is_ascii_digit()) {
                    let low = first_trimmed.to_ascii_lowercase();
                    let is_header_date = low.starts_with("date:")
                        || low.starts_with("sent:")
                        || low.starts_with("written:")
                        || low.starts_with("updated:");
                    let is_pure_date =
                        word_count(first_trimmed) <= 4 && resolve_natural_date(first_trimmed, probe_today).is_some();
                    if is_header_date || is_pure_date {
                        if let Some(iso) = extract_date_from_meta_text(first_trimmed, probe_today) {
                            item_records[item_idx].is_date_meta = true;
                            block_date_override = Some(iso);
                            continue;
                        }
                    }
                }

                // 2b. Completed reading-log line (`Today I read 1sam 18-21`, `Read Rom 8 yesterday`,
                //     `1sam 18-21: read today`, `- Read Ps 23`, or `read today` inside an `@REF` scope)
                if item_lines.len() == 1 {
                    let read_scope = section_ref.as_ref().or(effective_scope.as_ref());
                    if let Some(read_log) =
                        parse_read_log_line(first_trimmed, read_scope, probe_today, has_ref_date)
                    {
                        let mut seen_ch: Vec<String> = Vec::new();
                        for r in &read_log.refs {
                            for ch_ref in expand_read_ref_by_chapter(r) {
                                if !seen_ch.contains(&ch_ref) {
                                    seen_ch.push(ch_ref.clone());
                                    emitted.push(EmittedStmt::Read {
                                        ref_str: ch_ref,
                                        date_cue: read_log.date_cue.clone(),
                                        plan: read_log.plan.clone(),
                                        tr: read_log.tr.clone(),
                                    });
                                }
                            }
                        }
                        if let Some(last_r) = read_log.refs.last().cloned() {
                            section_ref = Some(last_r.clone());
                            explicit_active_ref = Some(last_r.clone());
                            active_ref = Some(last_r);
                        }
                        continue;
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
                    explicit_active_ref = Some(parsed_ref.clone());
                    active_ref = Some(parsed_ref.clone());
                    emitted.push(EmittedStmt::Note {
                        ref_str: parsed_ref.canonical,
                        tags,
                        lines: note_lines,
                    });
                    continue;
                }

                // 3a. Multi-sentence paragraph opening with completed reading-log sentence(s)
                //     (e.g. `Today I read 1sam 18-21. Jonathan's covenant loyalty to David is striking.`)
                let (item_lines, joined) = if !is_bullet {
                    let flat = item_lines
                        .iter()
                        .map(|l| l.trim())
                        .filter(|l| !l.is_empty())
                        .collect::<Vec<_>>()
                        .join(" ");
                    let sents = split_sentences_quote_safe(&flat);
                    if sents.len() >= 2 {
                        let mut consumed = 0usize;
                        for &sent in &sents {
                            let read_scope = section_ref.as_ref().or(effective_scope.as_ref());
                            let Some(read_log) =
                                parse_read_log_line(sent, read_scope, probe_today, has_ref_date)
                            else {
                                break;
                            };
                            if !read_log.has_completed_marker {
                                break;
                            }
                            let mut seen_ch: Vec<String> = Vec::new();
                            for r in &read_log.refs {
                                for ch_ref in expand_read_ref_by_chapter(r) {
                                    if !seen_ch.contains(&ch_ref) {
                                        seen_ch.push(ch_ref.clone());
                                        emitted.push(EmittedStmt::Read {
                                            ref_str: ch_ref,
                                            date_cue: read_log.date_cue.clone(),
                                            plan: read_log.plan.clone(),
                                            tr: read_log.tr.clone(),
                                        });
                                    }
                                }
                            }
                            if let Some(last_r) = read_log.refs.last().cloned() {
                                section_ref = Some(last_r.clone());
                                explicit_active_ref = Some(last_r.clone());
                                active_ref = Some(last_r);
                            }
                            consumed += 1;
                        }
                        if consumed == sents.len() {
                            continue;
                        } else if consumed > 0 {
                            let rem = sents[consumed..].join(" ");
                            (vec![rem.clone()], rem)
                        } else {
                            (item_lines, joined)
                        }
                    } else {
                        (item_lines, joined)
                    }
                } else {
                    (item_lines, joined)
                };

                // 3b. Unified explicit Scripture ref scan (`[[REF]]`, `@REF`, or plain-text
                //     `Exodus 4:11-12` / `Psalm 73:26`) anywhere in the item.
                //     - Inside an active passage scope: in-scope refs anchor directly; out-of-scope
                //       refs emit `xref ->` from the in-scope anchor (refined to a verse when clear).
                //     - Standalone: first ref anchors the note; subsequent distinct refs emit `xref ->`.
                let scope_ctx = section_ref.as_ref().or(effective_scope.as_ref());
                let tags = merge_tag_slices(&effective_tags, &section_tags);
                let scanned_refs = scan_refs_in_text(&joined, false);
                if !scanned_refs.is_empty() {
                    let mut unique_refs: Vec<ParsedRef> = Vec::new();
                    for sr in scanned_refs {
                        if !unique_refs
                            .iter()
                            .any(|r| r.canonical == sr.parsed.canonical)
                        {
                            unique_refs.push(sr.parsed);
                        }
                    }
                    let note_lines: Vec<String> = item_lines
                        .iter()
                        .map(|l| l.trim_end().to_string())
                        .collect();
                    let (anchor_ref, xref_targets): (ParsedRef, Vec<String>) =
                        if let Some(sc) = scope_ctx {
                            let mut in_sc: Vec<ParsedRef> = Vec::new();
                            let mut out_sc: Vec<String> = Vec::new();
                            for r in unique_refs {
                                if ref_in_scope(&r.canonical, &sc.canonical) {
                                    in_sc.push(r);
                                } else {
                                    out_sc.push(r.canonical);
                                }
                            }
                            if let Some(first_in) = in_sc.first().cloned() {
                                for extra in in_sc.into_iter().skip(1) {
                                    if extra.canonical != first_in.canonical
                                        && !out_sc.contains(&extra.canonical)
                                    {
                                        out_sc.push(extra.canonical);
                                    }
                                }
                                (first_in, out_sc)
                            } else {
                                // Out-of-scope supporting citations inside a scoped study (e.g.
                                // `Exodus 4:11-12` + `Psalm 73:26` in a `John 15` sermon): try
                                // refining to a verse inside `sc` from the prose lines, else `sc`.
                                let mut refined: Option<ParsedRef> = None;
                                if !is_verse_level(sc) {
                                    if let (Some(c), Some(s)) = (corpus, search.as_deref_mut()) {
                                        for ln in &item_lines {
                                            let clean_ln = strip_outline_marker(ln);
                                            if scan_refs_in_text(clean_ln, false).is_empty() {
                                                if let Some(r) =
                                                    search_refine_in_scope(clean_ln, sc, c, s, tr)
                                                {
                                                    if let Some(p) = parse_ref(&r) {
                                                        refined = Some(p);
                                                        break;
                                                    }
                                                }
                                            }
                                        }
                                    }
                                }
                                (refined.unwrap_or_else(|| sc.clone()), out_sc)
                            }
                        } else {
                            let first = unique_refs[0].clone();
                            let rest: Vec<String> = unique_refs
                                .into_iter()
                                .skip(1)
                                .map(|r| r.canonical)
                                .filter(|r| r != &first.canonical)
                                .collect();
                            (first, rest)
                        };
                    active_ref = Some(anchor_ref.clone());
                    emitted.push(EmittedStmt::Note {
                        ref_str: anchor_ref.canonical.clone(),
                        tags: tags.clone(),
                        lines: note_lines,
                    });
                    let clean_targets: Vec<String> = xref_targets
                        .into_iter()
                        .filter(|t| t != &anchor_ref.canonical)
                        .collect();
                    if !clean_targets.is_empty() {
                        emitted.push(EmittedStmt::Xref {
                            from: anchor_ref.canonical.clone(),
                            bidirectional: false,
                            rel: "see",
                            targets: clean_targets,
                        });
                    }
                    flush_embedded_xrefs(&mut emitted, &anchor_ref.canonical);
                    continue;
                }

                // 3c. Tiny pure-Rust extraction model (`il-bert-q8-v1`) assist when loaded:
                //     - Extracts standalone DateMeta dates without emitting note clutter
                //     - Filters high-confidence non-Scripture Noise even inside scoped blocks
                //     - Isolates unmarked inline Commentary + Paraphrase cross-references (0-byte mutation!)
                let ml_doc = search
                    .as_deref()
                    .and_then(|s| s.extract_model())
                    .map(|m| m.extract(&joined));

                if let Some(ref doc) = ml_doc {
                    if !doc.spans.is_empty() && extract_inline_refs(&joined).is_empty() {
                        // Extract natural date from any high-confidence DateMeta span (even in
                        // multi-line email headers like `Subject: ...\nDate: Nov 14, 2026`).
                        for sp in &doc.spans {
                            if sp.role == ExtractRole::DateMeta && sp.role_conf >= 0.72 {
                                if let Some(iso) = extract_date_from_meta_text(
                                    &joined[sp.byte_start..sp.byte_end],
                                    today_iso,
                                ) {
                                    block_date_override = Some(iso);
                                }
                            }
                        }

                        // Pure DateMeta line (e.g. `Oct 19, 2026`, `Page 4`, `Subject: ...`)
                        let all_date_meta = doc
                            .spans
                            .iter()
                            .all(|sp| sp.role == ExtractRole::DateMeta && sp.role_conf >= 0.72);
                        if all_date_meta {
                            item_records[item_idx].is_date_meta = true;
                            if block_date_override.is_none() {
                                if let Some(iso) = extract_date_from_meta_text(joined.trim(), today_iso) {
                                    block_date_override = Some(iso);
                                }
                            }
                            continue;
                        }

                        // Pure Noise line (`Buy coffee filters`, `Pray for Mark's surgery`, `Sent from my reMarkable`)
                        let noise_thresh = if scope_ctx.is_some() { 0.68 } else { 0.72 };
                        let echoes_scope = scope_ctx
                            .zip(corpus)
                            .map(|(sc, c)| line_echoes_active_scope(&joined, sc, c, tr))
                            .unwrap_or(false);
                        let all_noise = !echoes_scope
                            && doc
                                .spans
                                .iter()
                                .all(|sp| sp.role == ExtractRole::Noise && sp.role_conf >= noise_thresh);
                        if all_noise {
                            unmatched_chunks.push(item_lines);
                            continue;
                        }

                        // Mixed Commentary + unmarked Paraphrase inline cross-reference (0-byte mutation!)
                        let has_noise_or_topic = doc.spans.iter().any(|sp| {
                            (sp.role == ExtractRole::Noise && sp.role_conf >= 0.70)
                                || sp.border_after == ExtractBorder::Topic
                        });
                        let para_spans: Vec<_> = doc
                            .spans
                            .iter()
                            .filter(|sp| {
                                sp.role == ExtractRole::Paraphrase
                                    && sp.role_conf >= 0.55
                                    && word_count(&joined[sp.byte_start..sp.byte_end]) >= 3
                            })
                            .collect();
                        let comm_spans: Vec<_> = doc
                            .spans
                            .iter()
                            .filter(|sp| {
                                sp.role == ExtractRole::Commentary
                                    && sp.role_conf >= 0.50
                                    && word_count(&joined[sp.byte_start..sp.byte_end]) >= 2
                            })
                            .collect();
                        if !has_noise_or_topic && !para_spans.is_empty() && !comm_spans.is_empty() {
                            if let (Some(c), Some(s)) = (corpus, search.as_deref_mut()) {
                                let comm_text = comm_spans
                                    .iter()
                                    .map(|sp| joined[sp.byte_start..sp.byte_end].trim())
                                    .collect::<Vec<_>>()
                                    .join(" ");
                                let mut owner_ref: Option<String> = None;
                                if let Some(sc) = scope_ctx {
                                    owner_ref = if !is_verse_level(sc) {
                                        search_refine_in_scope(&comm_text, sc, c, s, tr)
                                            .or_else(|| Some(sc.canonical.clone()))
                                    } else {
                                        Some(sc.canonical.clone())
                                    };
                                } else if let Some(ref er) = explicit_active_ref {
                                    owner_ref = Some(er.canonical.clone());
                                } else if let Some(g) =
                                    search_ground_global_info(&comm_text, c, s, tr, false)
                                {
                                    owner_ref = Some(g.canonical_ref);
                                } else if word_count(&comm_text) >= 3 {
                                    // When ExtractModel already isolated a clean Commentary span paired
                                    // with a verified Paraphrase xref, allow stem-matched entity/narrative
                                    // grounding (e.g. "saul panics waiting for samuel" -> 1SA.13.8).
                                    let res = s.search_response(c, &comm_text, tr, 5, false);
                                    if let Some(t1) = res.results.first() {
                                        let t2_score = res.results.get(1).map(|h| h.score).unwrap_or(0.0);
                                        let ratio = if t2_score > 0.0 { t1.score / t2_score } else { 9.9 };
                                        let qw = extract_content_words(&comm_text);
                                        let vw = extract_content_words(&t1.text);
                                        let stem_hits = qw
                                            .iter()
                                            .filter(|w| {
                                                let rw = simple_word_root(w);
                                                vw.contains(*w)
                                                    || vw.iter().any(|v| rw.len() >= 4 && simple_word_root(v) == rw)
                                            })
                                            .count();
                                        if t1.score >= 32.0 && ratio >= 1.32 && stem_hits >= 2 {
                                            owner_ref = Some(t1.canonical_ref.clone());
                                        }
                                    }
                                }

                                if let Some(owner) = owner_ref {
                                    let mut inline_xrefs: Vec<(String, &'static str, String)> =
                                        Vec::new();
                                    for psp in &para_spans {
                                        let pslice = joined[psp.byte_start..psp.byte_end].trim();
                                        if let Some(pg) =
                                            search_ground_global_info(pslice, c, s, tr, true)
                                        {
                                            // Require genuine phrase/overlap support so short
                                            // topical commentary (e.g. "love and obedience") never
                                            // invents spurious cross-passage xrefs.
                                            let strong_para =
                                                pg.verbatim_ng >= 3 || pg.local_overlap >= 4;
                                            if strong_para
                                                && pg.canonical_ref != owner
                                                && !ref_in_scope(&pg.canonical_ref, &owner)
                                                && !scope_ctx.is_some_and(|sc| {
                                                    ref_in_scope(&pg.canonical_ref, &sc.canonical)
                                                })
                                                && !inline_xrefs
                                                    .iter()
                                                    .any(|(r, _, _)| r == &pg.canonical_ref)
                                            {
                                                let rel = if psp.xref_rel == "see" {
                                                    "alludes"
                                                } else {
                                                    psp.xref_rel
                                                };
                                                inline_xrefs.push((
                                                    pg.canonical_ref,
                                                    rel,
                                                    pslice.to_string(),
                                                ));
                                            }
                                        }
                                    }
                                    if !inline_xrefs.is_empty() {
                                        if let Some(p) = parse_ref(&owner) {
                                            active_ref = Some(p);
                                        }
                                        let raw_note_lines: Vec<String> = item_lines
                                            .iter()
                                            .map(|l| l.trim_end().to_string())
                                            .collect();
                                        let ties: Vec<(&str, &str)> = inline_xrefs
                                            .iter()
                                            .map(|(xt, _, xphrase)| (xphrase.as_str(), xt.as_str()))
                                            .collect();
                                        let note_lines =
                                            annotate_note_lines_with_wikilinks(raw_note_lines, &ties);
                                        emitted.push(EmittedStmt::Note {
                                            ref_str: owner.clone(),
                                            tags: tags.clone(),
                                            lines: note_lines,
                                        });
                                        for (xt, xr, xphrase) in inline_xrefs {
                                            push_paraphrase_link(
                                                &mut paraphrase_links,
                                                &owner,
                                                &xt,
                                                xr,
                                                &xphrase,
                                            );
                                            emitted.push(EmittedStmt::Xref {
                                                from: owner.clone(),
                                                bidirectional: false,
                                                rel: xr,
                                                targets: vec![xt],
                                            });
                                        }
                                        flush_embedded_xrefs(&mut emitted, &owner);
                                        continue;
                                    }
                                }
                            }
                        }
                    }
                }

                // 4. Unified clause resolution & geometry-aware emission
                let mut clauses: Vec<DraftClause> =
                    if !is_bullet && corpus.is_some() && search.is_some() {
                        let split = split_paragraph_into_clauses(&item_lines);
                        if split.len() >= 2 {
                            split
                        } else {
                            vec![DraftClause {
                                text: joined.trim().to_string(),
                                from_pivot: false,
                                ml_noise: false,
                                ml_commentary: false,
                                ml_cont: false,
                            }]
                        }
                    } else {
                        let q_text = if is_bullet {
                            item_lines
                                .iter()
                                .map(|l| strip_outline_marker(l))
                                .filter(|l| !l.is_empty())
                                .collect::<Vec<_>>()
                                .join(" ")
                        } else {
                            joined.trim().to_string()
                        };
                        vec![DraftClause {
                            text: q_text,
                            from_pivot: false,
                            ml_noise: false,
                            ml_commentary: false,
                            ml_cont: false,
                        }]
                    };

                // Upgrade single unpunctuated run-on blob OR multi-line paragraphs containing
                // ML-detected Noise/DateMeta spans with ExtractModel's exact UTF-8 byte spans.
                // Never shred a short, punctuated single-line sentence mid-clause.
                if let Some(ref doc) = ml_doc {
                    let has_ml_noise_span = doc.spans.iter().any(|sp| {
                        (sp.role == ExtractRole::Noise && sp.role_conf >= 0.68)
                            || (sp.role == ExtractRole::DateMeta && sp.role_conf >= 0.68)
                    });
                    let has_ml_date_meta = doc
                        .spans
                        .iter()
                        .any(|sp| sp.role == ExtractRole::DateMeta && sp.role_conf >= 0.68);
                    let is_short_single_sentence = item_lines.len() == 1
                        && clauses.len() == 1
                        && word_count(&joined) <= 18
                        && !has_ml_date_meta
                        && joined
                            .trim_end()
                            .chars()
                            .next_back()
                            .is_some_and(|c| matches!(c, '.' | '!' | '?'));
                    if !is_bullet
                        && !is_short_single_sentence
                        && doc.spans.len() >= 2
                        && (clauses.len() == 1 || has_ml_noise_span)
                    {
                        let mut ml_clauses = Vec::with_capacity(doc.spans.len());
                        let mut prev_topic = false;
                        for sp in &doc.spans {
                            let slice = joined[sp.byte_start..sp.byte_end].trim();
                            if !slice.is_empty() {
                                let echoes = scope_ctx
                                    .zip(corpus)
                                    .map(|(sc, c)| line_echoes_active_scope(slice, sc, c, tr))
                                    .unwrap_or(false);
                                let noise_thresh = if scope_ctx.is_some() { 0.68 } else { 0.70 };
                                ml_clauses.push(DraftClause {
                                    text: slice.to_string(),
                                    from_pivot: prev_topic,
                                    ml_noise: (!echoes
                                        && sp.role == ExtractRole::Noise
                                        && sp.role_conf >= noise_thresh)
                                        || (sp.role == ExtractRole::DateMeta
                                            && sp.role_conf >= 0.68),
                                    ml_commentary: sp.role == ExtractRole::Commentary
                                        && sp.role_conf >= 0.55,
                                    ml_cont: sp.continues_prev_prob >= 0.55,
                                });
                            }
                            prev_topic = sp.border_after == ExtractBorder::Topic;
                        }
                        if ml_clauses.len() >= 2 {
                            clauses = ml_clauses;
                        }
                    } else if clauses.len() >= 2 {
                        // Tag individual clauses with word-aligned ML noise/date predictions so
                        // errands & email signatures never leak into scoped `@REF` notes even
                        // without a blank line separating them.
                        let mut cursor = 0usize;
                        for cl in &mut clauses {
                            if let Some(rel_off) = joined[cursor..].find(&cl.text) {
                                let start_b = cursor + rel_off;
                                let end_b = start_b + cl.text.len();
                                cursor = end_b;
                                let mut w_total = 0usize;
                                let mut w_noise = 0usize;
                                let mut conf_sum = 0.0f32;
                                for w in &doc.words {
                                    if w.byte_start >= start_b && w.byte_end <= end_b {
                                        w_total += 1;
                                        if matches!(
                                            w.role,
                                            ExtractRole::Noise | ExtractRole::DateMeta
                                        ) {
                                            w_noise += 1;
                                            conf_sum += w.role_prob;
                                        }
                                    }
                                }
                                let echoes = scope_ctx
                                    .zip(corpus)
                                    .map(|(sc, c)| line_echoes_active_scope(&cl.text, sc, c, tr))
                                    .unwrap_or(false);
                                let noise_thresh = if scope_ctx.is_some() { 0.68 } else { 0.70 };
                                if !echoes
                                    && w_total > 0
                                    && w_noise * 4 >= w_total * 3
                                    && (conf_sum / w_noise as f32) >= noise_thresh
                                {
                                    cl.ml_noise = true;
                                }
                            }
                        }
                    }
                }

                let mut clause_hits: Vec<ClauseResolution> = Vec::with_capacity(clauses.len());
                for cl in &clauses {
                    if cl.ml_noise && extract_inline_refs(&cl.text).is_empty() {
                        clause_hits.push(ClauseResolution {
                            anchor: ClauseAnchor::None,
                            inline_xref: None,
                        });
                    } else {
                        clause_hits.push(resolve_clause(
                            &cl.text,
                            scope_ctx,
                            corpus,
                            &mut search,
                            tr,
                        ));
                    }
                }

                // For multi-line outline subtrees under a chapter scope, if combined prose did
                // not snap to a specific verse (e.g. reflection children diluted the parent
                // headline), fall back to refining each outline line (parent first, then children).
                if is_bullet
                    && item_lines.len() > 1
                    && clause_hits.len() == 1
                    && !matches!(clause_hits[0].anchor, ClauseAnchor::SameScope(_))
                {
                    if let (Some(sc), Some(c), Some(s)) =
                        (scope_ctx, corpus, search.as_deref_mut())
                    {
                        if !is_verse_level(sc) {
                            for ln in &item_lines {
                                let clean_ln = strip_outline_marker(ln);
                                if let Some(refined) =
                                    search_refine_in_scope(clean_ln, sc, c, s, tr)
                                {
                                    clause_hits[0].anchor = ClauseAnchor::SameScope(refined);
                                    break;
                                }
                            }
                        }
                    }
                }

                // 4a. Active passage scope (indented `  :::` inside `@REF`, `::: Ref`, or Preview hint)
                if let Some(sc) = scope_ctx {
                    let mut cross_targets: Vec<String> = Vec::new();
                    let mut cross_ties: Vec<(String, String)> = Vec::new();
                    let mut cross_prose: Vec<String> = Vec::new();
                    let mut same_notes: Vec<(String, String, Option<(String, &'static str, String)>)> =
                        Vec::new();
                    let mut commentary_clauses: Vec<String> = Vec::new();
                    let mut stripped_ml_noise = false;

                    for (cl, res) in clauses.into_iter().zip(clause_hits) {
                        if cl.ml_noise && extract_inline_refs(&cl.text).is_empty() {
                            stripped_ml_noise = true;
                            unmatched_chunks.push(vec![cl.text]);
                            continue;
                        }
                        match res.anchor {
                            ClauseAnchor::CrossPassageXref {
                                target,
                                pure_paraphrase,
                            } => {
                                // Always preserve the original paraphrase text and record its xref tie!
                                if cl.ml_commentary {
                                    if pure_paraphrase
                                        && target != sc.canonical
                                        && !cross_targets.contains(&target)
                                    {
                                        push_paraphrase_link(
                                            &mut paraphrase_links,
                                            &sc.canonical,
                                            &target,
                                            "alludes",
                                            &cl.text,
                                        );
                                        cross_ties.push((cl.text.clone(), target.clone()));
                                        cross_targets.push(target);
                                    }
                                    commentary_clauses.push(cl.text);
                                } else {
                                    if target != sc.canonical && !cross_targets.contains(&target) {
                                        push_paraphrase_link(
                                            &mut paraphrase_links,
                                            &sc.canonical,
                                            &target,
                                            "alludes",
                                            &cl.text,
                                        );
                                        cross_ties.push((cl.text.clone(), target.clone()));
                                        cross_targets.push(target);
                                    }
                                    if let Some((xt, xr, xphrase)) = res.inline_xref {
                                        if xt != sc.canonical && !cross_targets.contains(&xt) {
                                            push_paraphrase_link(
                                                &mut paraphrase_links,
                                                &sc.canonical,
                                                &xt,
                                                xr,
                                                &xphrase,
                                            );
                                            cross_ties.push((xphrase, xt.clone()));
                                            cross_targets.push(xt);
                                        }
                                    }
                                    cross_prose.push(cl.text);
                                }
                            }
                            ClauseAnchor::SameScope(ref_str) => {
                                same_notes.push((ref_str, cl.text, res.inline_xref));
                            }
                            ClauseAnchor::None | ClauseAnchor::Standalone { .. } => {
                                if let Some((xt, xr, xphrase)) = res.inline_xref {
                                    if xt != sc.canonical && !cross_targets.contains(&xt) {
                                        push_paraphrase_link(
                                            &mut paraphrase_links,
                                            &sc.canonical,
                                            &xt,
                                            xr,
                                            &xphrase,
                                        );
                                        cross_ties.push((xphrase, xt.clone()));
                                        cross_targets.push(xt);
                                    }
                                }
                                commentary_clauses.push(cl.text);
                            }
                        }
                    }

                    let mut emitted_combined_scope_note = false;
                    let mut bullet_anchor_ref: Option<String> = None;
                    if !cross_targets.is_empty() {
                        active_ref = Some(sc.clone());
                        bullet_anchor_ref = Some(sc.canonical.clone());
                        // Pair preserved original paraphrase text (tagged with inline `[[REF]]`) directly above `xref`.
                        let raw_note_lines: Vec<String> = if is_bullet {
                            emitted_combined_scope_note = true;
                            item_lines.iter().map(|l| l.trim_end().to_string()).collect()
                        } else if same_notes.is_empty() && !stripped_ml_noise {
                            emitted_combined_scope_note = true;
                            item_lines.iter().map(|l| l.trim_end().to_string()).collect()
                        } else if !cross_prose.is_empty() {
                            vec![cross_prose.join(" ")]
                        } else if !commentary_clauses.is_empty() {
                            emitted_combined_scope_note = true;
                            vec![commentary_clauses.join(" ")]
                        } else {
                            Vec::new()
                        };
                        if !raw_note_lines.is_empty() {
                            let tie_refs: Vec<(&str, &str)> = cross_ties
                                .iter()
                                .map(|(p, r)| (p.as_str(), r.as_str()))
                                .collect();
                            let note_lines =
                                annotate_note_lines_with_wikilinks(raw_note_lines, &tie_refs);
                            emitted.push(EmittedStmt::Note {
                                ref_str: sc.canonical.clone(),
                                tags: tags.clone(),
                                lines: note_lines,
                            });
                        }
                        emitted.push(EmittedStmt::Xref {
                            from: sc.canonical.clone(),
                            bidirectional: false,
                            rel: "alludes",
                            targets: cross_targets,
                        });
                    }

                    for (ref_str, text, inline_xref) in &same_notes {
                        if let Some(p) = parse_ref(ref_str) {
                            active_ref = Some(p);
                        }
                        bullet_anchor_ref = Some(ref_str.clone());
                        let raw_note_lines = if is_bullet && same_notes.len() == 1 {
                            item_lines.iter().map(|l| l.trim_end().to_string()).collect()
                        } else if same_notes.len() == 1
                            && commentary_clauses.is_empty()
                            && cross_prose.is_empty()
                        {
                            item_lines.iter().map(|l| l.trim_end().to_string()).collect()
                        } else {
                            vec![text.clone()]
                        };
                        let note_lines = if let Some((xt, _, xphrase)) = inline_xref {
                            if xt != ref_str {
                                annotate_note_lines_with_wikilinks(
                                    raw_note_lines,
                                    &[(xphrase.as_str(), xt.as_str())],
                                )
                            } else {
                                raw_note_lines
                            }
                        } else {
                            raw_note_lines
                        };
                        emitted.push(EmittedStmt::Note {
                            ref_str: ref_str.clone(),
                            tags: tags.clone(),
                            lines: note_lines,
                        });
                        if let Some((xt, xr, xphrase)) = inline_xref {
                            if xt != ref_str {
                                push_paraphrase_link(
                                    &mut paraphrase_links,
                                    ref_str,
                                    xt,
                                    xr,
                                    xphrase,
                                );
                                emitted.push(EmittedStmt::Xref {
                                    from: ref_str.clone(),
                                    bidirectional: false,
                                    rel: xr,
                                    targets: vec![xt.clone()],
                                });
                            }
                        }
                    }

                    if !commentary_clauses.is_empty() && !emitted_combined_scope_note {
                        active_ref = Some(sc.clone());
                        bullet_anchor_ref = Some(sc.canonical.clone());
                        let note_lines = if is_bullet {
                            item_lines.iter().map(|l| l.trim_end().to_string()).collect()
                        } else if cross_prose.is_empty() && same_notes.is_empty() && !stripped_ml_noise {
                            item_lines.iter().map(|l| l.trim_end().to_string()).collect()
                        } else {
                            vec![commentary_clauses.join(" ")]
                        };
                        emitted.push(EmittedStmt::Note {
                            ref_str: sc.canonical.clone(),
                            tags: tags.clone(),
                            lines: note_lines,
                        });
                    }
                    if let Some(ref from_ref) = bullet_anchor_ref {
                        flush_embedded_xrefs(&mut emitted, from_ref);
                    }
                    continue;
                }

                // 4b. Standalone column-0 `:::` (no active scope)
                let grounded_count = clause_hits
                    .iter()
                    .filter(|h| !matches!(h.anchor, ClauseAnchor::None))
                    .count();

                if grounded_count == 0 {
                    unmatched_chunks.push(item_lines);
                    continue;
                }

                if clauses.len() == 1 {
                    let single_clause_text = clauses[0].text.clone();
                    let res = clause_hits.into_iter().next().unwrap();
                    match res.anchor {
                        ClauseAnchor::SameScope(canon_ref) => {
                            if let Some(p) = parse_ref(&canon_ref) {
                                active_ref = Some(p);
                            }
                            let raw_note_lines: Vec<String> = item_lines
                                .iter()
                                .map(|l| l.trim_end().to_string())
                                .collect();
                            let note_lines = if let Some((ref xt, _, ref xphrase)) = res.inline_xref {
                                if xt != &canon_ref {
                                    annotate_note_lines_with_wikilinks(
                                        raw_note_lines,
                                        &[(xphrase.as_str(), xt.as_str())],
                                    )
                                } else {
                                    raw_note_lines
                                }
                            } else {
                                raw_note_lines
                            };
                            emitted.push(EmittedStmt::Note {
                                ref_str: canon_ref.clone(),
                                tags,
                                lines: note_lines,
                            });
                            if let Some((xt, xr, xphrase)) = res.inline_xref {
                                if xt != canon_ref {
                                    push_paraphrase_link(
                                        &mut paraphrase_links,
                                        &canon_ref,
                                        &xt,
                                        xr,
                                        &xphrase,
                                    );
                                    emitted.push(EmittedStmt::Xref {
                                        from: canon_ref.clone(),
                                        bidirectional: false,
                                        rel: xr,
                                        targets: vec![xt],
                                    });
                                }
                            }
                            flush_embedded_xrefs(&mut emitted, &canon_ref);
                        }
                        ClauseAnchor::Standalone {
                            ref_str: canon_ref,
                            pure_paraphrase,
                        } => {
                            let raw_note_lines: Vec<String> = item_lines
                                .iter()
                                .map(|l| l.trim_end().to_string())
                                .collect();
                            let allow_elide = pure_paraphrase && item_lines.len() == 1;
                            // Cross-passage paraphrase under an explicit active ref (e.g. `Romans 8:1`
                            // followed by `The fear of man lays a snare`) preserves the original text
                            // tagged with inline `[[REF]]` right above `xref -> TARGET`.
                            if let Some(ref parent) = explicit_active_ref {
                                if allow_elide
                                    && res.inline_xref.is_none()
                                    && parent.canonical != canon_ref
                                    && !ref_in_scope(&canon_ref, &parent.canonical)
                                {
                                    active_ref = Some(parent.clone());
                                    push_paraphrase_link(
                                        &mut paraphrase_links,
                                        &parent.canonical,
                                        &canon_ref,
                                        "alludes",
                                        &single_clause_text,
                                    );
                                    let note_lines = annotate_note_lines_with_wikilinks(
                                        raw_note_lines,
                                        &[(single_clause_text.as_str(), canon_ref.as_str())],
                                    );
                                    emitted.push(EmittedStmt::Note {
                                        ref_str: parent.canonical.clone(),
                                        tags,
                                        lines: note_lines,
                                    });
                                    emitted.push(EmittedStmt::Xref {
                                        from: parent.canonical.clone(),
                                        bidirectional: false,
                                        rel: "alludes",
                                        targets: vec![canon_ref],
                                    });
                                    flush_embedded_xrefs(&mut emitted, &parent.canonical);
                                    continue;
                                }
                            }

                            if let Some(p) = parse_ref(&canon_ref) {
                                active_ref = Some(p);
                            }

                            // Inline paraphrase allusion (`... which reminds me of ...`) always
                            // preserves the original prose tagged with `[[REF]]` right above its `xref`.
                            if let Some((xt, xr, xphrase)) = res.inline_xref {
                                if xt != canon_ref {
                                    push_paraphrase_link(
                                        &mut paraphrase_links,
                                        &canon_ref,
                                        &xt,
                                        xr,
                                        &xphrase,
                                    );
                                    let note_lines = annotate_note_lines_with_wikilinks(
                                        raw_note_lines,
                                        &[(xphrase.as_str(), xt.as_str())],
                                    );
                                    emitted.push(EmittedStmt::Note {
                                        ref_str: canon_ref.clone(),
                                        tags,
                                        lines: note_lines,
                                    });
                                    emitted.push(EmittedStmt::Xref {
                                        from: canon_ref.clone(),
                                        bidirectional: false,
                                        rel: xr,
                                        targets: vec![xt],
                                    });
                                    flush_embedded_xrefs(&mut emitted, &canon_ref);
                                    continue;
                                }
                            }

                            if allow_elide {
                                has_elided_prose = true;
                            }
                            if allow_elide && !keep_prose {
                                emitted.push(EmittedStmt::Mark {
                                    ref_str: canon_ref.clone(),
                                    style: "gold",
                                    tags,
                                });
                            } else {
                                emitted.push(EmittedStmt::Note {
                                    ref_str: canon_ref.clone(),
                                    tags,
                                    lines: raw_note_lines,
                                });
                            }
                            flush_embedded_xrefs(&mut emitted, &canon_ref);
                        }
                        ClauseAnchor::CrossPassageXref { .. } | ClauseAnchor::None => {
                            unmatched_chunks.push(item_lines);
                        }
                    }
                    continue;
                }

                // Multi-clause standalone paragraph / voice run-on
                let mut groups: Vec<ClauseGroup> = Vec::new();
                let mut para_seen = String::new();
                for (cl, res) in clauses.into_iter().zip(clause_hits) {
                    let cl_anchor = match res.anchor {
                        ClauseAnchor::SameScope(r) => Some((r, false)),
                        ClauseAnchor::Standalone {
                            ref_str,
                            pure_paraphrase,
                        } => Some((ref_str, pure_paraphrase)),
                        ClauseAnchor::CrossPassageXref {
                            target: r,
                            pure_paraphrase,
                        } => Some((r, pure_paraphrase)),
                        ClauseAnchor::None => None,
                    };
                    if let Some((canon_ref, is_pure)) = cl_anchor {
                        let merge_same = !cl.from_pivot
                            && matches!(
                                groups.last(),
                                Some(ClauseGroup::Anchored { ref_str, .. }) if ref_str == &canon_ref
                            );
                        if merge_same {
                            if let Some(ClauseGroup::Anchored {
                                texts,
                                xrefs,
                                pure_paraphrase,
                                ..
                            }) = groups.last_mut()
                            {
                                texts.push(cl.text.clone());
                                *pure_paraphrase = *pure_paraphrase && is_pure;
                                if let Some(xr) = res.inline_xref {
                                    if xr.0 != canon_ref && !xrefs.contains(&xr) {
                                        xrefs.push(xr);
                                    }
                                }
                            }
                        } else {
                            let xrefs = res
                                .inline_xref
                                .into_iter()
                                .filter(|xr| xr.0 != canon_ref)
                                .collect();
                            groups.push(ClauseGroup::Anchored {
                                ref_str: canon_ref,
                                texts: vec![cl.text.clone()],
                                xrefs,
                                pure_paraphrase: is_pure,
                                from_pivot: cl.from_pivot,
                            });
                        }
                    } else {
                        let can_attach = !cl.from_pivot
                            && !cl.ml_noise
                            && matches!(groups.last(), Some(ClauseGroup::Anchored { .. }))
                            && (cl.ml_cont
                                || is_dependent_continuation(&cl.text)
                                || shares_content_stem(&para_seen, &cl.text));
                        if can_attach {
                            if let Some(ClauseGroup::Anchored {
                                texts,
                                pure_paraphrase,
                                ..
                            }) = groups.last_mut()
                            {
                                texts.push(cl.text.clone());
                                *pure_paraphrase = false;
                            }
                        } else if let Some(ClauseGroup::Unmatched(us)) = groups.last_mut() {
                            us.push(cl.text.clone());
                        } else {
                            groups.push(ClauseGroup::Unmatched(vec![cl.text.clone()]));
                        }
                    }
                    if !para_seen.is_empty() {
                        para_seen.push(' ');
                    }
                    para_seen.push_str(&cl.text);
                }

                // Partition anchored groups into connected non-pivot chains vs pivot-separated thoughts
                let any_pivot = groups.iter().any(|g| {
                    matches!(g, ClauseGroup::Anchored { from_pivot: true, .. })
                });
                let anchored_indices: Vec<usize> = groups
                    .iter()
                    .enumerate()
                    .filter_map(|(idx, g)| {
                        matches!(g, ClauseGroup::Anchored { .. }).then_some(idx)
                    })
                    .collect();
                let all_anchored_pure = anchored_indices.iter().all(|&idx| {
                    matches!(
                        groups[idx],
                        ClauseGroup::Anchored {
                            pure_paraphrase: true,
                            ..
                        }
                    )
                });

                // Connected non-pivot chain of 2+ pure paraphrases -> preserve original prose
                // right above `@FIRST -> REST` and record every paraphrase -> xref tie.
                if !any_pivot && anchored_indices.len() >= 2 && all_anchored_pure {
                    let mut ordered_refs: Vec<String> = Vec::new();
                    let mut ordered_phrases: Vec<(String, String)> = Vec::new();
                    let mut extra_xrefs: Vec<(String, &'static str, String)> = Vec::new();
                    for &idx in &anchored_indices {
                        if let ClauseGroup::Anchored {
                            ref ref_str,
                            ref texts,
                            ref xrefs,
                            ..
                        } = groups[idx]
                        {
                            if !ordered_refs.contains(ref_str) {
                                ordered_refs.push(ref_str.clone());
                                ordered_phrases.push((ref_str.clone(), texts.join(" ")));
                            }
                            for xr in xrefs {
                                if !extra_xrefs.iter().any(|e| e.0 == xr.0 && e.1 == xr.1) {
                                    extra_xrefs.push(xr.clone());
                                }
                            }
                        }
                    }
                    if ordered_refs.len() >= 2 {
                        let first = ordered_refs[0].clone();
                        let targets = ordered_refs[1..].to_vec();
                        if let Some(p) = parse_ref(&first) {
                            active_ref = Some(p);
                        }
                        let has_unmatched_group =
                            groups.iter().any(|g| matches!(g, ClauseGroup::Unmatched(_)));
                        let raw_note_lines: Vec<String> = if !has_unmatched_group {
                            item_lines.iter().map(|l| l.trim_end().to_string()).collect()
                        } else {
                            vec![ordered_phrases
                                .iter()
                                .map(|(_, t)| t.as_str())
                                .collect::<Vec<_>>()
                                .join(" ")]
                        };
                        let mut chain_ties: Vec<(&str, &str)> = ordered_phrases
                            .iter()
                            .skip(1)
                            .map(|(tref, tphrase)| (tphrase.as_str(), tref.as_str()))
                            .collect();
                        for (xt, _, xphrase) in &extra_xrefs {
                            if xt != &first {
                                chain_ties.push((xphrase.as_str(), xt.as_str()));
                            }
                        }
                        let note_lines =
                            annotate_note_lines_with_wikilinks(raw_note_lines, &chain_ties);
                        emitted.push(EmittedStmt::Note {
                            ref_str: first.clone(),
                            tags: tags.clone(),
                            lines: note_lines,
                        });
                        for (tref, tphrase) in ordered_phrases.iter().skip(1) {
                            push_paraphrase_link(
                                &mut paraphrase_links,
                                &first,
                                tref,
                                "alludes",
                                tphrase,
                            );
                        }
                        emitted.push(EmittedStmt::Xref {
                            from: first.clone(),
                            bidirectional: false,
                            rel: "alludes",
                            targets,
                        });
                        for (xt, xr, xphrase) in extra_xrefs {
                            if xt != first {
                                push_paraphrase_link(
                                    &mut paraphrase_links,
                                    &first,
                                    &xt,
                                    xr,
                                    &xphrase,
                                );
                                emitted.push(EmittedStmt::Xref {
                                    from: first.clone(),
                                    bidirectional: false,
                                    rel: xr,
                                    targets: vec![xt],
                                });
                            }
                        }
                        for g in groups {
                            if let ClauseGroup::Unmatched(us) = g {
                                unmatched_chunks.push(us);
                            }
                        }
                        continue;
                    }
                }

                // Connected multi-verse commentary paragraph: auto-link distinct verses via `xref <->`
                let connected_peer_refs: Vec<String> = if !any_pivot && anchored_indices.len() >= 2
                {
                    let mut peers = Vec::new();
                    for &idx in &anchored_indices {
                        if let ClauseGroup::Anchored { ref ref_str, .. } = groups[idx] {
                            if !peers.contains(ref_str) {
                                peers.push(ref_str.clone());
                            }
                        }
                    }
                    peers
                } else {
                    Vec::new()
                };

                let single_intact = groups.len() == 1
                    && matches!(groups.first(), Some(ClauseGroup::Anchored { .. }));
                let mut linked_peers = false;
                for g in groups {
                    match g {
                        ClauseGroup::Anchored {
                            ref_str,
                            texts,
                            xrefs,
                            pure_paraphrase,
                            ..
                        } => {
                            if let Some(p) = parse_ref(&ref_str) {
                                active_ref = Some(p);
                            }
                            if pure_paraphrase {
                                has_elided_prose = true;
                            }
                            if pure_paraphrase && !keep_prose {
                                emitted.push(EmittedStmt::Mark {
                                    ref_str: ref_str.clone(),
                                    style: "gold",
                                    tags: tags.clone(),
                                });
                            } else {
                                let raw_note_lines = if single_intact {
                                    item_lines.iter().map(|l| l.trim_end().to_string()).collect()
                                } else {
                                    vec![texts.join(" ")]
                                };
                                let inline_ties: Vec<(&str, &str)> = xrefs
                                    .iter()
                                    .filter(|(xt, _, _)| xt != &ref_str)
                                    .map(|(xt, _, xphrase)| (xphrase.as_str(), xt.as_str()))
                                    .collect();
                                let note_lines =
                                    annotate_note_lines_with_wikilinks(raw_note_lines, &inline_ties);
                                emitted.push(EmittedStmt::Note {
                                    ref_str: ref_str.clone(),
                                    tags: tags.clone(),
                                    lines: note_lines,
                                });
                            }
                            if !linked_peers && connected_peer_refs.len() >= 2 {
                                let others: Vec<String> = connected_peer_refs
                                    .iter()
                                    .filter(|r| *r != &ref_str)
                                    .cloned()
                                    .collect();
                                if !others.is_empty() {
                                    emitted.push(EmittedStmt::Xref {
                                        from: ref_str.clone(),
                                        bidirectional: true,
                                        rel: "see",
                                        targets: others,
                                    });
                                    linked_peers = true;
                                }
                            }
                            for (xt, xr, xphrase) in xrefs {
                                if xt != ref_str {
                                    push_paraphrase_link(
                                        &mut paraphrase_links,
                                        &ref_str,
                                        &xt,
                                        xr,
                                        &xphrase,
                                    );
                                    emitted.push(EmittedStmt::Xref {
                                        from: ref_str.clone(),
                                        bidirectional: false,
                                        rel: xr,
                                        targets: vec![xt],
                                    });
                                }
                            }
                        }
                        ClauseGroup::Unmatched(us) => unmatched_chunks.push(us),
                    }
                }
            }

            if let Some(prev) = item_records.last_mut() {
                prev.emitted_end = emitted.len();
                prev.unmatched_end = unmatched_chunks.len();
            }

            // Date precedence: modal user override > explicit date in draft body > draft creation
            // `[date YYYY-MM-DD]` on opening `:::` fence > host `today_iso`.
            let effective_today = explicit_date_override
                .or(block_date_override.as_deref())
                .or(block_hint.date.as_deref())
                .unwrap_or(today_iso);
            let resolved_date_opt =
                is_valid_iso_date(effective_today).then(|| effective_today.to_string());
            let mediated = !opts.human_anchored;
            let capture_artifacts =
                is_targeted_block || (opts.target_line.is_none() && result_artifacts.is_empty());
            if capture_artifacts || (is_targeted_block && focused_effective_date.is_none()) {
                if resolved_date_opt.is_some() {
                    focused_effective_date = resolved_date_opt.clone();
                }
                if let Some(ref mut fd) = focused_draft {
                    if fd.line == open_line_1based && resolved_date_opt.is_some() {
                        fd.date = resolved_date_opt.clone();
                    }
                }
            }
            if capture_artifacts && !emitted.is_empty() {
                for (idx, stmt) in emitted.iter().enumerate() {
                    let (kind, ref_str) = match stmt {
                        EmittedStmt::Mark { ref_str, .. } => ("mark", ref_str.clone()),
                        EmittedStmt::Note { ref_str, .. } => ("note", ref_str.clone()),
                        EmittedStmt::Xref { from, .. } => ("xref", from.clone()),
                        EmittedStmt::Read { ref_str, .. } => ("read", ref_str.clone()),
                    };
                    let rendered = render_emitted_statements(
                        std::slice::from_ref(stmt),
                        effective_today,
                        header_date,
                        None,
                        mediated,
                    )
                    .join("\n");
                    result_artifacts.push(ConvertArtifactPreview {
                        index: idx,
                        kind,
                        ref_str,
                        preview: format_document(&rendered).trim_end().to_string(),
                    });
                }
            }

            let is_selective = capture_artifacts && opts.selected_artifacts.is_some();
            let (final_emitted, final_unmatched) = if is_selective {
                let sel_indices = opts.selected_artifacts.unwrap_or(&[]);
                let sel_set: HashSet<usize> = sel_indices
                    .iter()
                    .copied()
                    .filter(|&idx| idx < emitted.len())
                    .collect();
                let filtered_emitted: Vec<EmittedStmt> = emitted
                    .into_iter()
                    .enumerate()
                    .filter_map(|(idx, st)| sel_set.contains(&idx).then_some(st))
                    .collect();

                if filtered_emitted.is_empty() {
                    for line in &raw_lines[i..=end_idx] {
                        out_lines.push((*line).to_string());
                    }
                    if !unmatched_chunks.is_empty() {
                        remaining_blocks += 1;
                    }
                    i = end_idx + 1;
                    continue;
                }

                let mut kept_items = vec![false; item_records.len()];
                let mut item_any_selected = vec![false; item_records.len()];
                for (k, rec) in item_records.iter().enumerate() {
                    if rec.is_section_header || rec.is_date_meta {
                        continue;
                    }
                    if rec.emitted_end > rec.emitted_start {
                        let any_sel = (rec.emitted_start..rec.emitted_end)
                            .any(|ei| sel_set.contains(&ei));
                        item_any_selected[k] = any_sel;
                        if !any_sel {
                            kept_items[k] = true;
                        }
                    } else if rec.unmatched_end > rec.unmatched_start {
                        kept_items[k] = true;
                    }
                }
                let mut any_kept_content = false;
                for (k, rec) in item_records.iter().enumerate() {
                    if kept_items[k]
                        || (item_any_selected[k] && rec.unmatched_end > rec.unmatched_start)
                    {
                        any_kept_content = true;
                        if let Some(h) = rec.active_header_idx {
                            kept_items[h] = true;
                        }
                    }
                }
                if any_kept_content {
                    for (k, rec) in item_records.iter().enumerate() {
                        if rec.is_date_meta {
                            kept_items[k] = true;
                        }
                    }
                }

                let mut rebuilt_unmatched: Vec<Vec<String>> = Vec::new();
                let mut last_kept_ctx_ref: Option<String> = block_hint
                    .scope
                    .as_ref()
                    .or(in_block_owner.as_ref())
                    .map(|r| r.canonical.clone());
                for (k, rec) in item_records.iter().enumerate() {
                    if kept_items[k] {
                        if rec.is_section_header {
                            if let Some((pr, _)) = parse_standalone_ref_header(
                                rec.raw_lines.first().map(String::as_str).unwrap_or(""),
                                None,
                            ) {
                                last_kept_ctx_ref = Some(pr.canonical);
                            }
                            rebuilt_unmatched.push(rec.raw_lines.clone());
                        } else if rec.is_date_meta {
                            rebuilt_unmatched.push(rec.raw_lines.clone());
                        } else if rec.emitted_end > rec.emitted_start {
                            if rec.active_header_idx.is_none() {
                                if let Some(ref gov) = rec.governing_ref_before {
                                    let first_line =
                                        rec.raw_lines.first().map(String::as_str).unwrap_or("");
                                    let self_anchored =
                                        split_leading_ref_prefix(first_line, None).is_some()
                                            || !extract_inline_refs(first_line).is_empty()
                                            || parse_read_log_line(
                                                first_line,
                                                None,
                                                effective_today,
                                                true,
                                            )
                                            .is_some();
                                    if !self_anchored
                                        && last_kept_ctx_ref.as_deref() != Some(gov.as_str())
                                    {
                                        rebuilt_unmatched.push(vec![gov.clone()]);
                                        last_kept_ctx_ref = Some(gov.clone());
                                    }
                                }
                            }
                            rebuilt_unmatched.push(rec.raw_lines.clone());
                        } else {
                            for c in &unmatched_chunks[rec.unmatched_start..rec.unmatched_end] {
                                rebuilt_unmatched.push(c.clone());
                            }
                        }
                    } else if item_any_selected[k] && rec.unmatched_end > rec.unmatched_start {
                        for c in &unmatched_chunks[rec.unmatched_start..rec.unmatched_end] {
                            rebuilt_unmatched.push(c.clone());
                        }
                    }
                }
                (filtered_emitted, rebuilt_unmatched)
            } else {
                (emitted, unmatched_chunks)
            };

            if !final_emitted.is_empty() {
                converted_blocks += 1;
                converted_artifacts += final_emitted.len();
                any_changed = true;
                let preview_rendered = render_emitted_statements(
                    &final_emitted,
                    effective_today,
                    header_date,
                    None,
                    mediated,
                );
                let out_initial = in_block_owner.as_ref().map(|r| r.canonical.as_str());
                let out_rendered = render_emitted_statements(
                    &final_emitted,
                    effective_today,
                    header_date,
                    out_initial,
                    mediated,
                );
                if !preview_lines.is_empty() {
                    preview_lines.push(String::new());
                }
                preview_lines.extend(preview_rendered);
                out_lines.extend(out_rendered);
                if let Some(last) = final_emitted.last() {
                    let last_ref = match last {
                        EmittedStmt::Mark { ref_str, .. }
                        | EmittedStmt::Note { ref_str, .. }
                        | EmittedStmt::Read { ref_str, .. } => ref_str,
                        EmittedStmt::Xref { from, .. } => from,
                    };
                    preceding_ref = parse_ref(last_ref);
                }
            }

            if !final_unmatched.is_empty() {
                remaining_blocks += 1;
                if focused_draft.is_none() {
                    let unmatched_text = if final_emitted.is_empty() && !raw_clean_text.is_empty() {
                        raw_clean_text.clone()
                    } else {
                        final_unmatched
                            .iter()
                            .map(|c| c.join("\n"))
                            .collect::<Vec<_>>()
                            .join("\n\n")
                    };
                    focused_draft = Some(ConvertFocusedDraft {
                        line: open_line_1based,
                        end_line: end_idx + 1,
                        text: unmatched_text,
                        tags: effective_tags.clone(),
                        owner_ref: in_block_owner.as_ref().map(|r| r.canonical.clone()),
                        hint: block_hint.scope.as_ref().map(|r| r.canonical.clone()),
                        date: resolved_date_opt.clone(),
                    });
                    if focused_effective_date.is_none() {
                        focused_effective_date = resolved_date_opt.clone();
                    }
                }
                if !final_emitted.is_empty() {
                    out_lines.push(String::new());
                }
                if !is_selective && !preview_lines.is_empty() {
                    preview_lines.push(String::new());
                }
                let mut safe_len = fence_len.max(3);
                for chunk in &final_unmatched {
                    for ln in chunk {
                        let c = ln.trim_start().bytes().take_while(|&b| b == b':').count();
                        if c >= safe_len && ln.trim_start()[c..].trim().is_empty() {
                            safe_len = c + 1;
                        }
                    }
                }
                let fence_delim = ":".repeat(safe_len);
                let pad = if in_block_owner.is_some() { "  " } else { "" };
                let open_line = if block_hint.raw.is_empty() {
                    format!("{pad}{fence_delim}")
                } else {
                    format!("{pad}{fence_delim} {}", block_hint.raw)
                };
                out_lines.push(open_line.clone());
                if !is_selective {
                    preview_lines.push(open_line);
                }
                for (ci, chunk) in final_unmatched.iter().enumerate() {
                    if ci > 0 {
                        let prev_is_header = is_selective
                            && final_unmatched[ci - 1].len() == 1
                            && parse_standalone_ref_header(&final_unmatched[ci - 1][0], None)
                                .is_some();
                        if !prev_is_header {
                            out_lines.push(String::new());
                            if !is_selective {
                                preview_lines.push(String::new());
                            }
                        }
                    }
                    for ln in chunk {
                        out_lines.push(ln.clone());
                        if !is_selective {
                            preview_lines.push(ln.clone());
                        }
                    }
                }
                let close_line = format!("{pad}{fence_delim}");
                out_lines.push(close_line.clone());
                if !is_selective {
                    preview_lines.push(close_line);
                }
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

    let want_evidence = (focused_draft.is_some()
        && (remaining_blocks > 0
            || explicit_anchor.is_some()
            || (!default_hint.trim().is_empty() && global_hint.scope.is_none())))
        || (!default_hint.trim().is_empty() && global_hint.scope.is_none());
    let evidence_candidates = if want_evidence {
        collect_evidence_candidates(
            focused_draft.as_ref(),
            default_hint,
            &global_hint,
            corpus,
            &mut search,
            tr,
        )
    } else {
        Vec::new()
    };

    let final_effective_date = focused_effective_date
        .or_else(|| explicit_date_override.map(str::to_string))
        .or_else(|| is_valid_iso_date(today_iso).then(|| today_iso.to_string()));

    if !any_changed {
        return ConvertDraftResult {
            source: source.to_string(),
            preview,
            converted_blocks: 0,
            converted_artifacts: 0,
            remaining_blocks,
            changed: false,
            has_elided_prose,
            paraphrase_links,
            evidence_candidates,
            focused_draft,
            artifacts: result_artifacts,
            effective_date: final_effective_date,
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
        has_elided_prose,
        paraphrase_links,
        evidence_candidates,
        focused_draft,
        artifacts: result_artifacts,
        effective_date: final_effective_date,
    }
}

// ---------------------------------------------------------------------------
// Unified Capture / Email Span Planner (`plan_capture`)
//
// Single-source Rust router shared by Browser Capture, Cloudflare Worker
// `/api/capture/*`, and inbound Email-to-.leaf ingest. Reuses the exact same
// `il-bert-q8-v1` + `v6-Det` + explicit-ref/xref/date helpers as `convert.rs`,
// emitting strictly zero-prose routing decisions (`header | note | xref | filter`)
// with zero `:::` fences so `UserLeafDO`'s `validateProposalWasm` accepts the
// compiled `.leaf` fragment directly while keeping 0-byte SHA-256 identity.
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
pub struct CapturePlanSpanInput {
    pub id: usize,
    pub text: String,
    pub detected_refs: Vec<String>,
    pub paragraph: Option<usize>,
    pub is_date_meta: bool,
    pub stripped_heading: Option<String>,
}

#[derive(Debug, Clone)]
pub struct CaptureBsbVerseInput {
    pub ref_str: String,
    pub text: String,
    pub entities: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct CaptureSpanDecision {
    pub kind: &'static str,
    pub ref_str: String,
    pub to_ref: String,
    pub rel: &'static str,
    pub confidence: &'static str,
    pub filter_reason: &'static str,
}

#[derive(Debug, Clone)]
pub struct CapturePlanResult {
    pub upgraded_count: usize,
    pub xref_count: usize,
    pub plan: Vec<(usize, CaptureSpanDecision)>,
}

impl CapturePlanResult {
    pub fn to_json(&self) -> String {
        let mut out = String::with_capacity(self.plan.len() * 128 + 64);
        out.push_str("{\"ok\":true,\"upgradedCount\":");
        push_json_usize(&mut out, self.upgraded_count);
        out.push_str(",\"xrefCount\":");
        push_json_usize(&mut out, self.xref_count);
        out.push_str(",\"plan\":{");
        for (idx, (id, dec)) in self.plan.iter().enumerate() {
            if idx > 0 {
                out.push(',');
            }
            out.push_str("\"s");
            push_json_usize(&mut out, *id);
            out.push_str("\":{\"kind\":");
            push_json_escaped(&mut out, dec.kind);
            out.push_str(",\"ref\":");
            push_json_escaped(&mut out, &dec.ref_str);
            out.push_str(",\"to_ref\":");
            push_json_escaped(&mut out, &dec.to_ref);
            out.push_str(",\"rel\":");
            push_json_escaped(&mut out, dec.rel);
            out.push_str(",\"confidence\":");
            push_json_escaped(&mut out, dec.confidence);
            out.push_str(",\"filter_reason\":");
            push_json_escaped(&mut out, dec.filter_reason);
            out.push('}');
        }
        out.push_str("}}");
        out
    }
}

const CAPTURE_BSB_STOPWORDS: &[&str] = &[
    "a", "about", "after", "all", "also", "am", "an", "and", "any", "are", "as", "at",
    "be", "because", "been", "before", "being", "between", "bit", "both", "but", "by",
    "can", "could", "did", "do", "does", "done", "even", "every", "for", "from", "get",
    "got", "had", "has", "have", "he", "her", "here", "him", "himself", "his", "honestly",
    "how", "i", "if", "im", "in", "into", "is", "it", "its", "just", "like", "literally",
    "lol", "made", "make", "makes", "may", "me", "more", "most", "much", "my", "no", "not",
    "now", "of", "on", "one", "only", "or", "other", "our", "out", "over", "own", "probably",
    "quite", "rather", "really", "said", "says", "see", "seem", "seems", "she", "should",
    "so", "some", "still", "such", "than", "that", "the", "their", "them", "then", "there",
    "these", "they", "thing", "think", "this", "those", "through", "to", "too", "up", "us",
    "very", "was", "we", "were", "what", "when", "where", "whether", "which", "while", "who",
    "whom", "will", "with", "without", "would", "you", "your",
];

const CAPTURE_GENERIC_NOUNS: &[&str] = &[
    "son", "sons", "father", "fathers", "mother", "daughter", "daughters", "brother",
    "brothers", "sister", "sisters", "wife", "husband", "king", "kings", "lord", "god",
    "man", "men", "woman", "women", "people", "person", "child", "children", "day",
    "days", "time", "times", "place", "hand", "hands", "word", "words", "name", "house",
    "land", "city", "israel", "israelites", "philistines", "troops", "army",
];

const CAPTURE_BSB_SYNONYMS: &[&[&str]] = &[
    &["vow", "oath", "curse", "cursed", "swear", "swore", "sworn", "pledge"],
    &["valiant", "brave", "mighty", "courageous", "strong", "strength", "warrior"],
    &["attached", "enlist", "enlisted", "took", "recruited", "gathered"],
    &["hinder", "restrain", "prevent", "stop", "keep"],
    &["saving", "save", "saved", "deliver", "deliverance", "victory"],
    &["armor", "armour", "bearer", "bear", "bearing", "carrying"],
    &["unintentionally", "unknowingly", "unaware", "ignorantly", "heard"],
    &["breaking", "broke", "broken", "tasted", "ate", "eat", "eaten", "honey", "honeycomb"],
    &["prideful", "proud", "arrogant", "foolishly", "foolish", "presumptuous"],
    &["consulting", "consult", "inquire", "inquired", "ask", "asked"],
    &["loyalty", "loyal", "faithful", "heart", "soul"],
    &["condemnation", "condemned", "guilty", "acquittal"],
    &["shepherd", "flock", "pastures", "sheep"],
    &["resentment", "angry", "anger", "bitter", "older", "elder"],
];

fn tokenize_capture_bsb_words(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    for ch in text.chars() {
        if ch == '\'' || ch == '\u{2019}' {
            continue;
        }
        if ch.is_ascii_alphanumeric() {
            cur.push(ch.to_ascii_lowercase());
        } else if !cur.is_empty() {
            if cur.len() >= 2 && !CAPTURE_BSB_STOPWORDS.contains(&cur.as_str()) {
                out.push(std::mem::take(&mut cur));
            } else {
                cur.clear();
            }
        }
    }
    if cur.len() >= 2 && !CAPTURE_BSB_STOPWORDS.contains(&cur.as_str()) {
        out.push(cur);
    }
    out
}

fn extract_quoted_substrings_capture(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    let chars: Vec<char> = text.chars().collect();
    let mut i = 0usize;
    while i < chars.len() {
        if matches!(chars[i], '"' | '\u{201c}') {
            let start = i + 1;
            let mut j = start;
            while j < chars.len() && !matches!(chars[j], '"' | '\u{201d}') {
                j += 1;
            }
            if j < chars.len() {
                let s: String = chars[start..j].iter().collect();
                let t = s.trim();
                if t.len() >= 10 {
                    out.push(t.to_string());
                }
                i = j + 1;
                continue;
            }
        }
        i += 1;
    }
    out
}

fn is_capture_xref_prefix(text: &str) -> bool {
    let mut s = text.trim();
    if let Some(rest) = s.strip_prefix("- ").or_else(|| s.strip_prefix("* ")) {
        s = rest.trim_start();
    }
    let low = s.to_ascii_lowercase();
    s.starts_with("->")
        || s.starts_with("<->")
        || s.starts_with("=>")
        || s.starts_with('\u{2192}')
        || s.starts_with('\u{2194}')
        || [
            "cf.", "cf ", "see also", "see ", "compare ", "ct.", "ct ", "xref",
            "parallel", "parallels", "contrasts with", "contrast ", "alludes to",
            "echoes ", "quotes ", "fulfills ",
        ]
        .iter()
        .any(|p| low.starts_with(p))
}

fn infer_capture_xref_rel(text: &str) -> &'static str {
    let low = text.to_ascii_lowercase();
    if low.contains("quotes")
        || low.contains("quoting")
        || low.contains("quoted")
        || low.contains("as it is written")
    {
        return "quotes";
    }
    if low.contains("fulfill") {
        return "fulfills";
    }
    if low.starts_with("ct.")
        || low.starts_with("ct ")
        || low.contains(" ct.")
        || low.contains("contrast")
        || low.contains("unlike ")
        || low.contains("opposite of")
    {
        return "contrasts";
    }
    if low.contains("parallel") || low.starts_with("<->") || low.starts_with('\u{2194}') {
        return "parallel";
    }
    if low.contains("allud")
        || low.contains("echo")
        || low.contains("reminds me of")
        || low.contains("remind me of")
    {
        return "alludes";
    }
    "see"
}

fn is_capture_intro_opener(text: &str) -> bool {
    let low = text.trim().to_ascii_lowercase();
    [
        "i just finished",
        "i finished",
        "i just read",
        "i read",
        "i was reading",
        "i am reading",
        "i studied",
        "reading ",
        "notes on",
        "note on",
        "notes from",
        "note from",
        "studying ",
    ]
    .iter()
    .any(|p| low.starts_with(p))
}

fn is_capture_follow_up_start(text: &str) -> bool {
    let low = text.trim().to_ascii_lowercase();
    [
        "seems like",
        "seem like",
        "this shows",
        "this reminds",
        "this makes",
        "this means",
        "this highlights",
        "this echoes",
        "this parallels",
        "this contrasts",
        "this also ",
        "that shows",
        "that means",
        "that reminds",
        "that also ",
        "notice ",
        "here ",
        "it shows",
        "it reminds",
        "it feels",
        "what a ",
    ]
    .iter()
    .any(|p| low.starts_with(p))
}

fn is_capture_dependent_line(text: &str) -> bool {
    let low = text.trim().to_ascii_lowercase();
    let starts_dep = [
        "and then ", "and ", "but ", "so ", "yet ", "because ", "however", "therefore",
        "instead", "seems like", "seem like", "makes me ", "make me ",
    ]
    .iter()
    .any(|p| low.starts_with(p));
    starts_dep
        || low.contains("makes me think this")
        || low.contains("makes me think that")
        || low.contains("this even more")
        || low.contains("that even more")
}

fn has_capture_external_allusion(text: &str) -> bool {
    let low = text.to_ascii_lowercase();
    low.contains("reminds me of")
        || low.contains("remind me of")
        || low.contains("echoes ")
        || low.contains("echoing ")
        || low.contains("parallels with")
        || low.contains("parallel with")
        || low.contains("contrasts with")
        || low.contains("contrast with")
}

fn parse_ordinal_verse_cue(
    span_text: &str,
    scope: &ParsedRef,
    bsb_verses: &[CaptureBsbVerseInput],
    corpus: Option<&CorpusIndex>,
) -> Option<String> {
    let low = span_text.to_ascii_lowercase();
    let words: Vec<&str> = low
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|w| !w.is_empty())
        .collect();

    let scope_verses_in_ch = |ch: u16| -> Vec<String> {
        let mut refs: Vec<String> = bsb_verses
            .iter()
            .filter_map(|v| {
                let p = parse_ref(&v.ref_str)?;
                if p.book == scope.book && p.chapter == Some(ch) && p.verse_start.is_some() {
                    Some((p.verse_start.unwrap(), v.ref_str.clone()))
                } else {
                    None
                }
            })
            .collect::<Vec<_>>()
            .into_iter()
            .map(|(_, r)| r)
            .collect();
        if refs.is_empty() {
            let expanded = crate::refs::expand_ref_to_verses(&format!("{}.{ch}", scope.book));
            if !expanded.is_empty() {
                if let Some(c) = corpus {
                    refs = expanded
                        .into_iter()
                        .filter(|r| c.by_ref.contains_key(r))
                        .collect();
                } else {
                    refs = expanded;
                }
            }
        }
        refs
    };

    for i in 0..words.len() {
        if (words[i] == "last" || words[i] == "first") && words.get(i + 1) == Some(&"verse") {
            let mut target_ch = scope.chapter;
            if words.get(i + 2) == Some(&"of") {
                let num_idx = if words.get(i + 3) == Some(&"chapter") {
                    i + 4
                } else {
                    i + 3
                };
                if let Some(Ok(n)) = words.get(num_idx).map(|s| s.parse::<u16>()) {
                    target_ch = Some(n);
                }
            }
            if let Some(ch) = target_ch {
                let in_ch = scope_verses_in_ch(ch);
                if !in_ch.is_empty() {
                    return if words[i] == "last" {
                        in_ch.last().cloned()
                    } else {
                        in_ch.first().cloned()
                    };
                }
            }
        }
    }

fn parse_small_verse_number(word: &str) -> Option<u16> {
    if let Ok(n) = word.parse::<u16>() {
        return Some(n);
    }
    match word {
        "one" => Some(1),
        "two" => Some(2),
        "three" => Some(3),
        "four" => Some(4),
        "five" => Some(5),
        "six" => Some(6),
        "seven" => Some(7),
        "eight" => Some(8),
        "nine" => Some(9),
        "ten" => Some(10),
        "eleven" => Some(11),
        "twelve" => Some(12),
        "thirteen" => Some(13),
        "fourteen" => Some(14),
        "fifteen" => Some(15),
        "sixteen" => Some(16),
        "seventeen" => Some(17),
        "eighteen" => Some(18),
        "nineteen" => Some(19),
        "twenty" => Some(20),
        "thirty" => Some(30),
        "forty" => Some(40),
        "fifty" => Some(50),
        _ => None,
    }
}

    // Single-chapter explicit `verse 6` / `verse four` / `verse number 13` / `v. 6` / `vv. 6-7`
    if scope.end_chapter.is_none() || scope.end_chapter == scope.chapter {
        if let Some(ch) = scope.chapter {
            for i in 0..words.len() {
                if matches!(words[i], "verse" | "verses" | "v" | "vv") {
                    let num_idx = if matches!(words.get(i + 1), Some(&"number" | &"no")) {
                        i + 2
                    } else {
                        i + 1
                    };
                    if let Some(v1) = words.get(num_idx).and_then(|s| parse_small_verse_number(s)) {
                        let cand1 = format!("{}.{}.{}", scope.book, ch, v1);
                        if parse_ref(&cand1).is_some() {
                            return Some(cand1);
                        }
                    }
                }
            }
        }
    }
    None
}

fn is_same_or_overlapping_scope(a: &str, b: &str) -> bool {
    if a == b || ref_in_scope(a, b) || ref_in_scope(b, a) {
        return true;
    }
    if let (Some(pa), Some(pb)) = (parse_ref(a), parse_ref(b)) {
        if pa.book == pb.book && pa.chapter.is_some() && pa.chapter == pb.chapter {
            return true;
        }
    }
    false
}

fn ground_capture_span_in_bsb(
    span_text: &str,
    scope: &ParsedRef,
    bsb_verses: &[CaptureBsbVerseInput],
    corpus: Option<&CorpusIndex>,
    prev_ctx: Option<(&ParsedRef, bool)>,
) -> Option<String> {
    if is_verse_level(scope) {
        return None;
    }

    // 1. Explicit ordinal verse cues (`last verse of 14`, `first verse`, `verse 6`)
    if let Some(ord) = parse_ordinal_verse_cue(span_text, scope, bsb_verses, corpus) {
        return Some(ord);
    }

    // Collect verses inside `scope` from explicit `bsb_verses` (fast path)
    let in_scope: Vec<&CaptureBsbVerseInput> = bsb_verses
        .iter()
        .filter(|v| ref_in_scope(&v.ref_str, &scope.canonical))
        .collect();
    if in_scope.is_empty() {
        return None;
    }

    // Build compact IDF + synonym + bigram index over `in_scope`
    let mut entity_tokens: BTreeSet<String> = BTreeSet::new();
    for v in &in_scope {
        for ent in &v.entities {
            for t in tokenize_capture_bsb_words(ent) {
                entity_tokens.insert(t);
            }
        }
    }
    let mut df: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
    let mut entries: Vec<(&str, BTreeSet<String>, BTreeSet<(String, String)>)> =
        Vec::with_capacity(in_scope.len());
    for v in &in_scope {
        let toks = tokenize_capture_bsb_words(&v.text);
        let mut expanded: BTreeSet<String> = BTreeSet::new();
        for t in &toks {
            expanded.insert(t.clone());
            for grp in CAPTURE_BSB_SYNONYMS {
                if grp.contains(&t.as_str()) {
                    for &s in *grp {
                        expanded.insert(s.to_string());
                    }
                }
            }
        }
        for u in &expanded {
            *df.entry(u.clone()).or_insert(0) += 1;
        }
        let mut bigrams: BTreeSet<(String, String)> = BTreeSet::new();
        for w in toks.windows(2) {
            bigrams.insert((w[0].clone(), w[1].clone()));
        }
        entries.push((&v.ref_str, expanded, bigrams));
    }

    let n_docs = in_scope.len() as f64;
    let max_idf = ((n_docs + 1.0) / 1.5).ln() + 0.5;
    let idf = |tok: &str| -> f64 {
        let freq = *df.get(tok).unwrap_or(&0);
        if freq == 0 {
            0.0
        } else {
            (((n_docs + 1.0) / (freq as f64 + 0.5)).ln() + 0.5) / max_idf
        }
    };

    let score_query = |q_toks: &[String]| -> Vec<(&str, f64, usize, f64)> {
        let unique_q: BTreeSet<&str> = q_toks.iter().map(|s| s.as_str()).collect();
        let mut q_bigrams: BTreeSet<(&str, &str)> = BTreeSet::new();
        for w in q_toks.windows(2) {
            q_bigrams.insert((w[0].as_str(), w[1].as_str()));
        }
        let mut scored: Vec<(&str, f64, usize, f64)> = entries
            .iter()
            .map(|(ref_s, exp, bgs)| {
                let mut score = 0.0f64;
                let mut matched = 0usize;
                let mut max_ev = 0.0f64;
                for &q in &unique_q {
                    if exp.contains(q) {
                        let w = idf(q);
                        score += w;
                        matched += 1;
                        if !entity_tokens.contains(q)
                            && !CAPTURE_GENERIC_NOUNS.contains(&q)
                            && w > max_ev
                        {
                            max_ev = w;
                        }
                    }
                }
                for &(a, b) in &q_bigrams {
                    if bgs.iter().any(|(x, y)| x == a && y == b) {
                        score += 0.55;
                    }
                }
                (*ref_s, score, matched, max_ev)
            })
            .collect();
        crate::sort::sort_by(&mut scored[..], |a, b| b.1.total_cmp(&a.1));
        scored
    };

    // 2. Quoted Scripture matching (highest precision)
    let quotes = extract_quoted_substrings_capture(span_text);
    if !quotes.is_empty() {
        let q_toks = tokenize_capture_bsb_words(&quotes.join(" "));
        if q_toks.len() >= 2 {
            let scored = score_query(&q_toks);
            if let Some(&(top_ref, top_s, top_m, _)) = scored.first() {
                let sec_s = scored.get(1).map(|x| x.1).unwrap_or(0.0);
                if top_m >= 2 && top_s >= 1.25 && (sec_s == 0.0 || top_s >= sec_s * 1.25) {
                    return Some(top_ref.to_string());
                }
            }
        }
    }

    // 3. Follow-up / dependent continuation right after an exact verse quote/anchor
    if let Some((prev_ref, same_para)) = prev_ctx {
        if is_verse_level(prev_ref)
            && ((same_para && is_capture_follow_up_start(span_text))
                || has_capture_external_allusion(span_text)
                || is_capture_dependent_line(span_text))
        {
            return Some(prev_ref.canonical.clone());
        }
    }

    if has_capture_external_allusion(span_text) || is_capture_dependent_line(span_text) {
        return None;
    }

    // 4. Concise distinctive-phrase grounding (`<= 2` sentence breaks)
    let mut sentence_breaks = 0usize;
    let bytes = span_text.as_bytes();
    for (idx, &b) in bytes.iter().enumerate() {
        if matches!(b, b'.' | b'!' | b'?')
            && (idx + 1 == bytes.len() || bytes[idx + 1].is_ascii_whitespace())
        {
            sentence_breaks += 1;
        }
    }
    let span_toks = tokenize_capture_bsb_words(span_text);
    if sentence_breaks <= 2 && span_toks.len() >= 2 {
        let scored = score_query(&span_toks);
        if let Some(&(top_ref, top_s, top_m, top_ev)) = scored.first() {
            let sec_s = scored.get(1).map(|x| x.1).unwrap_or(0.0);
            let margin = if sec_s > 0.0 { top_s / sec_s } else { 99.0 };
            if top_m >= 2 && top_ev >= 0.55 && top_s >= 1.25 && margin >= 1.22 {
                return Some(top_ref.to_string());
            }
        }
    }
    None
}

/// Unified single-source Capture / Email routing engine (`il-bert-q8-v1` + `v6-Det` + BSB grounding).
pub fn plan_capture(
    spans: &[CapturePlanSpanInput],
    chapter_hint: Option<&str>,
    today_iso: &str,
    active_tr: &str,
    bsb_verses: &[CaptureBsbVerseInput],
    corpus: Option<&CorpusIndex>,
    mut search: Option<&mut SearchEngineCache>,
) -> CapturePlanResult {
    let tr = if active_tr.trim().is_empty() {
        "BSB"
    } else {
        active_tr.trim()
    };
    let hint_parsed = chapter_hint
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .and_then(parse_ref);
    let mut active_ref: Option<ParsedRef> = hint_parsed.clone();
    let mut last_grounded: Option<(ParsedRef, Option<usize>)> = None;
    let mut plan: Vec<(usize, CaptureSpanDecision)> = Vec::with_capacity(spans.len());
    let mut upgraded_count = 0usize;
    let mut xref_count = 0usize;

    for sp in spans {
        let raw_text = sp.text.trim();
        let is_xref_line = is_capture_xref_prefix(raw_text);

        // Run `il-bert-q8-v1` once per span when loaded
        let ml_doc = search
            .as_deref()
            .and_then(|s| s.extract_model())
            .map(|m| m.extract(raw_text));

        // 1. Standalone metadata date / title line
        let ml_all_date = ml_doc.as_ref().is_some_and(|d| {
            !d.spans.is_empty()
                && d.spans
                    .iter()
                    .all(|s| s.role == ExtractRole::DateMeta && s.role_conf >= 0.72)
        });
        if sp.detected_refs.is_empty()
            && !is_xref_line
            && (sp.is_date_meta
                || ml_all_date
                || extract_date_from_meta_text(raw_text, today_iso).is_some())
        {
            plan.push((
                sp.id,
                CaptureSpanDecision {
                    kind: "filter",
                    ref_str: String::new(),
                    to_ref: String::new(),
                    rel: "see",
                    confidence: "high",
                    filter_reason: "metadata_date_title",
                },
            ));
            continue;
        }

        // 2. Explicit standalone cross-reference callout (`cf. John 3:18`, `-> ISA.53.5`)
        if let Some(ref act) = active_ref {
            if is_xref_line && !sp.detected_refs.is_empty() {
                let anchor = last_grounded
                    .as_ref()
                    .map(|(r, _)| r.canonical.clone())
                    .unwrap_or_else(|| act.canonical.clone());
                plan.push((
                    sp.id,
                    CaptureSpanDecision {
                        kind: "xref",
                        ref_str: anchor,
                        to_ref: sp.detected_refs[0].clone(),
                        rel: infer_capture_xref_rel(raw_text),
                        confidence: "high",
                        filter_reason: "none",
                    },
                ));
                xref_count += 1;
                continue;
            }
        }

        // 3. Explicit passage heading or reading-context opener (`Romans 8:1`, `I just finished 1 Samuel 13 and 14.`)
        let default_stripped = raw_text
            .trim_start_matches('#')
            .trim_start()
            .trim_start_matches(|c| c == '-' || c == '*')
            .trim();
        let heading_cand = sp
            .stripped_heading
            .as_deref()
            .unwrap_or(default_stripped)
            .trim();
        let h_wc = word_count(heading_cand);
        let is_single_sentence = !heading_cand
            .as_bytes()
            .windows(2)
            .any(|w| matches!(w[0], b'.' | b'!' | b'?') && w[1].is_ascii_whitespace());
        let looks_like_heading = !is_xref_line
            && sp.detected_refs.len() == 1
            && is_single_sentence
            && ((heading_cand.len() <= 42 && h_wc <= 6)
                || (is_capture_intro_opener(heading_cand) && h_wc <= 12));

        if looks_like_heading {
            if let Some(p) = parse_ref(&sp.detected_refs[0]) {
                active_ref = Some(p.clone());
                last_grounded = None;
                plan.push((
                    sp.id,
                    CaptureSpanDecision {
                        kind: "header",
                        ref_str: p.canonical,
                        to_ref: String::new(),
                        rel: "see",
                        confidence: "high",
                        filter_reason: "none",
                    },
                ));
                continue;
            }
        }

        // 4. Pure `il-bert-q8-v1` non-Scripture clutter filter (even under an active `@REF`,
        //    protected by `line_echoes_active_scope` so casual passage reflections never drop!)
        if sp.detected_refs.is_empty() {
            if let Some(ref doc) = ml_doc {
                let noise_thresh = if active_ref.is_some() { 0.68 } else { 0.72 };
                let echoes = active_ref
                    .as_ref()
                    .zip(corpus)
                    .map(|(sc, c)| line_echoes_active_scope(raw_text, sc, c, tr))
                    .unwrap_or(false);
                let all_noise = !echoes
                    && !doc.spans.is_empty()
                    && doc
                        .spans
                        .iter()
                        .all(|s| s.role == ExtractRole::Noise && s.role_conf >= noise_thresh);
                if all_noise {
                    plan.push((
                        sp.id,
                        CaptureSpanDecision {
                            kind: "filter",
                            ref_str: String::new(),
                            to_ref: String::new(),
                            rel: "see",
                            confidence: "high",
                            filter_reason: "non_scripture_clutter",
                        },
                    ));
                    continue;
                }
            }
        }

        // 5. Inline cross-reference allusion extraction (explicit cue OR `il-bert-q8-v1` Commentary+Paraphrase)
        let mut main_query = raw_text.to_string();
        let mut extracted_xref: Option<(String, &'static str)> = None;
        if let (Some(c), Some(s)) = (corpus, search.as_deref_mut()) {
            if let Some((before, xclause, rel)) = split_inline_allusion(raw_text) {
                if let Some(xref_ref) = search_ground_global(xclause, c, s, tr, true) {
                    extracted_xref = Some((xref_ref, if rel == "see" { "alludes" } else { rel }));
                    if word_count(before) >= 4 {
                        main_query = before.to_string();
                    }
                }
            } else if let Some(ref doc) = ml_doc {
                let para_spans: Vec<_> = doc
                    .spans
                    .iter()
                    .filter(|ps| {
                        ps.role == ExtractRole::Paraphrase
                            && ps.role_conf >= 0.55
                            && word_count(&raw_text[ps.byte_start..ps.byte_end]) >= 3
                    })
                    .collect();
                let comm_spans: Vec<_> = doc
                    .spans
                    .iter()
                    .filter(|cs| {
                        cs.role == ExtractRole::Commentary
                            && cs.role_conf >= 0.50
                            && word_count(&raw_text[cs.byte_start..cs.byte_end]) >= 2
                    })
                    .collect();
                if !para_spans.is_empty() && !comm_spans.is_empty() {
                    let psp = para_spans[0];
                    let pslice = raw_text[psp.byte_start..psp.byte_end].trim();
                    if let Some(pg) = search_ground_global_info(pslice, c, s, tr, true) {
                        let same_as_act = active_ref
                            .as_ref()
                            .is_some_and(|act| is_same_or_overlapping_scope(&pg.canonical_ref, &act.canonical));
                        if !same_as_act {
                            let lex_rel = infer_capture_xref_rel(raw_text);
                            let rel = if lex_rel != "see" {
                                lex_rel
                            } else if psp.xref_rel == "see" || psp.xref_rel == "contrasts" {
                                "alludes"
                            } else {
                                psp.xref_rel
                            };
                            extracted_xref = Some((pg.canonical_ref, rel));
                            let comm_text = comm_spans
                                .iter()
                                .map(|cs| raw_text[cs.byte_start..cs.byte_end].trim())
                                .collect::<Vec<_>>()
                                .join(" ");
                            if word_count(&comm_text) >= 3 {
                                main_query = comm_text;
                            }
                        }
                    }
                }
            }
        }

        // 6. Prose span mentioning explicit canonical ref(s)
        if !sp.detected_refs.is_empty() {
            if active_ref.is_none() {
                // If earlier grounded verses already established a chapter, don't let a passing
                // mid-sentence citation (`as Paul says in 1 Corinthians 15`) hijack `active_ref`.
                let low = raw_text.to_ascii_lowercase();
                let is_passing = low.contains("as paul ")
                    || low.contains("as peter ")
                    || low.contains("as it says in ")
                    || low.contains("like paul ")
                    || low.contains("echoes ")
                    || low.contains("reminds me of ");
                if is_passing {
                    if let Some((ref lg, _)) = last_grounded {
                        if let Some(ch) = lg.chapter {
                            active_ref = parse_ref(&format!("{}.{ch}", lg.book));
                        }
                    }
                }
                if active_ref.is_none() {
                    active_ref = parse_ref(&sp.detected_refs[0]);
                }
            }
            let prev_ref = last_grounded.as_ref().map(|(r, _)| r.clone());
            let grounded = active_ref
                .as_ref()
                .and_then(|act| ground_capture_span_in_bsb(raw_text, act, bsb_verses, corpus, None))
                .and_then(|r| parse_ref(&r));
            let target = grounded
                .or(prev_ref)
                .or_else(|| active_ref.clone())
                .unwrap_or_else(|| parse_ref(&sp.detected_refs[0]).unwrap());
            last_grounded = Some((target.clone(), sp.paragraph));
            let cited = sp
                .detected_refs
                .iter()
                .find(|r| !is_same_or_overlapping_scope(r, &target.canonical))
                .cloned()
                .or_else(|| {
                    extracted_xref
                        .as_ref()
                        .filter(|(xr, _)| !is_same_or_overlapping_scope(xr, &target.canonical))
                        .map(|(xr, _)| xr.clone())
                })
                .unwrap_or_default();
            let rel = if !cited.is_empty() {
                let r = infer_capture_xref_rel(raw_text);
                if r != "see" {
                    r
                } else {
                    extracted_xref.map(|(_, xr)| xr).unwrap_or("see")
                }
            } else {
                "see"
            };
            if !cited.is_empty() {
                xref_count += 1;
            }
            plan.push((
                sp.id,
                CaptureSpanDecision {
                    kind: "note",
                    ref_str: target.canonical,
                    to_ref: cited,
                    rel,
                    confidence: "medium",
                    filter_reason: "none",
                },
            ));
            continue;
        }

        // 7. Unreferenced span under an active passage (`active_ref`)
        if let Some(ref act) = active_ref {
            // 7a. Paraphrase-as-xref rule: bare paraphrase/quote under active passage -> `xref -> TARGET`
            if extracted_xref.is_none() {
                if let (Some(c), Some(s)) = (corpus, search.as_deref_mut()) {
                    let is_ml_para = ml_doc.as_ref().is_some_and(|d| {
                        !d.spans.is_empty()
                            && d.spans
                                .iter()
                                .all(|ps| ps.role == ExtractRole::Paraphrase && ps.role_conf >= 0.55)
                    });
                    let wc = word_count(raw_text);
                    if is_ml_para || (4..=12).contains(&wc) {
                        if let Some(pg) = search_ground_global_info(raw_text, c, s, tr, true) {
                            if !is_same_or_overlapping_scope(&pg.canonical_ref, &act.canonical)
                                && (is_ml_para || pg.pure_paraphrase)
                            {
                                let lex_rel = infer_capture_xref_rel(raw_text);
                                let rel = if lex_rel != "see" {
                                    lex_rel
                                } else {
                                    ml_doc
                                        .as_ref()
                                        .and_then(|d| d.spans.first())
                                        .map(|ps| {
                                            if ps.xref_rel == "see" || ps.xref_rel == "contrasts" {
                                                "alludes"
                                            } else {
                                                ps.xref_rel
                                            }
                                        })
                                        .unwrap_or("alludes")
                                };
                                plan.push((
                                    sp.id,
                                    CaptureSpanDecision {
                                        kind: "note",
                                        ref_str: act.canonical.clone(),
                                        to_ref: pg.canonical_ref,
                                        rel,
                                        confidence: "medium",
                                        filter_reason: "none",
                                    },
                                ));
                                xref_count += 1;
                                continue;
                            }
                        }
                    }
                }
            }

            // 7b. Exact verse refinement inside `active_ref` (explicit BSB verses first, then v6-Det!)
            let same_para = last_grounded
                .as_ref()
                .and_then(|(_, p)| p.zip(sp.paragraph))
                .is_some_and(|(a, b)| a == b);
            let prev_ctx = last_grounded.as_ref().map(|(r, _)| (r, same_para));

            let mut refined = ground_capture_span_in_bsb(
                &main_query,
                act,
                bsb_verses,
                corpus,
                prev_ctx,
            );
            let mut used_v6_refine = false;
            if refined.is_none()
                && !is_verse_level(act)
                && !is_dependent_continuation(raw_text)
                && word_count(&main_query) >= 4
            {
                if let (Some(c), Some(s)) = (corpus, search.as_deref_mut()) {
                    if let Some(v6_ref) = search_refine_in_scope(&main_query, act, c, s, tr) {
                        refined = Some(v6_ref);
                        used_v6_refine = true;
                        upgraded_count += 1;
                    }
                }
            }

            let final_ref_str = refined.unwrap_or_else(|| act.canonical.clone());
            if let Some(p) = parse_ref(&final_ref_str) {
                last_grounded = Some((p, sp.paragraph));
            }
            let (to_ref, rel) = match extracted_xref {
                Some((xr, xrel)) if !is_same_or_overlapping_scope(&xr, &final_ref_str) => {
                    xref_count += 1;
                    (xr, xrel)
                }
                _ => (String::new(), "see"),
            };
            let conf = if used_v6_refine || hint_parsed.is_some() {
                "medium"
            } else {
                "high"
            };
            plan.push((
                sp.id,
                CaptureSpanDecision {
                    kind: "note",
                    ref_str: final_ref_str,
                    to_ref,
                    rel,
                    confidence: conf,
                    filter_reason: "none",
                },
            ));
            continue;
        }

        // 8. Unanchored span (`active_ref` is None): try 31k-verse `v6-Det` global grounding
        if word_count(&main_query) >= 4 {
            if let (Some(c), Some(s)) = (corpus, search.as_deref_mut()) {
                if let Some(g) = search_ground_global_info(&main_query, c, s, tr, false) {
                    let (to_ref, rel) = match extracted_xref {
                        Some((xr, xrel)) if xr != g.canonical_ref => {
                            xref_count += 1;
                            (xr, xrel)
                        }
                        _ => (String::new(), "see"),
                    };
                    if let Some(p) = parse_ref(&g.canonical_ref) {
                        last_grounded = Some((p, sp.paragraph));
                    }
                    upgraded_count += 1;
                    plan.push((
                        sp.id,
                        CaptureSpanDecision {
                            kind: "note",
                            ref_str: g.canonical_ref,
                            to_ref,
                            rel,
                            confidence: "medium",
                            filter_reason: "none",
                        },
                    ));
                    continue;
                }
            }
        }

        plan.push((
            sp.id,
            CaptureSpanDecision {
                kind: "filter",
                ref_str: String::new(),
                to_ref: String::new(),
                rel: "see",
                confidence: "low",
                filter_reason: "ambiguous_no_clear_ref",
            },
        ));
    }

    CapturePlanResult {
        upgraded_count,
        xref_count,
        plan,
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

        // Bare verbatim quote becomes `mark gold` + `xref` on ROM.8.1 (with `has_elided_prose = true`),
        // while `keep_prose = true` preserves verbatim note prose; hinted PRO.16.9 stays `note: #sermon`.
        assert!(res.has_elided_prose);
        assert!(res.source.contains("@ROM.8.1\n  mark gold [via tool:convert, date 2026-12-20]"), "src:\n{}", res.source);
        assert!(res.source.contains("  xref -> ROM.5.1, JHN.3.18 [via tool:convert, date 2026-12-20]"), "src:\n{}", res.source);
        assert!(res.source.contains("@PRO.16.9\n  note: #sermon [via tool:convert, date 2026-12-20]"), "src:\n{}", res.source);
        // Errand stays safely inside remaining fence — zero hallucination, zero data loss!
        assert!(res.source.contains(":::\nBuy groceries and call dentist Tuesday.\n:::"), "src:\n{}", res.source);

        let keep = convert_draft_blocks_with_options(src, Some(&corpus), Some(&mut search), "BSB", "2026-12-20", "", true);
        assert!(keep.source.contains("@ROM.8.1\n  note: [via tool:convert, date 2026-12-20]"), "keep:\n{}", keep.source);

        // Every converted artifact resolves to status "proposed" under strict provenance!
        let parsed = parse_document(&res.source);
        assert!(parsed.diagnostics.iter().all(|d| d.severity != "error"), "diags: {:?}", parsed.diagnostics);
        assert!(parsed.diagnostics.iter().any(|d| d.code == "W007"));
        for a in &parsed.artifacts {
            let blame = match a {
                Artifact::Mark { blame, .. } | Artifact::Note { blame, .. } | Artifact::Xref { blame, .. } => blame,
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

        // Opening draft fence (line 3) stamps creation `[date YYYY-MM-DD]` once (idempotently),
        // while Enter / date-stamping NEVER mutates any body or closing line (4..=12).
        let stamped_open = stamp_statement_line_date(wild, 3, "2026-12-20");
        assert!(
            stamped_open.contains("\n:::: [date 2026-12-20]\n"),
            "opening draft fence should stamp creation date:\n{stamped_open}"
        );
        assert_eq!(
            stamp_statement_line_date(&stamped_open, 3, "2026-12-29"),
            stamped_open,
            "existing draft creation date must never be overwritten"
        );
        for ln in 4..=12 {
            assert_eq!(
                stamp_statement_line_date(wild, ln, "2026-12-20"),
                wild,
                "stamp_statement_line_date mutated draft body/close line {ln}"
            );
        }

        // Draft creation `[date ...]` on opening `:::` propagates into DraftDef.blame.date AND
        // converted artifacts, while ConvertDraftOptions.date_override supersedes it.
        let dated_draft = "by human:dylan\n\n::: John15 Pastor Jared Stamey #abide [date 2026-12-20]\n- Dwell in Him.\n:::\n";
        let parsed_dated = parse_document(dated_draft);
        assert_eq!(parsed_dated.drafts.len(), 1);
        assert_eq!(parsed_dated.drafts[0].blame.date.as_deref(), Some("2026-12-20"));
        let conv_inherited = convert_draft_blocks_with_request(
            dated_draft,
            None,
            None,
            "BSB",
            "2026-12-29",
            &ConvertDraftOptions::default(),
        );
        assert!(conv_inherited.preview.contains("date 2026-12-20"), "expected inherited draft date:\n{}", conv_inherited.preview);
        assert!(!conv_inherited.preview.contains("date 2026-12-29"), "must not use today when draft carries creation date:\n{}", conv_inherited.preview);
        assert_eq!(conv_inherited.effective_date.as_deref(), Some("2026-12-20"));
        let conv_override = convert_draft_blocks_with_request(
            dated_draft,
            None,
            None,
            "BSB",
            "2026-12-29",
            &ConvertDraftOptions {
                date_override: Some("2026-12-18"),
                ..ConvertDraftOptions::default()
            },
        );
        assert!(conv_override.preview.contains("date 2026-12-18"), "expected modal date override:\n{}", conv_override.preview);
        assert_eq!(conv_override.effective_date.as_deref(), Some("2026-12-18"));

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

        // Indented `  :::` inside `@HAG.1.14` is owned by `@HAG.1.14`:
        // preserves 2-space indentation on fmt/order/merge, stays in Chapter scope,
        // routes outside verse matches to `xref ->` inside `@HAG.1.14`, and keeps commentary as `note:`.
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
        assert!(ifmt1.contains("\n  :::\n  testin\n  :::"), "fmt should preserve 2-space ownership indent:\n{ifmt1}");

        // Without any hint, indented `  :::` automatically anchors to owning `@HAG.1.14` (no duplicate `@HAG.1.14`)
        let iconv_owned = convert_draft_blocks(indented_ios, None, None, "BSB", "2026-12-20");
        assert!(iconv_owned.changed);
        assert!(iconv_owned.preview.contains("@HAG.1.14\n  note: [via tool:convert, date 2026-12-20]\n    testin"), "preview:\n{}", iconv_owned.preview);
        assert_eq!(iconv_owned.source.matches("@HAG.1.14").count(), 1, "must not duplicate @HAG.1.14 header:\n{}", iconv_owned.source);

        // Live Preview hint still overrides indentation owner when user types one
        let iconv_override = convert_draft_blocks_with_hint(indented_ios, None, None, "BSB", "2026-12-20", "Hag 1");
        assert!(iconv_override.changed);
        assert!(iconv_override.preview.contains("@HAG.1\n  note: [via tool:convert, date 2026-12-20]\n    testin"), "got:\n{}", iconv_override.preview);

        // Indented `  :::` stays inside `@HAG.1.14` across order_document, Chapter scope, and 3-way sync
        let ordered_ind = crate::workspace::order_document(indented_ios, crate::workspace::OrderMode::Canonical);
        assert!(ordered_ind.contains("@HAG.1.14") && ordered_ind.contains("\n  :::\n  testin\n  :::"), "ordered:\n{ordered_ind}");
        let islice = crate::mutations::extract_scoped_script(indented_ios, "chapter", "HAG.1");
        assert!(islice.text.contains("  :::\n  testin\n  :::"), "chapter slice missing owned draft:\n{}", islice.text);

        // Indented `  :::` under `@HAG.1.14` matching verses outside HAG.1 preserves the original
        // paraphrase text in `note:` directly above `xref ->` on `@HAG.1.14` (no duplicate `@HAG.1.14`,
        // no parroted notes on ROM.8.1/PSA.23.1) and exposes each paraphrase -> xref tie.
        let corpus = mini_corpus();
        let mut search = SearchEngineCache::new();
        let indented_xref_src = "\
by human:dylan

@HAG.1.14
  mark gold

  :::
  There is now no condemnation for those who are in Christ Jesus. The LORD is my shepherd; I shall not want.
  :::
";
        let ix = convert_draft_blocks(indented_xref_src, Some(&corpus), Some(&mut search), "BSB", "2026-12-20");
        assert!(ix.changed);
        let note_pos = ix.preview.find("  note: [via tool:convert, date 2026-12-20]").expect("preserved paraphrase note");
        let xref_pos = ix.preview.find("  xref -> ROM.8.1, PSA.23.1 [rel alludes, via tool:convert, date 2026-12-20]").expect("paired xref");
        assert!(note_pos < xref_pos, "paraphrase note must be paired right above xref:\n{}", ix.preview);
        assert!(ix.preview.contains("[[ROM.8.1]].") && ix.preview.contains("[[PSA.23.1]]."), "inline wikilinks must tie each paraphrase:\n{}", ix.preview);
        assert_eq!(ix.paraphrase_links.len(), 2, "links: {:?}", ix.paraphrase_links);
        assert_eq!(ix.paraphrase_links[0].from_ref, "HAG.1.14");
        assert_eq!(ix.paraphrase_links[0].to_ref, "ROM.8.1");
        assert_eq!(ix.paraphrase_links[1].to_ref, "PSA.23.1");
        assert_eq!(ix.source.matches("@HAG.1.14").count(), 1, "src:\n{}", ix.source);

        // Hinted col-0 draft fence stays visible in Chapter scope
        let hinted_chapter = "by human:dylan\n\n@HAG.1.14\n  mark gold\n\n::: Hag 1 #sermon\ntestin\n:::\n";
        let hslice = crate::mutations::extract_scoped_script(hinted_chapter, "chapter", "HAG.1");
        assert!(hslice.text.contains("::: Hag 1 #sermon\ntestin\n:::"), "hinted draft should match chapter scope:\n{}", hslice.text);
    }

    #[test]
    fn splits_multi_thought_paragraphs_and_discourse_pivots_safely() {
        // Quote-safe splitter preserves multi-sentence quotes intact and respects abbreviations
        let quoted = "\"It may be that the LORD will work for us. Nothing can hinder the LORD.\" Next reflection.";
        let qs = split_sentences_quote_safe(quoted);
        assert_eq!(qs.len(), 2, "got: {qs:?}");
        assert_eq!(qs[1], "Next reflection.");

        let abbrev = "See cf. Rom. 8:1 for context. Then read v. 28 carefully.";
        let asents = split_sentences_quote_safe(abbrev);
        assert_eq!(asents.len(), 2, "got: {asents:?}");

        // Discourse-pivot splitter breaks run-on transcripts cleanly without dropping verbatim words
        let voice = "no condemnation in Christ Jesus and also the Lord is my shepherd I shall not want oh and buy coffee filters after church";
        let pivots = split_discourse_pivots(voice);
        assert_eq!(pivots.len(), 3, "got: {pivots:?}");
        assert!(!pivots[0].1 && pivots[1].1 && pivots[2].1);

        // Multi-thought conversion splits two verses + isolates trailing errand without leaking it
        let corpus = mini_corpus();
        let mut search = SearchEngineCache::new();
        let src = "\
by human:dylan

:::
There is now no condemnation for those who are in Christ Jesus. Buy coffee filters after church.
:::

:::
The LORD is my shepherd I shall not want and also for God so loved the world that He gave His one and only Son oh and buy milk tomorrow morning
:::
";
        let res = convert_draft_blocks(src, Some(&corpus), Some(&mut search), "BSB", "2026-12-21");
        assert!(res.changed);
        assert_eq!(res.remaining_blocks, 2, "src:\n{}", res.source);
        assert!(res.source.contains("@ROM.8.1"), "src:\n{}", res.source);
        assert!(res.source.contains("@PSA.23.1"), "src:\n{}", res.source);
        assert!(res.source.contains("@JHN.3.16"), "src:\n{}", res.source);
        assert!(res.source.contains(":::\nBuy coffee filters after church.\n:::"), "src:\n{}", res.source);
        assert!(res.source.contains(":::\noh and buy milk tomorrow morning\n:::"), "src:\n{}", res.source);

        // Consecutive relative verse lines do not merge into one paragraph
        let rel_src = "by human:dylan\n\n:::\n@ROM.8\nv. 1 - No condemnation.\nv. 28 - All things work for good.\n:::\n";
        let rel_res = convert_draft_blocks(rel_src, None, None, "BSB", "2026-12-21");
        assert!(rel_res.source.contains("@ROM.8.1\n") && rel_res.source.contains("@ROM.8.28\n"), "src:\n{}", rel_res.source);

        // Orthographic digit folding expands standalone small cardinals without touching book/verse refs
        assert_eq!(
            expand_cardinal_digits("reminds me of when paul pleads 3 times to God"),
            "reminds me of when paul pleads three times to God"
        );
        assert_eq!(
            expand_cardinal_digits("read 2 Corinthians 12 and verse 8"),
            "read 2 Corinthians 12 and verse 8"
        );
        assert_eq!(
            max_verbatim_ngram(
                "No matter what we're going through, we can do all things through Christ.",
                "I can do all things through Christ who gives me strength."
            ),
            6
        );

        // Spoken `<Book> chapter <N>`, `<ch> verse [number] <v>`, word ordinals, and self-scope xref guard
        assert_eq!(parse_ref("Luke chapter 24").unwrap().canonical, "LUK.24");
        assert_eq!(parse_ref("Luke chapter 24 verse 1").unwrap().canonical, "LUK.24.1");
        assert_eq!(parse_ref("Luke chapter 19 verse number 10").unwrap().canonical, "LUK.19.10");
        assert_eq!(parse_ref("John ch. 12").unwrap().canonical, "JHN.12");
        assert!(parse_ref("chapter 24").is_none());
        assert!(parse_ref("Rom 8 verse").is_none());

        let luk24 = parse_ref("LUK.24").unwrap();
        assert_eq!(
            parse_ordinal_verse_cue("In verse four, two men stood by them.", &luk24, &[], None).as_deref(),
            Some("LUK.24.4")
        );
        assert_eq!(
            parse_ordinal_verse_cue("Look at verse number 13 on the Emmaus road.", &luk24, &[], None).as_deref(),
            Some("LUK.24.13")
        );
        assert!(is_same_or_overlapping_scope("PSA.23", "PSA.23.2"));
        assert!(is_same_or_overlapping_scope("PSA.23.5", "PSA.23"));
        assert!(!is_same_or_overlapping_scope("LUK.24", "LUK.19.10"));
    }

    #[test]
    fn multi_chapter_hint_anchors_notes_inside_scope_not_on_literal_range() {
        let tsv = "\
1SA.18.8\tAnd Saul was furious and resented this song.\tAnd Saul was very wroth.
1SA.18.9\tAnd from that day forward Saul kept a jealous eye on David.\tAnd Saul eyed David from that day and forward.
1SA.18.25\tBut Saul intended to cause David's death at the hands of the Philistines.\tBut Saul thought to make David fall by the hand of the Philistines.
1SA.18.27\tThen Saul gave his daughter Michal to David in marriage.\tAnd Saul gave him Michal his daughter to wife.
1SA.19.1\tThen Saul ordered his son Jonathan and all his servants to kill David.\tAnd Saul spake to Jonathan his son, that they should kill David.
1SA.19.6\tSaul listened to the voice of Jonathan and swore an oath: As surely as the LORD lives, David will not be put to death.\tAs the LORD liveth, he shall not be slain.
";
        let corpus = CorpusIndex::from_tsv(tsv);
        let mut search = SearchEngineCache::new();
        let src = "by human:dylan\n\n:::1 sam 18-19\n\nSaul kept a jealous eye on David after the song.\nSaul swore to Jonathan that David will not be put to death.\n:::\n";
        let res = convert_draft_blocks(src, Some(&corpus), Some(&mut search), "BSB", "2026-12-23");
        assert!(res.changed, "src:\n{}", res.source);
        let parsed = parse_document(&res.source);
        let note_refs: Vec<&str> = parsed
            .artifacts
            .iter()
            .filter_map(|a| match a {
                Artifact::Note { ref_str, .. } => Some(ref_str.as_str()),
                _ => None,
            })
            .collect();
        assert_eq!(note_refs.len(), 2, "src:\n{}", res.source);
        for r in &note_refs {
            assert_ne!(*r, "1SA.18-19", "note parked on literal fence range:\n{}", res.source);
            assert!(ref_in_scope(r, "1SA.18-19"), "{r} escaped scope:\n{}", res.source);
        }
        assert!(note_refs[0].starts_with("1SA.18."), "src:\n{}", res.source);
        assert!(note_refs[1].starts_with("1SA.19."), "src:\n{}", res.source);
    }

    #[test]
    fn converts_reading_logs_and_rejects_future_or_commentary_traps() {
        // 1. Exact user scenario: `:::\nToday I read 1sam 18-21\n:::` splits by chapter (@1SA.18..@1SA.21)
        //    with zero `[via tool:convert]` clutter (deterministic explicit ref + date, no fuzzy search inference).
        let src = "by human:dylan\n\n:::\nToday I read 1sam 18-21\n:::\n";
        let res = convert_draft_blocks(src, None, None, "BSB", "2026-12-20");
        assert!(res.changed, "expected conversion:\n{}", res.source);
        assert_eq!(res.converted_blocks, 1);
        assert_eq!(res.converted_artifacts, 4);
        assert_eq!(res.remaining_blocks, 0);
        assert!(!res.has_elided_prose);
        assert!(!res.source.contains("via tool:convert"), "deterministic read must omit via:\n{}", res.source);
        for ch in ["1SA.18", "1SA.19", "1SA.20", "1SA.21"] {
            assert!(
                res.source.contains(&format!("@{ch}\n  read 2026-12-20\n")),
                "missing @{ch} in:\n{}",
                res.source
            );
        }
        assert!(!res.source.contains("@1SA.18-21"), "must split by chapter:\n{}", res.source);
        let parsed = parse_document(&res.source);
        assert!(parsed.diagnostics.is_empty(), "diags: {:?}", parsed.diagnostics);
        assert_eq!(parsed.artifacts.len(), 4);
        for (idx, expected_ref) in ["1SA.18", "1SA.19", "1SA.20", "1SA.21"].iter().enumerate() {
            match &parsed.artifacts[idx] {
                crate::parser::Artifact::Read { ref_str, date, blame, .. } => {
                    assert_eq!(ref_str, expected_ref);
                    assert_eq!(date, "2026-12-20");
                    assert_eq!(blame.status, "verified");
                    assert_eq!(blame.via, None);
                }
                other => panic!("expected Artifact::Read, got {other:?}"),
            }
        }
        // Subsequent GUI read compacts onto the same `read` line cleanly
        let next_read = crate::mutations::apply_gui_read(&res.source, "1SA.18", "2027-01-15", None, "human:dylan");
        assert!(next_read.contains("@1SA.18\n  read 2026-12-20, 2027-01-15\n"), "next:\n{next_read}");
        assert_eq!(format_document(&res.source), res.source);

        // 2. Natural dates, ranges, multi-passage lists, cross-chapter pericopes, translation/plan modifiers, and bullets
        let journal = "\
by human:dylan

:::
Yesterday I read Romans 8
On Dec 14 I read Ps 23 in ESV
2026-11-05 read John 1-4 [plan \"Gospels\"]
Finished reading 1 Sam 13 and 14
Today I read Gen 1 through 3, Matt 1, and Ps 1
Today I read Isa 52:13-53:12
Today I read John 3:16-4:10
- Read Philemon
:::
";
        let jres = convert_draft_blocks(journal, None, None, "BSB", "2026-12-20");
        assert!(jres.changed);
        assert_eq!(jres.remaining_blocks, 0, "src:\n{}", jres.source);
        assert!(jres.source.contains("@ROM.8\n  read 2026-12-19\n"), "src:\n{}", jres.source);
        assert!(jres.source.contains("@PSA.23\n  read 2026-12-14 [tr ESV]\n"), "src:\n{}", jres.source);
        for ch in ["JHN.1", "JHN.2", "JHN.3", "JHN.4"] {
            assert!(
                jres.source.contains(&format!("@{ch}\n  read 2026-11-05 [plan \"Gospels\"]\n")),
                "missing @{ch} in:\n{}",
                jres.source
            );
        }
        for ch in [
            "1SA.13",
            "1SA.14",
            "GEN.1",
            "GEN.2",
            "GEN.3",
            "MAT.1",
            "PSA.1",
            "ISA.52.13-15",
            "ISA.53",
            "JHN.3.16-36",
            "JHN.4.1-10",
            "PHM.1",
        ] {
            assert!(
                jres.source.contains(&format!("@{ch}\n  read 2026-12-20\n")),
                "missing @{ch} in:\n{}",
                jres.source
            );
        }
        assert!(parse_document(&jres.source).diagnostics.is_empty());

        // 3. Indented `  :::` inside `@REF` supports deictic `Today I read this chapter` and bare `read yesterday`
        let owned = "by human:dylan\n\n@1SA.18\n  mark gold\n  :::\n  Today I read this chapter\n  :::\n";
        let ores = convert_draft_blocks(owned, None, None, "BSB", "2026-12-20");
        assert!(ores.changed);
        assert!(ores.source.contains("@1SA.18\n  mark gold\n  read 2026-12-20\n"), "src:\n{}", ores.source);

        // 4. Read log followed by reflection: read omits `via`, while inferred verse match keeps `[via tool:convert]`
        let corpus = mini_corpus();
        let mut search = SearchEngineCache::new();
        let combo = "by human:dylan\n\n:::\nToday I read Rom 8. All things work together for good.\n:::\n";
        let cres = convert_draft_blocks(combo, Some(&corpus), Some(&mut search), "BSB", "2026-12-20");
        assert!(cres.changed);
        assert_eq!(cres.remaining_blocks, 0, "src:\n{}", cres.source);
        assert!(cres.source.contains("@ROM.8\n  read 2026-12-20\n"), "src:\n{}", cres.source);
        assert!(cres.source.contains("@ROM.8.28\n") && cres.source.contains("via tool:convert"), "src:\n{}", cres.source);

        // 5. Strict non-read traps: future plans, modals, negations, and study commentary never emit `read`
        for trap in [
            "Tomorrow I will read 1sam 18-21",
            "Need to read 1sam 18-21",
            "I haven't read 1sam 18-21",
            "When I read 1sam 18-21, I noticed Saul's jealousy.",
            "Read Rom 8:28 alongside Gen 50:20 to see God's providence.",
            "Have you not read what David did when he was hungry?",
        ] {
            let tsrc = format!("by human:dylan\n\n:::\n{trap}\n:::\n");
            let tres = convert_draft_blocks(&tsrc, None, None, "BSB", "2026-12-20");
            assert!(
                !tres.source.contains("\n  read "),
                "trap {trap:?} must NOT emit a read statement, got:\n{}",
                tres.source
            );
        }
    }

    #[test]
    fn indexes_drafts_in_queries_and_discovers_evidence_witnesses_for_claims() {
        use crate::mutations::stage_draft;
        use crate::query::{evaluate_query, CorpusVerse};

        // 1. stage_draft extracts standalone #tags onto ::: header while keeping clean prose body
        let base = "by human:dylan\n\n@ROM.8.1\n  mark gold #grace\n";
        let staged = stage_draft(
            base,
            "Compassion exclusively follows prayer for them #compassion #prayer",
            &[],
            None,
            "human:dylan",
        );
        assert!(
            staged.contains("::: #compassion #prayer\nCompassion exclusively follows prayer for them\n:::"),
            "staged:\n{staged}"
        );

        // 2. parse_document keeps Part I artifacts unchanged (1) while populating indexed drafts (1)
        let doc = parse_document(&staged);
        assert_eq!(doc.artifacts.len(), 1);
        assert_eq!(doc.drafts.len(), 1);
        assert_eq!(doc.drafts[0].tags, vec!["#compassion", "#prayer"]);
        assert_eq!(doc.drafts[0].text, "Compassion exclusively follows prayer for them");
        assert!(doc.diagnostics.iter().any(|d| d.code == "W007"));

        // 3. Drafts are indexed identically across drafts, notes, artifacts, #tags, text, and kind
        let q_drafts = evaluate_query("drafts", &doc);
        assert_eq!(q_drafts.items.len(), 1);
        assert_eq!(q_drafts.items[0].kind, "draft");

        let q_tag = evaluate_query("artifacts where tag = #compassion", &doc);
        assert_eq!(q_tag.items.len(), 1);
        assert_eq!(q_tag.items[0].kind, "draft");
        assert!(q_tag.items[0].snippet.contains("Compassion exclusively"));

        let q_notes = evaluate_query("notes where text contains \"prayer\"", &doc);
        assert_eq!(q_notes.items.len(), 1);
        assert_eq!(q_notes.items[0].kind, "draft");

        let q_kind = evaluate_query("kind = draft", &doc);
        assert_eq!(q_kind.items.len(), 1);

        // Ref-scoped queries naturally exclude unanchored drafts
        let q_rom = evaluate_query("artifacts where ref in ROM", &doc);
        assert_eq!(q_rom.items.len(), 1);
        assert_eq!(q_rom.items[0].kind, "mark");

        // JSON roundtrip preserves drafts losslessly
        let json = doc.to_json();
        let val = crate::json::parse_json(&json).unwrap();
        let rt = crate::parser::parsed_document_from_json(&val);
        assert_eq!(rt.drafts.len(), 1);
        assert_eq!(rt.drafts[0].tags, vec!["#compassion", "#prayer"]);

        // 4. Evidence discovery + targeted multi-witness grounding with anchor + see/contrasts xrefs
        let ev_corpus = CorpusIndex::from_verses(vec![
            CorpusVerse::simple(
                "MAT.5.44".into(),
                "But I tell you, love your enemies and pray for those who persecute you,".into(),
            ),
            CorpusVerse::simple(
                "MAT.9.36".into(),
                "When He saw the crowds, He was moved with compassion for them, because they were harassed and helpless, like sheep without a shepherd.".into(),
            ),
            CorpusVerse::simple(
                "MAT.9.37".into(),
                "Then He said to His disciples, The harvest is plentiful, but the workers are few.".into(),
            ),
            CorpusVerse::simple(
                "MAT.9.38".into(),
                "Ask the Lord of the harvest, therefore, to send out workers into His harvest.".into(),
            ),
            CorpusVerse::simple(
                "JON.4.2".into(),
                "So he prayed to the LORD, saying, I knew that You are a gracious and compassionate God.".into(),
            ),
            CorpusVerse::simple(
                "COL.3.12".into(),
                "Therefore, as the elect of God, holy and beloved, clothe yourselves with hearts of compassion, kindness, humility, gentleness, and patience.".into(),
            ),
            CorpusVerse::simple(
                "JAS.5.16".into(),
                "Therefore confess your sins to each other and pray for each other so that you may be healed.".into(),
            ),
        ]);
        let mut search = SearchEngineCache::new();
        let draft_line = doc.drafts[0].line;

        // With no anchor yet, Convert surfaces focused_draft metadata
        let res_unmatched = convert_draft_blocks_with_request(
            &staged,
            Some(&ev_corpus),
            Some(&mut search),
            "BSB",
            "2026-12-23",
            &ConvertDraftOptions {
                target_line: Some(draft_line),
                ..ConvertDraftOptions::default()
            },
        );
        assert!(!res_unmatched.changed);
        assert_eq!(res_unmatched.remaining_blocks, 1);
        let fd = res_unmatched.focused_draft.expect("focused draft");
        assert_eq!(fd.line, draft_line);
        assert_eq!(fd.tags, vec!["#compassion", "#prayer"]);

        // With human-picked anchor + see/contrasts evidence, Convert graduates cleanly into Part I .leaf
        let picks = vec![
            ConvertEvidenceSelection {
                ref_str: "JON.4.2".into(),
                rel: "see".into(),
            },
            ConvertEvidenceSelection {
                ref_str: "JAS.5.16".into(),
                rel: "see".into(),
            },
            ConvertEvidenceSelection {
                ref_str: "MAT.9.36-38".into(),
                rel: "contrasts".into(),
            },
        ];
        let res_grounded = convert_draft_blocks_with_request(
            &staged,
            Some(&ev_corpus),
            Some(&mut search),
            "BSB",
            "2026-12-23",
            &ConvertDraftOptions {
                target_line: Some(draft_line),
                draft_text: Some("Compassion for enemies exclusively follows prayer for them"),
                anchor_ref: Some("MAT.5.44"),
                evidence_refs: &picks,
                human_anchored: true,
                ..ConvertDraftOptions::default()
            },
        );
        assert!(res_grounded.changed, "src:\n{}", res_grounded.source);
        assert_eq!(res_grounded.remaining_blocks, 0);
        assert!(res_grounded.source.contains("@MAT.5.44"), "src:\n{}", res_grounded.source);
        assert!(
            res_grounded.source.contains("note: #compassion #prayer [date 2026-12-23]"),
            "human-anchored note should omit via tool:convert:\n{}",
            res_grounded.source
        );
        assert!(
            res_grounded.source.contains("Compassion for enemies exclusively follows prayer for them"),
            "edited draft text should be applied:\n{}",
            res_grounded.source
        );
        assert!(
            res_grounded.source.contains("xref -> JON.4.2, JAS.5.16 [date 2026-12-23]"),
            "supporting xrefs:\n{}",
            res_grounded.source
        );
        assert!(
            res_grounded.source.contains("xref -> MAT.9.36-38 [rel contrasts, date 2026-12-23]"),
            "contrasting xrefs:\n{}",
            res_grounded.source
        );
        let grounded_doc = parse_document(&res_grounded.source);
        assert!(grounded_doc.drafts.is_empty());
        assert!(grounded_doc.diagnostics.is_empty(), "diags: {:?}", grounded_doc.diagnostics);

        // 4b. Zero-note xref emission: pinning anchor + evidence refs with empty draft text emits canonical xrefs
        let empty_draft = "by human:dylan\n\n:::\n:::\n";
        let res_xref_only = convert_draft_blocks_with_request(
            empty_draft,
            Some(&ev_corpus),
            Some(&mut search),
            "BSB",
            "2026-12-31",
            &ConvertDraftOptions {
                draft_text: None,
                anchor_ref: Some("MAT.5.44"),
                evidence_refs: &picks,
                human_anchored: true,
                ..ConvertDraftOptions::default()
            },
        );
        assert!(res_xref_only.changed, "src:\n{}", res_xref_only.source);
        assert_eq!(res_xref_only.converted_artifacts, 2);
        assert!(
            res_xref_only.preview.contains("@MAT.5.44")
                && res_xref_only.preview.contains("xref -> JON.4.2, JAS.5.16")
                && res_xref_only.preview.contains("xref -> MAT.9.36-38 [rel contrasts")
                && !res_xref_only.preview.contains("note:"),
            "zero-note xrefs should emit cleanly without a note:\n{}",
            res_xref_only.preview
        );

        // 4c. Pre-formatted `.leaf` xref and/or chain staged inside `:::` promotes verbatim on convert
        let staged_spread = "by human:dylan\n\n::: [date 2026-12-31]\n@PSA.3\n  xref -> ROM.10 [rel fulfills, date 2026-12-31]\n\nchain \"Trust\"\n  PSA.3 -> ROM.10\n:::\n";
        let res_spread = convert_draft_blocks_with_request(
            staged_spread,
            Some(&ev_corpus),
            Some(&mut search),
            "BSB",
            "2026-12-31",
            &ConvertDraftOptions::default(),
        );
        assert!(res_spread.changed, "src:\n{}", res_spread.source);
        assert_eq!(res_spread.remaining_blocks, 0);
        assert_eq!(res_spread.converted_artifacts, 2);
        assert!(
            res_spread.source.contains("@PSA.3")
                && res_spread.source.contains("xref -> ROM.10 [rel fulfills, date 2026-12-31]")
                && res_spread.source.contains("chain \"Trust\"")
                && res_spread.source.contains("PSA.3 -> ROM.10")
                && !res_spread.source.contains(":::"),
            "staged .leaf xrefs & chains inside ::: must promote verbatim:\n{}",
            res_spread.source
        );

        // 5. Contrasting witness discovery: reverse-order pericope (MAT.9.36-38) + exclusive counter-witness (COL.3.12)
        //    + single-pole whole-counsel tension witness (faith -> works & obedience)
        let contrast_corpus = CorpusIndex::from_verses(vec![
            CorpusVerse::simple(
                "MAT.9.36".into(),
                "When He saw the crowds, He was moved with compassion for them, because they were harassed and helpless, like sheep without a shepherd.".into(),
            ),
            CorpusVerse::simple(
                "MAT.9.37".into(),
                "Then He said to His disciples, The harvest is plentiful, but the workers are few.".into(),
            ),
            CorpusVerse::simple(
                "MAT.9.38".into(),
                "Ask the Lord of the harvest, therefore, to send out workers into His harvest.".into(),
            ),
            CorpusVerse::simple(
                "JON.4.2".into(),
                "So he prayed to the LORD, saying, I knew that You are a gracious and compassionate God.".into(),
            ),
            CorpusVerse::simple(
                "COL.3.12".into(),
                "Therefore, as the elect of God, holy and beloved, clothe yourselves with hearts of compassion, kindness, humility, gentleness, and patience.".into(),
            ),
            CorpusVerse::simple(
                "EPH.2.8".into(),
                "For it is by grace you have been saved through faith, and this not from yourselves; it is the gift of God,".into(),
            ),
            CorpusVerse::simple(
                "JAS.2.26".into(),
                "As the body without the spirit is dead, so faith without deeds is dead.".into(),
            ),
        ]);
        let mut contrast_search = SearchEngineCache::new();
        let pack_json = r#"{"v":10,"phrases":[],"synonyms":{},"books":{},"pop":{}}"#;
        let _ = contrast_search.load_pack_json(pack_json);

        let dir_res = convert_draft_blocks_with_request(
            &staged,
            Some(&contrast_corpus),
            Some(&mut contrast_search),
            "BSB",
            "2026-12-26",
            &ConvertDraftOptions {
                target_line: Some(draft_line),
                ..ConvertDraftOptions::default()
            },
        );
        let reverse_hit = dir_res
            .evidence_candidates
            .iter()
            .find(|c| c.ref_str == "MAT.9.36-38");
        assert!(
            reverse_hit.is_some_and(|c| c.kind == "contrast" && c.reason.starts_with("Reverse order")),
            "MAT.9.36-38 must surface as reverse-order contrast (got {:?})",
            dir_res.evidence_candidates
        );
        let jonah_hit = dir_res
            .evidence_candidates
            .iter()
            .find(|c| c.ref_str == "JON.4.2");
        assert!(
            jonah_hit.is_some_and(|c| c.kind == "pericope"),
            "JON.4.2 (pray -> compassionate) matches claim direction and stays supporting pericope (got {:?})",
            dir_res.evidence_candidates
        );
        let exclusive_hit = dir_res
            .evidence_candidates
            .iter()
            .find(|c| c.ref_str == "COL.3.12");
        assert!(
            exclusive_hit.is_some_and(|c| c.kind == "contrast" && c.reason.starts_with("Without ")),
            "COL.3.12 (compassion without prayer) must surface as exclusive counter-witness (got {:?})",
            dir_res.evidence_candidates
        );

        let faith_draft = "by human:dylan\n\n:::\nWe are saved by faith alone.\n:::\n";
        let faith_res = convert_draft_blocks_with_request(
            faith_draft,
            Some(&contrast_corpus),
            Some(&mut contrast_search),
            "BSB",
            "2026-12-26",
            &ConvertDraftOptions::default(),
        );
        let tension_hit = faith_res
            .evidence_candidates
            .iter()
            .find(|c| c.ref_str == "JAS.2.26");
        assert!(
            tension_hit.is_some_and(|c| c.kind == "contrast" && c.reason.starts_with("Tension · ")),
            "Faith-only claim must surface JAS.2.26 as whole-counsel tension witness (got {:?})",
            faith_res.evidence_candidates
        );
    }

    #[test]
    fn per_artifact_selection_preserves_skipped_items_and_context() {
        let src = "\
by human:dylan

::: #sermon
Rom 8:1 - No condemnation in Christ
cf. Gal 2:16
Proverbs 16:9 - God establishes our steps
:::
";
        let draft_line = parse_document(src).drafts[0].line;
        // 1. Full preview enumerates all 3 individual parsed artifacts
        let all = convert_draft_blocks_with_request(
            src,
            None,
            None,
            "BSB",
            "2026-12-24",
            &ConvertDraftOptions {
                target_line: Some(draft_line),
                ..ConvertDraftOptions::default()
            },
        );
        assert_eq!(all.artifacts.len(), 3, "artifacts: {:?}", all.artifacts);
        assert_eq!(all.artifacts[0].kind, "note");
        assert_eq!(all.artifacts[0].ref_str, "ROM.8.1");
        assert_eq!(all.artifacts[1].kind, "xref");
        assert_eq!(all.artifacts[1].ref_str, "ROM.8.1");
        assert_eq!(all.artifacts[2].kind, "note");
        assert_eq!(all.artifacts[2].ref_str, "PRO.16.9");

        // 2. Selecting artifacts [0, 2] and skipping middle relative xref [1] emits ROM.8.1 + PRO.16.9
        //    and preserves `cf. Gal 2:16` inside `:::` with its ROM.8.1 context intact!
        let partial = convert_draft_blocks_with_request(
            src,
            None,
            None,
            "BSB",
            "2026-12-24",
            &ConvertDraftOptions {
                target_line: Some(draft_line),
                selected_artifacts: Some(&[0, 2]),
                ..ConvertDraftOptions::default()
            },
        );
        assert!(partial.changed);
        assert_eq!(partial.converted_artifacts, 2);
        assert_eq!(partial.remaining_blocks, 1);
        assert_eq!(partial.artifacts.len(), 3, "full artifact list remains stable");
        assert!(partial.source.contains("@ROM.8.1\n  note: #sermon [via tool:convert, date 2026-12-24]\n    No condemnation in Christ"), "src:\n{}", partial.source);
        assert!(partial.source.contains("@PRO.16.9\n  note: #sermon [via tool:convert, date 2026-12-24]\n    God establishes our steps"), "src:\n{}", partial.source);
        assert!(partial.source.contains("::: #sermon\nROM.8.1\ncf. Gal 2:16\n:::"), "skipped relative xref must keep ROM.8.1 context:\n{}", partial.source);
        assert!(!partial.preview.contains(":::"), "selective preview must contain only emitted artifacts:\n{}", partial.preview);

        // Re-converting the leftover draft cleanly resolves `cf. Gal 2:16` under `@ROM.8.1`!
        let second_pass = convert_draft_blocks(&partial.source, None, None, "BSB", "2026-12-24");
        assert!(second_pass.changed);
        assert_eq!(second_pass.remaining_blocks, 0);
        assert!(second_pass.source.contains("xref -> GAL.2.16"), "second pass:\n{}", second_pass.source);

        // 3. Selecting empty slice leaves the source byte-for-byte untouched while still listing artifacts
        let none_sel = convert_draft_blocks_with_request(
            src,
            None,
            None,
            "BSB",
            "2026-12-24",
            &ConvertDraftOptions {
                target_line: Some(draft_line),
                selected_artifacts: Some(&[]),
                ..ConvertDraftOptions::default()
            },
        );
        assert!(!none_sel.changed);
        assert_eq!(none_sel.source, src);
        assert_eq!(none_sel.artifacts.len(), 3);
    }
}
