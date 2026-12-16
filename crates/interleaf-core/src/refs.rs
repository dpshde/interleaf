use crate::v11n_eng::eng_max_verse;
use std::cmp::Ordering;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BookMeta {
    pub code: &'static str,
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
    BookMeta { code: "GEN", name: "Genesis", aliases: &["gen", "ge", "gn", "genesis"], testament: "OT", section: "Torah", chapters: 50, order: 0 },
    BookMeta { code: "EXO", name: "Exodus", aliases: &["exo", "ex", "exod", "exodus"], testament: "OT", section: "Torah", chapters: 40, order: 1 },
    BookMeta { code: "LEV", name: "Leviticus", aliases: &["lev", "le", "lv", "leviticus"], testament: "OT", section: "Torah", chapters: 27, order: 2 },
    BookMeta { code: "NUM", name: "Numbers", aliases: &["num", "nu", "nm", "numbers"], testament: "OT", section: "Torah", chapters: 36, order: 3 },
    BookMeta { code: "DEU", name: "Deuteronomy", aliases: &["deu", "dt", "deut", "deuteronomy"], testament: "OT", section: "Torah", chapters: 34, order: 4 },
    BookMeta { code: "JOS", name: "Joshua", aliases: &["jos", "josh", "joshua"], testament: "OT", section: "History", chapters: 24, order: 5 },
    BookMeta { code: "JDG", name: "Judges", aliases: &["jdg", "judg", "judges"], testament: "OT", section: "History", chapters: 21, order: 6 },
    BookMeta { code: "RUT", name: "Ruth", aliases: &["rut", "ru", "ruth"], testament: "OT", section: "History", chapters: 4, order: 7 },
    BookMeta { code: "1SA", name: "1 Samuel", aliases: &["1sa", "1sam", "1 sam", "1 samuel"], testament: "OT", section: "History", chapters: 31, order: 8 },
    BookMeta { code: "2SA", name: "2 Samuel", aliases: &["2sa", "2sam", "2 sam", "2 samuel"], testament: "OT", section: "History", chapters: 24, order: 9 },
    BookMeta { code: "1KI", name: "1 Kings", aliases: &["1ki", "1kgs", "1 kings"], testament: "OT", section: "History", chapters: 22, order: 10 },
    BookMeta { code: "2KI", name: "2 Kings", aliases: &["2ki", "2kgs", "2 kings"], testament: "OT", section: "History", chapters: 25, order: 11 },
    BookMeta { code: "1CH", name: "1 Chronicles", aliases: &["1ch", "1chr", "1 chronicles"], testament: "OT", section: "History", chapters: 29, order: 12 },
    BookMeta { code: "2CH", name: "2 Chronicles", aliases: &["2ch", "2chr", "2 chronicles"], testament: "OT", section: "History", chapters: 36, order: 13 },
    BookMeta { code: "EZR", name: "Ezra", aliases: &["ezr", "ezra"], testament: "OT", section: "History", chapters: 10, order: 14 },
    BookMeta { code: "NEH", name: "Nehemiah", aliases: &["neh", "nehemiah"], testament: "OT", section: "History", chapters: 13, order: 15 },
    BookMeta { code: "EST", name: "Esther", aliases: &["est", "esther"], testament: "OT", section: "History", chapters: 10, order: 16 },
    BookMeta { code: "JOB", name: "Job", aliases: &["job"], testament: "OT", section: "Wisdom", chapters: 42, order: 17 },
    BookMeta { code: "PSA", name: "Psalms", aliases: &["psa", "ps", "pss", "psalm", "psalms"], testament: "OT", section: "Wisdom", chapters: 150, order: 18 },
    BookMeta { code: "PRO", name: "Proverbs", aliases: &["pro", "pr", "prov", "proverbs"], testament: "OT", section: "Wisdom", chapters: 31, order: 19 },
    BookMeta { code: "ECC", name: "Ecclesiastes", aliases: &["ecc", "eccl", "ecclesiastes"], testament: "OT", section: "Wisdom", chapters: 12, order: 20 },
    BookMeta { code: "SNG", name: "Song of Solomon", aliases: &["sng", "song", "sos", "song of solomon"], testament: "OT", section: "Wisdom", chapters: 8, order: 21 },
    BookMeta { code: "ISA", name: "Isaiah", aliases: &["isa", "is", "isaiah"], testament: "OT", section: "Prophets", chapters: 66, order: 22 },
    BookMeta { code: "JER", name: "Jeremiah", aliases: &["jer", "je", "jeremiah"], testament: "OT", section: "Prophets", chapters: 52, order: 23 },
    BookMeta { code: "LAM", name: "Lamentations", aliases: &["lam", "lamentations"], testament: "OT", section: "Prophets", chapters: 5, order: 24 },
    BookMeta { code: "EZK", name: "Ezekiel", aliases: &["ezk", "ezek", "ezekiel"], testament: "OT", section: "Prophets", chapters: 48, order: 25 },
    BookMeta { code: "DAN", name: "Daniel", aliases: &["dan", "da", "daniel"], testament: "OT", section: "Prophets", chapters: 12, order: 26 },
    BookMeta { code: "HOS", name: "Hosea", aliases: &["hos", "hosea"], testament: "OT", section: "Prophets", chapters: 14, order: 27 },
    BookMeta { code: "JOL", name: "Joel", aliases: &["jol", "joel"], testament: "OT", section: "Prophets", chapters: 3, order: 28 },
    BookMeta { code: "AMO", name: "Amos", aliases: &["amo", "amos"], testament: "OT", section: "Prophets", chapters: 9, order: 29 },
    BookMeta { code: "OBA", name: "Obadiah", aliases: &["oba", "obad", "obadiah"], testament: "OT", section: "Prophets", chapters: 1, order: 30 },
    BookMeta { code: "JON", name: "Jonah", aliases: &["jon", "jonah"], testament: "OT", section: "Prophets", chapters: 4, order: 31 },
    BookMeta { code: "MIC", name: "Micah", aliases: &["mic", "micah"], testament: "OT", section: "Prophets", chapters: 7, order: 32 },
    BookMeta { code: "NAM", name: "Nahum", aliases: &["nam", "nah", "nahum"], testament: "OT", section: "Prophets", chapters: 3, order: 33 },
    BookMeta { code: "HAB", name: "Habakkuk", aliases: &["hab", "habakkuk"], testament: "OT", section: "Prophets", chapters: 3, order: 34 },
    BookMeta { code: "ZEP", name: "Zephaniah", aliases: &["zep", "zeph", "zephaniah"], testament: "OT", section: "Prophets", chapters: 3, order: 35 },
    BookMeta { code: "HAG", name: "Haggai", aliases: &["hag", "haggai"], testament: "OT", section: "Prophets", chapters: 2, order: 36 },
    BookMeta { code: "ZEC", name: "Zechariah", aliases: &["zec", "zech", "zechariah"], testament: "OT", section: "Prophets", chapters: 14, order: 37 },
    BookMeta { code: "MAL", name: "Malachi", aliases: &["mal", "malachi"], testament: "OT", section: "Prophets", chapters: 4, order: 38 },
    BookMeta { code: "MAT", name: "Matthew", aliases: &["mat", "mt", "matt", "matthew"], testament: "NT", section: "Gospels", chapters: 28, order: 39 },
    BookMeta { code: "MRK", name: "Mark", aliases: &["mrk", "mk", "mark"], testament: "NT", section: "Gospels", chapters: 16, order: 40 },
    BookMeta { code: "LUK", name: "Luke", aliases: &["luk", "lk", "luke"], testament: "NT", section: "Gospels", chapters: 24, order: 41 },
    BookMeta { code: "JHN", name: "John", aliases: &["jhn", "jn", "john"], testament: "NT", section: "Gospels", chapters: 21, order: 42 },
    BookMeta { code: "ACT", name: "Acts", aliases: &["act", "acts"], testament: "NT", section: "Acts", chapters: 28, order: 43 },
    BookMeta { code: "ROM", name: "Romans", aliases: &["rom", "ro", "rm", "romans"], testament: "NT", section: "Epistles", chapters: 16, order: 44 },
    BookMeta { code: "1CO", name: "1 Corinthians", aliases: &["1co", "1cor", "1 cor", "1 corinthians"], testament: "NT", section: "Epistles", chapters: 16, order: 45 },
    BookMeta { code: "2CO", name: "2 Corinthians", aliases: &["2co", "2cor", "2 cor", "2 corinthians"], testament: "NT", section: "Epistles", chapters: 13, order: 46 },
    BookMeta { code: "GAL", name: "Galatians", aliases: &["gal", "ga", "galatians"], testament: "NT", section: "Epistles", chapters: 6, order: 47 },
    BookMeta { code: "EPH", name: "Ephesians", aliases: &["eph", "ephesians"], testament: "NT", section: "Epistles", chapters: 6, order: 48 },
    BookMeta { code: "PHP", name: "Philippians", aliases: &["php", "phil", "philippians"], testament: "NT", section: "Epistles", chapters: 4, order: 49 },
    BookMeta { code: "COL", name: "Colossians", aliases: &["col", "colossians"], testament: "NT", section: "Epistles", chapters: 4, order: 50 },
    BookMeta { code: "1TH", name: "1 Thessalonians", aliases: &["1th", "1thess", "1 thessalonians"], testament: "NT", section: "Epistles", chapters: 5, order: 51 },
    BookMeta { code: "2TH", name: "2 Thessalonians", aliases: &["2th", "2thess", "2 thessalonians"], testament: "NT", section: "Epistles", chapters: 3, order: 52 },
    BookMeta { code: "1TI", name: "1 Timothy", aliases: &["1ti", "1tim", "1 timothy"], testament: "NT", section: "Epistles", chapters: 6, order: 53 },
    BookMeta { code: "2TI", name: "2 Timothy", aliases: &["2ti", "2tim", "2 timothy"], testament: "NT", section: "Epistles", chapters: 4, order: 54 },
    BookMeta { code: "TIT", name: "Titus", aliases: &["tit", "titus"], testament: "NT", section: "Epistles", chapters: 3, order: 55 },
    BookMeta { code: "PHM", name: "Philemon", aliases: &["phm", "phlm", "philemon"], testament: "NT", section: "Epistles", chapters: 1, order: 56 },
    BookMeta { code: "HEB", name: "Hebrews", aliases: &["heb", "hebrews"], testament: "NT", section: "Epistles", chapters: 13, order: 57 },
    BookMeta { code: "JAS", name: "James", aliases: &["jas", "jam", "james"], testament: "NT", section: "Epistles", chapters: 5, order: 58 },
    BookMeta { code: "1PE", name: "1 Peter", aliases: &["1pe", "1pet", "1 pet", "1 peter"], testament: "NT", section: "Epistles", chapters: 5, order: 59 },
    BookMeta { code: "2PE", name: "2 Peter", aliases: &["2pe", "2pet", "2 pet", "2 peter"], testament: "NT", section: "Epistles", chapters: 3, order: 60 },
    BookMeta { code: "1JN", name: "1 John", aliases: &["1jn", "1john", "1 john"], testament: "NT", section: "Epistles", chapters: 5, order: 61 },
    BookMeta { code: "2JN", name: "2 John", aliases: &["2jn", "2john", "2 john"], testament: "NT", section: "Epistles", chapters: 1, order: 62 },
    BookMeta { code: "3JN", name: "3 John", aliases: &["3jn", "3john", "3 john"], testament: "NT", section: "Epistles", chapters: 1, order: 63 },
    BookMeta { code: "JUD", name: "Jude", aliases: &["jud", "jude"], testament: "NT", section: "Epistles", chapters: 1, order: 64 },
    BookMeta { code: "REV", name: "Revelation", aliases: &["rev", "re", "revelation"], testament: "NT", section: "Apocalyptic", chapters: 22, order: 65 },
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

    let bytes = s.as_bytes();
    let mut split_at = bytes.len();
    for i in 0..bytes.len() {
        if bytes[i].is_ascii_digit() {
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

pub fn ref_in_scope(ref_str: &str, scope: &str) -> bool {
    let Some(parsed) = parse_ref(ref_str) else {
        return false;
    };
    let Some(book) = lookup_book(&parsed.book) else {
        return false;
    };

    let s = scope.trim();
    if s.eq_ignore_ascii_case("OT") || s.eq_ignore_ascii_case("NT") {
        return book.testament.eq_ignore_ascii_case(s);
    }
    if book.section.eq_ignore_ascii_case(s) {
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
        if let Some(p) = parse_ref(raw) {
            out.push(p.canonical);
        }
        rest = &after[close + 2..];
    }
    out
}
