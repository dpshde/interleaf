use crate::v11n_eng::eng_max_verse;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BookMeta {
    pub code: &'static str,
    pub name: &'static str,
    pub aliases: &'static [&'static str],
    pub testament: &'static str,
    pub chapters: u16,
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
    BookMeta { code: "GEN", name: "Genesis", aliases: &["gen", "ge", "gn", "genesis"], testament: "OT", chapters: 50 },
    BookMeta { code: "EXO", name: "Exodus", aliases: &["exo", "ex", "exod", "exodus"], testament: "OT", chapters: 40 },
    BookMeta { code: "LEV", name: "Leviticus", aliases: &["lev", "le", "lv", "leviticus"], testament: "OT", chapters: 27 },
    BookMeta { code: "NUM", name: "Numbers", aliases: &["num", "nu", "nm", "numbers"], testament: "OT", chapters: 36 },
    BookMeta { code: "DEU", name: "Deuteronomy", aliases: &["deu", "dt", "deut", "deuteronomy"], testament: "OT", chapters: 34 },
    BookMeta { code: "JOS", name: "Joshua", aliases: &["jos", "josh", "joshua"], testament: "OT", chapters: 24 },
    BookMeta { code: "JDG", name: "Judges", aliases: &["jdg", "judg", "judges"], testament: "OT", chapters: 21 },
    BookMeta { code: "RUT", name: "Ruth", aliases: &["rut", "ru", "ruth"], testament: "OT", chapters: 4 },
    BookMeta { code: "1SA", name: "1 Samuel", aliases: &["1sa", "1sam", "1 sam", "1 samuel"], testament: "OT", chapters: 31 },
    BookMeta { code: "2SA", name: "2 Samuel", aliases: &["2sa", "2sam", "2 sam", "2 samuel"], testament: "OT", chapters: 24 },
    BookMeta { code: "1KI", name: "1 Kings", aliases: &["1ki", "1kgs", "1 kings"], testament: "OT", chapters: 22 },
    BookMeta { code: "2KI", name: "2 Kings", aliases: &["2ki", "2kgs", "2 kings"], testament: "OT", chapters: 25 },
    BookMeta { code: "1CH", name: "1 Chronicles", aliases: &["1ch", "1chr", "1 chronicles"], testament: "OT", chapters: 29 },
    BookMeta { code: "2CH", name: "2 Chronicles", aliases: &["2ch", "2chr", "2 chronicles"], testament: "OT", chapters: 36 },
    BookMeta { code: "EZR", name: "Ezra", aliases: &["ezr", "ezra"], testament: "OT", chapters: 10 },
    BookMeta { code: "NEH", name: "Nehemiah", aliases: &["neh", "nehemiah"], testament: "OT", chapters: 13 },
    BookMeta { code: "EST", name: "Esther", aliases: &["est", "esther"], testament: "OT", chapters: 10 },
    BookMeta { code: "JOB", name: "Job", aliases: &["job"], testament: "OT", chapters: 42 },
    BookMeta { code: "PSA", name: "Psalms", aliases: &["psa", "ps", "pss", "psalm", "psalms"], testament: "OT", chapters: 150 },
    BookMeta { code: "PRO", name: "Proverbs", aliases: &["pro", "pr", "prov", "proverbs"], testament: "OT", chapters: 31 },
    BookMeta { code: "ECC", name: "Ecclesiastes", aliases: &["ecc", "eccl", "ecclesiastes"], testament: "OT", chapters: 12 },
    BookMeta { code: "SNG", name: "Song of Solomon", aliases: &["sng", "song", "sos", "song of solomon"], testament: "OT", chapters: 8 },
    BookMeta { code: "ISA", name: "Isaiah", aliases: &["isa", "is", "isaiah"], testament: "OT", chapters: 66 },
    BookMeta { code: "JER", name: "Jeremiah", aliases: &["jer", "je", "jeremiah"], testament: "OT", chapters: 52 },
    BookMeta { code: "LAM", name: "Lamentations", aliases: &["lam", "lamentations"], testament: "OT", chapters: 5 },
    BookMeta { code: "EZK", name: "Ezekiel", aliases: &["ezk", "ezek", "ezekiel"], testament: "OT", chapters: 48 },
    BookMeta { code: "DAN", name: "Daniel", aliases: &["dan", "da", "daniel"], testament: "OT", chapters: 12 },
    BookMeta { code: "HOS", name: "Hosea", aliases: &["hos", "hosea"], testament: "OT", chapters: 14 },
    BookMeta { code: "JOL", name: "Joel", aliases: &["jol", "joel"], testament: "OT", chapters: 3 },
    BookMeta { code: "AMO", name: "Amos", aliases: &["amo", "amos"], testament: "OT", chapters: 9 },
    BookMeta { code: "OBA", name: "Obadiah", aliases: &["oba", "obad", "obadiah"], testament: "OT", chapters: 1 },
    BookMeta { code: "JON", name: "Jonah", aliases: &["jon", "jonah"], testament: "OT", chapters: 4 },
    BookMeta { code: "MIC", name: "Micah", aliases: &["mic", "micah"], testament: "OT", chapters: 7 },
    BookMeta { code: "NAM", name: "Nahum", aliases: &["nam", "nah", "nahum"], testament: "OT", chapters: 3 },
    BookMeta { code: "HAB", name: "Habakkuk", aliases: &["hab", "habakkuk"], testament: "OT", chapters: 3 },
    BookMeta { code: "ZEP", name: "Zephaniah", aliases: &["zep", "zeph", "zephaniah"], testament: "OT", chapters: 3 },
    BookMeta { code: "HAG", name: "Haggai", aliases: &["hag", "haggai"], testament: "OT", chapters: 2 },
    BookMeta { code: "ZEC", name: "Zechariah", aliases: &["zec", "zech", "zechariah"], testament: "OT", chapters: 14 },
    BookMeta { code: "MAL", name: "Malachi", aliases: &["mal", "malachi"], testament: "OT", chapters: 4 },
    BookMeta { code: "MAT", name: "Matthew", aliases: &["mat", "mt", "matt", "matthew"], testament: "NT", chapters: 28 },
    BookMeta { code: "MRK", name: "Mark", aliases: &["mrk", "mk", "mark"], testament: "NT", chapters: 16 },
    BookMeta { code: "LUK", name: "Luke", aliases: &["luk", "lk", "luke"], testament: "NT", chapters: 24 },
    BookMeta { code: "JHN", name: "John", aliases: &["jhn", "jn", "john"], testament: "NT", chapters: 21 },
    BookMeta { code: "ACT", name: "Acts", aliases: &["act", "acts"], testament: "NT", chapters: 28 },
    BookMeta { code: "ROM", name: "Romans", aliases: &["rom", "ro", "rm", "romans"], testament: "NT", chapters: 16 },
    BookMeta { code: "1CO", name: "1 Corinthians", aliases: &["1co", "1cor", "1 cor", "1 corinthians"], testament: "NT", chapters: 16 },
    BookMeta { code: "2CO", name: "2 Corinthians", aliases: &["2co", "2cor", "2 cor", "2 corinthians"], testament: "NT", chapters: 13 },
    BookMeta { code: "GAL", name: "Galatians", aliases: &["gal", "ga", "galatians"], testament: "NT", chapters: 6 },
    BookMeta { code: "EPH", name: "Ephesians", aliases: &["eph", "ephesians"], testament: "NT", chapters: 6 },
    BookMeta { code: "PHP", name: "Philippians", aliases: &["php", "phil", "philippians"], testament: "NT", chapters: 4 },
    BookMeta { code: "COL", name: "Colossians", aliases: &["col", "colossians"], testament: "NT", chapters: 4 },
    BookMeta { code: "1TH", name: "1 Thessalonians", aliases: &["1th", "1thess", "1 thessalonians"], testament: "NT", chapters: 5 },
    BookMeta { code: "2TH", name: "2 Thessalonians", aliases: &["2th", "2thess", "2 thessalonians"], testament: "NT", chapters: 3 },
    BookMeta { code: "1TI", name: "1 Timothy", aliases: &["1ti", "1tim", "1 timothy"], testament: "NT", chapters: 6 },
    BookMeta { code: "2TI", name: "2 Timothy", aliases: &["2ti", "2tim", "2 timothy"], testament: "NT", chapters: 4 },
    BookMeta { code: "TIT", name: "Titus", aliases: &["tit", "titus"], testament: "NT", chapters: 3 },
    BookMeta { code: "PHM", name: "Philemon", aliases: &["phm", "phlm", "philemon"], testament: "NT", chapters: 1 },
    BookMeta { code: "HEB", name: "Hebrews", aliases: &["heb", "hebrews"], testament: "NT", chapters: 13 },
    BookMeta { code: "JAS", name: "James", aliases: &["jas", "jam", "james"], testament: "NT", chapters: 5 },
    BookMeta { code: "1PE", name: "1 Peter", aliases: &["1pe", "1pet", "1 pet", "1 peter"], testament: "NT", chapters: 5 },
    BookMeta { code: "2PE", name: "2 Peter", aliases: &["2pe", "2pet", "2 pet", "2 peter"], testament: "NT", chapters: 3 },
    BookMeta { code: "1JN", name: "1 John", aliases: &["1jn", "1john", "1 john"], testament: "NT", chapters: 5 },
    BookMeta { code: "2JN", name: "2 John", aliases: &["2jn", "2john", "2 john"], testament: "NT", chapters: 1 },
    BookMeta { code: "3JN", name: "3 John", aliases: &["3jn", "3john", "3 john"], testament: "NT", chapters: 1 },
    BookMeta { code: "JUD", name: "Jude", aliases: &["jud", "jude"], testament: "NT", chapters: 1 },
    BookMeta { code: "REV", name: "Revelation", aliases: &["rev", "re", "revelation"], testament: "NT", chapters: 22 },
];

pub fn lookup_book(raw: &str) -> Option<&'static BookMeta> {
    let trimmed = raw.trim().trim_end_matches('.').to_ascii_lowercase();
    let compact: String = trimmed.chars().filter(|c| !c.is_whitespace()).collect();
    BOOKS.iter().find(|b| {
        b.code.eq_ignore_ascii_case(&trimmed)
            || b.name.eq_ignore_ascii_case(&trimmed)
            || b.aliases.iter().any(|a| *a == trimmed || a.replace(' ', "") == compact)
    })
}

/// Pure, regex-free BCV reference parser supporting canonical (`ROM.8.1-4`, `ISA.52.13-53.12`)
/// and tolerant human forms (`Rom 8:1-4`, `rom8:15`, `ps 51 1`, `Isa 52:13-53:12`).
pub fn parse_ref(raw: &str) -> Option<ParsedRef> {
    let s = raw.trim();
    if s.is_empty() {
        return None;
    }

    // Split book prefix from trailing numeric reference portion without regex
    let bytes = s.as_bytes();
    let mut split_at = bytes.len();
    for i in 0..bytes.len() {
        if bytes[i].is_ascii_digit() {
            // Leading book digit like "1 Cor" or "1CO" belongs to the book prefix
            if i == 0 && bytes.len() > 1 && matches!(bytes[0], b'1' | b'2' | b'3') {
                continue;
            }
            split_at = i;
            break;
        }
    }

    let book_raw = s[..split_at].trim().trim_end_matches('.');
    let num_part = s[split_at..].trim();
    let book = lookup_book(book_raw)?;

    if num_part.is_empty() {
        return Some(ParsedRef {
            book: book.code.to_string(),
            chapter: None,
            verse_start: None,
            end_chapter: None,
            verse_end: None,
            canonical: book.code.to_string(),
        });
    }

    // Normalize en/em dashes to '-'
    let norm = num_part.replace(['–', '—'], "-");
    let (lhs, rhs) = match norm.split_once('-') {
        Some((l, r)) => (l.trim(), Some(r.trim())),
        None => (norm.as_str(), None),
    };

    let parse_pair = |part: &str| -> Option<(u16, Option<u16>)> {
        let toks: Vec<&str> = part
            .split(|c: char| c == '.' || c == ':' || c.is_whitespace())
            .filter(|t| !t.is_empty())
            .collect();
        match toks.as_slice() {
            [a] => Some((a.parse::<u16>().ok()?, None)),
            [a, b] => Some((a.parse::<u16>().ok()?, Some(b.parse::<u16>().ok()?))),
            _ => None,
        }
    };

    let (ch, vs) = parse_pair(lhs)?;
    let max_start = eng_max_verse(book.code, ch)?;
    if let Some(v) = vs {
        if v == 0 || v > max_start {
            return None;
        }
    }

    let (end_ch, ve) = match rhs {
        None => (ch, vs),
        Some(r) => match parse_pair(r)? {
            (a, Some(b)) => {
                let max_end = eng_max_verse(book.code, a)?;
                if a < ch || b == 0 || b > max_end {
                    return None;
                }
                (a, Some(b))
            }
            (a, None) => {
                if let Some(s) = vs {
                    if a < s || a > max_start {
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

    let canonical = match (vs, ve) {
        (None, _) if end_ch != ch => format!("{}.{}-{}", book.code, ch, end_ch),
        (None, _) => format!("{}.{}", book.code, ch),
        (Some(s), Some(e)) if end_ch != ch => format!("{}.{}.{}-{}.{}", book.code, ch, s, end_ch, e),
        (Some(s), Some(e)) if e != s => format!("{}.{}.{}-{}", book.code, ch, s, e),
        (Some(s), _) => format!("{}.{}.{}", book.code, ch, s),
    };

    Some(ParsedRef {
        book: book.code.to_string(),
        chapter: Some(ch),
        verse_start: vs,
        end_chapter: Some(end_ch),
        verse_end: ve,
        canonical,
    })
}
