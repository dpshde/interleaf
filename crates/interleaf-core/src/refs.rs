use crate::json::{push_json_escaped, push_json_usize};
use crate::v11n_eng::eng_max_verse_by_order;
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
    BookMeta { code: "EST", short: "Esth", name: "Esther", aliases: &["est", "esth", "esther"], testament: "OT", section: "History", chapters: 10, order: 16 },
    BookMeta { code: "JOB", short: "Job", name: "Job", aliases: &["job"], testament: "OT", section: "Wisdom", chapters: 42, order: 17 },
    BookMeta { code: "PSA", short: "Ps", name: "Psalms", aliases: &["psa", "ps", "pss", "psalm", "psalms"], testament: "OT", section: "Wisdom", chapters: 150, order: 18 },
    BookMeta { code: "PRO", short: "Prov", name: "Proverbs", aliases: &["pro", "pr", "prov", "proverbs"], testament: "OT", section: "Wisdom", chapters: 31, order: 19 },
    BookMeta { code: "ECC", short: "Eccl", name: "Ecclesiastes", aliases: &["ecc", "eccl", "ecclesiastes"], testament: "OT", section: "Wisdom", chapters: 12, order: 20 },
    BookMeta { code: "SNG", short: "Song", name: "Song of Solomon", aliases: &["sng", "song", "sos", "song of solomon", "song of songs"], testament: "OT", section: "Wisdom", chapters: 8, order: 21 },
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
    BookMeta { code: "REV", short: "Rev", name: "Revelation", aliases: &["rev", "re", "revelation", "revelations"], testament: "NT", section: "Apocalyptic", chapters: 22, order: 65 },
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
    BookMeta { code: "PS2", short: "Ps 151", name: "Psalm 151", aliases: &["ps2", "addps", "ps 151", "psalm 151"], testament: "DC", section: "Deuterocanon", chapters: 1, order: 80 },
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
fn lookup_usfm3(b: &[u8]) -> Option<&'static BookMeta> {
    if b.len() != 3 {
        return None;
    }
    let up = [
        b[0].to_ascii_uppercase(),
        b[1].to_ascii_uppercase(),
        b[2].to_ascii_uppercase(),
    ];
    let idx = match &up {
        b"GEN" => 0, b"EXO" => 1, b"LEV" => 2, b"NUM" => 3, b"DEU" => 4,
        b"JOS" => 5, b"JDG" => 6, b"RUT" => 7, b"1SA" => 8, b"2SA" => 9,
        b"1KI" => 10, b"2KI" => 11, b"1CH" => 12, b"2CH" => 13, b"EZR" => 14,
        b"NEH" => 15, b"EST" => 16, b"JOB" => 17, b"PSA" => 18, b"PRO" => 19,
        b"ECC" => 20, b"SNG" => 21, b"ISA" => 22, b"JER" => 23, b"LAM" => 24,
        b"EZK" => 25, b"DAN" => 26, b"HOS" => 27, b"JOL" => 28, b"AMO" => 29,
        b"OBA" => 30, b"JON" => 31, b"MIC" => 32, b"NAM" => 33, b"HAB" => 34,
        b"ZEP" => 35, b"HAG" => 36, b"ZEC" => 37, b"MAL" => 38, b"MAT" => 39,
        b"MRK" => 40, b"LUK" => 41, b"JHN" => 42, b"ACT" => 43, b"ROM" => 44,
        b"1CO" => 45, b"2CO" => 46, b"GAL" => 47, b"EPH" => 48, b"PHP" => 49,
        b"COL" => 50, b"1TH" => 51, b"2TH" => 52, b"1TI" => 53, b"2TI" => 54,
        b"TIT" => 55, b"PHM" => 56, b"HEB" => 57, b"JAS" => 58, b"1PE" => 59,
        b"2PE" => 60, b"1JN" => 61, b"2JN" => 62, b"3JN" => 63, b"JUD" => 64,
        b"REV" => 65, b"TOB" => 66, b"JDT" => 67, b"ESG" => 68, b"WIS" => 69,
        b"SIR" => 70, b"BAR" => 71, b"LJE" => 72, b"S3Y" => 73, b"SUS" => 74,
        b"BEL" => 75, b"1MA" => 76, b"2MA" => 77, b"1ES" => 78, b"MAN" => 79,
        b"PS2" => 80, b"3MA" => 81, b"2ES" => 82, b"4MA" => 83, b"DAG" => 84,
        _ => return None,
    };
    Some(&BOOKS[idx])
}

#[inline]
const fn first_byte_bucket(b: u8) -> Option<usize> {
    match b {
        b'0'..=b'9' => Some((b - b'0') as usize),
        b'a'..=b'z' => Some(10 + (b - b'a') as usize),
        b'A'..=b'Z' => Some(10 + (b - b'A') as usize),
        _ => None,
    }
}

const fn build_first_byte_mask() -> [u128; 36] {
    let mut table = [0u128; 36];
    let mut i = 0;
    while i < BOOKS.len() {
        let bit = 1u128 << i;
        let b = &BOOKS[i];
        if let Some(k) = first_byte_bucket(b.code.as_bytes()[0]) {
            table[k] |= bit;
        }
        if let Some(k) = first_byte_bucket(b.name.as_bytes()[0]) {
            table[k] |= bit;
        }
        let mut j = 0;
        while j < b.aliases.len() {
            if let Some(k) = first_byte_bucket(b.aliases[j].as_bytes()[0]) {
                table[k] |= bit;
            }
            j += 1;
        }
        i += 1;
    }
    table
}

/// Compile-time first-byte candidate bitmask derived directly from `BOOKS`
/// so alias lookup scans only the 2–10 books sharing the input's leading byte.
const FIRST_BYTE_BOOK_MASK: [u128; 36] = build_first_byte_mask();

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

fn lookup_book_direct(trimmed: &str) -> Option<&'static BookMeta> {
    let bytes = trimmed.as_bytes();
    if bytes.is_empty() {
        return None;
    }
    if bytes.len() == 3 {
        if let Some(hit) = lookup_usfm3(bytes) {
            return Some(hit);
        }
    }
    let first = bytes[0];
    let mut mask = FIRST_BYTE_BOOK_MASK[first_byte_bucket(first)?];
    while mask != 0 {
        let idx = mask.trailing_zeros() as usize;
        mask &= mask - 1;
        let b = &BOOKS[idx];
        if (b.name.len() == bytes.len() && b.name.eq_ignore_ascii_case(trimmed))
            || b.aliases.iter().any(|a| {
                a.as_bytes()[0].eq_ignore_ascii_case(&first) && eq_ignore_ascii_ws_case(a, trimmed)
            })
        {
            return Some(b);
        }
    }
    None
}

/// Normalizes leading ordinal (`1st`, `2nd`, `3rd`, `4th`) or Roman numeral (`I`, `II`, `III`, `IV`)
/// book prefixes into `(digit, remainder)` when followed by whitespace (or `.` + whitespace).
fn split_ordinal_or_roman_prefix(trimmed: &str) -> Option<(u8, &str)> {
    let bytes = trimmed.as_bytes();
    let mut end = 0;
    while end < bytes.len() && bytes[end].is_ascii_alphanumeric() {
        end += 1;
    }
    if end == 0 || end >= bytes.len() {
        return None;
    }
    let mut after = end;
    if bytes[after] == b'.' {
        after += 1;
    }
    if after >= bytes.len() || !bytes[after].is_ascii_whitespace() {
        return None;
    }
    let rest = trimmed[after..].trim_start();
    if rest.is_empty() {
        return None;
    }
    let pfx = &trimmed[..end];
    let digit = if pfx.eq_ignore_ascii_case("1st") || pfx.eq_ignore_ascii_case("i") {
        b'1'
    } else if pfx.eq_ignore_ascii_case("2nd") || pfx.eq_ignore_ascii_case("ii") {
        b'2'
    } else if pfx.eq_ignore_ascii_case("3rd") || pfx.eq_ignore_ascii_case("iii") {
        b'3'
    } else if pfx.eq_ignore_ascii_case("4th") || pfx.eq_ignore_ascii_case("iv") {
        b'4'
    } else {
        return None;
    };
    Some((digit, rest))
}

pub fn lookup_book(raw: &str) -> Option<&'static BookMeta> {
    let trimmed = raw.trim().trim_end_matches('.');
    if let Some(hit) = lookup_book_direct(trimmed) {
        return Some(hit);
    }
    if let Some((digit, rest)) = split_ordinal_or_roman_prefix(trimmed) {
        let rest_bytes = rest.as_bytes();
        if rest_bytes.len() <= 60 {
            let mut buf = [0u8; 64];
            buf[0] = digit;
            buf[1] = b' ';
            buf[2..2 + rest_bytes.len()].copy_from_slice(rest_bytes);
            if let Ok(rewritten) = core::str::from_utf8(&buf[..2 + rest_bytes.len()]) {
                return lookup_book_direct(rewritten);
            }
        }
    }
    None
}

#[inline]
fn parse_num_pair(part: &str) -> Option<(u16, Option<u16>)> {
    let bytes = part.as_bytes();
    let mut i = 0;
    let mut first: Option<u16> = None;
    let mut second: Option<u16> = None;
    let mut saw_verse_kw = false;
    while i < bytes.len() {
        let b = bytes[i];
        if b == b'.' || b == b':' || b.is_ascii_whitespace() {
            i += 1;
            continue;
        }
        // Allow spoken verse separator between chapter and verse (`Luke 24 verse 1`, `Luke 19 verse number 10`, `Rom 8 v. 28`)
        if first.is_some() && second.is_none() && b.is_ascii_alphabetic() {
            let w_start = i;
            while i < bytes.len() && bytes[i].is_ascii_alphabetic() {
                i += 1;
            }
            let kw = &part[w_start..i];
            if !saw_verse_kw
                && (kw.eq_ignore_ascii_case("verse")
                    || kw.eq_ignore_ascii_case("verses")
                    || kw.eq_ignore_ascii_case("v")
                    || kw.eq_ignore_ascii_case("vv"))
            {
                if i < bytes.len() && bytes[i] == b'.' {
                    i += 1;
                }
                saw_verse_kw = true;
                continue;
            }
            if saw_verse_kw && (kw.eq_ignore_ascii_case("number") || kw.eq_ignore_ascii_case("no")) {
                if i < bytes.len() && bytes[i] == b'.' {
                    i += 1;
                }
                continue;
            }
            return None;
        }
        if !b.is_ascii_digit() {
            return None;
        }
        let start = i;
        let mut val: u32 = 0;
        while i < bytes.len() && bytes[i].is_ascii_digit() {
            val = val * 10 + (bytes[i] - b'0') as u32;
            i += 1;
        }
        if i - start > 5 {
            return None;
        }
        let num = u16::try_from(val).ok()?;
        if i < bytes.len() {
            let sep = bytes[i];
            if sep != b'.' && sep != b':' && !sep.is_ascii_whitespace() {
                return None;
            }
        }
        if first.is_none() {
            first = Some(num);
        } else if second.is_none() {
            second = Some(num);
        } else {
            return None;
        }
    }
    if saw_verse_kw && second.is_none() {
        return None;
    }
    Some((first?, second))
}

#[inline]
fn push_u16(out: &mut String, n: u16) {
    push_json_usize(out, n as usize);
}

/// Fast canonical-only BCV reference parser used by `parser.rs` (avoids allocating `ParsedRef.book`).
pub fn parse_ref_canonical(raw: &str) -> Option<String> {
    parse_ref_parts(raw).map(|(book, ch, vs, end_ch, ve)| format_canonical(book.code, ch, vs, end_ch, ve))
}

/// Parses `raw` and appends its canonical ref directly into `out` with zero intermediate `String` allocation.
#[inline]
pub(crate) fn push_canonical_ref(out: &mut String, raw: &str) -> bool {
    let Some((book, ch, vs, end_ch, ve)) = parse_ref_parts(raw) else {
        return false;
    };
    push_canonical_parts(out, book.code, ch, vs, end_ch, ve);
    true
}

#[inline]
fn push_canonical_parts(
    out: &mut String,
    code: &str,
    ch: Option<u16>,
    vs: Option<u16>,
    end_ch: Option<u16>,
    ve: Option<u16>,
) {
    out.push_str(code);
    let Some(ch) = ch else {
        return;
    };
    let end_ch = end_ch.unwrap_or(ch);
    out.push('.');
    push_u16(out, ch);
    match (vs, ve) {
        (None, _) if end_ch != ch => {
            out.push('-');
            push_u16(out, end_ch);
        }
        (None, _) => {}
        (Some(sv), Some(ev)) if end_ch != ch => {
            out.push('.');
            push_u16(out, sv);
            out.push('-');
            push_u16(out, end_ch);
            out.push('.');
            push_u16(out, ev);
        }
        (Some(sv), Some(ev)) if ev != sv => {
            out.push('.');
            push_u16(out, sv);
            out.push('-');
            push_u16(out, ev);
        }
        (Some(sv), _) => {
            out.push('.');
            push_u16(out, sv);
        }
    }
}

#[inline]
fn format_canonical(code: &str, ch: Option<u16>, vs: Option<u16>, end_ch: Option<u16>, ve: Option<u16>) -> String {
    if ch.is_none() {
        return code.to_string();
    }
    let mut canonical = String::with_capacity(20);
    push_canonical_parts(&mut canonical, code, ch, vs, end_ch, ve);
    canonical
}

#[inline]
fn split_book_and_nums(s: &str) -> Option<(&'static BookMeta, &str)> {
    let bytes = s.as_bytes();
    // Fast path for 3-char USFM codes followed by `.`, space, or tab (also handles S3Y, PS2)
    if bytes.len() > 3 && matches!(bytes[3], b'.' | b' ' | b'\t') {
        if let Some(book) = lookup_usfm3(&bytes[..3]) {
            let num_part = s[3..].trim().trim_start_matches('.').trim();
            return Some((book, num_part));
        }
    }

    // Handle "Psalm 151 ..." / "Ps 151 ..." before digit-splitting into PSA 151.
    for prefix in ["psalm 151", "ps 151"] {
        if bytes.len() > prefix.len()
            && bytes[..prefix.len()].eq_ignore_ascii_case(prefix.as_bytes())
            && matches!(bytes[prefix.len()], b' ' | b'\t' | b'.' | b':')
        {
            let book = lookup_book("PS2")?;
            let num_part = s[prefix.len()..]
                .trim()
                .trim_start_matches(['.', ':'])
                .trim();
            return Some((book, num_part));
        }
    }

    let mut split_at = bytes.len();
    for i in 0..bytes.len() {
        if bytes[i].is_ascii_digit() {
            if i == 0 && bytes.len() > 1 && matches!(bytes[0], b'1' | b'2' | b'3' | b'4') {
                continue;
            }
            split_at = i;
            break;
        }
    }

    let book_raw = s[..split_at].trim().trim_end_matches('.');
    let num_part = s[split_at..].trim().trim_start_matches('.').trim();
    if let Some(book) = lookup_book(book_raw) {
        return Some((book, num_part));
    }
    // Spoken/written chapter designator (`Luke chapter 24`, `John ch. 12`, `1 Corinthians chapter 15`)
    if !num_part.is_empty() {
        if let Some((prefix, last_word)) = book_raw.rsplit_once(|c: char| c.is_ascii_whitespace()) {
            let lw = last_word.trim_end_matches('.');
            if lw.eq_ignore_ascii_case("chapter")
                || lw.eq_ignore_ascii_case("chapters")
                || lw.eq_ignore_ascii_case("ch")
            {
                let stripped = prefix.trim().trim_end_matches('.');
                if let Some(book) = lookup_book(stripped) {
                    return Some((book, num_part));
                }
            }
        }
    }
    None
}

/// Fast check for whether trimmed `s` can possibly match a bare book name/alias
/// without scanning `BOOKS`. In `BOOKS`, no code/name/alias contains `.`, `:`, or `-`
/// (after stripping trailing `.`), and the only >3-char entry with a digit at index > 0
/// is `"Psalm 151"`.
#[inline]
fn may_be_bare_book(s: &str) -> bool {
    let core = s.trim_end_matches('.');
    let bytes = core.as_bytes();
    if bytes.len() <= 3 {
        return true;
    }
    let mut has_late_digit = false;
    for (i, &b) in bytes.iter().enumerate() {
        if b == b'.' || b == b':' || b == b'-' {
            return false;
        }
        if i > 0 && b.is_ascii_digit() {
            has_late_digit = true;
        }
    }
    !has_late_digit || core.ends_with("151")
}

/// Zero-scan fast path for canonical dot-separated refs (`ROM.8`, `ROM.8.1`, `ROM.8.1-4`).
/// Returns `Some(result)` when the input is purely canonical ASCII; `None` falls through to
/// the full tolerant parser.
#[inline]
fn parse_canonical_fast(bytes: &[u8]) -> Option<(&'static BookMeta, Option<u16>, Option<u16>, Option<u16>, Option<u16>)> {
    if bytes.len() < 5 || bytes[3] != b'.' {
        return None;
    }
    let book = lookup_usfm3(&bytes[..3])?;
    let mut i = 4;
    if !bytes[i].is_ascii_digit() {
        return None;
    }
    let mut ch: u32 = 0;
    let ch_start = i;
    while i < bytes.len() && bytes[i].is_ascii_digit() {
        ch = ch * 10 + (bytes[i] - b'0') as u32;
        i += 1;
    }
    if i - ch_start > 5 || ch == 0 || ch > u16::MAX as u32 {
        return None;
    }
    let ch = ch as u16;
    if i == bytes.len() {
        let _ = eng_max_verse_by_order(book.order, ch)?;
        return Some((book, Some(ch), None, Some(ch), None));
    }
    if bytes[i] != b'.' {
        return None;
    }
    i += 1;
    if i >= bytes.len() || !bytes[i].is_ascii_digit() {
        return None;
    }
    let mut vs: u32 = 0;
    let vs_start = i;
    while i < bytes.len() && bytes[i].is_ascii_digit() {
        vs = vs * 10 + (bytes[i] - b'0') as u32;
        i += 1;
    }
    if i - vs_start > 5 || vs == 0 || vs > u16::MAX as u32 {
        return None;
    }
    let vs = vs as u16;
    let max_start = eng_max_verse_by_order(book.order, ch)?;
    if vs > max_start {
        return None;
    }
    if i == bytes.len() {
        return Some((book, Some(ch), Some(vs), Some(ch), Some(vs)));
    }
    if bytes[i] != b'-' {
        return None;
    }
    i += 1;
    if i >= bytes.len() || !bytes[i].is_ascii_digit() {
        return None;
    }
    let mut ve: u32 = 0;
    let ve_start = i;
    while i < bytes.len() && bytes[i].is_ascii_digit() {
        ve = ve * 10 + (bytes[i] - b'0') as u32;
        i += 1;
    }
    if i == bytes.len() && i - ve_start <= 5 && ve >= vs as u32 && ve <= max_start as u32 {
        return Some((book, Some(ch), Some(vs), Some(ch), Some(ve as u16)));
    }
    None
}

fn parse_ref_parts(raw: &str) -> Option<(&'static BookMeta, Option<u16>, Option<u16>, Option<u16>, Option<u16>)> {
    let s = raw.trim();
    if s.is_empty() {
        return None;
    }
    let s_bytes = s.as_bytes();
    if s_bytes.len() >= 5 && s_bytes[3] == b'.' {
        if let Some(hit) = parse_canonical_fast(s_bytes) {
            return Some(hit);
        }
    }

    // Handle exact bare book names first (including "Psalm 151", "S3Y", "PS2"),
    // skipping the scan on chapter/verse refs (`ROM.8.1-4`, `Rom 8:1-4`, `Ps 23`).
    if may_be_bare_book(s) {
        if let Some(book) = lookup_book(s) {
            return Some((book, None, None, None, None));
        }
    }

    let (book, num_part) = split_book_and_nums(s)?;

    if num_part.is_empty() {
        return Some((book, None, None, None, None));
    }

    let owned_norm;
    let norm: &str = if num_part.as_bytes().contains(&0xE2)
        && (num_part.contains('–') || num_part.contains('—'))
    {
        owned_norm = num_part.replace(['–', '—'], "-");
        &owned_norm
    } else {
        num_part
    };

    let (lhs, rhs) = match norm.split_once('-') {
        Some((l, r)) => (l.trim(), Some(r.trim())),
        None => (norm, None),
    };

    let (mut ch, mut vs) = parse_num_pair(lhs)?;
    // Single-chapter books (Jude, Phlm, Obad, 2 John, 3 John, Psalm 151, etc.):
    // `Jude 5`, `Jude 24-25`, `Phlm 1-5`, `Obad 3`, `2 John 6`, `3 John 4` omit chapter 1.
    if book.chapters == 1 && vs.is_none() {
        let single_chap_rhs_verse = match rhs {
            Some(r) if !r.bytes().any(|b| b.is_ascii_alphabetic()) => {
                matches!(parse_num_pair(r), Some((a, None)) if a > 1)
            }
            _ => false,
        };
        if ch > 1 || (ch == 1 && single_chap_rhs_verse) {
            vs = Some(ch);
            ch = 1;
        }
    }
    let max_start = eng_max_verse_by_order(book.order, ch)?;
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
            if end_book.order != book.order || r_nums.is_empty() {
                return None;
            }
            let (a, b) = parse_num_pair(r_nums)?;
            match (vs, b) {
                (Some(s_v), Some(e_v)) => {
                    let max_end = eng_max_verse_by_order(book.order, a)?;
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
                // Reject mixed chapter-to-verse ranges like `ROM.8-8.4`.
                let Some(s_v) = vs else {
                    return None;
                };
                let max_end = eng_max_verse_by_order(book.order, a)?;
                if a < ch || (a == ch && b < s_v) || b == 0 || b > max_end {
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
    if book.section.eq_ignore_ascii_case(s) {
        return true;
    }
    match book.section {
        "Torah" => s.eq_ignore_ascii_case("Pentateuch") || s.eq_ignore_ascii_case("Law"),
        "Wisdom" => s.eq_ignore_ascii_case("Poetry") || s.eq_ignore_ascii_case("Poetic"),
        "Prophets" => {
            if matches!(book.code, "ISA" | "JER" | "LAM" | "EZK" | "DAN") {
                s.eq_ignore_ascii_case("Major Prophets")
            } else {
                s.eq_ignore_ascii_case("Minor Prophets")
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
                s.eq_ignore_ascii_case("Pauline Epistles") || s.eq_ignore_ascii_case("Pauline")
            } else {
                s.eq_ignore_ascii_case("General Epistles") || s.eq_ignore_ascii_case("Catholic Epistles")
            }
        }
        "Deuterocanon" => s.eq_ignore_ascii_case("Apocrypha"),
        _ => false,
    }
}

pub fn ref_in_scope(ref_str: &str, scope: &str) -> bool {
    let Some((book, p_ch, p_vs_opt, p_ech_opt, p_ve_opt)) = parse_ref_parts(ref_str) else {
        return false;
    };

    let s = scope.trim();
    if s.eq_ignore_ascii_case("OT") || s.eq_ignore_ascii_case("NT") || s.eq_ignore_ascii_case("DC") {
        return book.testament.eq_ignore_ascii_case(s);
    }
    if book_matches_section(book, s) {
        return true;
    }

    let Some((t_book, t_ch, t_vs_opt, t_ech_opt, t_ve_opt)) = parse_ref_parts(s) else {
        return false;
    };
    if book.order != t_book.order {
        return false;
    }
    let Some(t_start_ch) = t_ch else {
        return true;
    };
    let Some(p_start_ch) = p_ch else {
        return false;
    };
    let p_end_ch = p_ech_opt.unwrap_or(p_start_ch);
    let t_end_ch = t_ech_opt.unwrap_or(t_start_ch);

    if p_end_ch < t_start_ch || p_start_ch > t_end_ch {
        return false;
    }
    let (Some(p_vs), Some(t_vs)) = (p_vs_opt, t_vs_opt) else {
        return true;
    };

    let p_start_pos = (p_start_ch as u32) * 1000 + (p_vs as u32);
    let p_end_pos = (p_end_ch as u32) * 1000 + (p_ve_opt.unwrap_or(p_vs) as u32);
    let t_start_pos = (t_start_ch as u32) * 1000 + (t_vs as u32);
    let t_end_pos = (t_end_ch as u32) * 1000 + (t_ve_opt.unwrap_or(t_vs) as u32);
    p_start_pos <= t_end_pos && p_end_pos >= t_start_pos
}

pub fn ref_overlaps(a: &str, b: &str) -> bool {
    ref_in_scope(a, b) || ref_in_scope(b, a)
}

pub fn canonical_ref_order_key(ref_str: &str) -> (usize, u16, u16, u16, u16) {
    let Some((book, ch_opt, vs_opt, ech_opt, ve_opt)) = parse_ref_parts(ref_str) else {
        return (999, 0, 0, 0, 0);
    };
    let ch = ch_opt.unwrap_or(0);
    let vs = vs_opt.unwrap_or(0);
    let ech = ech_opt.unwrap_or(ch);
    let ve = ve_opt.unwrap_or(vs);
    (book.order, ch, vs, ech, ve)
}

pub fn compare_canonical_ref(a: &str, b: &str) -> Ordering {
    canonical_ref_order_key(a)
        .cmp(&canonical_ref_order_key(b))
        .then_with(|| a.cmp(b))
}

pub fn classify_ref_scope(ref_str: &str) -> &'static str {
    let Some((_, ch_opt, vs_opt, ech_opt, ve_opt)) = parse_ref_parts(ref_str) else {
        return "";
    };
    let Some(ch) = ch_opt else {
        return "book";
    };
    let ech = ech_opt.unwrap_or(ch);
    let Some(vs) = vs_opt else {
        return if ech != ch { "range" } else { "chapter" };
    };
    if ech != ch || ve_opt.unwrap_or(vs) != vs {
        "range"
    } else {
        "verse"
    }
}

pub fn human_ref_label(ref_str: &str) -> String {
    let Some((book, ch_opt, vs_opt, ech_opt, ve_opt)) = parse_ref_parts(ref_str) else {
        return ref_str.to_string();
    };
    let name = book.name;
    let Some(ch) = ch_opt else {
        return name.to_string();
    };
    let ech = ech_opt.unwrap_or(ch);
    let Some(vs) = vs_opt else {
        return if ech != ch {
            format!("{name} {ch}–{ech}")
        } else {
            format!("{name} {ch}")
        };
    };
    let ve = ve_opt.unwrap_or(vs);
    if ech != ch {
        format!("{name} {ch}:{vs}–{ech}:{ve}")
    } else if ve != vs {
        format!("{name} {ch}:{vs}–{ve}")
    } else {
        format!("{name} {ch}:{vs}")
    }
}

/// Byte offset of the first doubled `c` (`[[` or `]]`) in `s`. Skipping ahead by single `char` is much cheaper than a two-byte string
/// search when the WASM build runs in an interpreter, but dearer when lone brackets are dense, so after a few of those
/// it falls back to the string search.
fn find_doubled(s: &str, c: char) -> Option<usize> {
    let mut from = 0;
    for _ in 0..8 {
        let i = from + s[from..].find(c)?;
        if s[i + 1..].starts_with(c) {
            return Some(i);
        }
        from = i + 1;
    }
    let pair = if c == '[' { "[[" } else { "]]" };
    s[from..].find(pair).map(|i| from + i)
}

pub fn extract_inline_refs(text: &str) -> Vec<String> {
    if !text.as_bytes().contains(&b'[') {
        return Vec::new();
    }
    let mut out = Vec::new();
    let mut rest = text;
    while let Some(open) = find_doubled(rest, '[') {
        let after = &rest[open + 2..];
        let Some(close) = find_doubled(after, ']') else {
            break;
        };
        let raw = &after[..close];
        if let Some(canon) = parse_ref_canonical(raw) {
            out.push(canon);
            rest = &after[close + 2..];
        } else if let Some(inner_open) = find_doubled(raw, '[') {
            rest = &after[inner_open..];
        } else if raw.starts_with('[') {
            rest = &rest[open + 1..];
        } else {
            rest = &after[close + 2..];
        }
    }
    out
}

/// Expands any valid canonical or human Scripture reference (`ROM.8.1-4`, `ISA.52.13-53.12`,
/// `ROM.8`, `JUD`) into its ordered canonical verse refs using the embedded Paratext `eng.vrs` table.
pub fn expand_ref_to_verses(ref_str: &str) -> Vec<String> {
    let Some((book, ch_opt, vs_opt, ech_opt, ve_opt)) = parse_ref_parts(ref_str) else {
        return Vec::new();
    };
    let code = book.code;
    let max_v = |ch: u16| eng_max_verse_by_order(book.order, ch).unwrap_or(176);

    if let (Some(start_ch), Some(vs)) = (ch_opt, vs_opt) {
        let end_ch = ech_opt.unwrap_or(start_ch);
        let end_v = ve_opt.unwrap_or(vs);
        if end_ch == start_ch {
            let mut out = Vec::with_capacity((end_v.saturating_sub(vs) + 1) as usize);
            for v in vs..=end_v {
                let mut s = String::with_capacity(12);
                s.push_str(code);
                s.push('.');
                push_u16(&mut s, start_ch);
                s.push('.');
                push_u16(&mut s, v);
                out.push(s);
            }
            return out;
        }
        let mut out = Vec::new();
        for ch in start_ch..=end_ch {
            let lo = if ch == start_ch { vs } else { 1 };
            let hi = if ch == end_ch { end_v } else { max_v(ch) };
            for v in lo..=hi {
                let mut s = String::with_capacity(12);
                s.push_str(code);
                s.push('.');
                push_u16(&mut s, ch);
                s.push('.');
                push_u16(&mut s, v);
                out.push(s);
            }
        }
        return out;
    }

    if let Some(start_ch) = ch_opt {
        let end_ch = ech_opt.unwrap_or(start_ch);
        let mut out = Vec::new();
        for ch in start_ch..=end_ch {
            let hi = max_v(ch);
            for v in 1..=hi {
                let mut s = String::with_capacity(12);
                s.push_str(code);
                s.push('.');
                push_u16(&mut s, ch);
                s.push('.');
                push_u16(&mut s, v);
                out.push(s);
            }
        }
        return out;
    }

    let mut out = Vec::new();
    for ch in 1..=book.chapters {
        let hi = max_v(ch);
        for v in 1..=hi {
            let mut s = String::with_capacity(12);
            s.push_str(code);
            s.push('.');
            push_u16(&mut s, ch);
            s.push('.');
            push_u16(&mut s, v);
            out.push(s);
        }
    }
    out
}

/// Builds a canonical contiguous verse range (possibly cross-chapter within the same book)
/// between `anchor_ref` and `focus_ref`, returning `(canonical_ref, expanded_verses)`.
pub fn build_verse_range(anchor_ref: &str, focus_ref: &str) -> (String, Vec<String>) {
    let (Some((a_book, a_ch, a_v, _, _)), Some((b_book, b_ch, b_v, _, _))) =
        (parse_ref_parts(anchor_ref), parse_ref_parts(focus_ref))
    else {
        return (anchor_ref.to_string(), vec![anchor_ref.to_string()]);
    };
    let (Some(a_ch), Some(b_ch), Some(a_v), Some(b_v)) = (a_ch, b_ch, a_v, b_v) else {
        return (anchor_ref.to_string(), vec![anchor_ref.to_string()]);
    };
    if a_book.order != b_book.order {
        return (anchor_ref.to_string(), vec![anchor_ref.to_string()]);
    }
    let a_pos = (a_ch as u32) * 1000 + (a_v as u32);
    let b_pos = (b_ch as u32) * 1000 + (b_v as u32);
    let (s_ch, s_v, e_ch, e_v) = if a_pos <= b_pos {
        (a_ch, a_v, b_ch, b_v)
    } else {
        (b_ch, b_v, a_ch, a_v)
    };
    let canonical = format_canonical(a_book.code, Some(s_ch), Some(s_v), Some(e_ch), Some(e_v));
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
        out.push_str(",\"short\":");
        push_json_escaped(&mut out, b.short);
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

/// Splits a parsed `read` reference along chapter boundaries so multi-chapter ranges
/// (`1SA.18-21` -> `1SA.18`, `1SA.19`, `1SA.20`, `1SA.21`), whole-book reads
/// (`PHM` -> `PHM.1`, `RUT` -> `RUT.1`..`RUT.4`), and cross-chapter pericopes
/// (`ISA.52.13-53.12` -> `ISA.52.13-15`, `ISA.53.1-12`) emit one canonical `@REF` per chapter.
#[cfg(feature = "full")]
pub(crate) fn expand_read_ref_by_chapter(p: &ParsedRef) -> Vec<String> {
    let Some(book) = lookup_book(&p.book) else {
        return vec![p.canonical.clone()];
    };
    let Some(start_ch) = p.chapter else {
        return (1..=book.chapters)
            .map(|ch| format!("{}.{ch}", book.code))
            .collect();
    };
    let end_ch = p.end_chapter.unwrap_or(start_ch);
    if p.verse_start.is_none() {
        return (start_ch..=end_ch)
            .map(|ch| format!("{}.{ch}", book.code))
            .collect();
    }
    if end_ch <= start_ch {
        return vec![p.canonical.clone()];
    }
    let vs = p.verse_start.unwrap_or(1);
    let ve = p.verse_end.unwrap_or(vs);
    let mut out = Vec::with_capacity((end_ch - start_ch + 1) as usize);
    for ch in start_ch..=end_ch {
        let max_v = eng_max_verse_by_order(book.order, ch).unwrap_or(1);
        if ch == start_ch {
            if vs <= 1 {
                out.push(format!("{}.{ch}", book.code));
            } else if vs >= max_v {
                out.push(format!("{}.{ch}.{vs}", book.code));
            } else {
                out.push(format!("{}.{ch}.{vs}-{max_v}", book.code));
            }
        } else if ch == end_ch {
            if ve >= max_v {
                out.push(format!("{}.{ch}", book.code));
            } else if ve <= 1 {
                out.push(format!("{}.{ch}.1", book.code));
            } else {
                out.push(format!("{}.{ch}.1-{ve}", book.code));
            }
        } else {
            out.push(format!("{}.{ch}", book.code));
        }
    }
    out
}

/// A canonical Scripture reference located in plain text alongside its exact UTF-8 byte span.
#[cfg(feature = "full")]
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ScannedRef {
    pub byte_start: usize,
    pub byte_end: usize,
    pub parsed: ParsedRef,
}

#[cfg(feature = "full")]
fn is_ambiguous_chapter_only_prefix(cand: &str) -> bool {
    // Allow canonical dot notation like `EST.4` or `ISA.53`.
    if cand.contains('.') {
        return false;
    }
    let mut prefix = String::new();
    for ch in cand.chars() {
        if ch.is_ascii_alphabetic() {
            prefix.push(ch.to_ascii_lowercase());
        } else if !prefix.is_empty() {
            break;
        }
    }
    matches!(
        prefix.as_str(),
        "is" | "re"
            | "ga"
            | "le"
            | "ge"
            | "gn"
            | "ru"
            | "da"
            | "je"
            | "ro"
            | "rm"
            | "nm"
            | "nu"
            | "lv"
            | "dt"
            | "pr"
            | "ex"
            | "bar"
            | "sir"
            | "est"
            | "bel"
            | "sus"
            | "man"
            | "add"
            | "wis"
    )
}

#[cfg(feature = "full")]
fn has_space_separated_numeric_tail(cand: &str) -> bool {
    if cand.contains(':') || cand.contains('.') {
        return false;
    }
    // Reject `John 15 3` in free prose so trailing numbers like `"3 points"` never turn into verse 3.
    let mut saw_digit_tok = false;
    for tok in cand.split_whitespace() {
        let starts_digit = tok.as_bytes().first().is_some_and(|b| b.is_ascii_digit());
        let all_num = !tok.is_empty()
            && tok
                .bytes()
                .all(|b| b.is_ascii_digit() || matches!(b, b'-' | b':' | b'.'));
        if all_num {
            if saw_digit_tok {
                return true;
            }
            saw_digit_tok = true;
        } else if saw_digit_tok && starts_digit {
            return true;
        }
    }
    false
}

/// Scans `text` for canonical or human Scripture references using the single 85-book + `v11n`
/// table (`parse_ref`), returning non-overlapping matches in left-to-right order.
///
/// - Explicit `[[REF]]` wikilinks and `@REF` sigils always match (including chapter/book refs).
/// - Plain-text refs inside prose (`allow_chapter_only = false`) require an explicit verse
///   delimiter (`:` or `.`, e.g., `Exodus 4:11-12`, `Psalm 73:26`, `JHN.15.9-10`) for zero false
///   positives against names, dates, and street numbers.
/// - Header/scope contexts (`allow_chapter_only = true`, e.g. `:::John15 Pastor X #abide`,
///   `::: 1 sam 18-21`) also match chapter-level refs while guarding ambiguous short English words.
#[cfg(feature = "full")]
pub(crate) fn scan_refs_in_text(text: &str, allow_chapter_only: bool) -> Vec<ScannedRef> {
    let mut tokens: Vec<(usize, usize)> = Vec::new();
    let mut tok_start: Option<usize> = None;
    for (idx, ch) in text.char_indices() {
        if ch.is_whitespace() {
            if let Some(s) = tok_start.take() {
                tokens.push((s, idx));
            }
        } else if tok_start.is_none() {
            tok_start = Some(idx);
        }
    }
    if let Some(s) = tok_start {
        tokens.push((s, text.len()));
    }

    let mut out: Vec<ScannedRef> = Vec::new();
    let mut k = 0usize;
    while k < tokens.len() {
        let (t_start, _) = tokens[k];
        // 1. Explicit `[[REF]]` wikilink (may span multiple whitespace tokens)
        if text[t_start..].starts_with("[[") {
            if let Some(rel_close) = text[t_start + 2..].find("]]") {
                let inner = &text[t_start + 2..t_start + 2 + rel_close];
                let end_b = t_start + 2 + rel_close + 2;
                if !inner.contains('[') {
                    if let Some(parsed) = parse_ref(inner) {
                        out.push(ScannedRef {
                            byte_start: t_start,
                            byte_end: end_b,
                            parsed,
                        });
                        while k < tokens.len() && tokens[k].0 < end_b {
                            k += 1;
                        }
                        continue;
                    }
                }
            }
        }

        // Trim leading wrapper punctuation on the starting token.
        let mut lead = t_start;
        let mut has_at = false;
        while lead < tokens[k].1 {
            let ch = text[lead..].chars().next().unwrap();
            if ch == '@' {
                has_at = true;
                lead += 1;
            } else if matches!(ch, '(' | '[' | '"' | '\'' | '\u{201c}' | '\u{2018}') {
                lead += ch.len_utf8();
            } else {
                break;
            }
        }
        if lead >= tokens[k].1 {
            k += 1;
            continue;
        }
        // Skip `#tags` immediately.
        if text.as_bytes()[lead] == b'#' {
            k += 1;
            continue;
        }

        // Longest-match-first across up to 5 tokens (`Song of Solomon 2:4-5`, `1 Cor 10:13`, `John15`).
        let max_end = (k + 5).min(tokens.len());
        let mut matched: Option<(usize, ScannedRef)> = None;
        for win_end in (k + 1..=max_end).rev() {
            let mut end_b = tokens[win_end - 1].1;
            while end_b > lead {
                let ch = text[..end_b].chars().next_back().unwrap();
                if matches!(
                    ch,
                    ',' | '.' | ';' | ':' | ')' | ']' | '"' | '\'' | '\u{201d}' | '\u{2019}' | '!' | '?'
                ) {
                    end_b -= ch.len_utf8();
                } else {
                    break;
                }
            }
            if end_b <= lead {
                continue;
            }
            let cand = &text[lead..end_b];
            if cand.contains('[') || cand.contains(']') || cand.contains('/') || cand.contains('#')
            {
                continue;
            }
            if !cand.bytes().any(|b| b.is_ascii_alphabetic()) {
                continue;
            }
            if !has_at && !cand.bytes().any(|b| b.is_ascii_digit()) {
                continue;
            }
            if has_space_separated_numeric_tail(cand) {
                continue;
            }
            let norm = cand.replace(['\u{2013}', '\u{2014}'], "-");
            let Some(parsed) = parse_ref(&norm) else {
                continue;
            };
            if !has_at && parsed.chapter.is_none() {
                continue;
            }
            if !has_at && parsed.verse_start.is_none() {
                if !allow_chapter_only || is_ambiguous_chapter_only_prefix(cand) {
                    continue;
                }
            }
            if !has_at && !allow_chapter_only && !(cand.contains(':') || cand.contains('.')) {
                continue;
            }
            matched = Some((
                win_end,
                ScannedRef {
                    byte_start: if has_at { t_start } else { lead },
                    byte_end: end_b,
                    parsed,
                },
            ));
            break;
        }

        if let Some((next_k, sr)) = matched {
            out.push(sr);
            k = next_k;
        } else {
            k += 1;
        }
    }
    out
}
