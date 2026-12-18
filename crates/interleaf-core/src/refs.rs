use crate::json::{push_json_escaped, push_json_usize};
use crate::v11n_eng::eng_max_verse;
use std::cmp::Ordering;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BookMeta {
    pub code: &'static str,
    pub short: &'static str,
    pub name: &'static str,
    pub aliases: &'static [&'static str],
    pub testament: &'static str,
    pub section: &'static str,
    pub chapters: u16,
    pub order: usize,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedRef {
    pub book: String,
    pub chapter: Option<u16>,
    pub verse_start: Option<u16>,
    pub end_chapter: Option<u16>,
    pub verse_end: Option<u16>,
    pub canonical: String,
}

pub const BOOKS: &[BookMeta] = &[
    BookMeta { code: "GEN", short: "Gen", name: "Genesis", aliases: &["gen", "ge", "gn", "genesis"], testament: "OT", section: "Torah", chapters: 50, order: 0 },
    BookMeta { code: "EXO", short: "Exod", name: "Exodus", aliases: &["exo", "ex", "exod", "exodus"], testament: "OT", section: "Torah", chapters: 40, order: 1 },
    BookMeta { code: "LEV", short: "Lev", name: "Leviticus", aliases: &["lev", "le", "lv", "leviticus"], testament: "OT", section: "Torah", chapters: 27, order: 2 },
    BookMeta { code: "NUM", short: "Num", name: "Numbers", aliases: &["num", "nu", "nm", "numbers"], testament: "OT", section: "Torah", chapters: 36, order: 3 },
    BookMeta { code: "DEU", short: "Deut", name: "Deuteronomy", aliases: &["deu", "dt", "deut", "deuteronomy"], testament: "OT", section: "Torah", chapters: 34, order: 4 },
    BookMeta { code: "JOS", short: "Josh", name: "Joshua", aliases: &["jos", "josh", "joshua"], testament: "OT", section: "History", chapters: 24, order: 5 },
    BookMeta { code: "JDG", short: "Judg", name: "Judges", aliases: &["jdg", "judg", "judges"], testament: "OT", section: "History", chapters: 21, order: 6 },
    BookMeta { code: "RUT", short: "Ruth", name: "Ruth", aliases: &["rut", "ru", "ruth"], testament: "OT", section: "History", chapters: 4, order: 7 },
    BookMeta { code: "1SA", short: "1 Sam", name: "1 Samuel", aliases: &["1sa", "1sam", "1 sam", "1 samuel"], testament: "OT", section: "History", chapters: 31, order: 8 },
    BookMeta { code: "2SA", short: "2 Sam", name: "2 Samuel", aliases: &["2sa", "2sam", "2 sam", "2 samuel"], testament: "OT", section: "History", chapters: 24, order: 9 },
    BookMeta { code: "1KI", short: "1 Kgs", name: "1 Kings", aliases: &["1ki", "1kgs", "1 kings"], testament: "OT", section: "History", chapters: 22, order: 10 },
    BookMeta { code: "2KI", short: "2 Kgs", name: "2 Kings", aliases: &["2ki", "2kgs", "2 kings"], testament: "OT", section: "History", chapters: 25, order: 11 },
    BookMeta { code: "1CH", short: "1 Chr", name: "1 Chronicles", aliases: &["1ch", "1chr", "1 chronicles"], testament: "OT", section: "History", chapters: 29, order: 12 },
    BookMeta { code: "2CH", short: "2 Chr", name: "2 Chronicles", aliases: &["2ch", "2chr", "2 chronicles"], testament: "OT", section: "History", chapters: 36, order: 13 },
    BookMeta { code: "EZR", short: "Ezra", name: "Ezra", aliases: &["ezr", "ezra"], testament: "OT", section: "History", chapters: 10, order: 14 },
    BookMeta { code: "NEH", short: "Neh", name: "Nehemiah", aliases: &["neh", "nehemiah"], testament: "OT", section: "History", chapters: 13, order: 15 },
    BookMeta { code: "EST", short: "Esth", name: "Esther", aliases: &["est", "esther"], testament: "OT", section: "History", chapters: 10, order: 16 },
    BookMeta { code: "JOB", short: "Job", name: "Job", aliases: &["job"], testament: "OT", section: "Wisdom", chapters: 42, order: 17 },
    BookMeta { code: "PSA", short: "Ps", name: "Psalms", aliases: &["psa", "ps", "pss", "psalm", "psalms"], testament: "OT", section: "Wisdom", chapters: 150, order: 18 },
    BookMeta { code: "PRO", short: "Prov", name: "Proverbs", aliases: &["pro", "pr", "prov", "proverbs"], testament: "OT", section: "Wisdom", chapters: 31, order: 19 },
    BookMeta { code: "ECC", short: "Eccl", name: "Ecclesiastes", aliases: &["ecc", "eccl", "ecclesiastes"], testament: "OT", section: "Wisdom", chapters: 12, order: 20 },
    BookMeta { code: "SNG", short: "Song", name: "Song of Solomon", aliases: &["sng", "song", "sos", "song of solomon"], testament: "OT", section: "Wisdom", chapters: 8, order: 21 },
    BookMeta { code: "ISA", short: "Isa", name: "Isaiah", aliases: &["isa", "is", "isaiah"], testament: "OT", section: "Prophets", chapters: 66, order: 22 },
    BookMeta { code: "JER", short: "Jer", name: "Jeremiah", aliases: &["jer", "je", "jeremiah"], testament: "OT", section: "Prophets", chapters: 52, order: 23 },
    BookMeta { code: "LAM", short: "Lam", name: "Lamentations", aliases: &["lam", "lamentations"], testament: "OT", section: "Prophets", chapters: 5, order: 24 },
    BookMeta { code: "EZK", short: "Ezek", name: "Ezekiel", aliases: &["ezk", "ezek", "ezekiel"], testament: "OT", section: "Prophets", chapters: 48, order: 25 },
    BookMeta { code: "DAN", short: "Dan", name: "Daniel", aliases: &["dan", "da", "daniel"], testament: "OT", section: "Prophets", chapters: 12, order: 26 },
    BookMeta { code: "HOS", short: "Hos", name: "Hosea", aliases: &["hos", "hosea"], testament: "OT", section: "Prophets", chapters: 14, order: 27 },
    BookMeta { code: "JOL", short: "Joel", name: "Joel", aliases: &["jol", "joel"], testament: "OT", section: "Prophets", chapters: 3, order: 28 },
    BookMeta { code: "AMO", short: "Amos", name: "Amos", aliases: &["amo", "amos"], testament: "OT", section: "Prophets", chapters: 9, order: 29 },
    BookMeta { code: "OBA", short: "Obad", name: "Obadiah", aliases: &["oba", "obad", "obadiah"], testament: "OT", section: "Prophets", chapters: 1, order: 30 },
    BookMeta { code: "JON", short: "Jonah", name: "Jonah", aliases: &["jon", "jonah"], testament: "OT", section: "Prophets", chapters: 4, order: 31 },
    BookMeta { code: "MIC", short: "Mic", name: "Micah", aliases: &["mic", "micah"], testament: "OT", section: "Prophets", chapters: 7, order: 32 },
    BookMeta { code: "NAM", short: "Nah", name: "Nahum", aliases: &["nam", "nah", "nahum"], testament: "OT", section: "Prophets", chapters: 3, order: 33 },
    BookMeta { code: "HAB", short: "Hab", name: "Habakkuk", aliases: &["hab", "habakkuk"], testament: "OT", section: "Prophets", chapters: 3, order: 34 },
    BookMeta { code: "ZEP", short: "Zeph", name: "Zephaniah", aliases: &["zep", "zeph", "zephaniah"], testament: "OT", section: "Prophets", chapters: 3, order: 35 },
    BookMeta { code: "HAG", short: "Hag", name: "Haggai", aliases: &["hag", "haggai"], testament: "OT", section: "Prophets", chapters: 2, order: 36 },
    BookMeta { code: "ZEC", short: "Zech", name: "Zechariah", aliases: &["zec", "zech", "zechariah"], testament: "OT", section: "Prophets", chapters: 14, order: 37 },
    BookMeta { code: "MAL", short: "Mal", name: "Malachi", aliases: &["mal", "malachi"], testament: "OT", section: "Prophets", chapters: 4, order: 38 },
    BookMeta { code: "MAT", short: "Matt", name: "Matthew", aliases: &["mat", "mt", "matt", "matthew"], testament: "NT", section: "Gospels", chapters: 28, order: 39 },
    BookMeta { code: "MRK", short: "Mark", name: "Mark", aliases: &["mrk", "mk", "mark"], testament: "NT", section: "Gospels", chapters: 16, order: 40 },
    BookMeta { code: "LUK", short: "Luke", name: "Luke", aliases: &["luk", "lk", "luke"], testament: "NT", section: "Gospels", chapters: 24, order: 41 },
    BookMeta { code: "JHN", short: "John", name: "John", aliases: &["jhn", "jn", "john"], testament: "NT", section: "Gospels", chapters: 21, order: 42 },
    BookMeta { code: "ACT", short: "Acts", name: "Acts", aliases: &["act", "acts"], testament: "NT", section: "Acts", chapters: 28, order: 43 },
    BookMeta { code: "ROM", short: "Rom", name: "Romans", aliases: &["rom", "ro", "rm", "romans"], testament: "NT", section: "Epistles", chapters: 16, order: 44 },
    BookMeta { code: "1CO", short: "1 Cor", name: "1 Corinthians", aliases: &["1co", "1cor", "1 cor", "1 corinthians"], testament: "NT", section: "Epistles", chapters: 16, order: 45 },
    BookMeta { code: "2CO", short: "2 Cor", name: "2 Corinthians", aliases: &["2co", "2cor", "2 cor", "2 corinthians"], testament: "NT", section: "Epistles", chapters: 13, order: 46 },
    BookMeta { code: "GAL", short: "Gal", name: "Galatians", aliases: &["gal", "ga", "galatians"], testament: "NT", section: "Epistles", chapters: 6, order: 47 },
    BookMeta { code: "EPH", short: "Eph", name: "Ephesians", aliases: &["eph", "ephesians"], testament: "NT", section: "Epistles", chapters: 6, order: 48 },
    BookMeta { code: "PHP", short: "Phil", name: "Philippians", aliases: &["php", "phil", "philippians"], testament: "NT", section: "Epistles", chapters: 4, order: 49 },
    BookMeta { code: "COL", short: "Col", name: "Colossians", aliases: &["col", "colossians"], testament: "NT", section: "Epistles", chapters: 4, order: 50 },
    BookMeta { code: "1TH", short: "1 Thess", name: "1 Thessalonians", aliases: &["1th", "1thess", "1 thessalonians"], testament: "NT", section: "Epistles", chapters: 5, order: 51 },
    BookMeta { code: "2TH", short: "2 Thess", name: "2 Thessalonians", aliases: &["2th", "2thess", "2 thessalonians"], testament: "NT", section: "Epistles", chapters: 3, order: 52 },
    BookMeta { code: "1TI", short: "1 Tim", name: "1 Timothy", aliases: &["1ti", "1tim", "1 timothy"], testament: "NT", section: "Epistles", chapters: 6, order: 53 },
    BookMeta { code: "2TI", short: "2 Tim", name: "2 Timothy", aliases: &["2ti", "2tim", "2 timothy"], testament: "NT", section: "Epistles", chapters: 4, order: 54 },
    BookMeta { code: "TIT", short: "Titus", name: "Titus", aliases: &["tit", "titus"], testament: "NT", section: "Epistles", chapters: 3, order: 55 },
    BookMeta { code: "PHM", short: "Phlm", name: "Philemon", aliases: &["phm", "phlm", "philemon"], testament: "NT", section: "Epistles", chapters: 1, order: 56 },
    BookMeta { code: "HEB", short: "Heb", name: "Hebrews", aliases: &["heb", "hebrews"], testament: "NT", section: "Epistles", chapters: 13, order: 57 },
    BookMeta { code: "JAS", short: "Jas", name: "James", aliases: &["jas", "jam", "james"], testament: "NT", section: "Epistles", chapters: 5, order: 58 },
    BookMeta { code: "1PE", short: "1 Pet", name: "1 Peter", aliases: &["1pe", "1pet", "1 pet", "1 peter"], testament: "NT", section: "Epistles", chapters: 5, order: 59 },
    BookMeta { code: "2PE", short: "2 Pet", name: "2 Peter", aliases: &["2pe", "2pet", "2 pet", "2 peter"], testament: "NT", section: "Epistles", chapters: 3, order: 60 },
    BookMeta { code: "1JN", short: "1 John", name: "1 John", aliases: &["1jn", "1john", "1 john"], testament: "NT", section: "Epistles", chapters: 5, order: 61 },
    BookMeta { code: "2JN", short: "2 John", name: "2 John", aliases: &["2jn", "2john", "2 john"], testament: "NT", section: "Epistles", chapters: 1, order: 62 },
    BookMeta { code: "3JN", short: "3 John", name: "3 John", aliases: &["3jn", "3john", "3 john"], testament: "NT", section: "Epistles", chapters: 1, order: 63 },
    BookMeta { code: "JUD", short: "Jude", name: "Jude", aliases: &["jud", "jude"], testament: "NT", section: "Epistles", chapters: 1, order: 64 },
    BookMeta { code: "REV", short: "Rev", name: "Revelation", aliases: &["rev", "re", "revelation"], testament: "NT", section: "Apocalyptic", chapters: 22, order: 65 },
    // Standard USFM 3.0 Deuterocanonical / Apocryphal books (Paratext eng.vrs)
    BookMeta { code: "TOB", short: "Tob", name: "Tobit", aliases: &["tob", "tobit"], testament: "DC", section: "Deuterocanon", chapters: 14, order: 66 },
    BookMeta { code: "JDT", short: "Jdt", name: "Judith", aliases: &["jdt", "jdth", "judith"], testament: "DC", section: "Deuterocanon", chapters: 16, order: 67 },
    BookMeta { code: "ESG", short: "Esth (Gk)", name: "Esther (Greek)", aliases: &["esg", "gkest", "greek esther", "addesth", "additions to esther"], testament: "DC", section: "Deuterocanon", chapters: 10, order: 68 },
    BookMeta { code: "WIS", short: "Wis", name: "Wisdom of Solomon", aliases: &["wis", "wisd", "wisdom", "wisdom of solomon"], testament: "DC", section: "Deuterocanon", chapters: 19, order: 69 },
    BookMeta { code: "SIR", short: "Sir", name: "Sirach", aliases: &["sir", "sirach", "ecclus", "ecclesiasticus", "ben sira"], testament: "DC", section: "Deuterocanon", chapters: 51, order: 70 },
    BookMeta { code: "BAR", short: "Bar", name: "Baruch", aliases: &["bar", "baruch"], testament: "DC", section: "Deuterocanon", chapters: 6, order: 71 },
    BookMeta { code: "LJE", short: "Ep Jer", name: "Letter of Jeremiah", aliases: &["lje", "epjer", "letter of jeremiah", "epistle of jeremiah"], testament: "DC", section: "Deuterocanon", chapters: 1, order: 72 },
    BookMeta { code: "S3Y", short: "Pr Azar", name: "Song of the Three Young Men", aliases: &["s3y", "pr azar", "prayer of azariah", "song of the three", "song of the three young men"], testament: "DC", section: "Deuterocanon", chapters: 1, order: 73 },
    BookMeta { code: "SUS", short: "Sus", name: "Susanna", aliases: &["sus", "susanna"], testament: "DC", section: "Deuterocanon", chapters: 1, order: 74 },
    BookMeta { code: "BEL", short: "Bel", name: "Bel and the Dragon", aliases: &["bel", "bel and the dragon"], testament: "DC", section: "Deuterocanon", chapters: 1, order: 75 },
    BookMeta { code: "1MA", short: "1 Macc", name: "1 Maccabees", aliases: &["1ma", "1macc", "1 macc", "1 maccabees"], testament: "DC", section: "Deuterocanon", chapters: 16, order: 76 },
    BookMeta { code: "2MA", short: "2 Macc", name: "2 Maccabees", aliases: &["2ma", "2macc", "2 macc", "2 maccabees"], testament: "DC", section: "Deuterocanon", chapters: 15, order: 77 },
    BookMeta { code: "1ES", short: "1 Esd", name: "1 Esdras", aliases: &["1es", "1esd", "1 esd", "1 esdras"], testament: "DC", section: "Deuterocanon", chapters: 9, order: 78 },
    BookMeta { code: "MAN", short: "Pr Man", name: "Prayer of Manasseh", aliases: &["man", "prman", "pr man", "prayer of manasseh"], testament: "DC", section: "Deuterocanon", chapters: 1, order: 79 },
    BookMeta { code: "PS2", short: "Ps 151", name: "Psalm 151", aliases: &["ps2", "addps", "psalm 151"], testament: "DC", section: "Deuterocanon", chapters: 1, order: 80 },
    BookMeta { code: "3MA", short: "3 Macc", name: "3 Maccabees", aliases: &["3ma", "3macc", "3 macc", "3 maccabees"], testament: "DC", section: "Deuterocanon", chapters: 7, order: 81 },
    BookMeta { code: "2ES", short: "2 Esd", name: "2 Esdras", aliases: &["2es", "2esd", "2 esd", "2 esdras", "4 ezra"], testament: "DC", section: "Deuterocanon", chapters: 16, order: 82 },
    BookMeta { code: "4MA", short: "4 Macc", name: "4 Maccabees", aliases: &["4ma", "4macc", "4 macc", "4 maccabees"], testament: "DC", section: "Deuterocanon", chapters: 18, order: 83 },
    BookMeta { code: "DAG", short: "Dan (Gk)", name: "Daniel (Greek)", aliases: &["dag", "gkdan", "greek daniel"], testament: "DC", section: "Deuterocanon", chapters: 14, order: 84 },
];

pub fn book_short_label(code: &str) -> &str {
    lookup_book(code).map(|b| b.short).unwrap_or(code)
}

pub fn is_catholic_dc_book(code: &str) -> bool {
    matches!(code, "TOB" | "JDT" | "WIS" | "SIR" | "BAR" | "1MA" | "2MA")
}

#[inline]
fn lookup_usfm_fast(code: &str) -> Option<&'static BookMeta> {
    let idx = match code {
        "GEN" => 0, "EXO" => 1, "LEV" => 2, "NUM" => 3, "DEU" => 4,
        "JOS" => 5, "JDG" => 6, "RUT" => 7, "1SA" => 8, "2SA" => 9,
        "1KI" => 10, "2KI" => 11, "1CH" => 12, "2CH" => 13, "EZR" => 14,
        "NEH" => 15, "EST" => 16, "JOB" => 17, "PSA" => 18, "PRO" => 19,
        "ECC" => 20, "SNG" => 21, "ISA" => 22, "JER" => 23, "LAM" => 24,
        "EZK" => 25, "DAN" => 26, "HOS" => 27, "JOL" => 28, "AMO" => 29,
        "OBA" => 30, "JON" => 31, "MIC" => 32, "NAM" => 33, "HAB" => 34,
        "ZEP" => 35, "HAG" => 36, "ZEC" => 37, "MAL" => 38, "MAT" => 39,
        "MRK" => 40, "LUK" => 41, "JHN" => 42, "ACT" => 43, "ROM" => 44,
        "1CO" => 45, "2CO" => 46, "GAL" => 47, "EPH" => 48, "PHP" => 49,
        "COL" => 50, "1TH" => 51, "2TH" => 52, "1TI" => 53, "2TI" => 54,
        "TIT" => 55, "PHM" => 56, "HEB" => 57, "JAS" => 58, "1PE" => 59,
        "2PE" => 60, "1JN" => 61, "2JN" => 62, "3JN" => 63, "JUD" => 64,
        "REV" => 65, "TOB" => 66, "JDT" => 67, "ESG" => 68, "WIS" => 69,
        "SIR" => 70, "BAR" => 71, "LJE" => 72, "S3Y" => 73, "SUS" => 74,
        "BEL" => 75, "1MA" => 76, "2MA" => 77, "1ES" => 78, "MAN" => 79,
        "PS2" => 80, "3MA" => 81, "2ES" => 82, "4MA" => 83, "DAG" => 84,
        _ => return None,
    };
    Some(&BOOKS[idx])
}

#[inline]
fn eq_ignore_ascii_ws_case(a: &str, b: &str) -> bool {
    let mut ia = a.bytes().filter(|c| !c.is_ascii_whitespace());
    let mut ib = b.bytes().filter(|c| !c.is_ascii_whitespace());
    loop {
        match (ia.next(), ib.next()) {
            (Some(x), Some(y)) => {
                if !x.eq_ignore_ascii_case(&y) {
                    return false;
                }
            }
            (None, None) => return true,
            _ => return false,
        }
    }
}

pub fn lookup_book(raw: &str) -> Option<&'static BookMeta> {
    let trimmed = raw.trim().trim_end_matches('.');
    if trimmed.len() == 3 {
        if let Some(hit) = lookup_usfm_fast(trimmed) {
            return Some(hit);
        }
        let mut up = [0u8; 3];
        let b = trimmed.as_bytes();
        up[0] = b[0].to_ascii_uppercase();
        up[1] = b[1].to_ascii_uppercase();
        up[2] = b[2].to_ascii_uppercase();
        if let Ok(s) = std::str::from_utf8(&up) {
            if let Some(hit) = lookup_usfm_fast(s) {
                return Some(hit);
            }
        }
    }
    BOOKS.iter().find(|b| {
        b.code.eq_ignore_ascii_case(trimmed)
            || b.name.eq_ignore_ascii_case(trimmed)
            || b.aliases.iter().any(|a| eq_ignore_ascii_ws_case(a, trimmed))
    })
}

#[inline]
fn parse_u16_ascii(s: &str) -> Option<u16> {
    let b = s.as_bytes();
    if b.is_empty() || b.len() > 5 {
        return None;
    }
    let mut val: u32 = 0;
    for &c in b {
        if !c.is_ascii_digit() {
            return None;
        }
        val = val * 10 + (c - b'0') as u32;
    }
    u16::try_from(val).ok()
}

#[inline]
fn parse_num_pair(part: &str) -> Option<(u16, Option<u16>)> {
    let mut iter = part
        .split(|c: char| c == '.' || c == ':' || c.is_ascii_whitespace())
        .filter(|t| !t.is_empty());
    let first = parse_u16_ascii(iter.next()?)?;
    let second = match iter.next() {
        Some(t) => Some(parse_u16_ascii(t)?),
        None => None,
    };
    if iter.next().is_some() {
        return None;
    }
    Some((first, second))
}

#[inline]
fn push_u16(out: &mut String, mut n: u16) {
    let mut buf = [0u8; 5];
    let mut i = 5;
    if n == 0 {
        out.push('0');
        return;
    }
    while n > 0 {
        i -= 1;
        buf[i] = b'0' + (n % 10) as u8;
        n /= 10;
    }
    out.push_str(unsafe { std::str::from_utf8_unchecked(&buf[i..]) });
}

/// Fast canonical-only BCV reference parser used by `parser.rs` (avoids allocating `ParsedRef.book`).
pub fn parse_ref_canonical(raw: &str) -> Option<String> {
    parse_ref_parts(raw).map(|(book, ch, vs, end_ch, ve)| format_canonical(book.code, ch, vs, end_ch, ve))
}

#[inline]
fn format_canonical(code: &str, ch: Option<u16>, vs: Option<u16>, end_ch: Option<u16>, ve: Option<u16>) -> String {
    let Some(ch) = ch else {
        return code.to_string();
    };
    let end_ch = end_ch.unwrap_or(ch);
    let mut canonical = String::with_capacity(16);
    canonical.push_str(code);
    canonical.push('.');
    push_u16(&mut canonical, ch);
    match (vs, ve) {
        (None, _) if end_ch != ch => {
            canonical.push('-');
            push_u16(&mut canonical, end_ch);
        }
        (None, _) => {}
        (Some(sv), Some(ev)) if end_ch != ch => {
            canonical.push('.');
            push_u16(&mut canonical, sv);
            canonical.push('-');
            push_u16(&mut canonical, end_ch);
            canonical.push('.');
            push_u16(&mut canonical, ev);
        }
        (Some(sv), Some(ev)) if ev != sv => {
            canonical.push('.');
            push_u16(&mut canonical, sv);
            canonical.push('-');
            push_u16(&mut canonical, ev);
        }
        (Some(sv), _) => {
            canonical.push('.');
            push_u16(&mut canonical, sv);
        }
    }
    canonical
}

fn split_book_and_nums(s: &str) -> Option<(&'static BookMeta, &str)> {
    let bytes = s.as_bytes();
    // Handle 3-char USFM codes containing internal/trailing digits (S3Y, PS2) cleanly
    let mut split_at = bytes.len();
    if bytes.len() > 3
        && !bytes[..3].iter().any(|c| c.is_ascii_whitespace())
        && matches!(bytes[3], b'.' | b' ' | b'\t')
        && s.is_char_boundary(3)
        && lookup_book(&s[..3]).is_some()
    {
        split_at = 3;
    } else {
        for i in 0..bytes.len() {
            if bytes[i].is_ascii_digit() {
                if i == 0 && bytes.len() > 1 && matches!(bytes[0], b'1' | b'2' | b'3' | b'4') {
                    continue;
                }
                split_at = i;
                break;
            }
        }
    }

    let book_raw = s[..split_at].trim().trim_end_matches('.');
    let num_part = s[split_at..].trim().trim_start_matches('.').trim();
    let book = lookup_book(book_raw)?;
    Some((book, num_part))
}

fn parse_ref_parts(raw: &str) -> Option<(&'static BookMeta, Option<u16>, Option<u16>, Option<u16>, Option<u16>)> {
    let s = raw.trim();
    if s.is_empty() {
        return None;
    }

    // Handle exact bare book names first (including "Psalm 151", "S3Y", "PS2")
    if let Some(book) = lookup_book(s) {
        return Some((book, None, None, None, None));
    }

    let (book, num_part) = split_book_and_nums(s)?;

    if num_part.is_empty() {
        return Some((book, None, None, None, None));
    }

    let owned_norm;
    let norm: &str = if num_part.contains('–') || num_part.contains('—') {
        owned_norm = num_part.replace(['–', '—'], "-");
        &owned_norm
    } else {
        num_part
    };

    let (lhs, rhs) = match norm.split_once('-') {
        Some((l, r)) => (l.trim(), Some(r.trim())),
        None => (norm, None),
    };

    let (ch, vs) = parse_num_pair(lhs)?;
    let max_start = eng_max_verse(book.code, ch)?;
    if let Some(v) = vs {
        if v == 0 || v > max_start {
            return None;
        }
    }

    let (end_ch, ve) = match rhs {
        None => (ch, vs),
        Some(r) if r.bytes().any(|b| b.is_ascii_alphabetic()) => {
            // Repeated same-book OSIS/human range: "JHN.3.16-JHN.4.2", "JON.3-JON.4", "1CO.12.31-1CO.13.4"
            let (end_book, r_nums) = split_book_and_nums(r)?;
            if end_book.code != book.code || r_nums.is_empty() {
                return None;
            }
            let (a, b) = parse_num_pair(r_nums)?;
            match (vs, b) {
                (Some(s_v), Some(e_v)) => {
                    let max_end = eng_max_verse(book.code, a)?;
                    if a < ch || (a == ch && e_v < s_v) || e_v == 0 || e_v > max_end {
                        return None;
                    }
                    (a, Some(e_v))
                }
                (None, None) => {
                    if a < ch || a > book.chapters {
                        return None;
                    }
                    (a, None)
                }
                _ => return None,
            }
        }
        Some(r) => match parse_num_pair(r)? {
            (a, Some(b)) => {
                let max_end = eng_max_verse(book.code, a)?;
                if a < ch || (a == ch && b < vs.unwrap_or(0)) || b == 0 || b > max_end {
                    return None;
                }
                (a, Some(b))
            }
            (a, None) => {
                if let Some(s_v) = vs {
                    if a < s_v || a > max_start {
                        return None;
                    }
                    (ch, Some(a))
                } else {
                    if a < ch || a > book.chapters {
                        return None;
                    }
                    (a, None)
                }
            }
        },
    };

    Some((book, Some(ch), vs, Some(end_ch), ve))
}

/// Pure, regex-free BCV reference parser supporting canonical (`ROM.8.1-4`, `ISA.52.13-53.12`)
/// and tolerant human forms (`Rom 8:1-4`, `rom8:15`, `ps 51 1`, `Isa 52:13-53:12`).
pub fn parse_ref(raw: &str) -> Option<ParsedRef> {
    let (book, chapter, verse_start, end_chapter, verse_end) = parse_ref_parts(raw)?;
    let canonical = format_canonical(book.code, chapter, verse_start, end_chapter, verse_end);
    Some(ParsedRef {
        book: book.code.to_string(),
        chapter,
        verse_start,
        end_chapter,
        verse_end,
        canonical,
    })
}

pub fn is_valid_section_name(s: &str) -> bool {
    let t = s.trim();
    if t.is_empty() {
        return false;
    }
    if BOOKS.iter().any(|b| b.section.eq_ignore_ascii_case(t)) {
        return true;
    }
    matches!(
        t.to_ascii_lowercase().as_str(),
        "pentateuch"
            | "law"
            | "poetry"
            | "poetic"
            | "major prophets"
            | "minor prophets"
            | "pauline epistles"
            | "pauline"
            | "general epistles"
            | "catholic epistles"
            | "apocrypha"
    )
}

pub fn book_sections(book: &BookMeta) -> Vec<&'static str> {
    let mut out = vec![book.section];
    match book.section {
        "Torah" => {
            out.push("Pentateuch");
            out.push("Law");
        }
        "Wisdom" => {
            out.push("Poetry");
            out.push("Poetic");
        }
        "Prophets" => {
            if matches!(book.code, "ISA" | "JER" | "LAM" | "EZK" | "DAN") {
                out.push("Major Prophets");
            } else {
                out.push("Minor Prophets");
            }
        }
        "Epistles" => {
            if matches!(
                book.code,
                "ROM"
                    | "1CO"
                    | "2CO"
                    | "GAL"
                    | "EPH"
                    | "PHP"
                    | "COL"
                    | "1TH"
                    | "2TH"
                    | "1TI"
                    | "2TI"
                    | "TIT"
                    | "PHM"
            ) {
                out.push("Pauline Epistles");
                out.push("Pauline");
            } else {
                out.push("General Epistles");
                out.push("Catholic Epistles");
            }
        }
        "Deuterocanon" => {
            out.push("Apocrypha");
        }
        _ => {}
    }
    out
}

pub fn book_matches_section(book: &BookMeta, section: &str) -> bool {
    let s = section.trim();
    if s.is_empty() {
        return false;
    }
    book_sections(book).iter().any(|sec| sec.eq_ignore_ascii_case(s))
}

pub fn ref_in_scope(ref_str: &str, scope: &str) -> bool {
    let Some(parsed) = parse_ref(ref_str) else {
        return false;
    };
    let Some(book) = lookup_book(&parsed.book) else {
        return false;
    };

    let s = scope.trim();
    if s.eq_ignore_ascii_case("OT") || s.eq_ignore_ascii_case("NT") || s.eq_ignore_ascii_case("DC") {
        return book.testament.eq_ignore_ascii_case(s);
    }
    if book_matches_section(book, s) {
        return true;
    }

    let Some(target) = parse_ref(s) else {
        return false;
    };
    if parsed.book != target.book {
        return false;
    }
    let Some(t_start_ch) = target.chapter else {
        return true;
    };
    let Some(p_start_ch) = parsed.chapter else {
        return false;
    };
    let p_end_ch = parsed.end_chapter.unwrap_or(p_start_ch);
    let t_end_ch = target.end_chapter.unwrap_or(t_start_ch);

    if p_end_ch < t_start_ch || p_start_ch > t_end_ch {
        return false;
    }
    let (Some(p_vs), Some(t_vs)) = (parsed.verse_start, target.verse_start) else {
        return true;
    };

    let p_start_pos = (p_start_ch as u32) * 1000 + (p_vs as u32);
    let p_end_pos = (p_end_ch as u32) * 1000 + (parsed.verse_end.unwrap_or(p_vs) as u32);
    let t_start_pos = (t_start_ch as u32) * 1000 + (t_vs as u32);
    let t_end_pos = (t_end_ch as u32) * 1000 + (target.verse_end.unwrap_or(t_vs) as u32);
    p_start_pos <= t_end_pos && p_end_pos >= t_start_pos
}

pub fn ref_overlaps(a: &str, b: &str) -> bool {
    ref_in_scope(a, b) || ref_in_scope(b, a)
}

pub fn canonical_ref_order_key(ref_str: &str) -> (usize, u16, u16, u16, u16) {
    let Some(p) = parse_ref(ref_str) else {
        return (999, 0, 0, 0, 0);
    };
    let order = lookup_book(&p.book).map(|b| b.order).unwrap_or(999);
    let ch = p.chapter.unwrap_or(0);
    let vs = p.verse_start.unwrap_or(0);
    let ech = p.end_chapter.unwrap_or(ch);
    let ve = p.verse_end.unwrap_or(vs);
    (order, ch, vs, ech, ve)
}

pub fn compare_canonical_ref(a: &str, b: &str) -> Ordering {
    canonical_ref_order_key(a)
        .cmp(&canonical_ref_order_key(b))
        .then_with(|| a.cmp(b))
}

pub fn classify_ref_scope(ref_str: &str) -> &'static str {
    let Some(p) = parse_ref(ref_str) else {
        return "";
    };
    let Some(ch) = p.chapter else {
        return "book";
    };
    let ech = p.end_chapter.unwrap_or(ch);
    let Some(vs) = p.verse_start else {
        return if ech != ch { "range" } else { "chapter" };
    };
    if ech != ch || p.verse_end.unwrap_or(vs) != vs {
        "range"
    } else {
        "verse"
    }
}

pub fn human_ref_label(ref_str: &str) -> String {
    let Some(p) = parse_ref(ref_str) else {
        return ref_str.to_string();
    };
    let name = lookup_book(&p.book).map(|b| b.name).unwrap_or(p.book.as_str());
    let Some(ch) = p.chapter else {
        return name.to_string();
    };
    let ech = p.end_chapter.unwrap_or(ch);
    let Some(vs) = p.verse_start else {
        return if ech != ch {
            format!("{name} {ch}–{ech}")
        } else {
            format!("{name} {ch}")
        };
    };
    let ve = p.verse_end.unwrap_or(vs);
    if ech != ch {
        format!("{name} {ch}:{vs}–{ech}:{ve}")
    } else if ve != vs {
        format!("{name} {ch}:{vs}–{ve}")
    } else {
        format!("{name} {ch}:{vs}")
    }
}

pub fn extract_inline_refs(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut rest = text;
    while let Some(open) = rest.find("[[") {
        let after = &rest[open + 2..];
        let Some(close) = after.find("]]") else {
            break;
        };
        let raw = &after[..close];
        if let Some(canon) = parse_ref_canonical(raw) {
            out.push(canon);
        }
        rest = &after[close + 2..];
    }
    out
}

/// Expands any valid canonical or human Scripture reference (`ROM.8.1-4`, `ISA.52.13-53.12`,
/// `ROM.8`, `JUD`) into its ordered canonical verse refs using the embedded Paratext `eng.vrs` table.
pub fn expand_ref_to_verses(ref_str: &str) -> Vec<String> {
    let Some(p) = parse_ref(ref_str) else {
        return Vec::new();
    };
    let max_v = |book: &str, ch: u16| eng_max_verse(book, ch).unwrap_or(176);

    if let (Some(start_ch), Some(vs)) = (p.chapter, p.verse_start) {
        let end_ch = p.end_chapter.unwrap_or(start_ch);
        let end_v = p.verse_end.unwrap_or(vs);
        if end_ch == start_ch {
            let mut out = Vec::with_capacity((end_v.saturating_sub(vs) + 1) as usize);
            for v in vs..=end_v {
                out.push(format!("{}.{}.{}", p.book, start_ch, v));
            }
            return out;
        }
        let mut out = Vec::new();
        for ch in start_ch..=end_ch {
            let lo = if ch == start_ch { vs } else { 1 };
            let hi = if ch == end_ch { end_v } else { max_v(&p.book, ch) };
            for v in lo..=hi {
                out.push(format!("{}.{}.{}", p.book, ch, v));
            }
        }
        return out;
    }

    if let Some(start_ch) = p.chapter {
        let end_ch = p.end_chapter.unwrap_or(start_ch);
        let mut out = Vec::new();
        for ch in start_ch..=end_ch {
            let hi = max_v(&p.book, ch);
            for v in 1..=hi {
                out.push(format!("{}.{}.{}", p.book, ch, v));
            }
        }
        return out;
    }

    let Some(book) = lookup_book(&p.book) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for ch in 1..=book.chapters {
        let hi = max_v(&p.book, ch);
        for v in 1..=hi {
            out.push(format!("{}.{}.{}", p.book, ch, v));
        }
    }
    out
}

/// Builds a canonical contiguous verse range (possibly cross-chapter within the same book)
/// between `anchor_ref` and `focus_ref`, returning `(canonical_ref, expanded_verses)`.
pub fn build_verse_range(anchor_ref: &str, focus_ref: &str) -> (String, Vec<String>) {
    let (Some(a), Some(b)) = (parse_ref(anchor_ref), parse_ref(focus_ref)) else {
        return (anchor_ref.to_string(), vec![anchor_ref.to_string()]);
    };
    let (Some(a_ch), Some(b_ch), Some(a_v), Some(b_v)) =
        (a.chapter, b.chapter, a.verse_start, b.verse_start)
    else {
        return (anchor_ref.to_string(), vec![anchor_ref.to_string()]);
    };
    if a.book != b.book {
        return (anchor_ref.to_string(), vec![anchor_ref.to_string()]);
    }
    let a_pos = (a_ch as u32) * 1000 + (a_v as u32);
    let b_pos = (b_ch as u32) * 1000 + (b_v as u32);
    let (s_ch, s_v, e_ch, e_v) = if a_pos <= b_pos {
        (a_ch, a_v, b_ch, b_v)
    } else {
        (b_ch, b_v, a_ch, a_v)
    };
    let canonical = if s_ch == e_ch {
        if s_v == e_v {
            format!("{}.{}.{}", a.book, s_ch, s_v)
        } else {
            format!("{}.{}.{}-{}", a.book, s_ch, s_v, e_v)
        }
    } else {
        format!("{}.{}.{}-{}.{}", a.book, s_ch, s_v, e_ch, e_v)
    };
    let verses = expand_ref_to_verses(&canonical);
    (canonical, verses)
}

/// Serializes the canonical 85-book catalog (66 Protestant + 19 USFM 3.0 DC books)
/// as JSON so TypeScript and Swift hosts never duplicate book tables or alias lists.
pub fn books_catalog_json() -> String {
    let mut out = String::with_capacity(14_000);
    out.push('[');
    for (idx, b) in BOOKS.iter().enumerate() {
        if idx > 0 {
            out.push(',');
        }
        out.push_str("{\"code\":");
        push_json_escaped(&mut out, b.code);
        out.push_str(",\"name\":");
        push_json_escaped(&mut out, b.name);
        out.push_str(",\"aliases\":[");
        for (ai, a) in b.aliases.iter().enumerate() {
            if ai > 0 {
                out.push(',');
            }
            push_json_escaped(&mut out, a);
        }
        out.push_str("],\"testament\":");
        push_json_escaped(&mut out, b.testament);
        out.push_str(",\"section\":");
        push_json_escaped(&mut out, b.section);
        out.push_str(",\"sections\":[");
        for (si, sec) in book_sections(b).iter().enumerate() {
            if si > 0 {
                out.push(',');
            }
            push_json_escaped(&mut out, sec);
        }
        out.push_str("],\"chapters\":");
        push_json_usize(&mut out, b.chapters as usize);
        out.push_str(",\"order\":");
        push_json_usize(&mut out, b.order);
        out.push_str(",\"catholicDc\":");
        out.push_str(if is_catholic_dc_book(b.code) { "true" } else { "false" });
        out.push('}');
    }
    out.push(']');
    out
}

pub fn parsed_ref_to_json(p: &ParsedRef) -> String {
    let mut out = String::with_capacity(96);
    out.push_str("{\"book\":");
    push_json_escaped(&mut out, &p.book);
    out.push_str(",\"chapter\":");
    match p.chapter {
        Some(c) => push_json_usize(&mut out, c as usize),
        None => out.push_str("null"),
    }
    out.push_str(",\"verseStart\":");
    match p.verse_start {
        Some(v) => push_json_usize(&mut out, v as usize),
        None => out.push_str("null"),
    }
    out.push_str(",\"endChapter\":");
    match p.end_chapter {
        Some(c) => push_json_usize(&mut out, c as usize),
        None => out.push_str("null"),
    }
    out.push_str(",\"verseEnd\":");
    match p.verse_end {
        Some(v) => push_json_usize(&mut out, v as usize),
        None => out.push_str("null"),
    }
    out.push_str(",\"canonical\":");
    push_json_escaped(&mut out, &p.canonical);
    out.push('}');
    out
}
