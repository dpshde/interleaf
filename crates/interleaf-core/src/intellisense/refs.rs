use super::*;
use crate::refs::{expand_ref_to_verses, human_ref_label, lookup_book, parse_ref, ParsedRef, BOOKS};
use crate::v11n_eng::eng_max_verse;
use std::collections::HashSet;

/// Common lowercase English words that collide with Bible book aliases (e.g. `is` -> ISA,
/// `am` -> AMO, `mark` -> MRK, `job` -> JOB). In prose contexts we skip these unless the
/// word is capitalized (`Is 53`, `Mark 1`) or explicitly includes a verse separator (`is 53:5`).
pub(super) const AMBIGUOUS_PROSE_BOOK_WORDS: &[&str] = &[
    "is", "am", "re", "le", "nu", "ru", "so", "no", "to", "in", "on", "of", "or",
    "as", "at", "by", "do", "go", "he", "me", "my", "up", "us", "we", "be", "an",
    "it", "mark", "job", "acts", "song", "kings", "judges", "numbers", "wisdom",
    "bar", "man", "bel", "sus",
];

/// Detects a trailing grab-bcv Scripture reference (with a chapter number) at the end of prose
/// text before the cursor (e.g. `Echoes Mat 6:33`, `See 1 Cor 13:4-7`, `- Compare Haggai 1`).
/// Returns `(byte_start_offset, ParsedRef)`. Skips text already inside `@`, `[[...`, `->`, `<->`,
/// or ambiguous lowercase English stopwords without `:` / `.`.
pub(super) fn detect_trailing_grab_bcv(text: &str) -> Option<(usize, ParsedRef)> {
    let bytes = text.as_bytes();
    if bytes.is_empty() || !bytes[bytes.len() - 1].is_ascii_digit() {
        return None;
    }
    if let Some(wl) = text.rfind("[[") {
        if !text[wl + 2..].contains("]]") {
            return None;
        }
    }

    let mut starts: Vec<usize> = Vec::new();
    for i in 0..bytes.len() {
        if !text.is_char_boundary(i) {
            continue;
        }
        if !bytes[i].is_ascii_alphanumeric() {
            continue;
        }
        let is_start = i == 0
            || matches!(
                bytes[i - 1],
                b' ' | b'\t' | b'"' | b'\'' | b'(' | b',' | b';' | b'/'
            );
        if is_start {
            starts.push(i);
        }
    }

    let from = starts.len().saturating_sub(6);
    for &start in &starts[from..] {
        let prefix = &text[..start];
        if prefix.ends_with('@') || prefix.ends_with("[[") {
            continue;
        }
        let prefix_trim = prefix.trim_end();
        if prefix_trim.ends_with("->") || prefix_trim.ends_with("<->") {
            continue;
        }

        let cand = &text[start..];
        if cand.contains('[')
            || cand.contains(']')
            || cand.contains('@')
            || cand.contains('"')
            || cand.contains("->")
        {
            continue;
        }
        if !cand.bytes().any(|b| b.is_ascii_alphabetic()) {
            continue;
        }

        let Some(parsed) = parse_ref(cand) else {
            continue;
        };
        if parsed.chapter.is_none() {
            continue;
        }

        // Guard against lowercase English stopwords/nouns like "This is 1" or "I am 2"
        let first_word_end = cand
            .find(|c: char| !c.is_ascii_alphabetic())
            .unwrap_or(cand.len());
        let first_word = &cand[..first_word_end];
        if !first_word.is_empty()
            && first_word.bytes().all(|b| b.is_ascii_lowercase())
            && AMBIGUOUS_PROSE_BOOK_WORDS.contains(&first_word)
            && !cand.contains(':')
            && !cand.contains('.')
        {
            continue;
        }

        return Some((start, parsed));
    }
    None
}

/// Splits a leading grab-bcv Scripture reference (with chapter number) followed by free text,
/// a highlight style, `read`, a rel word, or `->`/`<->`.
/// Examples:
///   `"Haggai 1 God calls them to rebuild"` -> `Some((HAG.1, "God calls them to rebuild"))`
///   `"Rom 8:1 - No condemnation"` -> `Some((ROM.8.1, "No condemnation"))`
///   `"Rom 8:1 -> Gal 5:16"` -> `Some((ROM.8.1, "-> Gal 5:16"))`
pub(super) fn split_leading_grab_bcv(trimmed: &str, prose_guard: bool) -> Option<(ParsedRef, &str)> {
    let bytes = trimmed.as_bytes();
    if bytes.is_empty() {
        return None;
    }

    // Collect candidate split points (end indices of 1..=6 leading tokens)
    let mut ends: Vec<usize> = Vec::new();
    let mut i = 0;
    while i < bytes.len() && ends.len() < 7 {
        while i < bytes.len() && !bytes[i].is_ascii_whitespace() {
            // Also allow `:` followed by space (e.g. `Rom 8:1: text`)
            if bytes[i] == b':' && i + 1 < bytes.len() && bytes[i + 1].is_ascii_whitespace() {
                break;
            }
            i += 1;
        }
        if i > 0 && i < bytes.len() {
            ends.push(i);
        }
        if i < bytes.len() && bytes[i] == b':' {
            i += 1;
        }
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
    }

    // Try longest prefix first so `1 Cor 13:4-7` wins over `1 Cor 13`
    for &end in ends.iter().rev() {
        let head = trimmed[..end].trim_end_matches(|c: char| matches!(c, ':' | ',' | ';' | '—' | '–'));
        if head.is_empty() || !head.bytes().any(|b| b.is_ascii_alphabetic()) {
            continue;
        }
        if !head.as_bytes().last().is_some_and(|b| b.is_ascii_digit()) {
            continue;
        }
        let raw_rest = trimmed[end..].trim_start();
        if raw_rest.is_empty() {
            continue;
        }
        // Do not split `Rom 8` from `:1`
        if raw_rest.starts_with(':')
            && raw_rest.as_bytes().get(1).is_some_and(|b| b.is_ascii_digit())
        {
            continue;
        }
        let Some(parsed) = parse_ref(head) else {
            continue;
        };
        if parsed.chapter.is_none() {
            continue;
        }
        if prose_guard {
            let fw_end = head
                .find(|c: char| !c.is_ascii_alphabetic())
                .unwrap_or(head.len());
            let fw = &head[..fw_end];
            if !fw.is_empty()
                && fw.bytes().all(|b| b.is_ascii_lowercase())
                && AMBIGUOUS_PROSE_BOOK_WORDS.contains(&fw)
                && !head.contains(':')
                && !head.contains('.')
            {
                continue;
            }
        }
        // Preserve `->` / `<->` arrows verbatim; strip single prose separators (`:`, `-`, `—`, `–`)
        let clean_rest = if raw_rest.starts_with("->") || raw_rest.starts_with("<->") {
            raw_rest
        } else {
            let stripped = raw_rest
                .strip_prefix(':')
                .or_else(|| raw_rest.strip_prefix('—'))
                .or_else(|| raw_rest.strip_prefix('–'))
                .or_else(|| {
                    raw_rest
                        .strip_prefix('-')
                        .filter(|after| after.starts_with(' ') || after.starts_with('\t'))
                })
                .unwrap_or(raw_rest);
            stripped.trim_start()
        };
        if clean_rest.is_empty() {
            continue;
        }
        return Some((parsed, clean_rest));
    }
    None
}

/// Splits trailing `#tag` tokens from free text so generated `note: #tag` is canonical `.leaf`.
pub(super) fn split_trailing_tags(text: &str) -> (String, String) {
    let mut parts: Vec<&str> = text.split_whitespace().collect();
    let mut tags: Vec<&str> = Vec::new();
    while let Some(&last) = parts.last() {
        if last.len() >= 2
            && last.starts_with('#')
            && last[1..]
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
        {
            tags.push(parts.pop().unwrap());
        } else {
            break;
        }
    }
    tags.reverse();
    let body = if parts.is_empty() {
        text.trim().to_string()
    } else {
        parts.join(" ")
    };
    let tag_suffix = if tags.is_empty() {
        String::new()
    } else {
        format!(" {}", tags.join(" "))
    };
    (body, tag_suffix)
}

/// Formats a prose note body, swapping a trailing grab-bcv ref (e.g. `Echoes Mat 6:33`) to `[[REF]]`.
pub(super) fn format_prose_with_inline_ref(text: &str) -> (String, Option<ParsedRef>) {
    if let Some((start_byte, parsed)) = detect_trailing_grab_bcv(text) {
        let mut out = String::with_capacity(text.len() + 8);
        out.push_str(&text[..start_byte]);
        out.push_str("[[");
        out.push_str(&parsed.canonical);
        out.push_str("]]");
        return (out, Some(parsed));
    }
    (text.to_string(), None)
}

/// Builds an expandable Scripture quote IntelliSense item (`“<verse text>” ([[REF]]) `)
/// when the reference resolves to 1..=6 verses whose text is present in `provider.verse_texts`.
pub(super) fn build_passage_quote_item(
    canonical: &str,
    replace_start_u16: usize,
    replace_end_u16: usize,
    provider: &IntelliSenseProvider,
    in_double_quote: bool,
) -> Option<IntelliSenseItem> {
    let verses = expand_ref_to_verses(canonical);
    if verses.is_empty() || verses.len() > 6 {
        return None;
    }
    let mut parts: Vec<&str> = Vec::with_capacity(verses.len());
    for v in &verses {
        if let Some(txt) = provider.verse_texts.get(v) {
            let t = txt.trim();
            if !t.is_empty() {
                parts.push(t);
            }
        }
    }
    // Require full verse coverage for ranges (or at least verse 1 if single verse)
    if parts.len() != verses.len() {
        return None;
    }
    let raw_quote = parts.join(" ");
    let clean_quote = if in_double_quote {
        raw_quote.replace('"', "'")
    } else {
        raw_quote
    };
    let human = human_ref_label(canonical);
    let tr = if provider.active_translation.is_empty() {
        "BSB"
    } else {
        provider.active_translation.as_str()
    };
    let insert = format!("“{}” ([[{}]]) ", clean_quote, canonical);
    let detail = format!("{} — \"{}\"", tr, truncate_text(&clean_quote, 44));
    Some(
        IntelliSenseItem::new(
            format!("Quote {}", human),
            insert,
            detail,
            "quote",
            replace_start_u16,
            replace_end_u16,
        )
        .with_chain(false),
    )
}

pub(super) fn grab_bcv_wikilink_result(
    parsed: &ParsedRef,
    replace_start_u16: usize,
    cursor_u16: usize,
    provider: &IntelliSenseProvider,
    in_double_quote: bool,
) -> IntelliSenseResult {
    let human = human_ref_label(&parsed.canonical);
    let label = format!("[[{}]]", parsed.canonical);
    let insert = format!("[[{}]] ", parsed.canonical);
    let mut items = vec![IntelliSenseItem::new(
        label,
        insert,
        format!("{} — swap to [[REF]] link", human),
        "ref",
        replace_start_u16,
        cursor_u16,
    )
    .with_chain(false)];
    if let Some(quote_item) =
        build_passage_quote_item(&parsed.canonical, replace_start_u16, cursor_u16, provider, in_double_quote)
    {
        items.push(quote_item);
    }
    IntelliSenseResult {
        context: "grab_bcv_link",
        label: format!("Inline link · {}", human),
        items,
        search_query: None,
    }
}

/// Appends an expandable `Quote <Ref>` item to wikilink (`[[...`) results when the typed ref
/// resolves to 1..=6 verses with available verse text, replacing from `[[` through any `]]`.
pub(super) fn maybe_insert_wikilink_quote(
    items: &mut Vec<IntelliSenseItem>,
    after_wl: &str,
    wl_start_u16: usize,
    cursor_u16: usize,
    line_suffix: &str,
    provider: &IntelliSenseProvider,
    in_double_quote: bool,
) {
    let Some(parsed) = parse_ref(after_wl.trim()) else {
        return;
    };
    if parsed.verse_start.is_none() {
        return;
    }
    let rep_end = if line_suffix.starts_with("]] ") {
        cursor_u16 + 3
    } else if line_suffix.starts_with("]]") {
        cursor_u16 + 2
    } else {
        cursor_u16
    };
    if let Some(quote_item) =
        build_passage_quote_item(&parsed.canonical, wl_start_u16, rep_end, provider, in_double_quote)
    {
        let insert_at = if items.is_empty() { 0 } else { 1 };
        items.insert(insert_at, quote_item);
        items.truncate(8);
    }
}

pub(super) fn grab_bcv_anchor_result(
    parsed: &ParsedRef,
    line_start_u16: usize,
    cursor_u16: usize,
    provider: &IntelliSenseProvider,
) -> IntelliSenseResult {
    let human = human_ref_label(&parsed.canonical);
    let mut items: Vec<IntelliSenseItem> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();

    seen.insert(parsed.canonical.clone());
    items.push(
        IntelliSenseItem::new(
            format!("@{}", parsed.canonical),
            format!("@{}\n  ", parsed.canonical),
            format!("{} — swap to @REF block", human),
            "sigil",
            line_start_u16,
            cursor_u16,
        )
        .with_chain(true),
    );

    if parsed.verse_start.is_none() {
        items.push(
            IntelliSenseItem::new(
                format!("@{}.", parsed.canonical),
                format!("@{}.", parsed.canonical),
                format!("Pin a verse in {}", human),
                "ref",
                line_start_u16,
                cursor_u16,
            )
            .with_chain(true),
        );

        let chap_dot = format!("{}.", parsed.canonical);
        for sec in &provider.sections {
            if sec.ref_str.starts_with(&chap_dot) && seen.insert(sec.ref_str.clone()) {
                items.push(
                    IntelliSenseItem::new(
                        format!("@{}", sec.ref_str),
                        format!("@{}\n  ", sec.ref_str),
                        format!("{} · {}", sec.title, human_ref_label(&sec.ref_str)),
                        "ref",
                        line_start_u16,
                        cursor_u16,
                    )
                    .with_chain(true),
                );
                if items.len() >= 6 {
                    break;
                }
            }
        }
        if let Some(key_v) = provider.key_verses.get(&parsed.canonical) {
            if seen.insert(key_v.clone()) && items.len() < 7 {
                let detail = match provider.verse_texts.get(key_v) {
                    Some(txt) => format!("Key verse · \"{}\"", truncate_text(txt, 38)),
                    None => format!("Key verse · {}", human_ref_label(key_v)),
                };
                items.push(
                    IntelliSenseItem::new(
                        format!("@{}", key_v),
                        format!("@{}\n  ", key_v),
                        detail,
                        "ref",
                        line_start_u16,
                        cursor_u16,
                    )
                    .with_chain(true),
                );
            }
        }
        let first_v = format!("{}.1", parsed.canonical);
        if seen.insert(first_v.clone()) && items.len() < 8 {
            let detail = match provider.verse_texts.get(&first_v) {
                Some(txt) => format!("\"{}\"", truncate_text(txt, 48)),
                None => format!("{} 1", human),
            };
            items.push(
                IntelliSenseItem::new(
                    format!("@{}", first_v),
                    format!("@{}\n  ", first_v),
                    detail,
                    "ref",
                    line_start_u16,
                    cursor_u16,
                )
                .with_chain(true),
            );
        }
    }

    IntelliSenseResult {
        context: "grab_bcv_anchor",
        label: format!("Passage anchor · {}", human),
        items,
        search_query: None,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum RefMode {
    Anchor,
    Xref,
    Chain,
    Scope,
    Wikilink,
}

#[derive(Debug, Clone, Default)]
pub(super) struct XrefContext<'a> {
    pub anchor: Option<&'a str>,
    pub doc_source: &'a str,
    pub line_prefix: &'a str,
    pub skip_line_idx: Option<usize>,
    pub manual: bool,
}

const XREF_STOPWORDS: &[&str] = &[
    "that", "with", "from", "they", "them", "this", "will", "have", "were", "been", "said",
    "unto", "thou", "thee", "shall", "your", "their", "into", "upon", "also", "then", "when",
    "what", "which", "there", "because", "therefore", "against", "through", "before", "after",
    "about", "every", "other", "those", "these", "would", "could", "should", "being", "where",
    "while", "things", "thing", "come", "came", "made", "make", "give", "gave", "know", "knew",
    "take", "took", "over", "under", "again", "more", "than", "very", "much", "many", "even",
    "just", "only", "still", "like", "such", "some", "each", "both", "same", "does", "done",
    "must", "here", "does", "ours", "self", "mine", "whom", "whose", "went", "goes", "going",
    "says", "saying", "spoke", "speak", "tell", "told", "look", "seen", "good", "great",
    "people", "away", "down", "back", "well", "into", "ourselves", "themselves", "himself",
    "herself", "itself", "neither", "either", "nothing", "everything", "anything", "someone",
];

/// Lightweight deterministic English stemmer for zero-ML lexical overlap reranking.
fn stem_xref_word(raw: &str) -> Option<String> {
    let w: String = raw
        .chars()
        .filter(|c| c.is_ascii_alphabetic())
        .map(|c| c.to_ascii_lowercase())
        .collect();
    if w.len() < 4 || XREF_STOPWORDS.contains(&w.as_str()) {
        return None;
    }
    let mut s = w.as_str();
    for suf in [
        "ingly", "edly", "ness", "ment", "tion", "sion", "ious", "iety", "ity", "ous", "ful",
        "less", "able", "ible", "ing", "ies", "ied", "est", "ers", "er", "ed", "es", "ly", "s",
    ] {
        if let Some(stem) = s.strip_suffix(suf) {
            if stem.len() >= 4 {
                s = stem;
                break;
            }
        }
    }
    // Normalize trailing `e` after consonant (e.g. `forgive` / `forgiving` -> `forgiv`)
    if s.len() >= 5 && s.ends_with('e') {
        s = &s[..s.len() - 1];
    }
    // Fold `anxiet` -> `anxi` so `anxious` and `anxiety` collide cleanly
    if s == "anxiet" {
        s = "anxi";
    }
    if s.len() < 4 || XREF_STOPWORDS.contains(&s) {
        return None;
    }
    Some(s.to_string())
}

fn extract_xref_stems(text: &str, out: &mut HashSet<String>) {
    for tok in text.split(|c: char| !c.is_ascii_alphabetic()) {
        if let Some(st) = stem_xref_word(tok) {
            out.insert(st);
        }
    }
}

fn ref_book_and_chapter(canonical: &str) -> (&str, String) {
    let mut it = canonical.split('.');
    let bk = it.next().unwrap_or("");
    let ch = it.next().unwrap_or("");
    if ch.is_empty() {
        (bk, bk.to_string())
    } else {
        (bk, format!("{}.{}", bk, ch))
    }
}

fn refs_overlap(a: &str, b: &str) -> bool {
    a.eq_ignore_ascii_case(b) || ref_in_scope(a, b) || ref_in_scope(b, a)
}

fn integer_log2_scaled(v: i64) -> i32 {
    if v <= 0 {
        return 0;
    }
    let n = (v as u64).saturating_add(1);
    let msb = 63 - n.leading_zeros();
    let frac = if msb >= 4 {
        ((n >> (msb - 4)) & 0xF) as i32
    } else {
        ((n << (4 - msb)) & 0xF) as i32
    };
    (msb as i32) * 16 + frac
}

/// Extracts canonical refs from a `.leaf` `xref -> A, B [rel ...]` or `chain` line fragment.
fn extract_arrow_targets(fragment: &str, out: &mut Vec<String>) {
    let before_meta = find_first_unquoted_byte(fragment, b'[')
        .map(|i| &fragment[..i])
        .unwrap_or(fragment);
    for seg in before_meta.split(',') {
        let cleaned = seg
            .split('#')
            .next()
            .unwrap_or("")
            .trim();
        if cleaned.is_empty() {
            continue;
        }
        if let Some(p) = parse_ref(cleaned) {
            if p.chapter.is_some() {
                out.push(p.canonical);
            }
        }
    }
}

/// Extracts `[[REF]]` inline wikilink canonical refs from prose text.
fn extract_wikilink_refs(line: &str, out: &mut Vec<String>) {
    let mut rest = line;
    while let Some(pos) = rest.find("[[") {
        let after = &rest[pos + 2..];
        let Some(end) = after.find("]]") else {
            break;
        };
        let raw = after[..end].trim();
        if let Some(p) = parse_ref(raw) {
            if p.chapter.is_some() {
                out.push(p.canonical);
            }
        }
        rest = &after[end + 2..];
    }
}

/// Extracts `#tag` tokens (lowercased) from a `.leaf` line outside quotes.
fn extract_line_tags(line: &str, out: &mut HashSet<String>) {
    let bytes = line.as_bytes();
    let mut i = 0;
    let mut in_quote = false;
    while i < bytes.len() {
        let b = bytes[i];
        if b == b'"' && (i == 0 || bytes[i - 1] != b'\\') {
            in_quote = !in_quote;
            i += 1;
            continue;
        }
        if b == b'#' && !in_quote {
            let start = i;
            i += 1;
            while i < bytes.len()
                && (bytes[i].is_ascii_alphanumeric() || bytes[i] == b'_' || bytes[i] == b'-')
            {
                i += 1;
            }
            if i > start + 1 {
                out.insert(line[start..i].to_ascii_lowercase());
            }
            continue;
        }
        i += 1;
    }
}

/// Extracts the immediately preceding passage ref on a `chain` line (e.g. `GEN.3.15 -> ` -> `GEN.3.15`).
pub(super) fn extract_chain_prev_anchor(line_prefix: &str) -> Option<String> {
    let before_last_arrow = line_prefix.rfind("->").map(|p| &line_prefix[..p])?;
    let seg = before_last_arrow
        .rsplit("->")
        .next()
        .unwrap_or(before_last_arrow)
        .trim();
    parse_ref(seg).filter(|p| p.chapter.is_some()).map(|p| p.canonical)
}

#[derive(Default)]
struct DocBlockInfo {
    canonical: String,
    has_study: bool,
    tags: HashSet<String>,
    links: Vec<String>,
}

#[derive(Default)]
struct XrefDocSignals {
    already_linked: Vec<String>,
    prev_comma_target: Option<String>,
    anchor_tags: HashSet<String>,
    anchor_note_terms: HashSet<String>,
    anchor_verse_terms: HashSet<String>,
    other_blocks: Vec<DocBlockInfo>,
}

fn collect_xref_doc_signals(
    ctx: &XrefContext<'_>,
    mode: RefMode,
    provider: &IntelliSenseProvider,
) -> XrefDocSignals {
    let mut sig = XrefDocSignals::default();
    let anchor = ctx.anchor.filter(|s| !s.is_empty());

    // 1. Targets already typed earlier on the active line (before cursor)
    if mode == RefMode::Chain {
        // Every completed hop before the final `->` on a chain line is excluded from cycling
        if let Some(last_arrow) = ctx.line_prefix.rfind("->") {
            for hop in ctx.line_prefix[..last_arrow].split("->") {
                if let Some(p) = parse_ref(hop.trim()) {
                    if p.chapter.is_some() {
                        sig.already_linked.push(p.canonical);
                    }
                }
            }
        }
    } else if mode == RefMode::Xref {
        let arrow_end = ctx
            .line_prefix
            .rfind("<->")
            .map(|p| p + 3)
            .or_else(|| ctx.line_prefix.rfind("->").map(|p| p + 2));
        if let Some(ae) = arrow_end {
            let after_arrow = &ctx.line_prefix[ae..];
            if let Some(last_comma) = after_arrow.rfind(',') {
                let completed_prefix = &after_arrow[..last_comma];
                let mut before_comma: Vec<String> = Vec::new();
                extract_arrow_targets(completed_prefix, &mut before_comma);
                sig.prev_comma_target = before_comma.last().cloned();
                sig.already_linked.extend(before_comma);
            }
        }
    }

    // 2. Single-pass O(N) scan of the `.leaf` document for block tags, notes, backlinks & existing xrefs
    let mut blocks: HashMap<String, usize> = HashMap::new();
    let mut current_block: Option<String> = None;
    let mut open_note_indent: Option<usize> = None;
    let mut draft_fence: Option<(usize, usize)> = None;

    for (line_idx, line) in ctx.doc_source.lines().enumerate() {
        if let Some((open_indent, min_colons)) = draft_fence {
            if crate::parser::is_draft_fence_close_with(line, open_indent, min_colons) {
                draft_fence = None;
            }
            continue;
        }
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with("//") {
            continue;
        }
        let indent = line.len() - line.trim_start().len();
        if let Some(ni) = open_note_indent {
            if indent <= ni {
                open_note_indent = None;
            }
        }
        if let Some((open_indent, colons, _)) = crate::parser::draft_fence_open(line) {
            draft_fence = Some((open_indent, colons));
            current_block = None;
            open_note_indent = None;
            continue;
        }
        if indent == 0 {
            if let Some(rest) = trimmed.strip_prefix('@') {
                let raw_ref = rest.split(" #").next().unwrap_or(rest).trim();
                let canon = parse_ref(raw_ref)
                    .filter(|p| p.chapter.is_some())
                    .map(|p| p.canonical);
                current_block = canon.clone();
                if let Some(ref c) = canon {
                    let is_anchor = anchor.is_some_and(|a| refs_overlap(c, a));
                    if is_anchor {
                        extract_line_tags(trimmed, &mut sig.anchor_tags);
                    } else {
                        let idx = *blocks.entry(c.clone()).or_insert_with(|| {
                            sig.other_blocks.push(DocBlockInfo {
                                canonical: c.clone(),
                                ..Default::default()
                            });
                            sig.other_blocks.len() - 1
                        });
                        extract_line_tags(trimmed, &mut sig.other_blocks[idx].tags);
                    }
                }
                continue;
            }
            if trimmed.starts_with("rule ")
                || trimmed == "rule"
                || trimmed.starts_with("chain ")
                || trimmed == "chain"
            {
                current_block = None;
                continue;
            }
        }

        let Some(ref blk_ref) = current_block else {
            continue;
        };
        let is_anchor = anchor.is_some_and(|a| refs_overlap(blk_ref, a));
        let skip_this_line = ctx.skip_line_idx == Some(line_idx);

        if is_anchor {
            extract_line_tags(trimmed, &mut sig.anchor_tags);
            if !skip_this_line {
                if let Some(after_arrow) = trimmed
                    .strip_prefix("xref")
                    .and_then(|r| {
                        r.find("<->")
                            .map(|p| &r[p + 3..])
                            .or_else(|| r.find("->").map(|p| &r[p + 2..]))
                    })
                {
                    extract_arrow_targets(after_arrow, &mut sig.already_linked);
                }
            }
            if trimmed == "note:" || trimmed.starts_with("note: ") {
                open_note_indent = Some(indent);
            } else if open_note_indent.is_some() {
                extract_xref_stems(trimmed, &mut sig.anchor_note_terms);
            } else if let Some(after_note) = trimmed.strip_prefix("note \"") {
                let body = after_note.split('"').next().unwrap_or(after_note);
                extract_xref_stems(body, &mut sig.anchor_note_terms);
            } else if trimmed.starts_with("mark ") {
                if let Some(q1) = trimmed.find('"') {
                    let after = &trimmed[q1 + 1..];
                    if let Some(q2) = after.find('"') {
                        extract_xref_stems(&after[..q2], &mut sig.anchor_note_terms);
                    }
                }
            }
        } else {
            let idx = *blocks.entry(blk_ref.clone()).or_insert_with(|| {
                sig.other_blocks.push(DocBlockInfo {
                    canonical: blk_ref.clone(),
                    ..Default::default()
                });
                sig.other_blocks.len() - 1
            });
            let info = &mut sig.other_blocks[idx];
            if trimmed == "note:" || trimmed.starts_with("note: ") {
                open_note_indent = Some(indent);
                info.has_study = true;
                extract_line_tags(trimmed, &mut info.tags);
            } else if open_note_indent.is_some() {
                info.has_study = true;
                extract_wikilink_refs(trimmed, &mut info.links);
            } else if trimmed.starts_with("note ") || trimmed.starts_with("mark ") {
                info.has_study = true;
                extract_line_tags(trimmed, &mut info.tags);
                extract_wikilink_refs(trimmed, &mut info.links);
            } else if let Some(after_arrow) = trimmed
                .strip_prefix("xref")
                .and_then(|r| {
                    r.find("<->")
                        .map(|p| &r[p + 3..])
                        .or_else(|| r.find("->").map(|p| &r[p + 2..]))
                })
            {
                info.has_study = true;
                extract_line_tags(trimmed, &mut info.tags);
                extract_arrow_targets(after_arrow, &mut info.links);
            }
            // Note: `read ...` lines deliberately do NOT set `has_study = true` so reading-plan logs never pollute xrefs.
        }
    }

    // Add anchor's `#tags` (minus `#`) into `anchor_note_terms` so tag stems boost matching candidate verses too!
    for t in &sig.anchor_tags {
        extract_xref_stems(t.trim_start_matches('#'), &mut sig.anchor_note_terms);
    }

    // 3. Extract lexical stems from the active anchor passage's verse text(s)
    if let Some(ref vt) = provider.verse_text {
        extract_xref_stems(vt, &mut sig.anchor_verse_terms);
    }
    if let Some(a) = anchor {
        for vr in expand_ref_to_verses(a).into_iter().take(6) {
            if let Some(txt) = provider.verse_texts.get(&vr) {
                extract_xref_stems(txt, &mut sig.anchor_verse_terms);
            }
        }
    }

    sig
}

struct RankedXrefCand {
    canonical: String,
    chapter_key: String,
    book_code: String,
    votes: i64,
    verse_hits: u16,
    is_curated_echo: bool,
    is_backlink: bool,
    is_studied: bool,
    is_co_linked: bool,
    shared_tags: Vec<String>,
    provider_source: String,
    base_score: i32,
}

fn candidate_verse_snippet<'a>(canonical: &str, provider: &'a IntelliSenseProvider) -> Option<&'a str> {
    let first_v = canonical.split('-').next().unwrap_or(canonical);
    provider.verse_texts.get(first_v).map(String::as_str)
}

fn matches_xref_candidate_query(
    cand: &RankedXrefCand,
    q: &str,
) -> bool {
    if q.is_empty() {
        return true;
    }
    matches_ref_filter(&cand.canonical, q)
}

/// Multi-signal deterministic reranker for cross-references (TSK consensus + multi-verse range
/// coverage + personal `.leaf` backlinks/shared-tags/co-links + zero-ML lexical overlap +
/// cross-testament lift + greedy chapter-diversity deduplication).
fn rerank_xref_candidates(
    q: &str,
    mode: RefMode,
    ctx: Option<&XrefContext<'_>>,
    provider: &IntelliSenseProvider,
    limit: usize,
) -> Vec<(String, String)> {
    let default_ctx = XrefContext::default();
    let ctx = ctx.unwrap_or(&default_ctx);
    let anchor = ctx.anchor.filter(|s| !s.is_empty());
    let anchor_parsed = anchor.and_then(parse_ref);
    let anchor_is_chapter = anchor_parsed.as_ref().is_some_and(|p| p.chapter.is_some() && p.verse_start.is_none());
    let anchor_book = anchor_parsed.as_ref().map(|p| p.book.as_str());
    let anchor_chapter = anchor_parsed
        .as_ref()
        .and_then(|p| p.chapter.map(|c| format!("{}.{}", p.book, c)));
    let anchor_testament = anchor_book.and_then(lookup_book).map(|b| b.testament);

    let sig = collect_xref_doc_signals(ctx, mode, provider);

    // Build unified candidate list (Provider TSK/Echo + Personal `.leaf` workspace blocks)
    let mut cands: Vec<RankedXrefCand> = Vec::with_capacity(provider.xrefs.len() + 8);
    let mut by_canon: HashMap<String, usize> = HashMap::new();

    for x in &provider.xrefs {
        let canon = parse_ref(&x.ref_str)
            .map(|p| p.canonical)
            .unwrap_or_else(|| x.ref_str.clone());
        let (bk, ch) = ref_book_and_chapter(&canon);
        let book_code = bk.to_string();
        let is_echo = x.source == "OT/NT echo";
        let vh = x.verse_hits.max(1);
        if let Some(&idx) = by_canon.get(&canon) {
            let c = &mut cands[idx];
            c.votes = c.votes.max(x.votes);
            c.verse_hits = c.verse_hits.saturating_add(vh).min(16);
            c.is_curated_echo |= is_echo;
        } else {
            by_canon.insert(canon.clone(), cands.len());
            cands.push(RankedXrefCand {
                canonical: canon,
                chapter_key: ch,
                book_code,
                votes: x.votes,
                verse_hits: vh,
                is_curated_echo: is_echo,
                is_backlink: false,
                is_studied: false,
                is_co_linked: false,
                shared_tags: Vec::new(),
                provider_source: x.source.clone(),
                base_score: 0,
            });
        }
    }

    // Merge personal `.leaf` workspace signals (backlinks, co-tagged blocks, 2-hop co-links)
    let mut prev_target_links: HashSet<String> = HashSet::new();
    if let Some(ref prev_t) = sig.prev_comma_target {
        for b in &sig.other_blocks {
            if refs_overlap(&b.canonical, prev_t) {
                for l in &b.links {
                    prev_target_links.insert(l.clone());
                }
            }
        }
    }

    for b in &sig.other_blocks {
        if !b.has_study {
            continue;
        }
        let is_backlink = anchor.is_some_and(|a| b.links.iter().any(|l| refs_overlap(l, a)));
        let mut shared: Vec<String> = b
            .tags
            .iter()
            .filter(|t| sig.anchor_tags.contains(*t))
            .cloned()
            .collect();
        crate::sort::sort(&mut shared[..]);
        let is_co_linked = prev_target_links.iter().any(|l| refs_overlap(l, &b.canonical));

        if let Some(&idx) = by_canon.get(&b.canonical) {
            let c = &mut cands[idx];
            c.is_studied = true;
            c.is_backlink |= is_backlink;
            c.is_co_linked |= is_co_linked;
            if c.shared_tags.is_empty() {
                c.shared_tags = shared;
            }
        } else if is_backlink || !shared.is_empty() || is_co_linked {
            let (bk, ch) = ref_book_and_chapter(&b.canonical);
            by_canon.insert(b.canonical.clone(), cands.len());
            cands.push(RankedXrefCand {
                canonical: b.canonical.clone(),
                chapter_key: ch,
                book_code: bk.to_string(),
                votes: 0,
                verse_hits: 0,
                is_curated_echo: false,
                is_backlink,
                is_studied: true,
                is_co_linked,
                shared_tags: shared,
                provider_source: String::new(),
                base_score: 0,
            });
        }
    }

    // Also promote 2-hop co-linked targets even if they don't have their own block yet
    for co_ref in &prev_target_links {
        if let Some(&idx) = by_canon.get(co_ref) {
            cands[idx].is_co_linked = true;
        } else {
            let (bk, ch) = ref_book_and_chapter(co_ref);
            by_canon.insert(co_ref.clone(), cands.len());
            cands.push(RankedXrefCand {
                canonical: co_ref.clone(),
                chapter_key: ch,
                book_code: bk.to_string(),
                votes: 0,
                verse_hits: 0,
                is_curated_echo: false,
                is_backlink: false,
                is_studied: false,
                is_co_linked: true,
                shared_tags: Vec::new(),
                provider_source: String::new(),
                base_score: 0,
            });
        }
    }

    // Hard exclusions: drop self-scope refs and already-linked targets (including sub-verse overlap!)
    cands.retain(|c| {
        if let Some(a) = anchor {
            if refs_overlap(&c.canonical, a) {
                return false;
            }
        }
        if sig.already_linked.iter().any(|ex| refs_overlap(&c.canonical, ex)) {
            return false;
        }
        true
    });

    // Subsumption merge: if one non-personal TSK range strictly contains another TSK verse in the
    // same chapter (e.g. `LUK.12.22-31` and `LUK.12.31` for `@MAT.6.25-34`), keep the broader parallel
    // passage with max votes + combined verse_hits instead of showing redundant overlap!
    let mut dropped = vec![false; cands.len()];
    for i in 0..cands.len() {
        if dropped[i] || !cands[i].canonical.contains('-') {
            continue;
        }
        for j in 0..cands.len() {
            if i == j || dropped[j] {
                continue;
            }
            // Don't swallow a user's explicit personal backlink/co-tagged note block
            if cands[j].is_backlink || !cands[j].shared_tags.is_empty() {
                continue;
            }
            if cands[i].chapter_key == cands[j].chapter_key
                && ref_in_scope(&cands[j].canonical, &cands[i].canonical)
                && cands[j].canonical != cands[i].canonical
            {
                cands[i].votes = cands[i].votes.max(cands[j].votes);
                cands[i].verse_hits = cands[i].verse_hits.saturating_add(cands[j].verse_hits).min(16);
                cands[i].is_curated_echo |= cands[j].is_curated_echo;
                cands[i].is_studied |= cands[j].is_studied;
                cands[i].is_co_linked |= cands[j].is_co_linked;
                dropped[j] = true;
            }
        }
    }
    let mut keep_idx = 0usize;
    cands.retain(|_| {
        let keep = !dropped[keep_idx];
        keep_idx += 1;
        keep
    });

    // Query filter + deterministic multi-signal scoring
    let mut scored: Vec<RankedXrefCand> = Vec::with_capacity(cands.len());
    let mut cand_stems: HashSet<String> = HashSet::new();

    for mut c in cands {
        if !matches_xref_candidate_query(&c, q) {
            continue;
        }

        let mut score: i32 = 0;

        // 1. Log-scaled TSK consensus votes + multi-verse anchor coverage
        if c.votes > 0 {
            score += (integer_log2_scaled(c.votes) * 10) / 8;
        }
        if c.verse_hits > 1 {
            score += ((c.verse_hits.saturating_sub(1).min(4)) as i32) * 22;
        }

        // 2. Curated OT/NT echo & cross-testament bridge lift
        if c.is_curated_echo {
            score += if anchor_is_chapter { 220 } else { 90 };
        } else if c.provider_source == "Cross-testament" {
            score += if anchor_is_chapter { 130 } else { 75 };
        } else if let (Some(a_test), Some(c_bk)) = (anchor_testament, lookup_book(&c.book_code)) {
            if a_test != c_bk.testament {
                score += 18;
            }
        }

        // 3. Personal `.leaf` workspace graph boosts
        if c.is_backlink {
            score += 155;
        }
        if !c.shared_tags.is_empty() {
            score += (c.shared_tags.len().min(3) as i32) * 48;
        }
        if c.is_co_linked {
            score += 45;
        }
        if c.is_studied {
            score += 24;
        }

        // 4. Zero-ML lexical overlap with active block's notes/quotes/tags and anchor verse text
        if let Some(txt) = candidate_verse_snippet(&c.canonical, provider) {
            if !sig.anchor_note_terms.is_empty() || !sig.anchor_verse_terms.is_empty() {
                cand_stems.clear();
                extract_xref_stems(txt, &mut cand_stems);
                if !sig.anchor_note_terms.is_empty() {
                    let note_overlap = cand_stems
                        .iter()
                        .filter(|s| sig.anchor_note_terms.contains(*s))
                        .count();
                    score += ((note_overlap as i32) * 28).min(96);
                }
                if !sig.anchor_verse_terms.is_empty() {
                    let verse_overlap = cand_stems
                        .iter()
                        .filter(|s| sig.anchor_verse_terms.contains(*s))
                        .count();
                    score += ((verse_overlap as i32) * 12).min(48);
                }
            }
        }

        // 5. Same-chapter de-crowding (when user hasn't typed a filter query)
        if q.is_empty() {
            if let Some(ref a_ch) = anchor_chapter {
                if &c.chapter_key == a_ch {
                    score -= 35;
                }
            }
        } else if c.canonical.to_ascii_lowercase().starts_with(q) {
            score += 40;
        }

        c.base_score = score;
        scored.push(c);
    }

    if scored.is_empty() {
        return Vec::new();
    }

    // Greedy MMR-lite chapter-diversity reranking (spread witnesses across distinct chapters when q is empty)
    let mut picked: Vec<RankedXrefCand> = Vec::with_capacity(limit.min(scored.len()));
    let mut used = vec![false; scored.len()];
    let mut chap_counts: HashMap<String, i32> = HashMap::new();
    let mut book_counts: HashMap<String, i32> = HashMap::new();

    let take_n = limit.min(scored.len());
    for _ in 0..take_n {
        let mut best_idx: Option<usize> = None;
        let mut best_eff = i32::MIN;
        for (i, c) in scored.iter().enumerate() {
            if used[i] {
                continue;
            }
            let diversity_penalty = if q.is_empty() {
                let cc = chap_counts.get(&c.chapter_key).copied().unwrap_or(0);
                let bc = book_counts.get(&c.book_code).copied().unwrap_or(0);
                cc * 55 + bc * 12
            } else {
                0
            };
            let eff = c.base_score - diversity_penalty;
            let better = match best_idx {
                None => true,
                Some(bi) => {
                    eff > best_eff
                        || (eff == best_eff
                            && (c.votes > scored[bi].votes
                                || (c.votes == scored[bi].votes
                                    && c.canonical < scored[bi].canonical)))
                }
            };
            if better {
                best_eff = eff;
                best_idx = Some(i);
            }
        }
        let Some(bi) = best_idx else {
            break;
        };
        used[bi] = true;
        *chap_counts.entry(scored[bi].chapter_key.clone()).or_insert(0) += 1;
        *book_counts.entry(scored[bi].book_code.clone()).or_insert(0) += 1;
        picked.push(RankedXrefCand {
            canonical: scored[bi].canonical.clone(),
            chapter_key: scored[bi].chapter_key.clone(),
            book_code: scored[bi].book_code.clone(),
            votes: scored[bi].votes,
            verse_hits: scored[bi].verse_hits,
            is_curated_echo: scored[bi].is_curated_echo,
            is_backlink: scored[bi].is_backlink,
            is_studied: scored[bi].is_studied,
            is_co_linked: scored[bi].is_co_linked,
            shared_tags: scored[bi].shared_tags.clone(),
            provider_source: scored[bi].provider_source.clone(),
            base_score: scored[bi].base_score,
        });
    }

    picked
        .into_iter()
        .map(|c| {
            let label = human_ref_label(&c.canonical);
            let src_tag = if c.is_backlink {
                "Backlink".to_string()
            } else if !c.shared_tags.is_empty() {
                format!("Your notes · {}", c.shared_tags[0])
            } else if c.is_co_linked {
                "Co-linked".to_string()
            } else if c.is_curated_echo {
                "OT/NT echo".to_string()
            } else if c.provider_source == "Cross-testament" {
                "OT/NT echo".to_string()
            } else if c.is_studied && c.votes > 0 {
                format!("Your notes · TSK {}", c.votes)
            } else if c.votes > 0 {
                format!("TSK · {}", c.votes)
            } else if !c.provider_source.is_empty() {
                c.provider_source.clone()
            } else {
                "TSK".to_string()
            };
            let detail = match candidate_verse_snippet(&c.canonical, provider) {
                Some(txt) => format!("{} ({}) — \"{}\"", label, src_tag, truncate_text(txt, 38)),
                None => format!("{} · {}", label, src_tag),
            };
            (c.canonical, detail)
        })
        .collect()
}

/// Returns top reranked cross-reference canonical labels for command previews (`xref ->`, `/xref`).
pub(super) fn top_reranked_xref_refs(
    anchor: Option<&str>,
    doc_source: &str,
    provider: &IntelliSenseProvider,
    limit: usize,
) -> Vec<String> {
    let ctx = XrefContext {
        anchor,
        doc_source,
        line_prefix: "",
        skip_line_idx: None,
        manual: false,
    };
    rerank_xref_candidates("", RefMode::Xref, Some(&ctx), provider, limit)
        .into_iter()
        .map(|(r, _)| r)
        .collect()
}

pub(super) fn matches_ref_filter(canonical: &str, q: &str) -> bool {
    if q.is_empty() {
        return true;
    }
    let low = q.trim().to_ascii_lowercase();
    if canonical.to_ascii_lowercase().starts_with(&low) {
        return true;
    }
    let label = human_ref_label(canonical).to_ascii_lowercase();
    if label.starts_with(&low) || label.contains(&low) {
        return true;
    }
    let code = canonical.split('.').next().unwrap_or("");
    if let Some(book) = lookup_book(code) {
        if book.aliases.iter().any(|a| a.starts_with(&low)) {
            return true;
        }
    }
    false
}

/// Splits `<book_prefix><sep><rest>` supporting aliases like `1 Cor`, `Song of Solomon`, `Rom`, `ROM`.
pub(super) fn split_progressive_ref(trimmed: &str) -> Option<(&str, &str)> {
    // Find first digit that starts the chapter number (not leading 1/2/3 book ordinal)
    let bytes = trimmed.as_bytes();
    let mut i = 0;
    if i < bytes.len() && matches!(bytes[i], b'1' | b'2' | b'3') {
        let mut j = i + 1;
        while j < bytes.len() && bytes[j] == b' ' {
            j += 1;
        }
        if j < bytes.len() && bytes[j].is_ascii_alphabetic() {
            i = j;
        }
    }
    while i < bytes.len() && (bytes[i].is_ascii_alphabetic() || bytes[i] == b' ') {
        // Stop at space if followed by a digit (chapter) or dot
        if bytes[i] == b' ' {
            let mut k = i + 1;
            while k < bytes.len() && bytes[k] == b' ' {
                k += 1;
            }
            if k < bytes.len() && (bytes[k].is_ascii_digit() || bytes[k] == b'.') {
                return Some((trimmed[..i].trim(), trimmed[k..].trim_start_matches('.')));
            }
        }
        i += 1;
    }
    if i < bytes.len() && bytes[i] == b'.' {
        return Some((trimmed[..i].trim(), &trimmed[i + 1..]));
    }
    None
}

pub(super) fn push_ref_item(
    items: &mut Vec<IntelliSenseItem>,
    seen: &mut HashSet<String>,
    mode: RefMode,
    replace_start: usize,
    cursor: usize,
    suffix: &str,
    line_suffix: &str,
    canonical: String,
    detail: String,
    chain_override: Option<bool>,
) {
    if !seen.insert(canonical.clone()) {
        return;
    }
    let (insert_text, rep_end, caret_opt, auto_chain) = if mode == RefMode::Wikilink {
        if line_suffix.starts_with("]] ") {
            let caret = replace_start + canonical.encode_utf16().count() + 3;
            (canonical.clone(), cursor, Some(caret), false)
        } else if line_suffix.starts_with("]]") {
            (format!("{}]] ", canonical), cursor + 2, None, false)
        } else {
            (format!("{}]] ", canonical), cursor, None, false)
        }
    } else if mode == RefMode::Anchor && !canonical.ends_with('.') && line_suffix.trim().is_empty() {
        (format!("{}\n  ", canonical), cursor, None, true)
    } else {
        (format!("{}{}", canonical, suffix), cursor, None, false)
    };
    let mut item = IntelliSenseItem::new(
        canonical,
        insert_text,
        detail,
        "ref",
        replace_start,
        rep_end,
    )
    .with_chain(chain_override.unwrap_or(false) || auto_chain);
    if let Some(c) = caret_opt {
        item = item.with_caret_offset(c);
    }
    items.push(item);
}

pub(super) fn suggest_refs(
    raw_query: &str,
    replace_start: usize,
    cursor: usize,
    mode: RefMode,
    current_chapter: Option<&str>,
    provider: &IntelliSenseProvider,
    append_space: bool,
    line_suffix: &str,
    xref_ctx: Option<&XrefContext<'_>>,
) -> Vec<IntelliSenseItem> {
    let suffix = if append_space { " " } else { "" };
    let trimmed = raw_query.trim_start();
    let q = trimmed.to_ascii_lowercase();
    let mut items: Vec<IntelliSenseItem> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();

    macro_rules! add_ref {
        ($canon:expr, $detail:expr, $chain:expr) => {
            push_ref_item(
                &mut items,
                &mut seen,
                mode,
                replace_start,
                cursor,
                suffix,
                line_suffix,
                $canon,
                $detail,
                $chain,
            )
        };
    }

    // 1. Context-first reranked TSK / personal `.leaf` / OT-NT echo cross-references
    if matches!(mode, RefMode::Xref | RefMode::Chain | RefMode::Wikilink) {
        let limit = if q.is_empty() { 8 } else { 6 };
        for (canon, detail) in rerank_xref_candidates(&q, mode, xref_ctx, provider, limit) {
            add_ref!(canon, detail, Some(false));
        }
        // On empty query in Xref/Chain/Wikilink mode, never pad contextual suggestions with unrelated chapters.
        if q.is_empty() && !items.is_empty() {
            items.truncate(8);
            return items;
        }
    }

    // 2. Empty `@` anchor inside a chapter -> pericope sections + key verse + current chapter
    if mode == RefMode::Anchor && q.is_empty() {
        if let Some(chap) = current_chapter.filter(|c| !c.is_empty()) {
            let chap_prefix = format!("{}.", chap);
            for sec in &provider.sections {
                if sec.ref_str.starts_with(&chap_prefix) || sec.ref_str == chap {
                    add_ref!(
                        sec.ref_str.clone(),
                        format!("{} · {}", sec.title, human_ref_label(&sec.ref_str)),
                        Some(false)
                    );
                }
            }
            if let Some(key_v) = provider.key_verses.get(chap) {
                let detail = match provider.verse_texts.get(key_v) {
                    Some(txt) => format!("Key verse · \"{}\"", truncate_text(txt, 40)),
                    None => format!("Key verse · {}", human_ref_label(key_v)),
                };
                add_ref!(key_v.clone(), detail, Some(false));
            }
            if !items.is_empty() {
                items.truncate(8);
                return items;
            }
            // Fallback when no pericope provider data is loaded
            add_ref!(chap.to_string(), format!("{} (current chapter)", human_ref_label(chap)), Some(false));
            add_ref!(format!("{}.1", chap), format!("{} 1", human_ref_label(chap)), Some(false));
        }
    }

    // 3. Progressive book / chapter / verse / range completion
    if let Some((book_part, rest)) = split_progressive_ref(trimmed) {
        if let Some(book) = lookup_book(book_part) {
            let rest_clean = rest.trim();
            // 3a. Verse range: `8.1-` or `8:1-1`
            if let Some((before_dash, end_pref)) = rest_clean.split_once('-') {
                let sep_pos = before_dash.find(['.', ':']);
                if let Some(sp) = sep_pos {
                    let ch_str = before_dash[..sp].trim();
                    let sv_str = before_dash[sp + 1..].trim();
                    let end_pref = end_pref.trim();
                    if let (Ok(ch), Ok(start_v)) = (ch_str.parse::<u16>(), sv_str.parse::<u16>()) {
                        if ch >= 1 && ch <= book.chapters {
                            let max_v = eng_max_verse(book.code, ch).unwrap_or(176);
                            if start_v >= 1 && start_v <= max_v {
                                let chap_key = format!("{}.{}", book.code, ch);
                                let start_prefix = format!("{}.{}-", chap_key, start_v);
                                if !end_pref.is_empty() {
                                    if let Ok(exact_end) = end_pref.parse::<u16>() {
                                        if exact_end > start_v && exact_end <= max_v {
                                            let canon = format!("{}.{}-{}", chap_key, start_v, exact_end);
                                            let lbl = human_ref_label(&canon);
                                            add_ref!(canon, lbl, Some(false));
                                        }
                                    }
                                }
                                for sec in &provider.sections {
                                    if let Some(end_s) = sec.ref_str.strip_prefix(&start_prefix) {
                                        if end_s.chars().all(|c| c.is_ascii_digit())
                                            && (end_pref.is_empty() || end_s.starts_with(end_pref))
                                        {
                                            add_ref!(
                                                sec.ref_str.clone(),
                                                format!("{} · {}", sec.title, human_ref_label(&sec.ref_str)),
                                                Some(false)
                                            );
                                        }
                                    }
                                }
                                for end_v in (start_v + 1)..=max_v {
                                    if items.len() >= 8 {
                                        break;
                                    }
                                    let es = end_v.to_string();
                                    if !end_pref.is_empty() && !es.starts_with(end_pref) {
                                        continue;
                                    }
                                    let canon = format!("{}.{}-{}", chap_key, start_v, end_v);
                                    let lbl = human_ref_label(&canon);
                                    add_ref!(canon, lbl, Some(false));
                                }
                                if !items.is_empty() {
                                    items.truncate(8);
                                    return items;
                                }
                            }
                        }
                    }
                }
            }

            // 3b. Verse in chapter: `8.`, `8.1`, `8:`, `8:1`
            if let Some(sp) = rest_clean.find(['.', ':']) {
                let ch_str = rest_clean[..sp].trim();
                let v_pref = rest_clean[sp + 1..].trim();
                if v_pref.chars().all(|c| c.is_ascii_digit()) {
                    if let Ok(ch) = ch_str.parse::<u16>() {
                        if ch >= 1 && ch <= book.chapters {
                            let chap_key = format!("{}.{}", book.code, ch);
                            let chap_dot = format!("{}.", chap_key);
                            let max_v = eng_max_verse(book.code, ch).unwrap_or(176);
                            if !v_pref.is_empty() {
                                if let Ok(exact_v) = v_pref.parse::<u16>() {
                                    if exact_v >= 1 && exact_v <= max_v {
                                        let canon = format!("{}.{}", chap_key, exact_v);
                                        let detail = match provider.verse_texts.get(&canon) {
                                            Some(txt) => format!("\"{}\"", truncate_text(txt, 48)),
                                            None => format!("{} (of {})", human_ref_label(&canon), max_v),
                                        };
                                        add_ref!(canon, detail, Some(false));
                                    }
                                }
                            }
                            for sec in &provider.sections {
                                if let Some(v_part) = sec.ref_str.strip_prefix(&chap_dot) {
                                    let sec_start = v_part.split('-').next().unwrap_or("");
                                    if v_pref.is_empty() || sec_start.starts_with(v_pref) {
                                        add_ref!(
                                            sec.ref_str.clone(),
                                            format!("{} · {}", sec.title, human_ref_label(&sec.ref_str)),
                                            Some(false)
                                        );
                                    }
                                    if items.len() >= 4 {
                                        break;
                                    }
                                }
                            }
                            for v in 1..=max_v {
                                if items.len() >= 8 {
                                    break;
                                }
                                let vs = v.to_string();
                                if !v_pref.is_empty() && !vs.starts_with(v_pref) {
                                    continue;
                                }
                                let canon = format!("{}.{}", chap_key, v);
                                let detail = match provider.verse_texts.get(&canon) {
                                    Some(txt) => format!("\"{}\"", truncate_text(txt, 48)),
                                    None => format!("{} (of {})", human_ref_label(&canon), max_v),
                                };
                                add_ref!(canon, detail, Some(false));
                            }
                            if !items.is_empty() {
                                items.truncate(8);
                                return items;
                            }
                        }
                    }
                }
            }

            // 3c. Chapter in book: `ROM.`, `ROM.8`, `Rom 8`, `Haggai 1`
            if rest_clean.chars().all(|c| c.is_ascii_digit()) {
                let ch_pref = rest_clean;
                if let Ok(exact_ch) = ch_pref.parse::<u16>() {
                    if exact_ch >= 1 && exact_ch <= book.chapters {
                        let chap_key = format!("{}.{}", book.code, exact_ch);
                        if mode == RefMode::Anchor {
                            let max_v = eng_max_verse(book.code, exact_ch).unwrap_or(0);
                            add_ref!(
                                chap_key.clone(),
                                format!("{} {} ({} vv.) · whole chapter", book.name, exact_ch, max_v),
                                Some(false)
                            );
                        }
                        let chap_dot = format!("{}.", chap_key);
                        for sec in &provider.sections {
                            if sec.ref_str.starts_with(&chap_dot) {
                                add_ref!(
                                    sec.ref_str.clone(),
                                    format!("{} · {}", sec.title, human_ref_label(&sec.ref_str)),
                                    Some(false)
                                );
                                if items.len() >= 4 {
                                    break;
                                }
                            }
                        }
                        if let Some(key_v) = provider.key_verses.get(&chap_key) {
                            let detail = match provider.verse_texts.get(key_v) {
                                Some(txt) => format!("Key verse · \"{}\"", truncate_text(txt, 38)),
                                None => format!("Key verse · {}", human_ref_label(key_v)),
                            };
                            add_ref!(key_v.clone(), detail, Some(false));
                        }
                        let first_canon = format!("{}.1", chap_key);
                        let first_detail = match provider.verse_texts.get(&first_canon) {
                            Some(txt) => format!("\"{}\"", truncate_text(txt, 48)),
                            None => format!("{} {}:1", book.name, exact_ch),
                        };
                        add_ref!(first_canon, first_detail, Some(false));
                    }
                }
                for ch in 1..=book.chapters {
                    if items.len() >= 8 {
                        break;
                    }
                    let cs = ch.to_string();
                    if !ch_pref.is_empty() && !cs.starts_with(ch_pref) {
                        continue;
                    }
                    let chap_key = format!("{}.{}", book.code, ch);
                    let max_v = eng_max_verse(book.code, ch).unwrap_or(0);
                    let canon = if mode == RefMode::Scope {
                        chap_key
                    } else {
                        format!("{}.1", chap_key)
                    };
                    add_ref!(canon, format!("{} ch. {} ({} vv.)", book.name, ch, max_v), Some(false));
                }
                if !items.is_empty() {
                    items.truncate(8);
                    return items;
                }
            }
        }
    }

    // 3d-0. Exact book-level anchor (e.g. `@ROM` or `@Romans`) ranked first so Enter preserves `@ROM`
    if mode == RefMode::Anchor && !q.is_empty() {
        if let Some(b) = lookup_book(trimmed) {
            if b.code.eq_ignore_ascii_case(trimmed) || b.name.eq_ignore_ascii_case(trimmed) {
                add_ref!(
                    b.code.to_string(),
                    format!("{} ({} · {} ch.) · whole book", b.name, b.testament, b.chapters),
                    Some(false)
                );
            }
        }
    }

    // 3d. Loaded chapters matching non-empty query (never dump GEN.1..GEN.8 on empty query!)
    if !q.is_empty() {
        for chap in &provider.loaded_chapters {
            if items.len() >= 8 {
                break;
            }
            let bk_code = chap.split('.').next().unwrap_or("");
            let ch_num = chap.split('.').nth(1).unwrap_or("");
            let book = lookup_book(bk_code);
            let hit = chap.to_ascii_lowercase().starts_with(&q)
                || book.is_some_and(|b| {
                    b.name.to_ascii_lowercase().starts_with(&q)
                        || b.code.to_ascii_lowercase().starts_with(&q)
                        || b.aliases.iter().any(|a| a.starts_with(&q))
                });
            if !hit {
                continue;
            }
            let chap_dot = format!("{}.", chap);
            if let Some(sec) = provider.sections.iter().find(|s| s.ref_str.starts_with(&chap_dot)) {
                if items.len() < 7 {
                    add_ref!(
                        sec.ref_str.clone(),
                        format!("{} · {}", sec.title, human_ref_label(&sec.ref_str)),
                        Some(false)
                    );
                }
            }
            let canon = if mode == RefMode::Scope {
                chap.clone()
            } else {
                format!("{}.1", chap)
            };
            add_ref!(
                canon,
                format!("{} ch. {}", book.map(|b| b.name).unwrap_or(chap), ch_num),
                Some(false)
            );
        }
    }

    // 3e. All 85 canonical books matching code, name, or grab-bcv alias
    if !q.is_empty() {
        for b in BOOKS {
            if items.len() >= 8 {
                break;
            }
            let hit = b.code.to_ascii_lowercase().starts_with(&q)
                || b.name.to_ascii_lowercase().starts_with(&q)
                || b.aliases.iter().any(|a| a.starts_with(&q));
            if hit && !items.iter().any(|x| x.label.starts_with(&format!("{}.", b.code))) {
                let canon = if mode == RefMode::Scope {
                    b.code.to_string()
                } else {
                    format!("{}.1.1", b.code)
                };
                if canon == b.code && items.iter().any(|x| x.label == b.code) {
                    continue;
                }
                add_ref!(
                    canon,
                    format!("{} ({} · {} ch.)", b.name, b.testament, b.chapters),
                    Some(false)
                );
            }
        }
    } else if items.is_empty() {
        // On empty Xref/Chain with zero contextual matches, stay calm unless manually triggered (Ctrl+Space).
        // Explicit `[[` / `/link` wikilinks still offer book prefixes (`GEN.`, `PSA.`, ...) when no xrefs are loaded yet.
        let allow_popular = !matches!(mode, RefMode::Xref | RefMode::Chain)
            || xref_ctx.is_some_and(|c| c.manual);
        if allow_popular {
            for &code in POPULAR_BOOKS {
                if let Some(b) = lookup_book(code) {
                    let canon = if mode == RefMode::Scope {
                        b.code.to_string()
                    } else {
                        format!("{}.", b.code)
                    };
                    let chain = canon.ends_with('.');
                    add_ref!(canon, b.name.to_string(), Some(chain));
                }
                if items.len() >= 8 {
                    break;
                }
            }
        }
    }

    items.truncate(8);
    items
}

/// Returns `Some(cleaned_query)` when `raw_query` in a passage-ref slot (`[[...`,
/// `xref -> ...`, `chain`, `@...`) didn't match any Bible book/ref prefix and looks
/// like a Scripture word or paraphrase lookup (`>= 3` chars, contains letters, not a
/// malformed numeric ref like `ROM.999` or a finished ref followed by whitespace).
pub(super) fn extract_ref_search_query(raw_query: &str, mode: RefMode) -> Option<String> {
    if mode == RefMode::Scope {
        return None;
    }
    let trimmed = raw_query.trim();
    let char_count = trimmed.chars().count();
    if !(3..=140).contains(&char_count) {
        return None;
    }
    let alpha_count = trimmed.bytes().filter(|b| b.is_ascii_alphabetic()).count();
    if alpha_count < 2 {
        return None;
    }
    if trimmed.contains('[')
        || trimmed.contains(']')
        || trimmed.contains('@')
        || trimmed.contains('#')
        || trimmed.contains('"')
        || trimmed.contains("->")
        || trimmed.contains(';')
        || trimmed.contains("//")
    {
        return None;
    }
    // Don't fire Scripture search after an already-complete ref + trailing space (e.g. `xref -> ROM.8.1 `)
    if raw_query.ends_with(' ') && parse_ref(trimmed).is_some() {
        return None;
    }
    // Don't treat an out-of-bounds numeric ref typo (e.g. `ROM.999` or `GEN 1:999`) as prose search
    if let Some((book_part, rest)) = split_progressive_ref(trimmed) {
        if lookup_book(book_part).is_some()
            && !rest.is_empty()
            && rest
                .bytes()
                .all(|b| b.is_ascii_digit() || matches!(b, b'.' | b':' | b'-' | b' '))
        {
            return None;
        }
    }
    Some(trimmed.to_string())
}

/// Resolves passage references via `suggest_refs`, falling back to `provider.search_hits`
/// (and returning `Some(search_query)` for callers backed by off-thread search) when
/// `raw_query` is remembered Scripture words/paraphrase instead of a BCV prefix.
pub(super) fn suggest_refs_or_search(
    raw_query: &str,
    replace_start: usize,
    cursor: usize,
    mode: RefMode,
    current_chapter: Option<&str>,
    provider: &IntelliSenseProvider,
    append_space: bool,
    line_suffix: &str,
    xref_ctx: Option<&XrefContext<'_>>,
) -> (Vec<IntelliSenseItem>, Option<String>) {
    let items = suggest_refs(
        raw_query,
        replace_start,
        cursor,
        mode,
        current_chapter,
        provider,
        append_space,
        line_suffix,
        xref_ctx,
    );
    if !items.is_empty() {
        return (items, None);
    }
    let Some(search_q) = extract_ref_search_query(raw_query, mode) else {
        return (Vec::new(), None);
    };
    let suffix = if append_space { " " } else { "" };
    let mut search_items: Vec<IntelliSenseItem> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();

    // In Xref/Chain mode, exclude self-scope & already-linked search hits and lift TSK/known parallels
    let (anchor, already_linked): (Option<&str>, Vec<String>) = if matches!(mode, RefMode::Xref | RefMode::Chain) {
        if let Some(ctx) = xref_ctx {
            let sig = collect_xref_doc_signals(ctx, mode, provider);
            (ctx.anchor.filter(|s| !s.is_empty()), sig.already_linked)
        } else {
            (None, Vec::new())
        }
    } else {
        (None, Vec::new())
    };
    let tsk_refs: Vec<&str> = if matches!(mode, RefMode::Xref | RefMode::Chain) {
        provider.xrefs.iter().map(|x| x.ref_str.as_str()).collect()
    } else {
        Vec::new()
    };

    let mut ordered_hits: Vec<(usize, bool, String, &str)> = Vec::new();
    for (idx, hit) in provider.search_hits.iter().enumerate() {
        let Some(parsed) = parse_ref(&hit.ref_str) else {
            continue;
        };
        if let Some(a) = anchor {
            if refs_overlap(&parsed.canonical, a) {
                continue;
            }
        }
        if already_linked.iter().any(|ex| refs_overlap(&parsed.canonical, ex)) {
            continue;
        }
        let is_tsk = tsk_refs.iter().any(|t| refs_overlap(&parsed.canonical, t));
        ordered_hits.push((idx, is_tsk, parsed.canonical, hit.text.trim()));
    }
    if !tsk_refs.is_empty() {
        crate::sort::sort_by_key(&mut ordered_hits[..], |&(idx, is_tsk, _, _)| (!is_tsk, idx));
    }

    for (_, _, canonical, clean_text) in ordered_hits.into_iter().take(6) {
        let detail = if !clean_text.is_empty() {
            truncate_text(clean_text, 180)
        } else {
            human_ref_label(&canonical)
        };
        push_ref_item(
            &mut search_items,
            &mut seen,
            mode,
            replace_start,
            cursor,
            suffix,
            line_suffix,
            canonical,
            detail,
            Some(false),
        );
    }
    (search_items, Some(search_q))
}
