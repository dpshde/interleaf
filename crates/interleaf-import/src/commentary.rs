//! Zero-dependency importers for public-domain & open-licensed Bible commentaries,
//! patristic databases, translation notes, and historic creeds/confessions.
//!
//! Supported formats (all emit canonical Part I `.leaf` validated against `interleaf-core`):
//! - `helloao`: Free Use Bible API (`bible.helloao.org`) commentary JSON (`complete.simple.json`,
//!   `complete.json`, or per-chapter `/api/c/{id}/{BOOK}/{CH}.json`) — covers 26 commentaries
//!   including Tyndale Open Study Notes, Geneva 1599, Calvin, Catena Aurea, Matthew Henry,
//!   Keil & Delitzsch, JFB, Clarke, Gill, Barnes, Luther, Lightfoot, QuotingPassages, and TSK.
//! - `creeds`: `NonlinearFruit/Creeds.json` (`Confession`, `Catechism`, `Canon`, `Creed`) —
//!   inverts Scripture proof-texts into `@REF` margin notes and multi-verse doctrinal `chain`s.
//! - `unfoldingword`: unfoldingWord Translation Notes (`en_tn` 7-column v2 and 9-column v1 TSV).
//! - `patristic`: `neuu-org/bible-commentaries-dataset` JSON, `HistoricalChristianFaith`
//!   compiled JSON, and raw `[[commentary]]` TOML files with per-Father `[by source:<father>]`.

use crate::{decode_html_entities, html_to_import_text, MarkdownDocMeta, RawChain, RawEntry};
use interleaf_core::json::{parse_json, JsonVal};
use interleaf_core::parser::parse_actor;
use interleaf_core::refs::{lookup_book, parse_ref, BOOKS};
use interleaf_core::workspace::normalize_tag;
use std::collections::HashSet;

// ---------- Shared slug, text, and reference helpers ----------

fn fold_ascii_char(ch: char) -> Option<char> {
    if ch.is_ascii_alphanumeric() {
        return Some(ch.to_ascii_lowercase());
    }
    match ch {
        'á' | 'à' | 'â' | 'ä' | 'ã' | 'å' | 'ā' | 'Á' | 'À' | 'Â' | 'Ä' | 'Ã' | 'Å' | 'Ā' => Some('a'),
        'é' | 'è' | 'ê' | 'ë' | 'ē' | 'É' | 'È' | 'Ê' | 'Ë' | 'Ē' => Some('e'),
        'í' | 'ì' | 'î' | 'ï' | 'ī' | 'Í' | 'Ì' | 'Î' | 'Ï' | 'Ī' => Some('i'),
        'ó' | 'ò' | 'ô' | 'ö' | 'õ' | 'ø' | 'ō' | 'Ó' | 'Ò' | 'Ô' | 'Ö' | 'Õ' | 'Ø' | 'Ō' => Some('o'),
        'ú' | 'ù' | 'û' | 'ü' | 'ū' | 'Ú' | 'Ù' | 'Û' | 'Ü' | 'Ū' => Some('u'),
        'ñ' | 'Ñ' => Some('n'),
        'ç' | 'Ç' => Some('c'),
        'ý' | 'ÿ' | 'Ý' => Some('y'),
        'š' | 'Š' => Some('s'),
        'ž' | 'Ž' => Some('z'),
        'ł' | 'Ł' => Some('l'),
        _ => None,
    }
}

/// Converts a work or theologian name into a valid `.leaf` `source:<slug>` actor.
pub(crate) fn slugify_source_actor(raw: &str) -> Option<String> {
    let mut slug = String::new();
    let mut last_dash = false;
    for ch in raw.trim().chars() {
        if let Some(a) = fold_ascii_char(ch) {
            slug.push(a);
            last_dash = false;
        } else if ch == '\'' || ch == '\u{2019}' {
            // Drop apostrophes ("Calvin's" -> "calvins" or "keachs") without splitting words.
            continue;
        } else if !last_dash && !slug.is_empty() {
            slug.push('-');
            last_dash = true;
        }
    }
    let clean = slug.trim_matches('-');
    if clean.is_empty() {
        return None;
    }
    // Keep actor IDs compact and readable (max 48 chars, trimming trailing dash).
    let truncated = if clean.len() > 48 {
        clean[..48].trim_end_matches('-')
    } else {
        clean
    };
    if truncated.is_empty() {
        return None;
    }
    let actor = format!("source:{truncated}");
    if parse_actor(&actor).is_some() {
        Some(actor)
    } else {
        None
    }
}

/// Normalizes commentary prose: decodes HTML if present, strips control chars & BOM,
/// normalizes line endings, trims trailing spaces, and collapses excessive blank lines.
pub(crate) fn clean_prose(raw: &str) -> String {
    let without_bom = raw.trim_start_matches('\u{feff}');
    let decoded = if looks_like_html_fragment(without_bom) {
        html_to_import_text(without_bom)
    } else {
        decode_html_entities(without_bom)
    };
    let normalized = decoded.replace("\r\n", "\n").replace('\r', "\n").replace('\u{00a0}', " ");
    let mut out_lines: Vec<String> = Vec::new();
    let mut blank_run = 0usize;
    for raw_line in normalized.lines() {
        let mut clean_line = String::with_capacity(raw_line.len());
        for ch in raw_line.chars() {
            if ch == '\t' {
                clean_line.push(' ');
            } else if !ch.is_control() {
                clean_line.push(ch);
            }
        }
        let trimmed = clean_line.trim();
        if trimmed.is_empty() {
            if !out_lines.is_empty() && blank_run == 0 {
                out_lines.push(String::new());
                blank_run += 1;
            }
        } else {
            out_lines.push(trimmed.to_string());
            blank_run = 0;
        }
    }
    while out_lines.last().is_some_and(|l| l.is_empty()) {
        out_lines.pop();
    }
    out_lines.join("\n")
}

fn looks_like_html_fragment(s: &str) -> bool {
    let low = s.to_ascii_lowercase();
    for tag in [
        "<p>", "<p ", "</p>", "<br>", "<br/>", "<br />", "<i>", "</i>", "<b>", "</b>", "<em>",
        "</em>", "<strong>", "</strong>", "<div", "</div", "<span", "</span", "<a ", "</a>",
        "<ul>", "<li>", "<h1>", "<h2>", "<h3>", "<h4>",
    ] {
        if low.contains(tag) {
            return true;
        }
    }
    false
}

/// Maps classical/patristic/TSK short book tokens not already in `interleaf_core::refs::BOOKS`
/// to their canonical 3-letter USFM code before delegating validation to `parse_ref`.
fn legacy_book_code(token: &str) -> Option<&'static str> {
    let cleaned: String = token
        .trim()
        .trim_end_matches('.')
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == ' ')
        .collect::<String>()
        .to_ascii_lowercase();
    let compact: String = cleaned.chars().filter(|c| !c.is_ascii_whitespace()).collect();
    match compact.as_str() {
        "1sm" | "1sa" | "1sam" | "1samuel" | "isam" | "isamuel" | "1kgdms" => Some("1SA"),
        "2sm" | "2sa" | "2sam" | "2samuel" | "iisam" | "iisamuel" | "2kgdms" => Some("2SA"),
        "1ki" | "1kgs" | "1kg" | "1k" | "1kings" | "ikgs" | "ikings" | "3kgdms" => Some("1KI"),
        "2ki" | "2kgs" | "2kg" | "2k" | "2kings" | "iikgs" | "iikings" | "4kgdms" => Some("2KI"),
        "1ch" | "1chr" | "1chron" | "1chronicles" | "ichr" | "ichron" => Some("1CH"),
        "2ch" | "2chr" | "2chron" | "2chronicles" | "iichr" | "iichron" => Some("2CH"),
        "jgs" | "judg" | "jdg" | "judges" => Some("JDG"),
        "jo" | "jos" | "josh" | "joshua" => Some("JOS"),
        "ru" | "rut" | "ruth" => Some("RUT"),
        "ezr" | "ezra" => Some("EZR"),
        "neh" | "ne" | "nehemiah" => Some("NEH"),
        "est" | "esth" | "esther" => Some("EST"),
        "jb" | "job" => Some("JOB"),
        "ps" | "psa" | "pss" | "psalm" | "psalms" => Some("PSA"),
        "prv" | "pro" | "prov" | "pr" | "proverbs" => Some("PRO"),
        "eccl" | "ecc" | "ec" | "qoh" | "ecclesiastes" => Some("ECC"),
        "sg" | "sng" | "song" | "sos" | "cant" | "canticles" | "songofsolomon" | "songofsongs" => {
            Some("SNG")
        }
        "is" | "isa" | "isaiah" => Some("ISA"),
        "jer" | "je" | "jeremiah" => Some("JER"),
        "lam" | "la" | "lamentations" => Some("LAM"),
        "ez" | "ezk" | "ezek" | "ezekiel" => Some("EZK"),
        "dn" | "dan" | "da" | "daniel" => Some("DAN"),
        "hos" | "ho" | "hosea" => Some("HOS"),
        "jl" | "jol" | "joe" | "joel" => Some("JOL"),
        "am" | "amo" | "amos" => Some("AMO"),
        "ob" | "oba" | "obad" | "obadiah" => Some("OBA"),
        "jon" | "jnh" | "jonah" => Some("JON"),
        "mi" | "mic" | "micah" => Some("MIC"),
        "na" | "nam" | "nah" | "nahum" => Some("NAM"),
        "hb" | "hab" | "habakkuk" => Some("HAB"),
        "zep" | "zeph" | "zp" | "zephaniah" => Some("ZEP"),
        "hg" | "hag" | "haggai" => Some("HAG"),
        "zec" | "zech" | "zc" | "zechariah" => Some("ZEC"),
        "mal" | "ml" | "malachi" => Some("MAL"),
        "mt" | "mat" | "matt" | "matthew" => Some("MAT"),
        "mk" | "mrk" | "mr" | "mar" | "mark" => Some("MRK"),
        "lk" | "luk" | "lu" | "luke" => Some("LUK"),
        "jn" | "jhn" | "joh" | "john" => Some("JHN"),
        "ac" | "act" | "acts" => Some("ACT"),
        "ro" | "rm" | "rom" | "romans" => Some("ROM"),
        "1co" | "1cor" | "1corinthians" | "icor" => Some("1CO"),
        "2co" | "2cor" | "2corinthians" | "iicor" => Some("2CO"),
        "ga" | "gal" | "galatians" => Some("GAL"),
        "eph" | "ephes" | "ephesians" => Some("EPH"),
        "php" | "phil" | "phi" | "philippians" => Some("PHP"),
        "col" | "colossians" => Some("COL"),
        "1th" | "1thes" | "1thess" | "1thessalonians" | "ithess" => Some("1TH"),
        "2th" | "2thes" | "2thess" | "2thessalonians" | "iithess" => Some("2TH"),
        "1ti" | "1tim" | "1timothy" | "itim" => Some("1TI"),
        "2ti" | "2tim" | "2timothy" | "iitim" => Some("2TI"),
        "tit" | "ti" | "titus" => Some("TIT"),
        "phm" | "phlm" | "philemon" => Some("PHM"),
        "heb" | "hebrews" => Some("HEB"),
        "jas" | "jam" | "jm" | "james" => Some("JAS"),
        "1pe" | "1pet" | "1pt" | "1peter" | "ipet" => Some("1PE"),
        "2pe" | "2pet" | "2pt" | "2peter" | "iipet" => Some("2PE"),
        "1jn" | "1jo" | "1joh" | "1john" | "ijohn" | "ijn" => Some("1JN"),
        "2jn" | "2jo" | "2joh" | "2john" | "iijohn" | "iijn" => Some("2JN"),
        "3jn" | "3jo" | "3joh" | "3john" | "iiijohn" | "iiijn" => Some("3JN"),
        "jud" | "jude" => Some("JUD"),
        "re" | "rev" | "apoc" | "revelation" | "revelations" => Some("REV"),
        "gn" | "ge" | "gen" | "genesis" => Some("GEN"),
        "ex" | "exo" | "exod" | "exodus" => Some("EXO"),
        "lv" | "le" | "lev" | "leviticus" => Some("LEV"),
        "nm" | "nu" | "num" | "numbers" => Some("NUM"),
        "dt" | "de" | "deu" | "deut" | "deuteronomy" => Some("DEU"),
        // Deuterocanonical aliases
        "tob" | "tobit" => Some("TOB"),
        "jdt" | "jdth" | "judith" => Some("JDT"),
        "wis" | "wisd" | "wisdom" | "wisdomofsolomon" => Some("WIS"),
        "sir" | "sirach" | "ecclus" | "ecclesiasticus" => Some("SIR"),
        "bar" | "baruch" => Some("BAR"),
        "1ma" | "1mac" | "1macc" | "1maccabees" => Some("1MA"),
        "2ma" | "2mac" | "2macc" | "2maccabees" => Some("2MA"),
        "3ma" | "3mac" | "3macc" | "3maccabees" => Some("3MA"),
        "4ma" | "4mac" | "4macc" | "4maccabees" => Some("4MA"),
        "1es" | "1esd" | "1esdras" => Some("1ES"),
        "2es" | "2esd" | "2esdras" => Some("2ES"),
        _ => None,
    }
}

/// Resolves a book name/code into its canonical 3-letter USFM code via `interleaf-core`.
pub(crate) fn resolve_book_code(raw: &str) -> Option<&'static str> {
    let trimmed = raw.trim().trim_end_matches('.');
    if trimmed.is_empty() {
        return None;
    }
    if let Some(b) = lookup_book(trimmed) {
        return Some(b.code);
    }
    if let Some(code) = legacy_book_code(trimmed) {
        return Some(code);
    }
    if let Some(p) = parse_ref(trimmed) {
        if let Some(b) = lookup_book(&p.book) {
            return Some(b.code);
        }
    }
    None
}

/// Parses OSIS, human, repeated-book range (`Ps.19.1-Ps.19.3`), or contextual shorthand refs
/// (`4:7-8`, `10-12`) and validates strictly through `interleaf_core::refs::parse_ref`.
pub(crate) fn parse_flexible_ref(
    raw: &str,
    ctx_book: Option<&str>,
    ctx_chapter: Option<u16>,
) -> Option<String> {
    let cleaned = raw
        .trim()
        .replace(['\u{2013}', '\u{2014}'], "-")
        .trim_matches(|c: char| matches!(c, '(' | ')' | '[' | ']' | ';' | ',' | '.' | ' '))
        .to_string();
    if cleaned.is_empty() {
        return None;
    }

    // Fast path: already valid in interleaf-core directly.
    if let Some(p) = parse_ref(&cleaned) {
        return Some(p.canonical);
    }

    // Handle repeated-book OSIS/human ranges: "Ps.19.1-Ps.19.3", "Luke 1:46-Luke 1:55", "Gen.1-Gen.2"
    if let Some((lhs, rhs)) = cleaned.split_once('-') {
        let lhs_t = lhs.trim();
        let rhs_t = rhs.trim();
        if rhs_t.chars().any(|c| c.is_ascii_alphabetic()) {
            if let (Some(a), Some(b)) = (
                parse_flexible_ref(lhs_t, ctx_book, ctx_chapter),
                parse_flexible_ref(rhs_t, ctx_book, ctx_chapter),
            ) {
                if let (Some(pa), Some(pb)) = (parse_ref(&a), parse_ref(&b)) {
                    if pa.book == pb.book {
                        let combined = match (pa.chapter, pa.verse_start, pb.chapter, pb.verse_start) {
                            (Some(c1), Some(v1), Some(c2), Some(v2)) if c1 == c2 => {
                                format!("{}.{}.{}-{}", pa.book, c1, v1, v2)
                            }
                            (Some(c1), Some(v1), Some(c2), Some(v2)) => {
                                format!("{}.{}.{}-{}.{}", pa.book, c1, v1, c2, v2)
                            }
                            (Some(c1), None, Some(c2), None) => format!("{}.{}-{}", pa.book, c1, c2),
                            _ => a.clone(),
                        };
                        if let Some(pc) = parse_ref(&combined) {
                            return Some(pc.canonical);
                        }
                    }
                }
            }
        }
    }

    // Normalize OSIS dot-separated legacy book prefix: "1Cor.6.19", "Joh.3.16", "1Sm.1.1-3"
    if let Some((first, rest)) = split_book_prefix(&cleaned) {
        if let Some(code) = resolve_book_code(first) {
            let rest_clean = rest.trim().trim_start_matches(['.', ' ']);
            if rest_clean.is_empty() {
                return parse_ref(code).map(|p| p.canonical);
            }
            let norm_rest = rest_clean.replace(':', ".").replace(' ', "");
            let candidate = format!("{code}.{norm_rest}");
            if let Some(p) = parse_ref(&candidate) {
                return Some(p.canonical);
            }
            // Single-chapter book shorthand like "Jude 4" or "Phlm 12"
            if let Some(b) = lookup_book(code) {
                if b.chapters == 1 && !norm_rest.contains('.') {
                    let single_ch = format!("{code}.1.{norm_rest}");
                    if let Some(p) = parse_ref(&single_ch) {
                        return Some(p.canonical);
                    }
                }
            }
        }
    }

    // Contextual chapter:verse ("4:7", "4:7-8") or verse-only ("10", "10-14")
    if let Some(book) = ctx_book {
        let compact: String = cleaned.chars().filter(|c| !c.is_ascii_whitespace()).collect();
        if compact.contains(':') {
            let candidate = format!("{book}.{}", compact.replace(':', "."));
            if let Some(p) = parse_ref(&candidate) {
                return Some(p.canonical);
            }
        } else if let Some(ch) = ctx_chapter {
            if compact.chars().all(|c| c.is_ascii_digit() || c == '-')
                && compact.chars().any(|c| c.is_ascii_digit())
            {
                let candidate = format!("{book}.{ch}.{compact}");
                if let Some(p) = parse_ref(&candidate) {
                    return Some(p.canonical);
                }
            }
        }
    }

    None
}

/// Splits a reference string into `(book_prefix, chapter_verse_rest)`.
/// Handles numbered books (`1 Cor 6:19`, `1Cor.6.19`, `2 Kgs 5:1`) and multi-word books (`Song of Solomon 2:1`).
fn split_book_prefix(s: &str) -> Option<(&str, &str)> {
    let bytes = s.as_bytes();
    let len = bytes.len();
    let mut i = 0usize;

    // Optional leading book number ("1 ", "2 ", "3 ", "4 ", or glued "1Cor")
    if i < len && matches!(bytes[i], b'1'..=b'4') {
        i += 1;
        while i < len && bytes[i] == b' ' {
            i += 1;
        }
    }

    // Advance over book name letters/spaces/periods until we hit chapter digits
    let start_alpha = i;
    while i < len {
        let b = bytes[i];
        if b.is_ascii_digit() && i > start_alpha {
            // Backtrack trailing spaces/dots before the chapter number
            let mut end_book = i;
            while end_book > 0 && matches!(bytes[end_book - 1], b' ' | b'.') {
                end_book -= 1;
            }
            if end_book > 0 {
                return Some((&s[..end_book], &s[i..]));
            }
            break;
        }
        i += 1;
    }
    None
}

/// Parses a semicolon/comma-separated list of Scripture references while maintaining
/// carry-forward `(book, chapter)` context (e.g. `"4:7,8; Isa 54:17; Joh 3:18,19; 5:24"`).
fn parse_ref_list(raw: &str, initial_book: Option<&str>, initial_chapter: Option<u16>) -> Vec<String> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    let mut cur_book: Option<String> = initial_book.map(str::to_string);
    let mut cur_ch: Option<u16> = initial_chapter;

    for semi in raw.split(';') {
        for part in semi.split(',') {
            let tok = part.trim();
            if tok.is_empty() {
                continue;
            }
            if let Some(canon) = parse_flexible_ref(tok, cur_book.as_deref(), cur_ch) {
                if let Some(p) = parse_ref(&canon) {
                    cur_book = Some(p.book);
                    if p.chapter.is_some() {
                        cur_ch = p.chapter;
                    }
                }
                if seen.insert(canon.clone()) {
                    out.push(canon);
                }
            }
        }
    }
    out
}

/// Scans prose and wraps unambiguous inline Scripture citations (`Ro 1:16`, `Isa 28:17-18`,
/// `1 Cor. 6:19`, `Ps 44:22`) in `[[CANON.REF]]` wikilinks.
///
/// Safety invariants:
/// - Never modifies text already inside `[[...]]` or URLs (`http://`, `https://`, `rc://`).
/// - Requires an explicit `chapter:verse` colon (`:`) AND a capitalized book token (or
///   digit-prefixed book token like `1 Cor`), eliminating English-word false positives.
/// - Every match is validated through `interleaf_core::refs::parse_ref`.
pub(crate) fn link_inline_refs(text: &str) -> String {
    if !text.contains(':') {
        return text.to_string();
    }
    let bytes = text.as_bytes();
    let len = bytes.len();
    let mut out = String::with_capacity(len + 64);
    let mut i = 0usize;
    let mut in_wikilink = false;

    while i < len {
        if !in_wikilink && i + 1 < len && bytes[i] == b'[' && bytes[i + 1] == b'[' {
            in_wikilink = true;
            out.push_str("[[");
            i += 2;
            continue;
        }
        if in_wikilink {
            if i + 1 < len && bytes[i] == b']' && bytes[i + 1] == b']' {
                in_wikilink = false;
                out.push_str("]]");
                i += 2;
            } else {
                let ch = text[i..].chars().next().unwrap();
                out.push(ch);
                i += ch.len_utf8();
            }
            continue;
        }

        // Skip URLs verbatim
        if text[i..].starts_with("http://")
            || text[i..].starts_with("https://")
            || text[i..].starts_with("rc://")
        {
            while i < len && !bytes[i].is_ascii_whitespace() && !matches!(bytes[i], b')' | b']' | b'>') {
                let ch = text[i..].chars().next().unwrap();
                out.push(ch);
                i += ch.len_utf8();
            }
            continue;
        }

        // Candidate citation start: must be on a word boundary and begin with uppercase ASCII or '1'..'4'
        let at_boundary = i == 0 || !bytes[i - 1].is_ascii_alphanumeric();
        if at_boundary && (bytes[i].is_ascii_uppercase() || matches!(bytes[i], b'1'..=b'4')) {
            if let Some((canon, end_idx)) = try_match_inline_citation(text, i) {
                // If wrapped in single brackets like `[Matt 4:14]`, absorb them to avoid `[[[MAT.4.14]]]`.
                let wrapped_in_single_brackets = out.ends_with('[')
                    && !out.ends_with("[[")
                    && end_idx < len
                    && bytes[end_idx] == b']'
                    && !(end_idx + 1 < len && bytes[end_idx + 1] == b']');
                if wrapped_in_single_brackets {
                    out.pop();
                }
                out.push_str("[[");
                out.push_str(&canon);
                out.push_str("]]");
                i = if wrapped_in_single_brackets { end_idx + 1 } else { end_idx };
                continue;
            }
        }

        let ch = text[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }

    out
}

fn try_match_inline_citation(text: &str, start: usize) -> Option<(String, usize)> {
    let bytes = text.as_bytes();
    let len = bytes.len();
    let mut pos = start;

    // Optional leading book number ("1 ", "2 ", "3 ", "4 ", or glued "1Co")
    if pos < len && matches!(bytes[pos], b'1'..=b'4') {
        pos += 1;
        if pos < len && bytes[pos] == b' ' {
            pos += 1;
        }
        // After a book number, the book name must start with an uppercase ASCII letter
        if pos >= len || !bytes[pos].is_ascii_uppercase() {
            return None;
        }
    }

    // Scan 1st book word (ASCII letters)
    let word_start = pos;
    while pos < len && bytes[pos].is_ascii_alphabetic() {
        pos += 1;
    }
    if pos == word_start {
        return None;
    }

    // Allow "Song of Solomon" / "Song of Songs"
    let mut book_end = pos;
    if text[start..pos].eq_ignore_ascii_case("Song") {
        let rest = &text[pos..];
        if rest.starts_with(" of Solomon") {
            pos += " of Solomon".len();
            book_end = pos;
        } else if rest.starts_with(" of Songs") {
            pos += " of Songs".len();
            book_end = pos;
        }
    }

    let book_raw = &text[start..book_end];
    // Reject single-letter words like "I" or "A"
    if book_raw.len() < 2 {
        return None;
    }
    // Optional trailing period after book abbreviation ("Rom.", "1 Cor.")
    if pos < len && bytes[pos] == b'.' {
        pos += 1;
    }
    // Require at least one space between book and chapter
    let space_start = pos;
    while pos < len && bytes[pos] == b' ' {
        pos += 1;
    }
    if pos == space_start || pos >= len || !bytes[pos].is_ascii_digit() {
        return None;
    }

    // Verify book token before scanning numbers
    let code = resolve_book_code(book_raw)?;

    // Parse chapter digits
    let ch_start = pos;
    while pos < len && bytes[pos].is_ascii_digit() {
        pos += 1;
    }
    if pos == ch_start || pos >= len || bytes[pos] != b':' {
        return None;
    }
    let ch_str = &text[ch_start..pos];
    pos += 1; // consume ':'

    // Parse verse start digits
    let v1_start = pos;
    while pos < len && bytes[pos].is_ascii_digit() {
        pos += 1;
    }
    if pos == v1_start {
        return None;
    }
    let v1_str = &text[v1_start..pos];

    // Optional range "-v2" or "-ch2:v2" (with ASCII hyphen or en/em-dash)
    let mut candidate = format!("{code}.{ch_str}.{v1_str}");
    let after_v1 = pos;
    let dash_len = if text[pos..].starts_with('-') {
        1
    } else if text[pos..].starts_with('\u{2013}') || text[pos..].starts_with('\u{2014}') {
        3
    } else {
        0
    };
    if dash_len > 0 {
        let mut p2 = pos + dash_len;
        let n2_start = p2;
        while p2 < len && bytes[p2].is_ascii_digit() {
            p2 += 1;
        }
        if p2 > n2_start {
            let n2 = &text[n2_start..p2];
            if p2 < len && bytes[p2] == b':' {
                let p3_start = p2 + 1;
                let mut p3 = p3_start;
                while p3 < len && bytes[p3].is_ascii_digit() {
                    p3 += 1;
                }
                if p3 > p3_start {
                    let v2 = &text[p3_start..p3];
                    candidate = format!("{code}.{ch_str}.{v1_str}-{n2}.{v2}");
                    pos = p3;
                }
            } else {
                candidate = format!("{code}.{ch_str}.{v1_str}-{n2}");
                pos = p2;
            }
        }
    }

    // Must end on non-alphanumeric boundary (avoid matching partial tokens like "Rom 8:1a2" or "Is 1:2pm")
    if pos < len && bytes[pos].is_ascii_alphanumeric() {
        // Retry without range if range ended mid-token, otherwise reject
        if pos != after_v1 && (after_v1 >= len || !bytes[after_v1].is_ascii_alphanumeric()) {
            pos = after_v1;
            candidate = format!("{code}.{ch_str}.{v1_str}");
        } else {
            return None;
        }
    }

    let parsed = parse_ref(&candidate)?;
    Some((parsed.canonical, pos))
}

// ---------- 1. HelloAO Commentary JSON (`helloao`) ----------

fn extract_helloao_content_text(item: &JsonVal) -> String {
    if let Some(t) = item.get("text").and_then(JsonVal::as_str) {
        return t.to_string();
    }
    if let Some(arr) = item.get("content").and_then(JsonVal::as_arr) {
        let mut parts = Vec::new();
        for piece in arr {
            if let Some(s) = piece.as_str() {
                parts.push(s.to_string());
            } else if let Some(s) = piece.get("text").and_then(JsonVal::as_str) {
                parts.push(s.to_string());
            } else if let Some(nested) = piece.get("content").and_then(JsonVal::as_arr) {
                let mut sub = Vec::new();
                for np in nested {
                    if let Some(s) = np.as_str() {
                        sub.push(s);
                    } else if let Some(s) = np.get("text").and_then(JsonVal::as_str) {
                        sub.push(s);
                    }
                }
                if !sub.is_empty() {
                    parts.push(sub.join(" "));
                }
            }
        }
        return parts.join("\n");
    }
    String::new()
}

/// Checks if a note begins with a pericope heading matching the current `(book, chapter, verse)`
/// such as `"Romans 8:1-4"`, `"8:1-4"`, `"8:1–4"`, or `"Ver. 1-3."` and upgrades the anchor.
fn promote_pericope_ref(
    book: &str,
    chapter: u16,
    verse: u16,
    text: &str,
) -> (String, Option<usize>) {
    let default_ref = format!("{book}.{chapter}.{verse}");
    let first_line = text.lines().next().unwrap_or("").trim();
    if first_line.is_empty() {
        return (default_ref, None);
    }

    // Pattern A: Standalone heading line like "Romans 8:1-4" or "Isa 52:13-53:12"
    if first_line.len() <= 48 {
        if let Some(canon) = parse_flexible_ref(first_line, Some(book), Some(chapter)) {
            if let Some(p) = parse_ref(&canon) {
                if p.book == book
                    && p.chapter == Some(chapter)
                    && p.verse_start == Some(verse)
                    && (p.verse_end.is_some_and(|ve| ve > verse)
                        || p.end_chapter.is_some_and(|ec| ec > chapter))
                {
                    return (canon, Some(first_line.len()));
                }
            }
        }
    }

    // Pattern B: Leading "8:1-4 ..." or "8:1–4:" at start of verse text (e.g., Tyndale OSN)
    let ch_prefix = format!("{chapter}:{verse}");
    if let Some(after) = first_line.strip_prefix(&ch_prefix) {
        let norm_after = after.replace(['\u{2013}', '\u{2014}'], "-");
        if let Some(rest) = norm_after.strip_prefix('-') {
            let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
            if let Ok(end_v) = digits.parse::<u16>() {
                if end_v > verse {
                    let cand = format!("{book}.{chapter}.{verse}-{end_v}");
                    if let Some(p) = parse_ref(&cand) {
                        return (p.canonical, None);
                    }
                }
            }
        }
    }

    (default_ref, None)
}

fn starts_with_geneva_marker(s: &str) -> bool {
    let bytes = s.as_bytes();
    if bytes.len() < 4 || bytes[0] != b'(' {
        return false;
    }
    let mut j = 1usize;
    if bytes[1].is_ascii_lowercase() && bytes.get(2) == Some(&b')') {
        return bytes.get(3) == Some(&b' ');
    }
    while j < bytes.len() && bytes[j].is_ascii_digit() {
        j += 1;
    }
    j > 1 && j <= 4 && bytes.get(j) == Some(&b')') && bytes.get(j + 1) == Some(&b' ')
}

/// Strips redundant printed Geneva Bible verse text when line 1 contains `{1}`/`{a}` markers
/// and the following text contains `(n)`/`(a)` margin notes, and splits notes cleanly.
fn clean_geneva_note(text: &str) -> String {
    let mut lines = text.lines();
    let first = lines.next().unwrap_or("").trim();
    let rest: Vec<&str> = lines.collect();
    if rest.is_empty() {
        return text.to_string();
    }
    let body = rest.join("\n").trim().to_string();
    let first_looks_like_verse = first.contains('{') && first.contains('}');
    let body_has_markers = starts_with_geneva_marker(&body)
        || body.lines().any(|l| starts_with_geneva_marker(l.trim_start()));
    let working = if first_looks_like_verse && body_has_markers {
        body
    } else {
        text.to_string()
    };

    // Put each `(1) ` / `(2) ` / `(a) ` footnote marker onto its own readable outline item
    split_geneva_markers(&working)
}

fn split_geneva_markers(s: &str) -> String {
    let bytes = s.as_bytes();
    let len = bytes.len();
    let mut chunks: Vec<String> = Vec::new();
    let mut cur = String::new();
    let mut i = 0usize;

    while i < len {
        // Detect "(1) " or "(12) " or "(a) " at start or after whitespace
        let at_sep = i == 0 || bytes[i - 1].is_ascii_whitespace();
        if at_sep && bytes[i] == b'(' {
            let mut j = i + 1;
            while j < len && (bytes[j].is_ascii_digit() || (j == i + 1 && bytes[j].is_ascii_lowercase())) {
                j += 1;
            }
            if j > i + 1
                && j <= i + 3
                && j < len
                && bytes[j] == b')'
                && j + 1 < len
                && bytes[j + 1] == b' '
            {
                let prev = cur.trim();
                if !prev.is_empty() {
                    chunks.push(prev.to_string());
                    cur.clear();
                }
            }
        }
        let ch = s[i..].chars().next().unwrap();
        cur.push(ch);
        i += ch.len_utf8();
    }
    let tail = cur.trim();
    if !tail.is_empty() {
        chunks.push(tail.to_string());
    }
    if chunks.len() > 1 {
        chunks.into_iter().map(|c| format!("- {c}")).collect::<Vec<_>>().join("\n")
    } else {
        s.to_string()
    }
}

/// Strips redundant KJV + Latin quoted verse header blocks from Calvin's Commentaries
/// (`john-calvin`) while preserving all exegetical prose.
fn clean_calvin_note(text: &str, heading_len: Option<usize>) -> String {
    let body = match heading_len {
        Some(n) if n < text.len() => text[n..].trim(),
        _ => text.trim(),
    };

    // In HelloAO's `john-calvin`, pericopes often print alternating English + Latin verses:
    //   1. There is therefore now...
    //   1. Nulla igitur condemnatio...
    //   2. For the law...
    //   2. Lex enim Spiritus...
    //   1. There is then, etc. After having described...
    // Detect when numbered verse `1.` restarts after at least 2 alternating verse paragraphs.
    let paras: Vec<&str> = body.split("\n\n").map(str::trim).filter(|p| !p.is_empty()).collect();
    if paras.len() >= 3 {
        let p0_num = leading_numbered_prefix(paras[0]);
        let p1_num = leading_numbered_prefix(paras[1]);
        if let Some(first_v) = p0_num {
            // Unmistakable English + Latin verse pair header (e.g. `1. English...` / `1. Latin...`)
            let has_bilingual_pair = p1_num == Some(first_v);
            let mut restart_idx: Option<usize> = None;
            for (idx, p) in paras.iter().enumerate().skip(2) {
                match leading_numbered_prefix(p) {
                    Some(num) if num == first_v => {
                        if leading_numbered_prefix(paras[idx - 1]).is_some() {
                            restart_idx = Some(idx);
                            break;
                        }
                    }
                    None if has_bilingual_pair => {
                        restart_idx = Some(idx);
                        break;
                    }
                    _ => {}
                }
            }
            if let Some(start) = restart_idx {
                return paras[start..].join("\n\n");
            }
        }
    }

    body.to_string()
}

fn leading_numbered_prefix(s: &str) -> Option<u16> {
    let trimmed = s.trim_start();
    let digits: String = trimmed.chars().take_while(|c| c.is_ascii_digit()).collect();
    if digits.is_empty() {
        return None;
    }
    let after = &trimmed[digits.len()..];
    if after.starts_with(". ") {
        digits.parse::<u16>().ok()
    } else {
        None
    }
}

/// Maps abbreviated Church Father labels from Aquinas's *Catena Aurea* to canonical actor slugs.
fn map_catena_father_actor(prefix: &str) -> Option<String> {
    let raw = prefix.trim();
    if raw.is_empty() || raw.len() > 72 {
        return None;
    }
    // Extract the leading author name before treatise citation (", de Cons. Evan., ...")
    let author_part = raw.split(',').next().unwrap_or(raw).trim().trim_end_matches('.');
    let low = author_part.to_ascii_lowercase();
    let canonical = match low.as_str() {
        "aug" | "augustine" | "st. augustine" => "augustine",
        "chrys" | "chrysostom" | "st. chrysostom" | "john chrysostom" => "john-chrysostom",
        "pseudo-chrys" | "pseudo-chrysostom" | "ps.-chrys" | "ps.-chrysostom" => "pseudo-chrysostom",
        "jerome" | "jer" | "st. jerome" => "jerome",
        "hilary" | "hil" | "st. hilary" => "hilary-of-poitiers",
        "origen" | "orig" => "origen",
        "ambrose" | "ambr" | "st. ambrose" => "ambrose",
        "bede" | "ven. bede" => "bede",
        "greg" | "gregory" | "st. gregory" => "gregory-the-great",
        "greg. nyss" | "gregory of nyssa" => "gregory-of-nyssa",
        "greg. naz" | "gregory nazianzen" => "gregory-of-nazianzus",
        "theophyl" | "theophylact" => "theophylact",
        "remig" | "remigius" => "remigius-of-auxerre",
        "raban" | "rabanus" => "rabanus-maurus",
        "gloss" | "glossa" | "glossa ord" | "glossa ordinaria" => "glossa-ordinaria",
        "cyril" | "cyr" | "st. cyril" => "cyril-of-alexandria",
        "athan" | "athanasius" | "st. athanasius" => "athanasius",
        "basil" | "st. basil" => "basil-the-great",
        "euseb" | "eusebius" => "eusebius",
        "leo" | "st. leo" => "leo-the-great",
        "cypr" | "cyprian" => "cyprian",
        "iren" | "irenaeus" => "irenaeus",
        "damasc" | "damascene" | "john of damascus" => "john-of-damascus",
        "isid" | "isidore" => "isidore-of-seville",
        "alcuin" => "alcuin",
        "titus" | "titus of bostra" => "titus-of-bostra",
        "severus" => "severus-of-antioch",
        "cassian" => "john-cassian",
        "epiph" | "epiphanius" => "epiphanius",
        "theodoret" => "theodoret",
        "dionysius" | "dionys" => "dionysius",
        "maximus" => "maximus-the-confessor",
        "victor" => "victor-of-antioch",
        "theophilus" => "theophilus-of-antioch",
        "justin" => "justin-martyr",
        "tertullian" | "tert" => "tertullian",
        "lactantius" => "lactantius",
        "ephrem" | "ephraem" => "ephrem-the-syrian",
        "clement" | "clem" => "clement-of-alexandria",
        _ => return None,
    };
    Some(format!("source:{canonical}"))
}

/// Parses an Aquinas *Catena Aurea* verse entry into per-Father `RawEntry` notes.
fn parse_catena_entries(
    book: &str,
    chapter: u16,
    verse: u16,
    raw_text: &str,
    out: &mut Vec<RawEntry>,
) {
    let cleaned = clean_prose(raw_text);
    if cleaned.is_empty() {
        return;
    }

    // Detect Gospel verse span from leading "Ver. 1. ... 2. ... 3. ..."
    let mut target_ref = format!("{book}.{chapter}.{verse}");
    let mut body_lines: Vec<&str> = Vec::new();
    for (idx, line) in cleaned.lines().enumerate() {
        let t = line.trim();
        if idx == 0 && (t.starts_with("Ver. ") || t.starts_with("Ver.") || t.starts_with("v. ")) {
            // Check highest verse number quoted in the header line (e.g., "...2. And...3. Blessed...")
            if let Some(max_v) = detect_catena_header_end_verse(t, verse) {
                let cand = format!("{book}.{chapter}.{verse}-{max_v}");
                if let Some(p) = parse_ref(&cand) {
                    target_ref = p.canonical;
                }
            }
            continue;
        }
        body_lines.push(t);
    }

    if body_lines.is_empty() {
        return;
    }

    let mut cur_actor: Option<String> = None;
    let mut cur_buf: Vec<String> = Vec::new();

    let flush_cur = |actor: &mut Option<String>, buf: &mut Vec<String>, out: &mut Vec<RawEntry>| {
        if buf.is_empty() {
            return;
        }
        let body = link_inline_refs(&buf.join("\n\n"));
        if !body.trim().is_empty() {
            out.push(RawEntry {
                ref_str: target_ref.clone(),
                kind: "note",
                text: Some(body),
                tags: vec!["#patristic".into(), "#catena-aurea".into()],
                by: actor.clone(),
                ..Default::default()
            });
        }
        buf.clear();
        *actor = None;
    };

    for line in body_lines {
        if line.is_empty() {
            continue;
        }
        if let Some((prefix, rest)) = line.split_once(':') {
            if let Some(actor) = map_catena_father_actor(prefix) {
                flush_cur(&mut cur_actor, &mut cur_buf, out);
                cur_actor = Some(actor);
                // Keep treatise citation if present (e.g. "de Cons. Evan., ii, 19: ...")
                let treatise = prefix.split_once(',').map(|(_, t)| t.trim()).unwrap_or("");
                let rest_t = rest.trim();
                let line_out = if !treatise.is_empty() && !rest_t.is_empty() {
                    format!("({treatise}) {rest_t}")
                } else if !rest_t.is_empty() {
                    rest_t.to_string()
                } else {
                    line.to_string()
                };
                cur_buf.push(line_out);
                continue;
            }
        }
        cur_buf.push(line.to_string());
    }
    flush_cur(&mut cur_actor, &mut cur_buf, out);
}

fn detect_catena_header_end_verse(header: &str, start_verse: u16) -> Option<u16> {
    let mut best = start_verse;
    let bytes = header.as_bytes();
    let len = bytes.len();
    let mut i = 0usize;
    while i < len {
        if bytes[i].is_ascii_digit() {
            let s = i;
            while i < len && bytes[i].is_ascii_digit() {
                i += 1;
            }
            if i < len && bytes[i] == b'.' && i + 1 < len && bytes[i + 1] == b' ' {
                if let Ok(v) = header[s..i].parse::<u16>() {
                    if v == best + 1 {
                        best = v;
                    }
                }
            }
        } else {
            i += 1;
        }
    }
    if best > start_verse {
        Some(best)
    } else {
        None
    }
}

/// Parses `quotingpassages` lines (`Quotes:`, `Cited in:`, `Alludes to:`, `Possibly alludes to:`,
/// `Fulfilled in:`, `Related to:`, `Refs:`) into directionally accurate typed `xref` entries.
fn parse_quoting_passages_entry(
    base_ref: &str,
    book: &str,
    chapter: u16,
    raw_text: &str,
    out: &mut Vec<RawEntry>,
) -> bool {
    let cleaned = clean_prose(raw_text);
    if cleaned.is_empty() {
        return true;
    }
    let mut parsed_any = false;
    let mut leftover_lines = Vec::new();

    for line in cleaned.lines() {
        let t = line.trim();
        if t.is_empty() {
            continue;
        }
        // (rel, reversed_direction, bidirectional, rest)
        let rel_spec = if let Some(r) = strip_prefix_ci(t, "quotes:") {
            Some(("quotes", false, false, r))
        } else if let Some(r) = strip_prefix_ci(t, "cited in:") {
            Some(("quotes", true, false, r))
        } else if let Some(r) = strip_prefix_ci(t, "quoted in:") {
            Some(("quotes", true, false, r))
        } else if let Some(r) = strip_prefix_ci(t, "possibly alludes to:") {
            Some(("alludes", false, false, r))
        } else if let Some(r) = strip_prefix_ci(t, "alludes to:") {
            Some(("alludes", false, false, r))
        } else if let Some(r) = strip_prefix_ci(t, "alludes:") {
            Some(("alludes", false, false, r))
        } else if let Some(r) = strip_prefix_ci(t, "fulfilled in:") {
            Some(("fulfills", true, false, r))
        } else if let Some(r) = strip_prefix_ci(t, "fulfills:") {
            Some(("fulfills", false, false, r))
        } else if let Some(r) = strip_prefix_ci(t, "related to:") {
            Some(("parallel", false, true, r))
        } else if let Some(r) = strip_prefix_ci(t, "parallels:") {
            Some(("parallel", false, true, r))
        } else if let Some(r) = strip_prefix_ci(t, "parallel:") {
            Some(("parallel", false, true, r))
        } else if let Some(r) = strip_prefix_ci(t, "contrasts:") {
            Some(("contrasts", false, false, r))
        } else if let Some(r) = strip_prefix_ci(t, "refs:") {
            Some(("see", false, false, r))
        } else if let Some(r) = strip_prefix_ci(t, "references:") {
            Some(("see", false, false, r))
        } else if let Some(r) = strip_prefix_ci(t, "see:") {
            Some(("see", false, false, r))
        } else {
            None
        };

        if let Some((rel, reversed, bidirectional, rest)) = rel_spec {
            let targets = parse_ref_list(rest, Some(book), Some(chapter));
            if !targets.is_empty() {
                parsed_any = true;
                for target in targets {
                    if target == base_ref {
                        continue;
                    }
                    let (from_ref, to_ref) = if reversed {
                        (target, base_ref.to_string())
                    } else {
                        (base_ref.to_string(), target)
                    };
                    out.push(RawEntry {
                        ref_str: from_ref,
                        kind: "xref",
                        to: Some(to_ref),
                        bidirectional,
                        rel: Some(rel.to_string()),
                        ..Default::default()
                    });
                }
                continue;
            }
        }
        leftover_lines.push(t);
    }

    if !leftover_lines.is_empty() && parsed_any {
        out.push(RawEntry {
            ref_str: base_ref.to_string(),
            kind: "note",
            text: Some(link_inline_refs(&leftover_lines.join("\n"))),
            ..Default::default()
        });
    }
    parsed_any
}

/// Parses HelloAO `tsk` (Treasury of Scripture Knowledge) verse text into typed `xref` entries
/// plus optional chapter-outline `note: #outline` lines.
fn parse_helloao_tsk_entry(
    base_ref: &str,
    book: &str,
    chapter: u16,
    verse: u16,
    raw_text: &str,
    out: &mut Vec<RawEntry>,
) {
    let cleaned = clean_prose(raw_text);
    if cleaned.is_empty() {
        return;
    }
    let mut outline_lines: Vec<String> = Vec::new();
    let mut seen_targets: HashSet<String> = HashSet::new();

    for line in cleaned.lines() {
        let t = line.trim();
        if t.is_empty() {
            continue;
        }
        // Chapter summary lines appear at verse 1: "1 They that are in Christ, are free from condemnation."
        if verse == 1 && looks_like_tsk_outline_line(t) {
            outline_lines.push(format!("- {t}"));
            continue;
        }
        // Keyword cue headings like "no.", "in.", "Spirit.", "hath."
        if !t.chars().any(|c| c.is_ascii_digit()) {
            continue;
        }
        let targets = parse_ref_list(t, Some(book), Some(chapter));
        for target in targets {
            if target != base_ref && seen_targets.insert(target.clone()) {
                out.push(RawEntry {
                    ref_str: base_ref.to_string(),
                    kind: "xref",
                    to: Some(target),
                    rel: Some("see".into()),
                    ..Default::default()
                });
            }
        }
    }

    if !outline_lines.is_empty() {
        let ch_ref = format!("{book}.{chapter}");
        if let Some(p) = parse_ref(&ch_ref) {
            out.push(RawEntry {
                ref_str: p.canonical,
                kind: "note",
                text: Some(outline_lines.join("\n")),
                tags: vec!["#outline".into()],
                ..Default::default()
            });
        }
    }
}

fn looks_like_tsk_outline_line(line: &str) -> bool {
    let bytes = line.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() && bytes[i].is_ascii_digit() {
        i += 1;
    }
    if i == 0 || i >= bytes.len() || bytes[i] != b' ' {
        return false;
    }
    let rest = line[i + 1..].trim();
    // Outline lines are prose sentences (contain multiple words, no ':')
    rest.split_whitespace().count() >= 3 && !rest.contains(':') && !rest.contains(';')
}

fn strip_prefix_ci<'a>(s: &'a str, prefix: &str) -> Option<&'a str> {
    if s.len() < prefix.len() || !s.is_char_boundary(prefix.len()) {
        return None;
    }
    if s[..prefix.len()].eq_ignore_ascii_case(prefix) {
        Some(s[prefix.len()..].trim())
    } else {
        None
    }
}

fn process_helloao_chapter(
    id_low: &str,
    book_code: &str,
    chapter_num: u16,
    ch_obj: &JsonVal,
    entries: &mut Vec<RawEntry>,
    skipped: &mut usize,
    warnings: &mut Vec<String>,
) {
    let is_quoting = id_low == "quotingpassages";
    let is_tsk = id_low == "tsk";
    let is_catena = id_low == "catena";
    let is_geneva = id_low == "geneva";
    let is_calvin = id_low.contains("calvin");

    let Some(items) = ch_obj.get("content").and_then(JsonVal::as_arr) else {
        return;
    };
    for item in items {
        let item_type = item.get("type").and_then(JsonVal::as_str).unwrap_or("verse");
        if item_type != "verse" {
            continue;
        }
        let Some(v_num) = item.get("number").and_then(JsonVal::as_i64).and_then(|n| u16::try_from(n).ok()) else {
            *skipped += 1;
            continue;
        };
        let raw_text = extract_helloao_content_text(item);
        if raw_text.trim().is_empty() {
            continue;
        }

        // Validate base verse coordinate against canonical Paratext v11n: eng
        let base_candidate = if v_num == 0 {
            format!("{book_code}.{chapter_num}")
        } else {
            format!("{book_code}.{chapter_num}.{v_num}")
        };
        let Some(base_parsed) = parse_ref(&base_candidate) else {
            *skipped += 1;
            warnings.push(format!("Skipped out-of-bounds HelloAO ref '{base_candidate}'."));
            continue;
        };

        if is_tsk {
            parse_helloao_tsk_entry(
                &base_parsed.canonical,
                book_code,
                chapter_num,
                v_num,
                &raw_text,
                entries,
            );
            continue;
        }

        if is_quoting {
            if parse_quoting_passages_entry(
                &base_parsed.canonical,
                book_code,
                chapter_num,
                &raw_text,
                entries,
            ) {
                continue;
            }
        }

        if is_catena && v_num > 0 {
            parse_catena_entries(book_code, chapter_num, v_num, &raw_text, entries);
            continue;
        }

        let cleaned = clean_prose(&raw_text);
        if cleaned.is_empty() {
            continue;
        }

        let (anchor, heading_len) = if v_num > 0 {
            promote_pericope_ref(book_code, chapter_num, v_num, &cleaned)
        } else {
            (base_parsed.canonical.clone(), None)
        };

        let body = if is_geneva {
            clean_geneva_note(&cleaned)
        } else if is_calvin {
            clean_calvin_note(&cleaned, heading_len)
        } else {
            cleaned
        };

        let linked = link_inline_refs(&body);
        if linked.trim().is_empty() {
            continue;
        }

        let mut tags = Vec::new();
        if v_num == 0 {
            tags.push("#chapter-intro".into());
        } else if id_low == "spurious" {
            tags.push("#textual-criticism".into());
        }
        entries.push(RawEntry {
            ref_str: anchor,
            kind: "note",
            text: Some(linked),
            tags,
            ..Default::default()
        });
    }
}

pub(crate) fn import_helloao(
    content: &str,
    warnings: &mut Vec<String>,
) -> (Vec<RawEntry>, usize, MarkdownDocMeta) {
    let mut entries = Vec::new();
    let mut skipped = 0usize;
    let mut meta = MarkdownDocMeta::default();

    let Ok(root) = parse_json(content) else {
        warnings.push("Invalid HelloAO commentary JSON.".into());
        return (entries, 1, meta);
    };

    let comm = root.get("commentary");
    let comm_id = comm
        .and_then(|c| c.get("id"))
        .and_then(JsonVal::as_str)
        .or_else(|| root.get("book").and_then(|b| b.get("commentaryId")).and_then(JsonVal::as_str))
        .unwrap_or("commentary");
    let comm_name = comm
        .and_then(|c| c.get("name").or_else(|| c.get("englishName")))
        .and_then(JsonVal::as_str);

    meta.title = comm_name.map(str::to_string);
    meta.by = slugify_source_actor(comm_id).or_else(|| Some("source:helloao".into()));

    let id_low = comm_id.to_ascii_lowercase();

    // Case 1: complete.simple.json or complete.json (`books` array)
    if let Some(books) = root.get("books").and_then(JsonVal::as_arr) {
        for book in books {
            let raw_id = book.get("id").and_then(JsonVal::as_str).unwrap_or("");
            let Some(book_code) = resolve_book_code(raw_id) else {
                skipped += 1;
                warnings.push(format!("Skipped unknown HelloAO book '{raw_id}'."));
                continue;
            };
            if let Some(intro) = book.get("introduction").and_then(JsonVal::as_str) {
                let intro_clean = clean_prose(intro);
                if !intro_clean.is_empty() && !is_boilerplate_intro(&intro_clean) {
                    entries.push(RawEntry {
                        ref_str: book_code.to_string(),
                        kind: "note",
                        text: Some(link_inline_refs(&intro_clean)),
                        tags: vec!["#introduction".into()],
                        ..Default::default()
                    });
                }
            }
            if let Some(chapters) = book.get("chapters").and_then(JsonVal::as_arr) {
                for ch_wrap in chapters {
                    let ch_obj = ch_wrap.get("chapter").unwrap_or(ch_wrap);
                    let Some(ch_num) = ch_obj
                        .get("number")
                        .and_then(JsonVal::as_i64)
                        .and_then(|n| u16::try_from(n).ok())
                    else {
                        continue;
                    };
                    if ch_num == 0 {
                        // Chapter 0 holds preface/book intro in some SWORD-origin HelloAO modules
                        if let Some(items) = ch_obj.get("content").and_then(JsonVal::as_arr) {
                            let mut chunks = Vec::new();
                            for item in items {
                                let t = clean_prose(&extract_helloao_content_text(item));
                                if !t.is_empty() {
                                    chunks.push(t);
                                }
                            }
                            if !chunks.is_empty() {
                                entries.push(RawEntry {
                                    ref_str: book_code.to_string(),
                                    kind: "note",
                                    text: Some(link_inline_refs(&chunks.join("\n\n"))),
                                    tags: vec!["#introduction".into()],
                                    ..Default::default()
                                });
                            }
                        }
                        continue;
                    }
                    process_helloao_chapter(&id_low, book_code, ch_num, ch_obj, &mut entries, &mut skipped, warnings);
                }
            }
        }
    } else if let Some(ch_obj) = root.get("chapter") {
        // Case 2: single chapter endpoint (`/api/c/{id}/{BOOK}/{CH}.json`)
        let book_obj = root.get("book");
        let raw_id = book_obj
            .and_then(|b| b.get("id"))
            .and_then(JsonVal::as_str)
            .unwrap_or("");
        if let Some(book_code) = resolve_book_code(raw_id) {
            let ch_num = ch_obj
                .get("number")
                .and_then(JsonVal::as_i64)
                .and_then(|n| u16::try_from(n).ok())
                .unwrap_or(0);
            if ch_num == 1 {
                if let Some(intro) = book_obj
                    .and_then(|b| b.get("introduction"))
                    .and_then(JsonVal::as_str)
                {
                    let intro_clean = clean_prose(intro);
                    if !intro_clean.is_empty() && !is_boilerplate_intro(&intro_clean) {
                        entries.push(RawEntry {
                            ref_str: book_code.to_string(),
                            kind: "note",
                            text: Some(link_inline_refs(&intro_clean)),
                            tags: vec!["#introduction".into()],
                            ..Default::default()
                        });
                    }
                }
            }
            if ch_num > 0 {
                process_helloao_chapter(&id_low, book_code, ch_num, ch_obj, &mut entries, &mut skipped, warnings);
            }
        } else {
            skipped += 1;
            warnings.push(format!("Skipped unknown HelloAO book '{raw_id}'."));
        }
    } else {
        warnings.push("HelloAO JSON contained neither 'books' nor 'chapter'.".into());
    }

    (entries, skipped, meta)
}

fn is_boilerplate_intro(s: &str) -> bool {
    let up = s.trim().to_ascii_uppercase();
    up.starts_with("REFERENCES IN ") && up.len() < 40
}

// ---------- 2. Creeds.json (`creeds`) ----------

/// Extracts the complete sentence containing proof marker `[proof_id]` from `ContentWithProofs`
/// or `AnswerWithProofs`, stripping numeric proof footnotes cleanly so notes never end mid-clause.
fn extract_proof_clause(with_proofs: Option<&str>, fallback: &str, proof_id: &str) -> String {
    let Some(src) = with_proofs else {
        return strip_proof_markers(fallback);
    };
    let marker = format!("[{proof_id}]");
    let Some(pos) = src.find(&marker) else {
        return strip_proof_markers(fallback);
    };

    let before = &src[..pos];
    let mut s_start = 0usize;
    for (idx, ch) in before.char_indices() {
        if matches!(ch, '.' | '?' | '!' | '\n') {
            let next_i = idx + ch.len_utf8();
            // Avoid splitting right after an inline marker boundary unless followed by whitespace/end
            let after_punct = &before[next_i..];
            if after_punct.is_empty()
                || after_punct.starts_with(char::is_whitespace)
                || after_punct.starts_with('[')
            {
                s_start = next_i;
            }
        }
    }
    // Skip any leading proof marker left right after the previous period (`...[1] Next sentence`)
    let mut trimmed_start = &src[s_start..];
    while let Some(rest) = trimmed_start.strip_prefix('[') {
        if let Some(close) = rest.find(']') {
            if close <= 4 {
                trimmed_start = rest[close + 1..].trim_start();
                s_start = src.len() - trimmed_start.len();
                continue;
            }
        }
        break;
    }

    let after = &src[pos + marker.len()..];
    let s_end_rel = after
        .find(['.', '?', '!', '\n'])
        .map(|k| k + 1)
        .unwrap_or(after.len());
    let sentence = strip_proof_markers(&src[s_start..pos + marker.len() + s_end_rel]);
    if sentence.len() >= 12 {
        sentence
    } else {
        strip_proof_markers(fallback)
    }
}

fn strip_proof_markers(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let bytes = s.as_bytes();
    let len = bytes.len();
    let mut i = 0usize;
    while i < len {
        if bytes[i] == b'[' {
            let mut j = i + 1;
            while j < len && (bytes[j].is_ascii_alphanumeric() || bytes[j] == b'.') {
                j += 1;
            }
            if j > i + 1 && j <= i + 4 && j < len && bytes[j] == b']' {
                i = j + 1;
                continue;
            }
        }
        let ch = s[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn short_creed_tag(title: &str) -> String {
    let low = title.to_ascii_lowercase();
    if low.contains("westminster confession") {
        "#wcf".into()
    } else if low.contains("westminster shorter") {
        "#wsc".into()
    } else if low.contains("westminster larger") {
        "#wlc".into()
    } else if low.contains("heidelberg") {
        "#heidelberg-catechism".into()
    } else if low.contains("belgic") {
        "#belgic-confession".into()
    } else if low.contains("canons of dort") {
        "#canons-of-dort".into()
    } else if low.contains("1689") || low.contains("second london") {
        "#lbc-1689".into()
    } else if low.contains("1695") {
        "#baptist-catechism-1695".into()
    } else {
        normalize_tag(title).unwrap_or_else(|| "#creed".into())
    }
}

fn json_id_string(v: &JsonVal) -> String {
    if let Some(s) = v.as_str() {
        s.trim().to_string()
    } else if let Some(n) = v.as_i64() {
        n.to_string()
    } else {
        String::new()
    }
}

pub(crate) fn import_creeds(
    content: &str,
    warnings: &mut Vec<String>,
) -> (Vec<RawEntry>, usize, MarkdownDocMeta) {
    let mut entries = Vec::new();
    let mut skipped = 0usize;
    let mut meta = MarkdownDocMeta::default();

    let Ok(root) = parse_json(content) else {
        warnings.push("Invalid Creeds JSON.".into());
        return (entries, 1, meta);
    };

    let md = root.get("Metadata");
    let title_raw = md
        .and_then(|m| m.get("Title"))
        .and_then(JsonVal::as_str)
        .unwrap_or("Historic Confession");
    let year_raw = md.and_then(|m| m.get("Year")).and_then(JsonVal::as_str).unwrap_or("").trim();
    let full_title = if !year_raw.is_empty() && !title_raw.contains(year_raw) {
        format!("{title_raw} ({year_raw})")
    } else {
        title_raw.to_string()
    };
    meta.title = Some(full_title);
    meta.by = slugify_source_actor(title_raw).or_else(|| Some("source:creed".into()));
    let creed_tag = short_creed_tag(title_raw);

    let mut total_proofs = 0usize;

    let mut emit_proofs = |loc_label: &str,
                           topic_tag: Option<String>,
                           heading_prefix: Option<&str>,
                           plain_content: &str,
                           with_proofs: Option<&str>,
                           proofs: &[JsonVal]| {
        for proof in proofs {
            let pid = proof.get("Id").map(json_id_string).unwrap_or_default();
            let Some(refs_arr) = proof.get("References").and_then(JsonVal::as_arr) else {
                continue;
            };
            let mut canonical_refs = Vec::new();
            let mut seen = HashSet::new();
            for r_val in refs_arr {
                let Some(raw_r) = r_val.as_str() else {
                    continue;
                };
                let parsed_list = parse_ref_list(raw_r, None, None);
                if parsed_list.is_empty() {
                    skipped += 1;
                    warnings.push(format!("Skipped invalid creed proof ref '{raw_r}' in {loc_label}."));
                } else {
                    for canon in parsed_list {
                        if seen.insert(canon.clone()) {
                            canonical_refs.push(canon);
                        }
                    }
                }
            }
            if canonical_refs.is_empty() {
                continue;
            }
            total_proofs += 1;

            let clause = extract_proof_clause(with_proofs, plain_content, &pid);
            let mut note_lines = Vec::new();
            let header = if pid.is_empty() {
                format!("{title_raw} {loc_label}")
            } else {
                format!("{title_raw} {loc_label} [{pid}]")
            };
            if let Some(hp) = heading_prefix {
                note_lines.push(format!("{header} — {hp}"));
            } else {
                note_lines.push(header);
            }
            if !clause.is_empty() {
                note_lines.push(clause);
            }
            let note_text = note_lines.join("\n");

            let mut tags = vec![creed_tag.clone(), "#doctrine".into()];
            if let Some(ref tt) = topic_tag {
                if !tags.contains(tt) {
                    tags.push(tt.clone());
                }
            }

            for canon in &canonical_refs {
                entries.push(RawEntry {
                    ref_str: canon.clone(),
                    kind: "note",
                    text: Some(note_text.clone()),
                    tags: tags.clone(),
                    ..Default::default()
                });
            }

            if canonical_refs.len() >= 2 {
                let chain_name = if pid.is_empty() {
                    format!("{title_raw} {loc_label}")
                } else {
                    format!("{title_raw} {loc_label} [{pid}]")
                };
                meta.chains.push(RawChain {
                    name: chain_name,
                    rel: "see".into(),
                    refs: canonical_refs,
                    by: None,
                    verified_by: None,
                    verified_date: None,
                    date: None,
                });
            }
        }
    };

    if let Some(data) = root.get("Data") {
        if let Some(arr) = data.as_arr() {
            for item in arr {
                // Confession format: Chapter -> Sections[]
                if let Some(sections) = item.get("Sections").and_then(JsonVal::as_arr) {
                    let ch = item.get("Chapter").map(json_id_string).unwrap_or_default();
                    let ch_title = item.get("Title").and_then(JsonVal::as_str).map(str::trim);
                    let topic_tag = ch_title.and_then(normalize_tag);
                    for sec in sections {
                        let sec_num = sec.get("Section").map(json_id_string).unwrap_or_default();
                        let loc = if ch.is_empty() { sec_num } else { format!("{ch}.{sec_num}") };
                        let plain = sec.get("Content").and_then(JsonVal::as_str).unwrap_or("");
                        let with_p = sec.get("ContentWithProofs").and_then(JsonVal::as_str);
                        if let Some(proofs) = sec.get("Proofs").and_then(JsonVal::as_arr) {
                            emit_proofs(&loc, topic_tag.clone(), ch_title, plain, with_p, proofs);
                        }
                    }
                    continue;
                }

                // Catechism format: Number, Question, Answer, Proofs[]
                if let Some(question) = item.get("Question").and_then(JsonVal::as_str) {
                    let num = item.get("Number").map(json_id_string).unwrap_or_default();
                    let loc = format!("Q{num}");
                    let answer = item.get("Answer").and_then(JsonVal::as_str).unwrap_or("");
                    let with_p = item.get("AnswerWithProofs").and_then(JsonVal::as_str);
                    if let Some(proofs) = item.get("Proofs").and_then(JsonVal::as_arr) {
                        emit_proofs(&loc, None, Some(question.trim()), answer, with_p, proofs);
                    }
                    continue;
                }

                // Canon / Article format: Article, Title?, Content, Proofs[]
                if let Some(proofs) = item.get("Proofs").and_then(JsonVal::as_arr) {
                    let art = item
                        .get("Article")
                        .or_else(|| item.get("Number"))
                        .map(json_id_string)
                        .unwrap_or_default();
                    let art_title = item.get("Title").and_then(JsonVal::as_str).map(str::trim);
                    let topic_tag = art_title.and_then(normalize_tag);
                    let loc = format!("Art. {art}");
                    let plain = item.get("Content").and_then(JsonVal::as_str).unwrap_or("");
                    let with_p = item.get("ContentWithProofs").and_then(JsonVal::as_str);
                    emit_proofs(&loc, topic_tag, art_title, plain, with_p, proofs);
                }
            }
        } else if let Some(proofs) = data.get("Proofs").and_then(JsonVal::as_arr) {
            // Single-body Creed format: { Content, ContentWithProofs?, Proofs[] }
            let plain = data.get("Content").and_then(JsonVal::as_str).unwrap_or("");
            let with_p = data.get("ContentWithProofs").and_then(JsonVal::as_str);
            emit_proofs("Text", None, None, plain, with_p, proofs);
        }
    }

    if total_proofs == 0 {
        warnings.push(format!(
            "'{title_raw}' contains no Scripture proof-texts ('Proofs') to anchor in .leaf."
        ));
    }

    (entries, skipped, meta)
}

// ---------- 3. unfoldingWord Translation Notes TSV (`unfoldingword`) ----------

/// Extracts canonical 3-letter USFM book code from filenames like `tn_ROM.tsv`, `en_tn_46-ROM.tsv`, `ROM.tsv`.
fn book_code_from_filename(filename: Option<&str>) -> Option<&'static str> {
    let fname = filename?;
    let base = fname.rsplit(['/', '\\']).next().unwrap_or(fname);
    let stem = base.split('.').next().unwrap_or(base);
    // Try last dash/underscore token first (`tn_ROM` -> `ROM`, `en_tn_46-ROM` -> `ROM`)
    for tok in stem.rsplit(['_', '-']) {
        if tok.len() == 3 {
            if let Some(code) = resolve_book_code(tok) {
                return Some(code);
            }
        }
    }
    resolve_book_code(stem)
}

/// Strips Door43 internal resource-container wikilinks (`[[rc://*/ta/man/translate/figs-you]]`)
/// into readable plain labels (`figs-you`) so they never collide with `.leaf` `[[REF]]` links.
fn strip_utn_rc_wikilinks(s: &str) -> String {
    if !s.contains("[[rc://") {
        return s.to_string();
    }
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(idx) = rest.find("[[rc://") {
        out.push_str(&rest[..idx]);
        let after = &rest[idx + 2..];
        if let Some(end) = after.find("]]") {
            let uri = &after[..end];
            let slug = uri.rsplit('/').next().unwrap_or(uri);
            out.push_str(slug);
            rest = &after[end + 2..];
        } else {
            out.push_str("[[rc://");
            rest = &rest[idx + 7..];
        }
    }
    out.push_str(rest);
    out
}

/// Rewrites Door43 markdown links like `([1:1–15](../01/01.md))` or `([3:16](../../jhn/03/16.md))`
/// into clean `[[CANON.REF]]` inline links and strips markdown heading prefixes (`### `).
fn clean_utn_note(raw: &str, book_code: &str) -> String {
    let unescaped = raw
        .replace("\\n", "\n")
        .replace("<br/>", "\n")
        .replace("<br />", "\n")
        .replace("<br>", "\n");

    let no_rc = strip_utn_rc_wikilinks(&unescaped);
    let converted = rewrite_utn_md_links(&no_rc, book_code);
    let cleaned = clean_prose(&converted);

    // Strip markdown heading hashes (`# `, `## `, `### `) cleanly
    let mut lines = Vec::new();
    for line in cleaned.lines() {
        let trimmed = line.trim();
        let stripped = trimmed.trim_start_matches('#');
        if stripped.len() < trimmed.len() && stripped.starts_with(' ') {
            lines.push(stripped.trim().to_string());
        } else {
            lines.push(trimmed.to_string());
        }
    }
    link_inline_refs(&lines.join("\n"))
}

fn rewrite_utn_md_links(s: &str, book_code: &str) -> String {
    let bytes = s.as_bytes();
    let len = bytes.len();
    let mut out = String::with_capacity(len);
    let mut i = 0usize;

    while i < len {
        if bytes[i] == b'[' && !(i + 1 < len && bytes[i + 1] == b'[') {
            if let Some(close_br) = s[i + 1..].find(']') {
                let label_start = i + 1;
                let label_end = label_start + close_br;
                if label_end + 1 < len && bytes[label_end + 1] == b'(' {
                    if let Some(close_par) = s[label_end + 2..].find(')') {
                        let label = &s[label_start..label_end];
                        let target = &s[label_end + 2..label_end + 2 + close_par];
                        let end_idx = label_end + 2 + close_par + 1;

                        // Determine book from relative target (`../../jhn/03/16.md`) or current book
                        let link_book = infer_book_from_utn_path(target).unwrap_or(book_code);
                        if let Some(canon) = parse_flexible_ref(label, Some(link_book), None) {
                            out.push_str("[[");
                            out.push_str(&canon);
                            out.push_str("]]");
                            i = end_idx;
                            continue;
                        }
                        // Non-Scripture link (e.g., rc:// TA article): keep readable label text
                        out.push_str(label);
                        i = end_idx;
                        continue;
                    }
                }
            }
        }
        let ch = s[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

fn infer_book_from_utn_path(path: &str) -> Option<&'static str> {
    for seg in path.split('/') {
        if seg.len() == 3 && seg.chars().all(|c| c.is_ascii_alphanumeric()) {
            if let Some(code) = resolve_book_code(seg) {
                return Some(code);
            }
        }
    }
    None
}

pub(crate) fn import_unfoldingword(
    content: &str,
    filename: Option<&str>,
    warnings: &mut Vec<String>,
) -> (Vec<RawEntry>, usize, MarkdownDocMeta) {
    let mut entries = Vec::new();
    let mut skipped = 0usize;
    let mut meta = MarkdownDocMeta {
        by: Some("source:unfoldingword-tn".into()),
        ..Default::default()
    };

    let clean_content = content.trim_start_matches('\u{feff}');
    let mut lines = clean_content.lines();
    let Some(header_line) = lines.next() else {
        return (entries, 0, meta);
    };
    let headers: Vec<&str> = header_line.split('\t').map(str::trim).collect();
    let is_v2 = headers.first().is_some_and(|h| h.eq_ignore_ascii_case("Reference"));
    let is_v1 = headers.len() >= 9
        && headers[0].eq_ignore_ascii_case("Book")
        && headers[1].eq_ignore_ascii_case("Chapter");

    if !is_v2 && !is_v1 {
        warnings.push("Unrecognized unfoldingWord Translation Notes TSV header.".into());
        return (entries, 1, meta);
    }

    let fallback_book = book_code_from_filename(filename);
    let mut seen_books: HashSet<&'static str> = HashSet::new();

    for raw_line in lines {
        if raw_line.trim().is_empty() {
            continue;
        }
        let cols: Vec<&str> = raw_line.split('\t').collect();
        let (book_code, ref_spec, raw_tags, support_ref, quote, note_raw) = if is_v2 {
            if cols.len() < 7 {
                skipped += 1;
                continue;
            }
            let Some(bk) = fallback_book else {
                skipped += 1;
                if warnings.is_empty() {
                    warnings.push(
                        "7-column unfoldingWord TSV requires book code in filename (e.g. tn_ROM.tsv)."
                            .into(),
                    );
                }
                continue;
            };
            (bk, cols[0].trim(), cols[2].trim(), cols[3].trim(), cols[4].trim(), cols[6])
        } else {
            if cols.len() < 9 {
                skipped += 1;
                continue;
            }
            let Some(bk) = resolve_book_code(cols[0]) else {
                skipped += 1;
                continue;
            };
            let ch = cols[1].trim();
            let vs = cols[2].trim();
            let spec = if ch.eq_ignore_ascii_case("front") {
                "front:intro".to_string()
            } else if vs.eq_ignore_ascii_case("intro") {
                format!("{ch}:intro")
            } else {
                format!("{ch}:{vs}")
            };
            // Store spec in owned string by handling inline below
            let q = if !cols[7].trim().is_empty() { cols[7].trim() } else { cols[5].trim() };
            let (canon_opt, extra_tag) = resolve_utn_ref(bk, &spec);
            let Some(canon) = canon_opt else {
                skipped += 1;
                continue;
            };
            seen_books.insert(bk);
            let body = build_utn_body(q, cols[8], bk);
            if body.is_empty() {
                continue;
            }
            let tags = collect_utn_tags(extra_tag, "", cols[4].trim());
            entries.push(RawEntry {
                ref_str: canon,
                kind: "note",
                text: Some(body),
                tags,
                ..Default::default()
            });
            continue;
        };

        let (canon_opt, extra_tag) = resolve_utn_ref(book_code, ref_spec);
        let Some(canon) = canon_opt else {
            skipped += 1;
            continue;
        };
        seen_books.insert(book_code);

        let body = build_utn_body(quote, note_raw, book_code);
        if body.is_empty() {
            continue;
        }
        let tags = collect_utn_tags(extra_tag, raw_tags, support_ref);
        entries.push(RawEntry {
            ref_str: canon,
            kind: "note",
            text: Some(body),
            tags,
            ..Default::default()
        });
    }

    if seen_books.len() == 1 {
        let bk = *seen_books.iter().next().unwrap();
        let name = BOOKS.iter().find(|b| b.code == bk).map(|b| b.name).unwrap_or(bk);
        meta.title = Some(format!("unfoldingWord Translation Notes — {name}"));
    } else {
        meta.title = Some("unfoldingWord Translation Notes".into());
    }

    (entries, skipped, meta)
}

fn resolve_utn_ref(book_code: &str, spec: &str) -> (Option<String>, Option<&'static str>) {
    let low = spec.trim().to_ascii_lowercase();
    if low == "front:intro" || low == "front" {
        return (parse_ref(book_code).map(|p| p.canonical), Some("#introduction"));
    }
    if let Some(ch_raw) = low.strip_suffix(":intro") {
        let cand = format!("{book_code}.{ch_raw}");
        return (parse_ref(&cand).map(|p| p.canonical), Some("#chapter-intro"));
    }
    let norm = spec.trim().replace(['\u{2013}', '\u{2014}'], "-").replace(':', ".");
    let cand = format!("{book_code}.{norm}");
    (parse_ref(&cand).map(|p| p.canonical), None)
}

fn build_utn_body(quote: &str, note_raw: &str, book_code: &str) -> String {
    let note = clean_utn_note(note_raw, book_code);
    if note.is_empty() {
        return String::new();
    }
    let q = quote.trim();
    if !q.is_empty() && q != "0" && !note.starts_with(q) {
        format!("Quote: {q}\n{note}")
    } else {
        note
    }
}

fn collect_utn_tags(extra: Option<&'static str>, raw_tags: &str, support_ref: &str) -> Vec<String> {
    let mut tags = vec!["#translation-note".into()];
    if let Some(e) = extra {
        tags.push(e.to_string());
    }
    for tok in raw_tags.split([',', ';', ' ']) {
        if let Some(nt) = normalize_tag(tok) {
            if !tags.contains(&nt) {
                tags.push(nt);
            }
        }
    }
    let sr = support_ref.trim();
    if !sr.is_empty() {
        let slug = sr.rsplit('/').next().unwrap_or(sr);
        if let Some(nt) = normalize_tag(slug) {
            if !tags.contains(&nt) {
                tags.push(nt);
            }
        }
    }
    tags
}

// ---------- 4. Patristic / Historical Commentaries (`patristic`) ----------

/// Converts a historical period string like `"AD735"`, `"AD397"`, `"354-430"` to a century tag (`#c8`, `#c4`).
fn century_tag_from_period(period: &str) -> Option<String> {
    let p = period.trim().to_ascii_uppercase();
    if p.is_empty() {
        return None;
    }
    let is_bc = p.contains("BC");
    let digits: String = p.chars().skip_while(|c| !c.is_ascii_digit()).take_while(|c| c.is_ascii_digit()).collect();
    let year = digits.parse::<u32>().ok()?;
    if year == 0 || year > 2100 {
        return None;
    }
    let century = ((year - 1) / 100) + 1;
    if is_bc {
        Some(format!("#bc-c{century}"))
    } else {
        Some(format!("#c{century}"))
    }
}

fn resolve_patristic_ref(obj: &JsonVal) -> Option<String> {
    if let Some(r) = obj
        .get("verse_reference")
        .or_else(|| obj.get("ref"))
        .or_else(|| obj.get("reference"))
        .and_then(JsonVal::as_str)
    {
        if let Some(canon) = parse_flexible_ref(r, None, None) {
            return Some(canon);
        }
    }
    let book_raw = obj.get("book").and_then(JsonVal::as_str)?;
    let book = resolve_book_code(book_raw)?;
    let ch = obj
        .get("chapter")
        .and_then(|v| v.as_i64().or_else(|| v.as_str().and_then(|s| s.trim().parse().ok())))
        .and_then(|n| u16::try_from(n).ok())?;
    let v_start = obj
        .get("verse")
        .or_else(|| obj.get("verse_start"))
        .and_then(|v| v.as_i64().or_else(|| v.as_str().and_then(|s| s.trim().parse().ok())))
        .and_then(|n| u16::try_from(n).ok());
    let v_end = obj
        .get("verse_end")
        .and_then(|v| v.as_i64().or_else(|| v.as_str().and_then(|s| s.trim().parse().ok())))
        .and_then(|n| u16::try_from(n).ok());

    let cand = match (v_start, v_end) {
        (Some(vs), Some(ve)) if ve > vs => format!("{book}.{ch}.{vs}-{ve}"),
        (Some(vs), _) => format!("{book}.{ch}.{vs}"),
        (None, _) => format!("{book}.{ch}"),
    };
    parse_ref(&cand).map(|p| p.canonical)
}

fn push_patristic_item(
    canon_ref: &str,
    author: &str,
    period: Option<&str>,
    work_note: Option<&str>,
    raw_body: &str,
    entries: &mut Vec<RawEntry>,
) {
    let cleaned = clean_prose(raw_body);
    if cleaned.is_empty() {
        return;
    }
    let linked = link_inline_refs(&cleaned);
    let body = match work_note.map(str::trim).filter(|s| !s.is_empty()) {
        Some(w) => format!("{w}\n{linked}"),
        None => linked,
    };
    let mut tags = vec!["#patristic".into()];
    if let Some(ct) = period.and_then(century_tag_from_period) {
        if !tags.contains(&ct) {
            tags.push(ct);
        }
    }
    let by = slugify_source_actor(author);
    entries.push(RawEntry {
        ref_str: canon_ref.to_string(),
        kind: "note",
        text: Some(body),
        tags,
        by,
        ..Default::default()
    });
}

fn ingest_patristic_verse_obj(obj: &JsonVal, entries: &mut Vec<RawEntry>, skipped: &mut usize) {
    let Some(canon_ref) = resolve_patristic_ref(obj) else {
        *skipped += 1;
        return;
    };

    if let Some(comms) = obj.get("commentaries").and_then(JsonVal::as_arr) {
        for c in comms {
            let author = c.get("author").and_then(JsonVal::as_str).unwrap_or("patristic");
            let period = c
                .get("period")
                .or_else(|| c.get("date"))
                .and_then(JsonVal::as_str);
            let work = c
                .get("work")
                .or_else(|| c.get("append_to_author_name"))
                .and_then(JsonVal::as_str);
            let text = c
                .get("content")
                .or_else(|| c.get("quote"))
                .or_else(|| c.get("text"))
                .and_then(JsonVal::as_str)
                .unwrap_or("");
            push_patristic_item(&canon_ref, author, period, work, text, entries);
        }
        return;
    }

    // Flat HistoricalChristianFaith entry: `{ ref, author, quote|content|text, ... }`
    let text = obj
        .get("content")
        .or_else(|| obj.get("quote"))
        .or_else(|| obj.get("text"))
        .and_then(JsonVal::as_str)
        .unwrap_or("");
    if !text.trim().is_empty() {
        let author = obj.get("author").and_then(JsonVal::as_str).unwrap_or("patristic");
        let period = obj
            .get("period")
            .or_else(|| obj.get("date"))
            .and_then(JsonVal::as_str);
        let work = obj
            .get("work")
            .or_else(|| obj.get("append_to_author_name"))
            .and_then(JsonVal::as_str);
        push_patristic_item(&canon_ref, author, period, work, text, entries);
    }
}

/// Parses raw `HistoricalChristianFaith/Commentaries-Database` `[[commentary]]` TOML files.
fn import_patristic_toml(
    content: &str,
    filename: Option<&str>,
    warnings: &mut Vec<String>,
) -> (Vec<RawEntry>, usize, MarkdownDocMeta) {
    let mut entries = Vec::new();
    let mut skipped = 0usize;
    let meta = MarkdownDocMeta {
        title: Some("Historical Christian Commentaries".into()),
        by: Some("source:patristic".into()),
        ..Default::default()
    };

    // Infer passage reference & author from path/filename when available
    // e.g. "Augustine of Hippo/Romans/8_1-4.toml" or "Romans/1 Kings 19_10-18.toml"
    let default_ref = filename.and_then(|f| {
        let base = f.rsplit(['/', '\\']).next().unwrap_or(f);
        let stem = base.strip_suffix(".toml").unwrap_or(base).replace('_', ":");
        parse_flexible_ref(&stem, None, None)
    });
    let default_author = filename.and_then(|f| {
        let parts: Vec<&str> = f.split(['/', '\\']).filter(|p| !p.is_empty()).collect();
        if parts.len() >= 2 {
            Some(parts[parts.len() - 2].to_string())
        } else {
            None
        }
    });

    let mut cur_quote: Option<String> = None;
    let mut cur_author: Option<String> = None;
    let mut cur_append: Option<String> = None;
    let mut cur_ref: Option<String> = None;
    let mut in_multiline: Option<(&str, String)> = None; // (delimiter ''' or """, buffer)
    let mut multiline_key = String::new();

    let flush_block = |quote: &mut Option<String>,
                       author: &mut Option<String>,
                       append: &mut Option<String>,
                       ref_opt: &mut Option<String>,
                       entries: &mut Vec<RawEntry>,
                       skipped: &mut usize| {
        let Some(q) = quote.take() else {
            *author = None;
            *append = None;
            *ref_opt = None;
            return;
        };
        let r = ref_opt.take().or_else(|| default_ref.clone());
        let a = author
            .take()
            .or_else(|| default_author.clone())
            .unwrap_or_else(|| "patristic".into());
        let w = append.take();
        if let Some(canon_ref) = r {
            push_patristic_item(&canon_ref, &a, None, w.as_deref(), &q, entries);
        } else {
            *skipped += 1;
        }
    };

    for raw_line in content.lines() {
        if let Some((delim, mut buf)) = in_multiline.take() {
            if let Some(end_idx) = raw_line.find(delim) {
                if !buf.is_empty() {
                    buf.push('\n');
                }
                buf.push_str(&raw_line[..end_idx]);
                match multiline_key.as_str() {
                    "quote" | "content" | "text" => cur_quote = Some(buf),
                    "append_to_author_name" => cur_append = Some(buf),
                    _ => {}
                }
                multiline_key.clear();
            } else {
                if !buf.is_empty() {
                    buf.push('\n');
                }
                buf.push_str(raw_line);
                in_multiline = Some((delim, buf));
            }
            continue;
        }

        let trimmed = raw_line.trim();
        if trimmed == "[[commentary]]" {
            flush_block(
                &mut cur_quote,
                &mut cur_author,
                &mut cur_append,
                &mut cur_ref,
                &mut entries,
                &mut skipped,
            );
            continue;
        }
        if let Some((k_raw, v_raw)) = trimmed.split_once('=') {
            let key = k_raw.trim().to_ascii_lowercase();
            let val = v_raw.trim();
            if let Some(rest) = val.strip_prefix("'''") {
                if let Some(end_idx) = rest.find("'''") {
                    let s = rest[..end_idx].to_string();
                    if matches!(key.as_str(), "quote" | "content" | "text") {
                        cur_quote = Some(s);
                    }
                } else {
                    multiline_key = key;
                    in_multiline = Some(("'''", rest.to_string()));
                }
                continue;
            }
            if let Some(rest) = val.strip_prefix("\"\"\"") {
                if let Some(end_idx) = rest.find("\"\"\"") {
                    let s = rest[..end_idx].to_string();
                    if matches!(key.as_str(), "quote" | "content" | "text") {
                        cur_quote = Some(s);
                    }
                } else {
                    multiline_key = key;
                    in_multiline = Some(("\"\"\"", rest.to_string()));
                }
                continue;
            }
            let unquoted = val
                .trim_matches(|c| c == '"' || c == '\'')
                .replace("\\\"", "\"")
                .replace("\\n", "\n");
            match key.as_str() {
                "quote" | "content" | "text" => cur_quote = Some(unquoted),
                "author" => cur_author = Some(unquoted),
                "append_to_author_name" | "work" => cur_append = Some(unquoted),
                "ref" | "verse" | "reference" => {
                    cur_ref = parse_flexible_ref(&unquoted, None, None);
                }
                _ => {}
            }
        }
    }
    flush_block(
        &mut cur_quote,
        &mut cur_author,
        &mut cur_append,
        &mut cur_ref,
        &mut entries,
        &mut skipped,
    );

    if entries.is_empty() && skipped > 0 {
        warnings.push("Patristic TOML entries required a Bible ref in filename or 'ref' field.".into());
    }
    (entries, skipped, meta)
}

pub(crate) fn import_patristic(
    content: &str,
    filename: Option<&str>,
    warnings: &mut Vec<String>,
) -> (Vec<RawEntry>, usize, MarkdownDocMeta) {
    let trimmed = content.trim_start();
    if trimmed.starts_with("[[commentary]]")
        || filename.is_some_and(|f| f.to_ascii_lowercase().ends_with(".toml"))
        || (!trimmed.starts_with('{') && !trimmed.starts_with('[') && trimmed.contains("[[commentary]]"))
    {
        return import_patristic_toml(content, filename, warnings);
    }

    let mut entries = Vec::new();
    let mut skipped = 0usize;
    let mut meta = MarkdownDocMeta {
        title: Some("Patristic Commentaries".into()),
        by: Some("source:patristic".into()),
        ..Default::default()
    };

    let Ok(root) = parse_json(content) else {
        warnings.push("Invalid Patristic JSON.".into());
        return (entries, 1, meta);
    };

    if let Some(title) = root.get("title").and_then(JsonVal::as_str) {
        meta.title = Some(title.to_string());
    }

    if let Some(arr) = root.as_arr() {
        for obj in arr {
            ingest_patristic_verse_obj(obj, &mut entries, &mut skipped);
        }
    } else if let Some(verses) = root
        .get("verses")
        .or_else(|| root.get("entries"))
        .and_then(JsonVal::as_arr)
    {
        for obj in verses {
            ingest_patristic_verse_obj(obj, &mut entries, &mut skipped);
        }
    } else {
        ingest_patristic_verse_obj(&root, &mut entries, &mut skipped);
    }

    // Specialize title if all entries belong to a single Bible book
    let books: HashSet<&str> = entries
        .iter()
        .filter_map(|e| e.ref_str.split('.').next())
        .collect();
    if books.len() == 1 && root.get("title").is_none() {
        let bk = *books.iter().next().unwrap();
        let name = BOOKS.iter().find(|b| b.code == bk).map(|b| b.name).unwrap_or(bk);
        meta.title = Some(format!("Patristic Commentaries — {name}"));
    }

    (entries, skipped, meta)
}
