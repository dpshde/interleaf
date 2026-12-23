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

    // 1. Context-first TSK / OT-NT echo cross-references
    if matches!(mode, RefMode::Xref | RefMode::Chain | RefMode::Wikilink) {
        for x in &provider.xrefs {
            if !matches_ref_filter(&x.ref_str, &q) {
                continue;
            }
            let label = human_ref_label(&x.ref_str);
            let first_v = x.ref_str.split('-').next().unwrap_or(&x.ref_str);
            let src_tag = if x.source == "OT/NT echo" {
                "OT/NT echo".to_string()
            } else if x.votes > 0 {
                format!("TSK xref · {}", x.votes)
            } else if !x.source.is_empty() {
                x.source.clone()
            } else {
                "TSK xref".to_string()
            };
            let detail = match provider.verse_texts.get(first_v) {
                Some(txt) => format!("{} ({}) — \"{}\"", label, src_tag, truncate_text(txt, 34)),
                None => format!("{} · {}", label, src_tag),
            };
            add_ref!(x.ref_str.clone(), detail, Some(false));
            if items.len() >= 6 {
                break;
            }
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

    // 3d. Loaded chapters matching query
    for chap in &provider.loaded_chapters {
        if items.len() >= 8 {
            break;
        }
        let bk_code = chap.split('.').next().unwrap_or("");
        let ch_num = chap.split('.').nth(1).unwrap_or("");
        let book = lookup_book(bk_code);
        let hit = q.is_empty()
            || chap.to_ascii_lowercase().starts_with(&q)
            || book.is_some_and(|b| {
                b.name.to_ascii_lowercase().starts_with(&q)
                    || b.code.to_ascii_lowercase().starts_with(&q)
                    || b.aliases.iter().any(|a| a.starts_with(&q))
            });
        if !hit {
            continue;
        }
        if !q.is_empty() {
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
    for hit in provider.search_hits.iter().take(6) {
        let Some(parsed) = parse_ref(&hit.ref_str) else {
            continue;
        };
        let human = human_ref_label(&parsed.canonical);
        let detail = if !hit.text.trim().is_empty() {
            format!("{} — \"{}\"", human, truncate_text(&hit.text, 48))
        } else {
            human
        };
        push_ref_item(
            &mut search_items,
            &mut seen,
            mode,
            replace_start,
            cursor,
            suffix,
            line_suffix,
            parsed.canonical,
            detail,
            Some(false),
        );
    }
    (search_items, Some(search_q))
}
