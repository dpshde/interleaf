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
use interleaf_core::refs::{canonical_ref_order_key, expand_ref_to_verses, lookup_book, parse_ref, BOOKS};
use interleaf_core::workspace::normalize_tag;
use std::collections::{BTreeMap, HashSet};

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
        if ch == 'æ' || ch == 'Æ' {
            slug.push_str("ae");
            last_dash = false;
        } else if ch == 'œ' || ch == 'Œ' {
            slug.push_str("oe");
            last_dash = false;
        } else if let Some(a) = fold_ascii_char(ch) {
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
        "1sm" | "1sa" | "sa1" | "1sam" | "1samuel" | "isam" | "isamuel" | "1kgdms" => Some("1SA"),
        "2sm" | "2sa" | "sa2" | "2sam" | "2samuel" | "iisam" | "iisamuel" | "2kgdms" => Some("2SA"),
        "1ki" | "ki1" | "1kgs" | "1kg" | "kg1" | "1k" | "1kings" | "ikgs" | "ikings" | "3kgdms" => Some("1KI"),
        "2ki" | "ki2" | "2kgs" | "2kg" | "kg2" | "2k" | "2kings" | "iikgs" | "iikings" | "4kgdms" => Some("2KI"),
        "1ch" | "ch1" | "1chr" | "1chron" | "1chronicles" | "ichr" | "ichron" => Some("1CH"),
        "2ch" | "ch2" | "2chr" | "2chron" | "2chronicles" | "iichr" | "iichron" => Some("2CH"),
        "jg" | "jgs" | "judg" | "jdg" | "judges" => Some("JDG"),
        "jo" | "jos" | "josh" | "joshua" => Some("JOS"),
        "ru" | "rut" | "ruth" => Some("RUT"),
        "ezr" | "ezra" => Some("EZR"),
        "neh" | "ne" | "nehemiah" => Some("NEH"),
        "es" | "est" | "esth" | "esther" => Some("EST"),
        "jb" | "job" => Some("JOB"),
        "ps" | "psa" | "pss" | "psalm" | "psalms" => Some("PSA"),
        "prv" | "pro" | "prov" | "pr" | "proverbs" => Some("PRO"),
        "eccl" | "ecc" | "ec" | "qoh" | "ecclesiastes" => Some("ECC"),
        "sg" | "sng" | "sol" | "song" | "sos" | "cant" | "canticles" | "songofsolomon" | "songofsongs" => {
            Some("SNG")
        }
        "is" | "isa" | "isaiah" => Some("ISA"),
        "jer" | "je" | "jeremiah" => Some("JER"),
        "lam" | "la" | "lamentations" => Some("LAM"),
        "ez" | "ezk" | "ezek" | "ezekiel" | "exekiel" => Some("EZK"),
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
        "1co" | "co1" | "1cor" | "1corinthians" | "icor" => Some("1CO"),
        "2co" | "co2" | "2cor" | "2corinthians" | "iicor" => Some("2CO"),
        "ga" | "gal" | "galatians" => Some("GAL"),
        "eph" | "ephes" | "ephesians" => Some("EPH"),
        "php" | "phil" | "phi" | "philippians" => Some("PHP"),
        "col" | "colossians" => Some("COL"),
        "1th" | "th1" | "1thes" | "1thess" | "1thessalonians" | "ithess" => Some("1TH"),
        "2th" | "th2" | "2thes" | "2thess" | "2thessalonians" | "iithess" => Some("2TH"),
        "1ti" | "ti1" | "1tim" | "1timothy" | "itim" => Some("1TI"),
        "2ti" | "ti2" | "2tim" | "2timothy" | "iitim" => Some("2TI"),
        "tit" | "ti" | "titus" => Some("TIT"),
        "phm" | "phlm" | "philemon" => Some("PHM"),
        "heb" | "hebrews" => Some("HEB"),
        "ja" | "jas" | "jam" | "jm" | "james" => Some("JAS"),
        "1pe" | "pe1" | "1pet" | "1pt" | "1peter" | "ipet" => Some("1PE"),
        "2pe" | "pe2" | "2pet" | "2pt" | "2peter" | "iipet" => Some("2PE"),
        "1jn" | "jn1" | "1jo" | "jo1" | "1joh" | "1john" | "ijohn" | "ijn" => Some("1JN"),
        "2jn" | "jn2" | "2jo" | "jo2" | "2joh" | "2john" | "iijohn" | "iijn" => Some("2JN"),
        "3jn" | "jn3" | "3jo" | "jo3" | "3joh" | "3john" | "iiijohn" | "iiijn" => Some("3JN"),
        "jud" | "jde" | "jude" => Some("JUD"),
        "re" | "rev" | "apoc" | "revelation" | "revelations" => Some("REV"),
        "gn" | "ge" | "gen" | "genesis" => Some("GEN"),
        "ex" | "exo" | "exod" | "exodus" => Some("EXO"),
        "lv" | "le" | "lev" | "leviticus" => Some("LEV"),
        "nm" | "nu" | "num" | "numbers" => Some("NUM"),
        "dt" | "de" | "deu" | "deut" | "deuteronomy" => Some("DEU"),
        // Deuterocanonical aliases
        "tob" | "tobit" => Some("TOB"),
        "jdt" | "jdth" | "judith" => Some("JDT"),
        "esg" | "addesth" | "gkest" => Some("ESG"),
        "wis" | "wisd" | "wisdom" | "wisdomofsolomon" => Some("WIS"),
        "sir" | "sirach" | "ecclus" | "ecclesiasticus" => Some("SIR"),
        "bar" | "baruch" => Some("BAR"),
        "s3y" | "prazar" | "songofthree" => Some("S3Y"),
        "sus" | "susanna" => Some("SUS"),
        "bel" => Some("BEL"),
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

/// Strips verse-part suffixes (`a`..`d`) that follow a verse digit after `:` or `.`
/// (e.g. `"1Pet 2:9c"` -> `"1Pet 2:9"`, `"Isa 7:14a-15b"` -> `"Isa 7:14-15"`).
fn strip_verse_part_suffixes(s: &str) -> String {
    if !s.contains(':') && !s.contains('.') {
        return s.to_string();
    }
    let bytes = s.as_bytes();
    let len = bytes.len();
    let mut out = String::with_capacity(len);
    let mut seen_sep = false;
    let mut i = 0usize;
    while i < len {
        let b = bytes[i];
        if b == b':' || b == b'.' {
            seen_sep = true;
            out.push(b as char);
            i += 1;
            continue;
        }
        if seen_sep
            && matches!(b, b'a'..=b'd')
            && i > 0
            && bytes[i - 1].is_ascii_digit()
            && (i + 1 >= len || !bytes[i + 1].is_ascii_alphabetic())
        {
            i += 1;
            continue;
        }
        let ch = s[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

/// Parses OSIS, human, repeated-book range (`Ps.19.1-Ps.19.3`), or contextual shorthand refs
/// (`4:7-8`, `10-12`) and validates strictly through `interleaf_core::refs::parse_ref`.
pub(crate) fn parse_flexible_ref(
    raw: &str,
    ctx_book: Option<&str>,
    ctx_chapter: Option<u16>,
) -> Option<String> {
    let trimmed = raw
        .trim()
        .replace(['\u{2013}', '\u{2014}'], "-")
        .trim_matches(|c: char| matches!(c, '(' | ')' | '[' | ']' | ';' | ',' | '.' | ' '))
        .to_string();
    let cleaned = strip_verse_part_suffixes(&trimmed);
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
/// Handles numbered books (`1 Cor 6:19`, `1Cor.6.19`, `2 Kgs 5:1`), SWORD suffix-digit codes
/// (`Co1 15:35`, `Pe2 3:13`), and multi-word books (`Song of Solomon 2:1`).
fn split_book_prefix(s: &str) -> Option<(&str, &str)> {
    let bytes = s.as_bytes();
    let len = bytes.len();
    let mut i = 0usize;
    let mut had_leading_digit = false;

    // Optional leading book number ("1 ", "2 ", "3 ", "4 ", or glued "1Cor")
    if i < len && matches!(bytes[i], b'1'..=b'4') {
        had_leading_digit = true;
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
            // Keep SWORD suffix digit (`Sa1`, `Kg2`, `Co1`, `Pe2`) attached to book token
            if !had_leading_digit
                && i - start_alpha <= 3
                && matches!(b, b'1'..=b'3')
                && bytes[i - 1].is_ascii_alphabetic()
                && bytes.get(i + 1).is_some_and(|nx| *nx == b' ' || *nx == b'.')
                && legacy_book_code(&s[..=i]).is_some()
            {
                i += 1;
                continue;
            }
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
/// carry-forward `(book, chapter)` context (e.g. `"4:7,8; Isa 54:17; Joh 3:18,19; 5:24"`
/// and chapter lists like `"Joshua 3, 4"`).
fn parse_ref_list(raw: &str, initial_book: Option<&str>, initial_chapter: Option<u16>) -> Vec<String> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    let mut cur_book: Option<String> = initial_book.map(str::to_string);
    let mut cur_ch: Option<u16> = initial_chapter;
    let mut chapter_only_mode = false;

    for semi in raw.split(';') {
        for part in semi.split(',') {
            let tok = part.trim();
            if tok.is_empty() {
                continue;
            }
            let parsed_canon = if chapter_only_mode
                && tok.chars().all(|c| c.is_ascii_digit() || matches!(c, '-' | '\u{2013}' | '\u{2014}' | ' '))
                && tok.chars().any(|c| c.is_ascii_digit())
            {
                cur_book.as_deref().and_then(|bk| {
                    let norm = tok.replace(['\u{2013}', '\u{2014}'], "-").replace(' ', "");
                    parse_ref(&format!("{bk}.{norm}")).map(|p| p.canonical)
                })
            } else {
                parse_flexible_ref(tok, cur_book.as_deref(), cur_ch)
            };
            if let Some(canon) = parsed_canon {
                if let Some(p) = parse_ref(&canon) {
                    cur_book = Some(p.book);
                    if p.chapter.is_some() && p.verse_start.is_none() {
                        chapter_only_mode = true;
                        cur_ch = None;
                    } else if p.chapter.is_some() {
                        chapter_only_mode = false;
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

fn to_roman_upper(mut n: u16) -> String {
    const TABLE: &[(u16, &str)] = &[
        (100, "C"),
        (90, "XC"),
        (50, "L"),
        (40, "XL"),
        (10, "X"),
        (9, "IX"),
        (5, "V"),
        (4, "IV"),
        (1, "I"),
    ];
    let mut out = String::new();
    for &(val, sym) in TABLE {
        while n >= val {
            out.push_str(sym);
            n -= val;
        }
    }
    out
}

/// Converts a canonical Roman numeral string (`"i"`..`"cl"`, 1..=150) into its chapter number.
pub(crate) fn parse_roman_chapter(raw: &str) -> Option<u16> {
    if raw.is_empty() || raw.len() > 8 {
        return None;
    }
    let mut total: i32 = 0;
    let mut prev: i32 = 0;
    for b in raw.bytes().rev() {
        let val = match b.to_ascii_lowercase() {
            b'i' => 1,
            b'v' => 5,
            b'x' => 10,
            b'l' => 50,
            b'c' => 100,
            _ => return None,
        };
        if val < prev {
            total -= val;
        } else {
            total += val;
            prev = val;
        }
    }
    if (1..=150).contains(&total) && to_roman_upper(total as u16).eq_ignore_ascii_case(raw) {
        Some(total as u16)
    } else {
        None
    }
}

/// Unwraps non-reference editorial `[[...]]` comments (e.g. Luther's `[[This sermon is split...]]`)
/// into single brackets `[...]` while preserving valid canonical `[[CANON.REF]]` wikilinks
/// and preventing triple brackets `[[[` / `]]]`.
fn sanitize_non_ref_double_brackets(text: &str) -> String {
    if !text.contains("[[") {
        return text.to_string();
    }
    let bytes = text.as_bytes();
    let len = bytes.len();
    let mut out = String::with_capacity(len + 8);
    let mut i = 0usize;
    while i < len {
        if i + 2 < len && bytes[i] == b'[' && bytes[i + 1] == b'[' && bytes[i + 2] == b'[' {
            out.push_str("[ ");
            i += 1;
            continue;
        }
        if i + 1 < len && bytes[i] == b'[' && bytes[i + 1] == b'[' {
            if let Some(rel_end) = text[i + 2..].find("]]") {
                let inner = &text[i + 2..i + 2 + rel_end];
                let is_valid_ref = !inner.contains('\n')
                    && parse_ref(inner).is_some_and(|p| p.canonical == inner);
                if is_valid_ref {
                    if out.ends_with('[') {
                        out.push(' ');
                    }
                    out.push_str("[[");
                    out.push_str(inner);
                    out.push_str("]]");
                } else {
                    // Preserve single brackets around editorial notes so inline citations inside still link!
                    out.push('[');
                    if inner.starts_with('[') {
                        out.push(' ');
                    }
                    out.push_str(inner);
                    if inner.ends_with(']') {
                        out.push(' ');
                    }
                    out.push(']');
                }
                i = i + 2 + rel_end + 2;
                if i < len && bytes[i] == b']' && out.ends_with("]]") {
                    out.push(' ');
                }
                continue;
            }
        }
        let ch = text[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

/// Matches a chained same-book `chapter:verse` continuation immediately following `[[BOOK.CH.V]]`,
/// e.g. `"; 97:11"`, `", 4:1"`, `",21:6"`, `"; 26:4-5"`.
/// Returns `(separator_to_emit, canonical_ref, end_idx_in_text)`.
fn try_match_chained_ch_verse(text: &str, start: usize, book_code: &str) -> Option<(&'static str, String, usize)> {
    let bytes = text.as_bytes();
    let len = bytes.len();
    if start >= len || !matches!(bytes[start], b';' | b',') {
        return None;
    }
    let sep_char = bytes[start];
    let mut pos = start + 1;
    let had_space = pos < len && bytes[pos] == b' ';
    while pos < len && bytes[pos] == b' ' {
        pos += 1;
    }
    if pos >= len || !bytes[pos].is_ascii_digit() {
        return None;
    }

    let ch_start = pos;
    while pos < len && bytes[pos].is_ascii_digit() {
        pos += 1;
    }
    if pos == ch_start || pos >= len || bytes[pos] != b':' {
        return None;
    }
    let ch_str = &text[ch_start..pos];
    pos += 1;

    let v1_start = pos;
    while pos < len && bytes[pos].is_ascii_digit() {
        pos += 1;
    }
    if pos == v1_start {
        return None;
    }
    let v1_str = &text[v1_start..pos];

    let mut candidate = format!("{book_code}.{ch_str}.{v1_str}");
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
                    candidate = format!("{book_code}.{ch_str}.{v1_str}-{n2}.{v2}");
                    pos = p3;
                }
            } else {
                candidate = format!("{book_code}.{ch_str}.{v1_str}-{n2}");
                pos = p2;
            }
        }
    }

    if pos < len && bytes[pos].is_ascii_alphanumeric() {
        if pos != after_v1 && (after_v1 >= len || !bytes[after_v1].is_ascii_alphanumeric()) {
            pos = after_v1;
            candidate = format!("{book_code}.{ch_str}.{v1_str}");
        } else {
            return None;
        }
    }

    let parsed = parse_ref(&candidate)?;
    let sep_out = match (sep_char, had_space) {
        (b';', _) => "; ",
        (b',', _) => ", ",
        _ => "; ",
    };
    Some((sep_out, parsed.canonical, pos))
}

/// Scans prose and wraps unambiguous inline Scripture citations (`Ro 1:16`, `Isa 28:17-18`,
/// `1 Cor. 6:19`, SWORD `Pe2 3:13` / `Co1 15:35`, Roman `Rom. xi. 25`, and chained
/// same-book continuations like `Ps 19:1-6; 97:11`) in `[[CANON.REF]]` wikilinks.
///
/// Safety invariants:
/// - Unwraps non-reference editorial `[[...]]` into `[...]` so only valid `[[CANON.REF]]` exist.
/// - Never creates triple brackets `[[[` or `]]]` when citations appear inside `[...]`.
/// - Never modifies URLs (`http://`, `https://`, `rc://`).
/// - Every match is validated through `interleaf_core::refs::parse_ref`.
pub(crate) fn link_inline_refs(raw_text: &str) -> String {
    let cleaned = sanitize_non_ref_double_brackets(raw_text);
    let text = cleaned.as_str();
    let bytes = text.as_bytes();
    let len = bytes.len();
    let mut out = String::with_capacity(len + 64);
    let mut i = 0usize;
    let mut in_wikilink = false;
    let mut last_linked_book: Option<String> = None;

    while i < len {
        if !in_wikilink && i + 1 < len && bytes[i] == b'[' && bytes[i + 1] == b'[' {
            in_wikilink = true;
            if let Some(rel_end) = text[i + 2..].find("]]") {
                let inner = &text[i + 2..i + 2 + rel_end];
                if let Some(p) = parse_ref(inner) {
                    last_linked_book = Some(p.book);
                }
            }
            if out.ends_with('[') {
                out.push(' ');
            }
            out.push_str("[[");
            i += 2;
            continue;
        }
        if in_wikilink {
            if i + 1 < len && bytes[i] == b']' && bytes[i + 1] == b']' {
                in_wikilink = false;
                out.push_str("]]");
                i += 2;
                // Link chained same-book `ch:v` continuations right after an existing `[[BOOK.CH.V]]`
                if let Some(ref bk) = last_linked_book {
                    while let Some((sep, canon2, end2)) = try_match_chained_ch_verse(text, i, bk) {
                        out.push_str(sep);
                        out.push_str("[[");
                        out.push_str(&canon2);
                        out.push_str("]]");
                        i = end2;
                    }
                }
                if i < len && bytes[i] == b']' && !(i + 1 < len && bytes[i + 1] == b']') {
                    out.push(' ');
                }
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
            if let Some((canon, book_code, end_idx)) = try_match_inline_citation(text, i) {
                // If wrapped cleanly in single brackets `[Matt 4:14]`, absorb them into `[[MAT.4.14]]`.
                let wrapped_in_single_brackets = out.ends_with('[')
                    && !out.ends_with("[[")
                    && end_idx < len
                    && bytes[end_idx] == b']'
                    && !(end_idx + 1 < len && bytes[end_idx + 1] == b']');
                if wrapped_in_single_brackets {
                    out.pop();
                } else if out.ends_with('[') && !out.ends_with("[[") {
                    // Prevent `[Gen 2:18, Gen 2:23]` from becoming `[[[GEN.2.18]]`
                    out.push(' ');
                }
                out.push_str("[[");
                out.push_str(&canon);
                out.push_str("]]");
                i = if wrapped_in_single_brackets { end_idx + 1 } else { end_idx };

                // Continue linking chained same-book `; 97:11` / `, 4:1` continuations
                if !wrapped_in_single_brackets {
                    while let Some((sep, canon2, end2)) = try_match_chained_ch_verse(text, i, &book_code) {
                        out.push_str(sep);
                        out.push_str("[[");
                        out.push_str(&canon2);
                        out.push_str("]]");
                        i = end2;
                    }
                    // Prevent `... [[GEN.2.23]]]` triple closing bracket
                    if i < len && bytes[i] == b']' && !(i + 1 < len && bytes[i + 1] == b']') {
                        out.push(' ');
                    }
                }
                continue;
            }
        }

        let ch = text[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }

    out
}

fn try_match_inline_citation(text: &str, start: usize) -> Option<(String, String, usize)> {
    let bytes = text.as_bytes();
    let len = bytes.len();
    let mut pos = start;
    let mut had_leading_digit = false;

    // Optional leading book number ("1 ", "2 ", "3 ", "4 ", or glued "1Co")
    if pos < len && matches!(bytes[pos], b'1'..=b'4') {
        had_leading_digit = true;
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

    // Support SWORD / e-Sword suffix-digit book codes (`Sa1`, `Kg2`, `Ch1`, `Co1`, `Pe2`, `Jo1`, `Ti1`, `Th2`)
    if !had_leading_digit
        && pos < len
        && matches!(bytes[pos], b'1'..=b'3')
        && pos - word_start <= 3
        && bytes.get(pos + 1).is_some_and(|b| *b == b' ' || *b == b'.')
    {
        pos += 1;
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
    let had_period = pos < len && bytes[pos] == b'.';
    if had_period {
        pos += 1;
    }
    // Require at least one space between book and chapter
    let space_start = pos;
    while pos < len && bytes[pos] == b' ' {
        pos += 1;
    }
    if pos == space_start || pos >= len {
        return None;
    }

    // Verify book token before scanning chapter/verse numbers
    let code = resolve_book_code(book_raw)?;

    // Branch A: Arabic chapter:verse or European chapter.verse (`Rom 8:1`, `Ps. 133.1`, `Isa 28:17-18`)
    if bytes[pos].is_ascii_digit() {
        let ch_start = pos;
        while pos < len && bytes[pos].is_ascii_digit() {
            pos += 1;
        }
        if pos == ch_start || pos >= len || !matches!(bytes[pos], b':' | b'.') {
            return None;
        }
        let ch_str = &text[ch_start..pos];
        pos += 1; // consume ':' or '.'

        let v1_start = pos;
        while pos < len && bytes[pos].is_ascii_digit() {
            pos += 1;
        }
        if pos == v1_start {
            return None;
        }
        let v1_str = &text[v1_start..pos];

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

        if pos < len && bytes[pos].is_ascii_alphanumeric() {
            if pos != after_v1 && (after_v1 >= len || !bytes[after_v1].is_ascii_alphanumeric()) {
                pos = after_v1;
                candidate = format!("{code}.{ch_str}.{v1_str}");
            } else {
                return None;
            }
        }

        let parsed = parse_ref(&candidate)?;
        return Some((parsed.canonical, parsed.book, pos));
    }

    // Branch B: Roman-numeral chapter + verse (`Rom. xi. 25`, `John xx. 21`, `Lev. i. 4`, `Ezek. i. 8`)
    if (book_raw.len() >= 3 || had_period) && bytes[pos].is_ascii_alphabetic() {
        let rom_start = pos;
        while pos < len && matches!(bytes[pos].to_ascii_lowercase(), b'i' | b'v' | b'x' | b'l' | b'c') {
            pos += 1;
        }
        let rom_str = &text[rom_start..pos];
        let ch_num = parse_roman_chapter(rom_str)?;
        // Require `.` or `,` immediately after the Roman numeral followed by whitespace + verse digits
        if pos >= len || !matches!(bytes[pos], b'.' | b',') {
            return None;
        }
        pos += 1;
        let sp2 = pos;
        while pos < len && bytes[pos] == b' ' {
            pos += 1;
        }
        if pos == sp2 || pos >= len || !bytes[pos].is_ascii_digit() {
            return None;
        }
        let v1_start = pos;
        while pos < len && bytes[pos].is_ascii_digit() {
            pos += 1;
        }
        let v1_str = &text[v1_start..pos];
        let mut candidate = format!("{code}.{ch_num}.{v1_str}");
        let after_v1 = pos;
        if pos < len && bytes[pos] == b'-' {
            let mut p2 = pos + 1;
            let v2_start = p2;
            while p2 < len && bytes[p2].is_ascii_digit() {
                p2 += 1;
            }
            if p2 > v2_start {
                candidate = format!("{code}.{ch_num}.{v1_str}-{}", &text[v2_start..p2]);
                pos = p2;
            }
        }
        if pos < len && bytes[pos].is_ascii_alphanumeric() {
            if pos != after_v1 && (after_v1 >= len || !bytes[after_v1].is_ascii_alphanumeric()) {
                pos = after_v1;
                candidate = format!("{code}.{ch_num}.{v1_str}");
            } else {
                return None;
            }
        }
        let parsed = parse_ref(&candidate)?;
        return Some((parsed.canonical, parsed.book, pos));
    }

    None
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

/// Parses a Geneva footnote marker like `(a) `, `(12) `, `{i} `, or `{12} ` at the start of `s`.
/// Returns `(marker_key, byte_len_including_closing_delim)` (without consuming trailing space).
fn parse_geneva_marker_token(s: &str) -> Option<(String, usize)> {
    let bytes = s.as_bytes();
    if bytes.len() < 3 {
        return None;
    }
    let close = match bytes[0] {
        b'(' => b')',
        b'{' => b'}',
        _ => return None,
    };
    if bytes[1].is_ascii_lowercase() && bytes.get(2) == Some(&close) {
        return Some((String::from(bytes[1] as char), 3));
    }
    let mut j = 1usize;
    while j < bytes.len() && bytes[j].is_ascii_digit() {
        j += 1;
    }
    if j > 1 && j <= 4 && bytes.get(j) == Some(&close) {
        return Some((s[1..j].to_string(), j + 1));
    }
    None
}

fn starts_with_geneva_marker(s: &str) -> bool {
    if let Some((_, end)) = parse_geneva_marker_token(s) {
        return s.as_bytes().get(end) == Some(&b' ');
    }
    false
}

/// Finds the byte offset of the first footnote definition `(x) ` or `{x} ` occurring after an inline
/// `{x}` verse callout on the same line (e.g., `"Then Jacob {a} went... (a) Or, lifted up..."`).
fn strip_inline_geneva_verse_prefix(text: &str) -> Option<String> {
    let bytes = text.as_bytes();
    let len = bytes.len();

    // Case 1: inline `{x}` verse callout followed by `(x) ` or `{x} ` footnote definition
    let mut i = 0usize;
    while i < len {
        if bytes[i] == b'{' {
            if let Some((key, tok_len)) = parse_geneva_marker_token(&text[i..]) {
                let search_from = i + tok_len;
                let mut k = search_from;
                while k < len {
                    let at_sep = k == search_from || bytes[k - 1].is_ascii_whitespace();
                    if at_sep && (bytes[k] == b'(' || bytes[k] == b'{') {
                        if let Some((k2, t2)) = parse_geneva_marker_token(&text[k..]) {
                            if k2 == key && bytes.get(k + t2) == Some(&b' ') {
                                let tail = text[k..].trim();
                                if !tail.is_empty() {
                                    return Some(tail.to_string());
                                }
                            }
                        }
                    }
                    let ch = text[k..].chars().next().unwrap();
                    k += ch.len_utf8();
                }
                // Also handle mismatched-key footnote definition `(y) ` after a sentence-ending verse
                let mut m = search_from;
                while m < len {
                    let at_sep = m > 1 && bytes[m - 1].is_ascii_whitespace()
                        && matches!(bytes[m - 2], b'.' | b'?' | b'!' | b':' | b';' | b',' | b'"');
                    if at_sep && bytes[m] == b'(' {
                        if let Some((_, t2)) = parse_geneva_marker_token(&text[m..]) {
                            if bytes.get(m + t2) == Some(&b' ') {
                                let tail = text[m..].trim();
                                if !tail.is_empty() {
                                    return Some(tail.to_string());
                                }
                            }
                        }
                    }
                    let ch = text[m..].chars().next().unwrap();
                    m += ch.len_utf8();
                }
                break;
            }
        }
        let ch = text[i..].chars().next().unwrap();
        i += ch.len_utf8();
    }

    // Case 2: inline `(x)` inside printed verse text followed later by duplicate `(x) ` footnote
    // (e.g., `"And Isaac answered... Behold, I have made him (h) thy lord... (h) ..."`).
    if !starts_with_geneva_marker(text.trim_start()) {
        let mut p = 0usize;
        while p < len {
            let at_sep = p == 0 || bytes[p - 1].is_ascii_whitespace();
            if at_sep && bytes[p] == b'(' {
                if let Some((key, tok_len)) = parse_geneva_marker_token(&text[p..]) {
                    if bytes.get(p + tok_len) == Some(&b' ') {
                        let mut q = p + tok_len + 1;
                        while q < len {
                            let sep2 = bytes[q - 1].is_ascii_whitespace();
                            if sep2 && bytes[q] == b'(' {
                                if let Some((k2, t2)) = parse_geneva_marker_token(&text[q..]) {
                                    if k2 == key && q > p + 12 && bytes.get(q + t2) == Some(&b' ') {
                                        let tail = text[q..].trim();
                                        if !tail.is_empty() {
                                            return Some(tail.to_string());
                                        }
                                    }
                                }
                            }
                            let ch = text[q..].chars().next().unwrap();
                            q += ch.len_utf8();
                        }
                        break;
                    }
                }
            }
            let ch = text[p..].chars().next().unwrap();
            p += ch.len_utf8();
        }
    }

    None
}

/// Normalizes `{x} ` footnote markers inside Geneva note bodies to `(x) ` for consistent formatting.
fn normalize_geneva_brace_markers(s: &str) -> String {
    if !s.contains('{') {
        return s.to_string();
    }
    let bytes = s.as_bytes();
    let len = bytes.len();
    let mut out = String::with_capacity(len);
    let mut i = 0usize;
    while i < len {
        let at_sep = i == 0 || bytes[i - 1].is_ascii_whitespace();
        if at_sep && bytes[i] == b'{' {
            if let Some((key, tok_len)) = parse_geneva_marker_token(&s[i..]) {
                if bytes.get(i + tok_len) == Some(&b' ') {
                    out.push('(');
                    out.push_str(&key);
                    out.push(')');
                    i += tok_len;
                    continue;
                }
            }
        }
        let ch = s[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

/// Strips redundant printed Geneva Bible verse text (multiline `{1}`/`{a}` headers, curly-brace
/// `{a}` footnotes, inline single-line `{a} ... (a) ...`, and duplicate `(a) ... (a) ...`
/// verse headers), and splits notes cleanly onto readable outline items.
fn clean_geneva_note(text: &str) -> String {
    let mut lines = text.lines();
    let first = lines.next().unwrap_or("").trim();
    let rest: Vec<&str> = lines.collect();
    let mut working = text.to_string();

    if !rest.is_empty() {
        let body = rest.join("\n").trim().to_string();
        let first_has_brace = first.contains('{') && first.contains('}');
        let first_starts_marker = starts_with_geneva_marker(first);
        let body_has_markers = starts_with_geneva_marker(&body)
            || body.lines().any(|l| starts_with_geneva_marker(l.trim_start()));
        if (first_has_brace || !first_starts_marker) && body_has_markers {
            working = body;
        }
    }

    if let Some(stripped) = strip_inline_geneva_verse_prefix(&working) {
        working = stripped;
    }

    let normalized = normalize_geneva_brace_markers(&working);
    // Put each `(1) ` / `(2) ` / `(a) ` footnote marker onto its own readable outline item
    split_geneva_markers(&normalized)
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

/// Returns true if a short paragraph is purely a Bible reference heading such as
/// `"Romans 4:13"`, `"Matthew 1:1-17"`, `"Luke 3:23-38"`, `"Exodus 12:15, 19"`, or `"Exodus 13:1, 2, 16-Nov"`.
fn is_calvin_ref_heading(p: &str) -> bool {
    let t = p.trim();
    if t.is_empty() || t.len() > 72 || t.contains('\n') {
        return false;
    }
    if parse_flexible_ref(t, None, None).is_some() {
        return true;
    }
    // Check `<Book> <digits>:<digits>...` list headings (`Exodus 12:15, 19`, `Exodus 13:1, 2, 16-Nov`)
    if let Some((_, rest)) = split_book_prefix(t) {
        let rest_t = rest.trim();
        let has_colon_digit = rest_t.contains(':') && rest_t.chars().next().is_some_and(|c| c.is_ascii_digit());
        if has_colon_digit {
            let prose_words = rest_t
                .split(|c: char| !c.is_ascii_alphabetic())
                .filter(|w| w.len() >= 4)
                .count();
            if prose_words == 0 {
                return true;
            }
        }
    }
    false
}

/// Strips a leading self-reference prefix like `"Exodus 20:3 "` or `"Exodus 20:7."`
/// (or a parallel Harmony ref like `"Deuteronomy 14:21 "`) from the start of a Calvin paragraph.
fn strip_leading_book_ref_prefix<'a>(p: &'a str, _book: &str, _chapter: u16) -> &'a str {
    let t = p.trim_start();
    let Some((raw_bk, rest)) = split_book_prefix(t) else {
        return p;
    };
    if resolve_book_code(raw_bk).is_none() {
        return p;
    }
    let r = rest.trim_start();
    let bytes = r.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() && bytes[i].is_ascii_digit() {
        i += 1;
    }
    if i == 0 || i >= bytes.len() || bytes[i] != b':' {
        return p;
    }
    i += 1;
    let v_start = i;
    while i < bytes.len()
        && (bytes[i].is_ascii_digit() || matches!(bytes[i], b'-' | b',' | b'.' | b';'))
    {
        i += 1;
    }
    if i == v_start {
        return p;
    }
    // Allow either whitespace (`Exodus 20:3 Thou...`) or dot-joined (`Exodus 20:7.Thou...`)
    let had_dot_end = bytes[i - 1] == b'.';
    if i >= bytes.len() || (!bytes[i].is_ascii_whitespace() && !had_dot_end) {
        return p;
    }
    let rem = r[i..].trim_start();
    if rem.len() >= 10 {
        rem
    } else {
        p
    }
}

/// Detects Latin Scripture paragraphs (Calvin's Latin translations in HelloAO `john-calvin`).
fn looks_like_latin_verse(s: &str) -> bool {
    let mut total = 0usize;
    let mut latin = 0usize;
    let mut english = 0usize;
    for raw_w in s.split(|c: char| !c.is_ascii_alphabetic()) {
        if raw_w.is_empty() {
            continue;
        }
        total += 1;
        let w = raw_w.to_ascii_lowercase();
        match w.as_str() {
            "et" | "enim" | "autem" | "igitur" | "quod" | "quia" | "non" | "est" | "sunt"
            | "sed" | "cum" | "ad" | "ex" | "per" | "ut" | "qui" | "quae" | "quem" | "quos"
            | "eum" | "eos" | "ejus" | "suum" | "suam" | "suis" | "dixit" | "loquutus"
            | "jehova" | "jehovae" | "dominus" | "domini" | "deus" | "dei" | "terra"
            | "terrae" | "filii" | "mosen" | "dicendo" | "ergo" | "tibi" | "mihi" | "vobis"
            | "vestris" | "omnes" | "omnia" | "neque" | "quoniam" | "propterea" | "facies"
            | "sabbathi" | "legem" | "fidei" | "peccavi" | "angelum" | "populum" | "manum"
            | "vestram" | "habitatores" | "dies" | "septimus" | "fecit" | "coelum" | "mare"
            | "nomen" | "vanum" | "mensis" | "iste" | "fermentum" | "comederit" | "primus"
            | "secundum" | "domum" | "patrum" | "agnum" | "praeter" | "spem" | "credidit" => {
                latin += 1;
            }
            "the" | "and" | "that" | "with" | "this" | "from" | "which" | "have" | "they"
            | "were" | "their" | "would" | "should" | "there" | "shall" | "unto" | "therefore"
            | "because" | "however" | "though" | "through" | "against" | "before" | "between" => {
                english += 1;
            }
            _ => {}
        }
    }
    total >= 4 && latin >= 2 && latin * 100 >= total * 25 && english * 100 < total * 12
}

/// Detects Harmony-of-the-Gospels inline multi-verse blocks like
/// `"1. The book of the generation... 2. And Abraham... 3. And Judah..."`.
fn looks_like_inline_multi_verse_para(p: &str, strict_two_transitions: bool) -> bool {
    let Some(first_v) = leading_numbered_prefix(p) else {
        return false;
    };
    let next1 = format!("{}. ", first_v + 1);
    if !p.contains(&next1) {
        return false;
    }
    if !strict_two_transitions {
        return true;
    }
    let next2 = format!("{}. ", first_v + 2);
    p.contains(&next2)
}

/// Strips redundant reference headings, KJV + Latin quoted verse header blocks, Harmony
/// multi-verse Scripture headers, and pure-Scripture entries from Calvin's Commentaries
/// (`john-calvin`) while preserving 100% of Calvin's exegetical prose.
fn clean_calvin_note(text: &str, book: &str, chapter: u16, _verse: u16, heading_len: Option<usize>) -> String {
    let body = match heading_len {
        Some(n) if n < text.len() => text[n..].trim(),
        _ => text.trim(),
    };

    let mut paras: Vec<&str> = body.split("\n\n").map(str::trim).filter(|p| !p.is_empty()).collect();
    if paras.is_empty() {
        return String::new();
    }

    let mut stripped_heading = heading_len.is_some();

    // Loop cleanly to peel stacked Harmony-of-the-Law / Harmony-of-the-Gospels headers:
    // e.g. Exodus 20:13 -> 13. Eng / 13. Lat -> Deuteronomy 5:17 -> 17. Eng / 17. Lat -> commentary!
    for _ in 0..8 {
        if paras.is_empty() {
            return String::new();
        }
        let mut progressed = false;

        // 1. Strip consecutive leading reference-heading paragraphs (`Romans 4:13`, `Deuteronomy 5:17`, etc.)
        let mut start = 0usize;
        while start < paras.len() && is_calvin_ref_heading(paras[start]) {
            start += 1;
            stripped_heading = true;
        }
        if start > 0 {
            if start >= paras.len() {
                return String::new();
            }
            paras = paras[start..].to_vec();
            progressed = true;
        }

        // 2. Strip inline leading book-ref prefix on paras[0] (`Deuteronomy 14:21 21. ...`, `Exodus 20:7.Thou...`)
        let stripped_first = strip_leading_book_ref_prefix(paras[0], book, chapter);
        if stripped_first.len() < paras[0].len() {
            paras[0] = stripped_first;
            stripped_heading = true;
            progressed = true;
        }

        // 3. Strip Harmony inline multi-verse Scripture paragraphs (`1. The book... 2. And Abraham...`)
        let mut idx = 0usize;
        while idx < paras.len() && looks_like_inline_multi_verse_para(paras[idx], !stripped_heading) {
            idx += 1;
        }
        if idx > 0 {
            if idx >= paras.len() {
                return String::new();
            }
            paras = paras[idx..].to_vec();
            progressed = true;
        }

        // 4. Strip alternating English + Latin bilingual verse header pairs:
        //    13. For the promise... / 13. Non enim... / ...
        if paras.len() >= 2 {
            let p0_num = leading_calvin_verse_num(paras[0]);
            let p1_num = leading_calvin_verse_num(paras[1]);
            let is_bilingual_start = match (p0_num, p1_num) {
                (Some(v0), Some(v1)) if v0 == v1 => true,
                (Some(_), _) if looks_like_latin_verse(paras[1]) => true,
                _ => false,
            };
            if is_bilingual_start {
                let mut cur = 0usize;
                let mut last_pair_v: Option<u16> = None;
                while cur + 1 < paras.len() {
                    let n0 = leading_calvin_verse_num(paras[cur]);
                    let n1 = leading_calvin_verse_num(paras[cur + 1]);
                    let pair_match = match (n0, n1) {
                        (Some(a), Some(b)) if a == b => {
                            if let Some(prev) = last_pair_v {
                                a > prev && a <= prev + 3
                            } else {
                                true
                            }
                        }
                        (Some(a), _) if looks_like_latin_verse(paras[cur + 1]) => {
                            if let Some(prev) = last_pair_v {
                                a > prev && a <= prev + 3
                            } else {
                                true
                            }
                        }
                        _ => false,
                    };
                    if pair_match {
                        last_pair_v = n0;
                        cur += 2;
                    } else {
                        break;
                    }
                }
                if cur >= paras.len() {
                    return String::new();
                }
                if cur > 0 {
                    paras = paras[cur..].to_vec();
                    progressed = true;
                }
            }
        }

        // 5. Strip any remaining leading pure-Latin verse paragraphs (e.g., NUM.22.34)
        let mut lat_idx = 0usize;
        while lat_idx < paras.len() && looks_like_latin_verse(paras[lat_idx]) {
            lat_idx += 1;
        }
        if lat_idx > 0 {
            if lat_idx >= paras.len() {
                return String::new();
            }
            paras = paras[lat_idx..].to_vec();
            progressed = true;
        }

        if !progressed {
            break;
        }
    }

    paras.join("\n\n")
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

/// Like `leading_numbered_prefix`, also accepting `"3 And Moses..."` (missing period) in Calvin verse headers.
fn leading_calvin_verse_num(s: &str) -> Option<u16> {
    if let Some(v) = leading_numbered_prefix(s) {
        return Some(v);
    }
    let trimmed = s.trim_start();
    let digits: String = trimmed.chars().take_while(|c| c.is_ascii_digit()).collect();
    if digits.is_empty() || digits.len() > 3 {
        return None;
    }
    let after = &trimmed[digits.len()..];
    let bytes = after.as_bytes();
    if bytes.len() >= 2 && bytes[0] == b' ' && bytes[1].is_ascii_uppercase() {
        digits.parse::<u16>().ok()
    } else {
        None
    }
}

/// Strips Luther's printed Scripture lines (`V.10. ...`, `V.8a. ...`, `Verse 10. ...`),
/// SWORD module book/chapter boilerplate headers (`LUTHER ON ...`, `COMMENTARY ON ...`, `CHAPTER IV.`),
/// and dead `"No Commentary on these verses is yet included"` placeholder stubs.
fn clean_luther_note(text: &str) -> String {
    let low = text.to_ascii_lowercase();
    if low.contains("no commentary on these verses")
        || low.contains("this module currently includes commentaries on")
    {
        return String::new();
    }
    let mut out_lines: Vec<&str> = Vec::new();
    let mut has_prose = false;

    for raw_line in text.lines() {
        let t = raw_line.trim();
        if t.is_empty() {
            if !out_lines.is_empty() && !out_lines.last().unwrap().is_empty() {
                out_lines.push("");
            }
            continue;
        }
        // Strip boilerplate book/chapter titles
        let up = t.to_ascii_uppercase();
        if up.starts_with("LUTHER ON ")
            || up.starts_with("COMMENTARY ON ")
            || (up.starts_with("CHAPTER ") && t.len() <= 24)
        {
            continue;
        }
        // Strip printed verse header lines: "V.10. ...", "V.8a. ...", "v. 10. ...", "Verse 10. ..."
        if is_luther_verse_line(t) {
            continue;
        }
        out_lines.push(t);
        if t.len() >= 24 && !t.chars().all(|c| !c.is_ascii_lowercase()) {
            has_prose = true;
        }
    }

    if !has_prose {
        return String::new();
    }
    out_lines.join("\n").trim().to_string()
}

fn is_luther_verse_line(line: &str) -> bool {
    let rest = if let Some(r) = strip_prefix_ci(line, "verse ") {
        r
    } else if let Some(r) = strip_prefix_ci(line, "v.") {
        r.trim_start()
    } else if let Some(r) = strip_prefix_ci(line, "ver.") {
        r.trim_start()
    } else {
        return false;
    };
    let bytes = rest.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() && bytes[i].is_ascii_digit() {
        i += 1;
    }
    if i == 0 || i > 3 {
        return false;
    }
    // Optional sub-verse letter (`8a`, `12b`) or range (`10-12`)
    while i < bytes.len()
        && (bytes[i].is_ascii_lowercase() || bytes[i] == b'-' || bytes[i].is_ascii_digit())
    {
        i += 1;
    }
    i < bytes.len()
        && bytes[i] == b'.'
        && bytes
            .get(i + 1)
            .is_some_and(|b| b.is_ascii_whitespace() || b.is_ascii_uppercase())
}

/// Maps abbreviated Church Father labels from Aquinas's *Catena Aurea* to canonical actor slugs.
pub(crate) fn map_catena_father_actor(prefix: &str) -> Option<String> {
    let raw = prefix.trim();
    if raw.is_empty() || raw.len() > 72 {
        return None;
    }
    // Extract the leading author name before treatise citation (", de Cons. Evan., ...")
    let author_part = raw.split(',').next().unwrap_or(raw).trim().trim_end_matches('.');
    let low = author_part.to_ascii_lowercase();
    let canonical = match low.as_str() {
        "aug" | "augustine" | "st. augustine" => "augustine",
        "pseudo-aug" | "pseudo-augustine" | "ps.-aug" => "pseudo-augustine",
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
        "gloss" | "glossa" | "glossa ord" | "glossa ordinaria" | "gloss. ord" | "gloss. ordinaria"
        | "gloss ord" | "gloss ordinaria" => "glossa-ordinaria",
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

pub(crate) fn is_catena_father_line(line: &str) -> bool {
    line.split_once(':')
        .and_then(|(prefix, _)| map_catena_father_actor(prefix))
        .is_some()
}

/// Splits OCR-glued inline Father attributions like `...Himself?Ambrose: But...` onto separate lines.
fn split_glued_catena_fathers(line: &str) -> Vec<String> {
    const FATHERS: &[&str] = &[
        "Pseudo-Chrysostom:",
        "Pseudo-Chrys.:",
        "Augustine:",
        "Chrysostom:",
        "Theophylact:",
        "Ambrose:",
        "Jerome:",
        "Origen:",
        "Hilary:",
        "Gregory:",
        "Rabanus:",
        "Remigius:",
        "Glossa:",
        "Cyril:",
        "Bede:",
        "Basil:",
        "Eusebius:",
        "Athanasius:",
    ];
    let mut parts = Vec::new();
    let mut rest = line;
    loop {
        let mut best_split: Option<usize> = None;
        let first_char_len = rest.chars().next().map(char::len_utf8).unwrap_or(rest.len());
        for &pat in FATHERS {
            let mut search_from = first_char_len;
            while search_from < rest.len() {
                if let Some(rel) = rest[search_from..].find(pat) {
                    let pos = search_from + rel;
                    let prev_b = rest.as_bytes()[pos - 1];
                    let is_glued = matches!(prev_b, b'.' | b'?' | b'!' | b'"' | b'\'' | b')')
                        || (prev_b.is_ascii_lowercase()
                            && matches!(pat, "Chrysostom:" | "Augustine:" | "Pseudo-Chrysostom:" | "Theophylact:"));
                    if is_glued {
                        if best_split.is_none_or(|b| pos < b) {
                            best_split = Some(pos);
                        }
                        break;
                    }
                    search_from = pos + pat.len();
                } else {
                    break;
                }
            }
        }
        if let Some(pos) = best_split {
            let left = rest[..pos].trim();
            if !left.is_empty() {
                parts.push(left.to_string());
            }
            rest = rest[pos..].trim_start();
        } else {
            let tail = rest.trim();
            if !tail.is_empty() {
                parts.push(tail.to_string());
            }
            break;
        }
    }
    parts
}

/// Groups paragraphs belonging to a single *Catena Aurea* passage by Church Father into
/// per-Father `RawEntry` notes with `[by source:<father>]` provenance.
pub(crate) fn emit_catena_father_paragraphs(
    target_ref: &str,
    paragraphs: &[String],
    out: &mut Vec<RawEntry>,
) {
    let mut cur_actor: Option<String> = None;
    let mut cur_buf: Vec<String> = Vec::new();

    let flush_cur = |actor: &mut Option<String>, buf: &mut Vec<String>, out: &mut Vec<RawEntry>| {
        if buf.is_empty() {
            return;
        }
        let body = link_inline_refs(&buf.join("\n\n"));
        if !body.trim().is_empty() {
            out.push(RawEntry {
                ref_str: target_ref.to_string(),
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

    for raw_para in paragraphs {
        for line in split_glued_catena_fathers(raw_para) {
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
                        line
                    };
                    cur_buf.push(line_out);
                    continue;
                }
            }
            cur_buf.push(line);
        }
    }
    flush_cur(&mut cur_actor, &mut cur_buf, out);
}

fn is_catena_verse_header_line(line: &str, start_verse: u16) -> bool {
    let t = line.trim();
    if t.is_empty() || is_catena_father_line(t) {
        return false;
    }
    if strip_prefix_ci(t, "ver.").is_some()
        || strip_prefix_ci(t, "ver ").is_some()
        || strip_prefix_ci(t, "v.").is_some()
        || strip_prefix_ci(t, "v ").is_some()
    {
        return true;
    }
    // Bare verse-numbered Gospel header (`1. Now when Jesus...`, `24.Then Joseph...`, `9. And, lo...`)
    let bytes = t.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() && bytes[i].is_ascii_digit() {
        i += 1;
    }
    if i > 0 && i <= 3 && i < bytes.len() && bytes[i] == b'.' {
        if let Ok(v) = t[..i].parse::<u16>() {
            if v == start_verse || (v > 0 && v <= start_verse.saturating_add(12)) {
                return true;
            }
        }
    }
    false
}

/// Parses an Aquinas *Catena Aurea* verse entry into per-Father `RawEntry` notes,
/// stripping ALL leading Gospel verse header lines (`Ver. 1.`, `Ver 12-15.`, `1. Now...`, `24.Then...`).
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

    let raw_lines: Vec<&str> = cleaned.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
    if raw_lines.is_empty() {
        return;
    }

    // Detect Gospel verse span from leading verse-header line(s) and strip them cleanly
    let mut target_ref = format!("{book}.{chapter}.{verse}");
    let mut max_end_v = verse;
    let mut start_idx = 0usize;
    while start_idx < raw_lines.len() && is_catena_verse_header_line(raw_lines[start_idx], max_end_v) {
        if let Some(end_v) = detect_catena_header_end_verse(raw_lines[start_idx], max_end_v) {
            if end_v > max_end_v {
                max_end_v = end_v;
            }
        }
        start_idx += 1;
    }
    if max_end_v > verse {
        let cand = format!("{book}.{chapter}.{verse}-{max_end_v}");
        if let Some(p) = parse_ref(&cand) {
            target_ref = p.canonical;
        }
    }

    let body_lines: Vec<String> = raw_lines[start_idx..].iter().map(|s| s.to_string()).collect();
    if body_lines.is_empty() {
        return;
    }

    emit_catena_father_paragraphs(&target_ref, &body_lines, out);
}

fn detect_catena_header_end_verse(header: &str, start_verse: u16) -> Option<u16> {
    let mut best = start_verse;
    // Check explicit range `Ver 12-15.` / `Ver. 12-15.`
    let norm_hdr = header.replace(['\u{2013}', '\u{2014}'], "-");
    if let Some(after_ver) = strip_prefix_ci(&norm_hdr, "ver.")
        .or_else(|| strip_prefix_ci(&norm_hdr, "ver "))
        .or_else(|| strip_prefix_ci(&norm_hdr, "v."))
    {
        let trimmed = after_ver.trim_start();
        let d1: String = trimmed.chars().take_while(|c| c.is_ascii_digit()).collect();
        if let Some(rest) = trimmed[d1.len()..].strip_prefix('-') {
            let d2: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
            if let Ok(end_v) = d2.parse::<u16>() {
                if end_v > best {
                    best = end_v;
                }
            }
        }
    }

    let bytes = header.as_bytes();
    let len = bytes.len();
    let mut i = 0usize;
    while i < len {
        if bytes[i].is_ascii_digit() {
            let s = i;
            while i < len && bytes[i].is_ascii_digit() {
                i += 1;
            }
            // Match `2. Saying`, `24.Then`, `...Jerusalem.2. Saying`
            if i < len
                && bytes[i] == b'.'
                && i + 1 < len
                && (bytes[i + 1] == b' ' || bytes[i + 1].is_ascii_uppercase())
            {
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
    let is_luther = id_low == "luther";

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
            clean_calvin_note(&cleaned, book_code, chapter_num, v_num, heading_len)
        } else if is_luther {
            clean_luther_note(&cleaned)
        } else {
            cleaned
        };

        if body.trim().is_empty() {
            continue;
        }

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

fn xref_rel_priority(rel: Option<&str>) -> u8 {
    match rel.unwrap_or("see") {
        "quotes" => 5,
        "fulfills" => 4,
        "alludes" => 3,
        "contrasts" => 2,
        "parallel" => 1,
        _ => 0,
    }
}

/// Coalesces contiguous same-book, same-chapter verse refs into canonical ranges
/// (`["JER.25.11", "JER.25.12", "JER.29.10"]` -> `["JER.25.11-12", "JER.29.10"]`).
fn coalesce_contiguous_verse_refs(refs: &[String]) -> Vec<String> {
    let mut sorted: Vec<String> = refs.to_vec();
    interleaf_core::sort::sort_by_key(&mut sorted[..], |r| canonical_ref_order_key(r));
    sorted.dedup();

    // Separate single-chapter verse refs from chapter/cross-chapter refs
    let mut out: Vec<String> = Vec::new();
    let mut run_book = String::new();
    let mut run_ch: u16 = 0;
    let mut run_v1: u16 = 0;
    let mut run_v2: u16 = 0;
    let mut has_run = false;

    let flush_run = |has_run: &mut bool,
                     run_book: &str,
                     run_ch: u16,
                     run_v1: u16,
                     run_v2: u16,
                     out: &mut Vec<String>| {
        if !*has_run {
            return;
        }
        let cand = if run_v1 == run_v2 {
            format!("{run_book}.{run_ch}.{run_v1}")
        } else {
            format!("{run_book}.{run_ch}.{run_v1}-{run_v2}")
        };
        if let Some(p) = parse_ref(&cand) {
            out.push(p.canonical);
        }
        *has_run = false;
    };

    for r in sorted {
        if let Some(p) = parse_ref(&r) {
            if let (Some(ch), Some(vs)) = (p.chapter, p.verse_start) {
                if p.end_chapter.is_none_or(|ec| ec == ch) {
                    let ve = p.verse_end.unwrap_or(vs);
                    if has_run && p.book == run_book && ch == run_ch && vs <= run_v2.saturating_add(1) {
                        if ve > run_v2 {
                            run_v2 = ve;
                        }
                        continue;
                    }
                    flush_run(&mut has_run, &run_book, run_ch, run_v1, run_v2, &mut out);
                    run_book = p.book;
                    run_ch = ch;
                    run_v1 = vs;
                    run_v2 = ve;
                    has_run = true;
                    continue;
                }
            }
        }
        flush_run(&mut has_run, &run_book, run_ch, run_v1, run_v2, &mut out);
        out.push(r);
    }
    flush_run(&mut has_run, &run_book, run_ch, run_v1, run_v2, &mut out);
    interleaf_core::sort::sort_by_key(&mut out[..], |r| canonical_ref_order_key(r));
    out.dedup();
    out
}

/// Deduplicates `quotingpassages` `xref` entries cleanly without losing any Scripture pair:
/// - Normalizes symmetric `<->` pairs to canonical endpoint order (`from <= to`).
/// - Coalesces contiguous verse targets and sources (`JER.25.11, JER.25.12` -> `JER.25.11-12`,
///   `ISA.14.8 + ISA.14.9 <-> EZK.31.16-17` -> `ISA.14.8-9 <-> EZK.31.16-17`).
/// - Resolves duplicate `(from, to)` pairs by highest relation specificity
///   (`quotes` > `fulfills` > `alludes` > `contrasts` > `parallel` > `see`).
/// - Prunes generic `Refs:` (`see`) edges whose verse pairs are already covered by a typed edge.
fn dedupe_quoting_passages_xrefs(entries: &mut Vec<RawEntry>) {
    let mut non_xrefs: Vec<RawEntry> = Vec::new();
    let mut raw_edges: Vec<(String, String, String, bool)> = Vec::new();

    for e in entries.drain(..) {
        if e.kind == "xref" {
            if let Some(to) = e.to {
                let mut from = e.ref_str;
                let mut target = to;
                if from == target {
                    continue;
                }
                if e.bidirectional && canonical_ref_order_key(&from) > canonical_ref_order_key(&target) {
                    std::mem::swap(&mut from, &mut target);
                }
                let rel = e.rel.unwrap_or_else(|| "see".into());
                raw_edges.push((from, target, rel, e.bidirectional));
            }
        } else {
            non_xrefs.push(e);
        }
    }

    // Step 1: Coalesce contiguous target verses per (from, rel, bidirectional)
    let mut by_from: BTreeMap<(String, String, bool), Vec<String>> = BTreeMap::new();
    for (from, to, rel, bidir) in raw_edges {
        by_from.entry((from, rel, bidir)).or_default().push(to);
    }
    let mut step1: Vec<(String, String, String, bool)> = Vec::new();
    for ((from, rel, bidir), targets) in by_from {
        for to in coalesce_contiguous_verse_refs(&targets) {
            if from != to {
                step1.push((from.clone(), to, rel.clone(), bidir));
            }
        }
    }

    // Step 2: Coalesce contiguous source verses per (to, rel, bidirectional), then re-normalize <->
    let mut by_to: BTreeMap<(String, String, bool), Vec<String>> = BTreeMap::new();
    for (from, to, rel, bidir) in step1 {
        by_to.entry((to, rel, bidir)).or_default().push(from);
    }
    let mut step2: Vec<(String, String, String, bool)> = Vec::new();
    for ((to, rel, bidir), sources) in by_to {
        for mut from in coalesce_contiguous_verse_refs(&sources) {
            let mut target = to.clone();
            if from == target {
                continue;
            }
            if bidir && canonical_ref_order_key(&from) > canonical_ref_order_key(&target) {
                std::mem::swap(&mut from, &mut target);
            }
            step2.push((from, target, rel.clone(), bidir));
        }
    }

    // Step 3: Exact (from, to) dedupe keeping highest-priority rel (also merging bidir twins)
    let mut best_by_pair: BTreeMap<(String, String), (String, bool)> = BTreeMap::new();
    for (from, to, rel, bidir) in step2 {
        let prio = xref_rel_priority(Some(&rel));
        if let Some(existing) = best_by_pair.get_mut(&(from.clone(), to.clone())) {
            if prio > xref_rel_priority(Some(&existing.0)) {
                *existing = (rel, bidir);
            }
        } else {
            best_by_pair.insert((from, to), (rel, bidir));
        }
    }

    // Step 4: Collect all verse pairs covered by typed (non-`see`) xrefs
    let mut covered_pairs: HashSet<(String, String)> = HashSet::new();
    let mut typed_edges: Vec<(String, String, String, bool)> = Vec::new();
    let mut see_edges: Vec<(String, String)> = Vec::new();

    for ((from, to), (rel, bidir)) in best_by_pair {
        if rel == "see" {
            see_edges.push((from, to));
        } else {
            let f_verses = expand_ref_to_verses(&from);
            let t_verses = expand_ref_to_verses(&to);
            for fv in &f_verses {
                for tv in &t_verses {
                    covered_pairs.insert((fv.clone(), tv.clone()));
                    if bidir {
                        covered_pairs.insert((tv.clone(), fv.clone()));
                    }
                }
            }
            typed_edges.push((from, to, rel, bidir));
        }
    }

    // Step 5: Keep only uncovered portions of `see` edges
    let mut final_edges = typed_edges;
    for (from, to) in see_edges {
        let f_verses = expand_ref_to_verses(&from);
        let t_verses = expand_ref_to_verses(&to);
        if f_verses.is_empty() || t_verses.is_empty() {
            final_edges.push((from, to, "see".into(), false));
            continue;
        }
        let uncovered_t: Vec<String> = t_verses
            .iter()
            .filter(|tv| f_verses.iter().any(|fv| !covered_pairs.contains(&(fv.clone(), (*tv).clone()))))
            .cloned()
            .collect();
        if uncovered_t.is_empty() {
            continue;
        }
        if uncovered_t.len() == t_verses.len() {
            final_edges.push((from, to, "see".into(), false));
        } else {
            for coalesced_to in coalesce_contiguous_verse_refs(&uncovered_t) {
                if coalesced_to != from {
                    final_edges.push((from.clone(), coalesced_to, "see".into(), false));
                }
            }
        }
    }

    // Final canonical sort & exact dedupe
    interleaf_core::sort::sort_by(&mut final_edges[..], |a, b| {
        canonical_ref_order_key(&a.0)
            .cmp(&canonical_ref_order_key(&b.0))
            .then_with(|| canonical_ref_order_key(&a.1).cmp(&canonical_ref_order_key(&b.1)))
            .then_with(|| xref_rel_priority(Some(&b.2)).cmp(&xref_rel_priority(Some(&a.2))))
    });
    final_edges.dedup_by(|a, b| a.0 == b.0 && a.1 == b.1 && a.2 == b.2 && a.3 == b.3);

    entries.extend(non_xrefs);
    for (from, to, rel, bidir) in final_edges {
        entries.push(RawEntry {
            ref_str: from,
            kind: "xref",
            to: Some(to),
            bidirectional: bidir,
            rel: Some(rel),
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

    if id_low == "quotingpassages" {
        dedupe_quoting_passages_xrefs(&mut entries);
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

fn is_utn_relative_md_target(target: &str) -> bool {
    let t = target.trim();
    (t.starts_with("../") || t.starts_with("./")) && (t.ends_with(".md") || t.contains(".md#"))
}

fn rewrite_utn_md_links(s: &str, book_code: &str) -> String {
    let bytes = s.as_bytes();
    let len = bytes.len();
    let mut out = String::with_capacity(len);
    let mut i = 0usize;

    while i < len {
        // Handle well-formed markdown links `[label](target)`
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
                        // Multi-reference Door43 links like `[2:8, 10, 15](../02/08.md)` or `[Joshua 3 and 4](../../jos/03/01.md)`
                        if is_utn_relative_md_target(target) && label.chars().any(|c| c.is_ascii_digit()) {
                            let mut norm = label.replace(" and ", ", ").replace(" AND ", ", ");
                            if norm.as_bytes().first().is_some_and(u8::is_ascii_digit) {
                                norm = norm.replace(". ", ", ");
                            }
                            let refs = parse_ref_list(&norm, Some(link_book), None);
                            if !refs.is_empty() {
                                for (idx, r) in refs.iter().enumerate() {
                                    if idx > 0 {
                                        out.push_str(", ");
                                    }
                                    out.push_str("[[");
                                    out.push_str(r);
                                    out.push_str("]]");
                                }
                                i = end_idx;
                                continue;
                            }
                        }
                        // Non-Scripture link (e.g., rc:// TA article): keep readable label text
                        out.push_str(label);
                        i = end_idx;
                        continue;
                    }
                }
            }
        }

        // Strip malformed Door43 relative `.md` tails missing an opening `[` (e.g. `29](../11/29.md)`)
        if bytes[i] == b']' && i + 1 < len && bytes[i + 1] == b'(' {
            if let Some(close_par) = s[i + 2..].find(')') {
                let target = &s[i + 2..i + 2 + close_par];
                if is_utn_relative_md_target(target) {
                    i = i + 2 + close_par + 1;
                    continue;
                }
            }
        }

        // Strip bare parenthetical Door43 `.md` links (e.g. `See Introduction (../front/intro.md) for...`)
        if bytes[i] == b'(' {
            if let Some(close_par) = s[i + 1..].find(')') {
                let target = &s[i + 1..i + 1 + close_par];
                if is_utn_relative_md_target(target) {
                    let end_idx = i + 1 + close_par + 1;
                    if out.ends_with(' ')
                        && (end_idx >= len
                            || matches!(bytes[end_idx], b' ' | b'.' | b',' | b';' | b':' | b')'))
                    {
                        out.pop();
                    }
                    i = end_idx;
                    continue;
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

/// Strips scraped `<verse text> <Author Name> ` prefixes from `neuu-org/bible-commentaries-dataset`
/// (e.g., `"Paul, a servant..., Irenaeus of Lyons Paul, when writing..."` -> `"Paul, when writing..."`).
fn clean_patristic_body(author: &str, text: &str) -> String {
    let auth = author.trim();
    if auth.len() >= 4 {
        let low_text = text.to_ascii_lowercase();
        let low_auth = auth.to_ascii_lowercase();
        let mut search_cap = low_text.len().min(520);
        while search_cap > 0 && !low_text.is_char_boundary(search_cap) {
            search_cap -= 1;
        }
        if let Some(pos) = low_text[..search_cap].find(&low_auth) {
            if pos >= 20 {
                let before = text[..pos].trim_end();
                let after_start = pos + auth.len();
                if before.ends_with(|c: char| matches!(c, ',' | ';' | ':' | '.' | '?' | '!'))
                    && after_start < text.len()
                    && text.is_char_boundary(after_start)
                    && text[after_start..].starts_with(char::is_whitespace)
                {
                    let rem = text[after_start..].trim();
                    if rem.len() >= 12 {
                        return rem.to_string();
                    }
                }
            }
        }
    }
    text.to_string()
}

fn push_patristic_item(
    canon_ref: &str,
    author: &str,
    period: Option<&str>,
    work_note: Option<&str>,
    raw_body: &str,
    entries: &mut Vec<RawEntry>,
) {
    let cleaned_raw = clean_prose(raw_body);
    let cleaned = clean_patristic_body(author, &cleaned_raw);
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

// ---------- 5. Corpus-Backed Verse-Text Leak Scrubber ----------

struct WordSpan {
    norm: String,
    end: usize,
}

fn canonicalize_verse_word(raw: &str) -> String {
    let low = raw.to_ascii_lowercase();
    match low.as_str() {
        "ye" | "thee" | "thou" => "you".into(),
        "thy" | "thine" => "your".into(),
        "hath" => "has".into(),
        "doth" => "does".into(),
        "shalt" => "shall".into(),
        "wilt" => "will".into(),
        "spake" => "spoke".into(),
        "unto" => "to".into(),
        "saith" => "says".into(),
        "shewed" => "showed".into(),
        "shew" => "show".into(),
        "worshipped" => "worshiped".into(),
        "descendants" | "offspring" => "seed".into(),
        "judaea" => "judea".into(),
        "saviour" => "savior".into(),
        "honour" => "honor".into(),
        "favour" => "favor".into(),
        "labour" => "labor".into(),
        "colour" => "color".into(),
        "jehovah" => "lord".into(),
        "who" | "which" => "that".into(),
        _ => low,
    }
}

fn tokenize_words_with_spans(s: &str) -> Vec<WordSpan> {
    let mut out = Vec::new();
    let mut start: Option<usize> = None;
    for (idx, ch) in s.char_indices() {
        if ch.is_alphanumeric() {
            if start.is_none() {
                start = Some(idx);
            }
        } else if let Some(st) = start.take() {
            out.push(WordSpan {
                norm: canonicalize_verse_word(&s[st..idx]),
                end: idx,
            });
        }
    }
    if let Some(st) = start {
        out.push(WordSpan {
            norm: canonicalize_verse_word(&s[st..]),
            end: s.len(),
        });
    }
    out
}

fn tokenize_verse_words(s: &str) -> Vec<String> {
    tokenize_words_with_spans(s)
        .into_iter()
        .map(|w| w.norm)
        .collect()
}

/// Aligns the start of `note_words` against a full canonical verse (`verse_words`, >= 5 words),
/// tolerating minor KJV/modern translation differences (`hath`/`has`, `seed`/`descendants`,
/// 1-word substitutions/insertions). Returns the next word index in `note_words` right after
/// the matched verse when >= 78% of the verse aligns through its final words.
fn match_leading_full_verse(note_words: &[WordSpan], verse_words: &[String]) -> Option<usize> {
    let vlen = verse_words.len();
    if vlen < 5 || note_words.len() < vlen.saturating_sub(2) {
        return None;
    }

    // Allow optional leading verse marker (`13`, `v 13`, `ver 13`, `verse 13`)
    let mut ni = 0usize;
    if ni < note_words.len()
        && matches!(note_words[ni].norm.as_str(), "v" | "ver" | "verse")
        && ni + 1 < note_words.len()
        && note_words[ni + 1].norm.chars().all(|c| c.is_ascii_digit())
    {
        ni += 2;
    } else if ni < note_words.len()
        && note_words[ni].norm.chars().all(|c| c.is_ascii_digit())
        && note_words[ni].norm.len() <= 3
    {
        ni += 1;
    }
    if ni >= note_words.len() {
        return None;
    }

    let mut vi = 0usize;
    let mut matched = 0usize;
    let mut misses = 0usize;
    let max_misses = (vlen / 4).max(2);

    while vi < vlen && ni < note_words.len() {
        if note_words[ni].norm == verse_words[vi] {
            matched += 1;
            ni += 1;
            vi += 1;
            continue;
        }
        // 1-for-1 substitution where next token re-syncs
        if vi + 1 < vlen
            && ni + 1 < note_words.len()
            && note_words[ni + 1].norm == verse_words[vi + 1]
        {
            misses += 1;
            if misses > max_misses {
                return None;
            }
            ni += 1;
            vi += 1;
            continue;
        }
        // Small lookahead (1..=2) in note (extra word / inline translator bracket)
        let mut synced = false;
        for skip_n in 1..=2 {
            if ni + skip_n < note_words.len() && note_words[ni + skip_n].norm == verse_words[vi] {
                misses += skip_n;
                if misses > max_misses {
                    return None;
                }
                ni += skip_n;
                synced = true;
                break;
            }
        }
        if synced {
            continue;
        }
        // Small lookahead (1..=2) in verse (omitted word / contraction)
        for skip_v in 1..=2 {
            if vi + skip_v < vlen && note_words[ni].norm == verse_words[vi + skip_v] {
                misses += skip_v;
                if misses > max_misses {
                    return None;
                }
                vi += skip_v;
                synced = true;
                break;
            }
        }
        if synced {
            continue;
        }
        // Allow trailing 1-word mismatch at the very end of the verse
        if vi + 1 == vlen {
            ni += 1;
            vi += 1;
            break;
        }
        return None;
    }

    if vi + 1 >= vlen && matched * 100 >= vlen * 78 {
        Some(ni)
    } else {
        None
    }
}

/// Scrubs pure-verse notes and full-verse leaked prefixes from imported commentary notes using
/// canonical verse texts (`reference_verses`: `"BOOK.CH.V"` -> `["KJV text", "BSB text", ...]`).
/// Preserves short exegetical lemma cues (e.g. `"In the beginning."`, `"--favor."`) and skips
/// textual-criticism apparatus (`source:spurious`) and confessions (`creeds`).
pub(crate) fn scrub_entries_with_reference_verses(
    entries: &mut Vec<RawEntry>,
    skipped: &mut usize,
    fmt: &str,
    header_by: Option<&str>,
    reference_verses: &BTreeMap<String, Vec<String>>,
) {
    if reference_verses.is_empty()
        || fmt == "creeds"
        || header_by == Some("source:spurious")
    {
        return;
    }

    let mut kept: Vec<RawEntry> = Vec::with_capacity(entries.len());

    for mut entry in entries.drain(..) {
        if entry.kind != "note" {
            kept.push(entry);
            continue;
        }
        let Some(orig_text) = entry.text.as_deref() else {
            kept.push(entry);
            continue;
        };

        let expanded = expand_ref_to_verses(&entry.ref_str);
        if expanded.is_empty() {
            kept.push(entry);
            continue;
        }
        let start_parsed = parse_ref(&expanded[0]);

        let mut working = orig_text.trim().to_string();
        let mut dropped = false;

        // Up to 8 passes to strip multi-verse Scripture blocks (including when verses v, v+1, v+2...
        // were printed under a single-verse anchor like @MAT.1.3).
        for step_idx in 0..8 {
            if working.is_empty() {
                break;
            }
            let cur_ref = if step_idx < expanded.len() {
                expanded[step_idx].clone()
            } else if let Some(ref sp) = start_parsed {
                if let (Some(ch), Some(vs)) = (sp.chapter, sp.verse_start) {
                    format!("{}.{}.{}", sp.book, ch, vs.saturating_add(step_idx as u16))
                } else {
                    break;
                }
            } else {
                break;
            };
            let Some(candidates) = reference_verses.get(&cur_ref) else {
                break;
            };
            let note_words = tokenize_words_with_spans(&working);
            if note_words.is_empty() {
                dropped = true;
                break;
            }

            let mut best_end_word: Option<usize> = None;
            for verse_text in candidates {
                let v_words = tokenize_verse_words(verse_text);
                if let Some(end_w) = match_leading_full_verse(&note_words, &v_words) {
                    if best_end_word.is_none_or(|prev| end_w > prev) {
                        best_end_word = Some(end_w);
                    }
                }
            }

            let Some(end_w) = best_end_word else {
                break;
            };

            // If virtually nothing remains after the matched verse -> pure-verse note, drop it!
            let remaining_words = note_words.len().saturating_sub(end_w);
            let cut_byte = note_words[end_w - 1].end;
            let raw_after = working[cut_byte..].trim_start();
            if remaining_words == 0 || (remaining_words <= 2 && raw_after.len() < 16) {
                dropped = true;
                break;
            }

            // Inspect the boundary right after the matched verse text
            let after_closing_quote = raw_after.trim_start_matches(|c: char| {
                matches!(c, '"' | '\'' | '\u{201D}' | '\u{2019}' | '.' | ',' | ';' | ':' | '?' | '!' | ')')
                    || c.is_whitespace()
            });
            let sep_slice = &working[cut_byte..working.len() - after_closing_quote.len()];
            let is_dash_sep = after_closing_quote.starts_with("--")
                || after_closing_quote.starts_with('\u{2014}')
                || after_closing_quote.starts_with("- ")
                || sep_slice.contains("--")
                || sep_slice.contains(" - ");

            let stripped_tail = after_closing_quote
                .trim_start_matches("--")
                .trim_start_matches('\u{2014}')
                .trim_start_matches("- ")
                .trim_start();

            if stripped_tail.len() < 3 {
                dropped = true;
                break;
            }

            let first_ch = stripped_tail.chars().next().unwrap_or('a');
            let starts_sentence = first_ch.is_uppercase()
                || first_ch.is_ascii_digit()
                || matches!(first_ch, '"' | '\u{201C}' | '(' | '[');

            if is_dash_sep && !starts_sentence {
                // Preserve grammatical inline lemma glosses like `"But Noah found grace...--favor."`
                break;
            }

            if !starts_sentence && !sep_slice.contains('\n') && !sep_slice.contains('.') {
                break;
            }

            working = stripped_tail.to_string();
        }

        if dropped || working.trim().is_empty() {
            *skipped += 1;
            continue;
        }
        entry.text = Some(working);
        kept.push(entry);
    }

    *entries = kept;
}
