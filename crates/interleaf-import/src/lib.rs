#![doc = include_str!("../README.md")]
#![forbid(unsafe_code)]

pub mod bridge;
pub mod container;
pub mod export;
mod andcross;
mod bible_rs;
mod commentary;
mod thml;

pub use container::{
    decode_base64, detect_container_format, embed_leaf_in_container, embed_leaf_in_pdf,
    embed_leaf_in_png, encode_base64, extract_leaf_from_container, extract_leaf_from_epub,
    extract_leaf_from_pdf, extract_leaf_from_png, is_epub, is_pdf, is_png, ContainerExtractResult,
    ContainerFormat,
};
pub use export::{
    export_to_csv, export_to_html, export_to_json, export_to_markdown, export_to_obsidian_vault,
    ExportMarkdownOptions, ObsidianVaultExport, ObsidianVaultFile,
};

use interleaf_core::json::{parse_json, JsonVal};
use interleaf_core::parser::{
    decode_actor_wire_full, format_actor, format_document, parse_actor, parse_actor_wire_prefix,
    parse_document, Artifact,
};
use interleaf_core::refs::{parse_ref, BOOKS};
use interleaf_core::workspace::{
    combine_documents_to_source, normalize_tag, tag_from_filename, CombineOptions, LeafSourceFile,
};
use std::collections::BTreeMap;

#[derive(Debug, Clone, Default)]
pub struct ImportOptions {
    pub format: Option<String>, // auto | leaf | route-bible | bible-rs | markdown | obsidian | csv | tsv | youversion | logos | tsk | json | helloao | creeds | unfoldingword | patristic | thml | andcross
    pub filename: Option<String>,
    pub by: Option<String>,
    pub title: Option<String>,
    pub default_style: Option<String>,
    pub default_tr: Option<String>,
    pub extra_tags: Vec<String>,
    pub tag_from_filename: bool,
    pub min_votes: i64,
    /// Optional map of canonical verse ref (`"ROM.1.1"`) -> canonical verse texts (`[KJV, BSB]`)
    /// used to strip full-verse leaks and drop pure-verse notes from imported commentaries.
    pub reference_verses: BTreeMap<String, Vec<String>>,
}

/// Parses optional `options.referenceVerses` (`{ "ROM.1.1": ["KJV text", "BSB text"] }`)
/// symmetrically for both WASM and C-FFI bridges.
pub fn parse_reference_verses_option(opts_val: Option<&JsonVal>) -> BTreeMap<String, Vec<String>> {
    let mut map = BTreeMap::new();
    let Some(rv) = opts_val.and_then(|o| o.get("referenceVerses")) else {
        return map;
    };
    let Some(obj) = rv.as_obj() else {
        return map;
    };
    for (k, v) in obj {
        if let Some(arr) = v.as_arr() {
            let texts: Vec<String> = arr
                .iter()
                .filter_map(|x| x.as_str().map(str::to_string))
                .filter(|s| !s.trim().is_empty())
                .collect();
            if !texts.is_empty() {
                map.insert(k.clone(), texts);
            }
        } else if let Some(s) = v.as_str() {
            if !s.trim().is_empty() {
                map.insert(k.clone(), vec![s.to_string()]);
            }
        }
    }
    map
}

#[derive(Debug, Clone)]
pub struct ImportResult {
    pub format: String,
    pub source: String,
    pub imported_marks: usize,
    pub imported_notes: usize,
    pub imported_xrefs: usize,
    pub imported_reads: usize,
    pub skipped: usize,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Default)]
pub(crate) struct RawEntry {
    pub(crate) ref_str: String,
    pub(crate) kind: &'static str, // mark | note | xref | read
    pub(crate) style: Option<String>,
    pub(crate) quote: Option<String>,
    pub(crate) text: Option<String>,
    pub(crate) to: Option<String>,
    pub(crate) bidirectional: bool,
    pub(crate) rel: Option<String>,
    pub(crate) date: Option<String>,
    pub(crate) plan: Option<String>,
    pub(crate) tr: Option<String>,
    pub(crate) tags: Vec<String>,
    pub(crate) by: Option<String>,
    pub(crate) verified_by: Option<String>,
    pub(crate) verified_date: Option<String>,
}

#[derive(Debug, Clone)]
pub(crate) struct RawChain {
    pub(crate) name: String,
    pub(crate) rel: String,
    pub(crate) refs: Vec<String>,
    pub(crate) by: Option<String>,
    pub(crate) verified_by: Option<String>,
    pub(crate) verified_date: Option<String>,
    pub(crate) date: Option<String>,
}

#[derive(Debug, Clone)]
pub(crate) struct RawRule {
    pub(crate) name: String,
    pub(crate) where_expr: String,
    pub(crate) style: Option<String>,
    pub(crate) mark_tags: Vec<String>,
    pub(crate) apply_tags: Vec<String>,
    pub(crate) by: Option<String>,
    pub(crate) verified_by: Option<String>,
    pub(crate) verified_date: Option<String>,
    pub(crate) date: Option<String>,
}

#[derive(Debug, Clone, Default)]
pub(crate) struct MarkdownDocMeta {
    pub(crate) title: Option<String>,
    pub(crate) by: Option<String>,
    pub(crate) v11n: Option<String>,
    pub(crate) date: Option<String>,
    pub(crate) chains: Vec<RawChain>,
    pub(crate) rules: Vec<RawRule>,
}

// ---------- Normalization helpers ----------

pub fn map_color_to_style(raw: Option<&str>, fallback: &str) -> String {
    let Some(s) = raw.map(|x| x.trim().to_ascii_lowercase()) else {
        return fallback.to_string();
    };
    if s.is_empty() {
        return fallback.to_string();
    }
    if matches!(
        s.as_str(),
        "gold" | "blue" | "green" | "pink" | "purple" | "orange" | "underline" | "none"
    ) {
        return s;
    }
    if let Some(hex_style) = classify_hex_color(&s) {
        return hex_style.into();
    }
    if ["yellow", "gold", "amber", "cream", "ochre", "lemon", "ffe", "ffd", "f5c", "eab", "fef"]
        .iter()
        .any(|k| s.contains(k))
    {
        return "gold".into();
    }
    if ["blue", "cyan", "teal", "aqua", "sky", "navy", "indigo", "3b8", "256", "60a", "0ea", "93c"]
        .iter()
        .any(|k| s.contains(k))
    {
        return "blue".into();
    }
    if ["green", "emerald", "lime", "mint", "sage", "olive", "22c", "16a", "4ad", "86e", "10b"]
        .iter()
        .any(|k| s.contains(k))
    {
        return "green".into();
    }
    if ["pink", "red", "rose", "coral", "magenta", "crimson", "ruby", "f43", "ec4", "ef4", "f87", "fb7"]
        .iter()
        .any(|k| s.contains(k))
    {
        return "pink".into();
    }
    if ["purple", "violet", "lavender", "plum", "lilac", "a85", "933", "8b5", "c08"]
        .iter()
        .any(|k| s.contains(k))
    {
        return "purple".into();
    }
    if ["orange", "peach", "apricot", "brown", "tan", "rust", "f97", "ea5", "fb9"]
        .iter()
        .any(|k| s.contains(k))
    {
        return "orange".into();
    }
    if ["under", "line", "box", "gray", "grey", "black", "silver", "strike"]
        .iter()
        .any(|k| s.contains(k))
    {
        return "underline".into();
    }
    fallback.to_string()
}

fn classify_hex_color(raw: &str) -> Option<&'static str> {
    let hex = raw.trim().trim_start_matches('#');
    if hex.len() != 6 || !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let r = u8::from_str_radix(&hex[0..2], 16).ok()? as f32;
    let g = u8::from_str_radix(&hex[2..4], 16).ok()? as f32;
    let b = u8::from_str_radix(&hex[4..6], 16).ok()? as f32;
    let max = r.max(g).max(b);
    let min = r.min(g).min(b);
    let delta = max - min;
    if delta < 22.0 || (max > 0.0 && (delta / max) < 0.14) {
        return Some("underline");
    }
    let mut hue = if (max - r).abs() < f32::EPSILON {
        60.0 * (((g - b) / delta) % 6.0)
    } else if (max - g).abs() < f32::EPSILON {
        60.0 * (((b - r) / delta) + 2.0)
    } else {
        60.0 * (((r - g) / delta) + 4.0)
    };
    if hue < 0.0 {
        hue += 360.0;
    }
    Some(if !(18.0..305.0).contains(&hue) {
        "pink"
    } else if hue < 42.0 {
        "orange"
    } else if hue < 72.0 {
        "gold"
    } else if hue < 165.0 {
        "green"
    } else if hue < 252.0 {
        "blue"
    } else {
        "purple"
    })
}

fn parse_month_name(word: &str) -> Option<u8> {
    let clean = word
        .trim_matches(|c: char| c == ',' || c == '.')
        .to_ascii_lowercase();
    match clean.as_str() {
        "jan" | "january" => Some(1),
        "feb" | "february" => Some(2),
        "mar" | "march" => Some(3),
        "apr" | "april" => Some(4),
        "may" => Some(5),
        "jun" | "june" => Some(6),
        "jul" | "july" => Some(7),
        "aug" | "august" => Some(8),
        "sep" | "sept" | "september" => Some(9),
        "oct" | "october" => Some(10),
        "nov" | "november" => Some(11),
        "dec" | "december" => Some(12),
        _ => None,
    }
}

fn parse_day_token(word: &str) -> Option<u8> {
    let stripped = word.trim_matches(|c: char| c == ',' || c == '.');
    let low = stripped.to_ascii_lowercase();
    let num = low
        .strip_suffix("st")
        .or_else(|| low.strip_suffix("nd"))
        .or_else(|| low.strip_suffix("rd"))
        .or_else(|| low.strip_suffix("th"))
        .unwrap_or(&low);
    let d: u8 = num.parse().ok()?;
    if (1..=31).contains(&d) {
        Some(d)
    } else {
        None
    }
}

fn is_valid_calendar_date(year: u16, month: u8, day: u8) -> bool {
    if year < 1000 || !(1..=12).contains(&month) || day == 0 {
        return false;
    }
    let max_day = match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => {
            if (year % 4 == 0 && year % 100 != 0) || year % 400 == 0 {
                29
            } else {
                28
            }
        }
        _ => return false,
    };
    day <= max_day
}

pub fn normalize_date(raw: Option<&str>) -> Option<String> {
    let s = raw?.trim();
    if s.len() >= 10 {
        let b = s.as_bytes();
        if b[0..4].iter().all(u8::is_ascii_digit)
            && b[4] == b'-'
            && b[5..7].iter().all(u8::is_ascii_digit)
            && b[7] == b'-'
            && b[8..10].iter().all(u8::is_ascii_digit)
        {
            let yr: u16 = s[0..4].parse().ok()?;
            let mo: u8 = s[5..7].parse().ok()?;
            let dy: u8 = s[8..10].parse().ok()?;
            if is_valid_calendar_date(yr, mo, dy) {
                return Some(s[..10].to_string());
            }
        }
    }
    // YYYY/M/D, M/D/YYYY, YYYY-M-D, or MM-DD-YYYY
    let sep_parts: Vec<&str> = s
        .split(|c: char| c == '/' || c == '-' || c.is_whitespace())
        .filter(|p| !p.is_empty())
        .collect();
    if sep_parts.len() == 3 {
        if let (Ok(a), Ok(b), Ok(c)) = (
            sep_parts[0].parse::<u16>(),
            sep_parts[1].parse::<u16>(),
            sep_parts[2].parse::<u16>(),
        ) {
            if a >= 1000 && b <= 12 && c <= 31 && is_valid_calendar_date(a, b as u8, c as u8) {
                return Some(format!("{a:04}-{b:02}-{c:02}"));
            }
            if c >= 1000 && a <= 12 && b <= 31 && is_valid_calendar_date(c, a as u8, b as u8) {
                return Some(format!("{c:04}-{a:02}-{b:02}"));
            }
        }
    }
    // Explicit named month: `Month DD, YYYY`, `Mon. 15th, 2026`, or `15 Dec 2026`
    let words: Vec<&str> = s.split_whitespace().collect();
    if words.len() == 3 {
        if let Some(m) = parse_month_name(words[0]) {
            if let (Some(day), Ok(year)) = (
                parse_day_token(words[1]),
                words[2].trim_matches(|c: char| c == ',' || c == '.').parse::<u16>(),
            ) {
                if is_valid_calendar_date(year, m, day) {
                    return Some(format!("{year:04}-{m:02}-{day:02}"));
                }
            }
        }
        if let Some(m) = parse_month_name(words[1]) {
            if let (Some(day), Ok(year)) = (
                parse_day_token(words[0]),
                words[2].trim_matches(|c: char| c == ',' || c == '.').parse::<u16>(),
            ) {
                if is_valid_calendar_date(year, m, day) {
                    return Some(format!("{year:04}-{m:02}-{day:02}"));
                }
            }
        }
    }
    None
}

pub(crate) fn normalize_tr_code(raw: Option<&str>) -> Option<String> {
    let s: String = raw?
        .trim()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
        .map(|c| c.to_ascii_uppercase())
        .collect();
    if (2..=12).contains(&s.len()) && s.as_bytes()[0].is_ascii_alphanumeric() {
        Some(s)
    } else {
        None
    }
}

fn collapse_contiguous_refs(refs: &[String]) -> Option<String> {
    let parsed: Vec<_> = refs.iter().filter_map(|r| parse_ref(r)).collect();
    if parsed.is_empty() {
        return None;
    }
    if parsed.len() == 1 {
        return Some(parsed[0].canonical.clone());
    }
    let first = &parsed[0];
    let last = parsed.last().unwrap();
    if first.book == last.book {
        if let (Some(fc), Some(lc), Some(fv), Some(lv)) = (
            first.chapter,
            last.chapter,
            first.verse_start,
            last.verse_end.or(last.verse_start),
        ) {
            let cand = if fc == lc {
                format!("{}.{}.{}-{}", first.book, fc, fv, lv)
            } else {
                format!("{}.{}.{}-{}.{}", first.book, fc, fv, last.end_chapter.unwrap_or(lc), lv)
            };
            if let Some(v) = parse_ref(&cand) {
                return Some(v.canonical);
            }
        }
    }
    Some(first.canonical.clone())
}

pub fn normalize_external_ref(raw: &str) -> Option<(String, Option<String>)> {
    let mut s = raw.trim().to_string();
    if s.is_empty() {
        return None;
    }
    for prefix in ["bible:", "ref:", "reference:", "passage:", "verse:"] {
        if s.to_ascii_lowercase().starts_with(prefix) {
            s = s[prefix.len()..].trim().to_string();
            break;
        }
    }
    s = s.trim_start_matches('#').trim().to_string();
    if s.starts_with("[[") && s.ends_with("]]") && s.len() > 4 {
        s = s[2..s.len() - 2].trim().to_string();
    }
    s = s.trim_matches('*').trim().to_string();

    let mut tr: Option<String> = None;
    if s.ends_with(')') {
        if let Some(open) = s.rfind('(') {
            let inside = s[open + 1..s.len() - 1].trim();
            if (2..=10).contains(&inside.len())
                && inside.chars().all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '_' || c == '-')
            {
                let before = s[..open].trim();
                if !before.is_empty() {
                    tr = Some(inside.to_string());
                    s = before.to_string();
                }
            }
        }
    } else if parse_ref(&s).is_none() {
        if let Some((head, tail)) = s.rsplit_once(char::is_whitespace) {
            if (2..=7).contains(&tail.len())
                && tail.chars().all(|c| c.is_ascii_uppercase() || c.is_ascii_digit())
                && tail.chars().any(|c| c.is_ascii_uppercase())
                && parse_ref(head.trim()).is_some()
            {
                tr = Some(tail.to_string());
                s = head.trim().to_string();
            }
        }
    }

    if s.contains('+') {
        let parts: Vec<String> = s
            .split('+')
            .filter_map(|p| parse_ref(p.trim()).map(|r| r.canonical))
            .collect();
        if let Some(merged) = collapse_contiguous_refs(&parts) {
            return Some((merged, tr));
        }
    }

    // Handle repeated-book range like `Gen.1.1-Gen.1.3` or `Isa.52.13-Isa.53.12`
    let norm_dash = s.replace(['–', '—'], "-");
    if let Some((lhs, rhs)) = norm_dash.split_once('-') {
        if let (Some(lp), Some(rp)) = (parse_ref(lhs.trim()), parse_ref(rhs.trim())) {
            if lp.book == rp.book {
                if let (Some(lc), Some(rc), Some(lv), Some(rv)) =
                    (lp.chapter, rp.chapter, lp.verse_start, rp.verse_start)
                {
                    let cand = if lc == rc {
                        if lv == rv {
                            format!("{}.{}.{}", lp.book, lc, lv)
                        } else {
                            format!("{}.{}.{}-{}", lp.book, lc, lv, rv)
                        }
                    } else {
                        format!("{}.{}.{}-{}.{}", lp.book, lc, lv, rc, rv)
                    };
                    if let Some(v) = parse_ref(&cand) {
                        return Some((v.canonical, tr));
                    }
                }
            }
        }
    }

    parse_ref(&s).map(|p| (p.canonical, tr))
}

fn parse_tags_str(raw: &str) -> Vec<String> {
    let mut out = Vec::new();
    for seg in raw.split(|c: char| c == ',' || c == ';' || c.is_whitespace()) {
        if let Some(t) = normalize_tag(seg) {
            if !out.contains(&t) {
                out.push(t);
            }
        }
    }
    out
}

pub(crate) fn extract_inline_tags(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    for tok in text.split_whitespace() {
        let clean = tok.trim_end_matches(|c: char| matches!(c, '.' | ',' | ';' | ':' | '!' | '?' | ')' | ']'));
        if clean.starts_with('#') && clean.len() >= 2 && clean.as_bytes()[1].is_ascii_alphabetic() {
            if let Some(t) = normalize_tag(clean) {
                if !out.contains(&t) {
                    out.push(t);
                }
            }
        }
    }
    out
}

// ---------- Format auto-detection ----------

pub fn detect_import_format(content: &str, filename: Option<&str>) -> String {
    let ext = filename
        .and_then(|f| f.rsplit('.').next())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    let trimmed = content.trim_start();
    let head: String = trimmed.chars().take(2000).collect();

    if ext == "leaf" {
        return "leaf".into();
    }
    let head_low = head.to_ascii_lowercase();
    if ext == "html"
        || ext == "htm"
        || head_low.starts_with("<!doctype html")
        || head_low.starts_with("<html")
    {
        return "html".into();
    }
    if (head.contains("by human:") || head.contains("by source:") || head.contains("by ai:") || head.contains("by group:"))
        && content.lines().any(|l| l.starts_with('@'))
    {
        return "leaf".into();
    }

    if (ext == "jsonl" || ext == "ndjson")
        && (head.contains("\"selah-vault\"")
            || head.contains("\"kind\":\"highlight.")
            || head.contains("\"kind\": \"highlight.")
            || head.contains("\"kind\":\"note.block.")
            || head.contains("\"kind\": \"note.block.")
            || head.contains("\"kind\":\"passage.")
            || head.contains("\"kind\": \"passage.")
            || head.contains("\"kind\":\"schedule.")
            || head.contains("\"kind\": \"schedule."))
    {
        return "route-bible".into();
    }
    if head.contains("\"selah-vault\"") {
        return "route-bible".into();
    }
    if trimmed.starts_with('{')
        && (head.contains("\"highlight.set\"")
            || head.contains("\"note.block.set\"")
            || head.contains("\"passage.saved\"")
            || head.contains("\"schedule.day.set\""))
    {
        return "route-bible".into();
    }

    if ext == "toml" || trimmed.starts_with("[[commentary]]") {
        return "patristic".into();
    }

    if head.contains("<ThML") || head.contains("ThML10.dtd") || head.contains("<ThML.body") {
        return "thml".into();
    }

    if andcross::looks_like_andcross_points_tsv(&head) {
        return "andcross".into();
    }

    if ext == "json" || trimmed.starts_with('{') || trimmed.starts_with('[') {
        if bible_rs::looks_like_bible_rs_json(content) {
            return "bible-rs".into();
        }
        if (head.contains("\"highlights\"") || head.contains("\"blocks\"") || head.contains("\"passages\""))
            && (head.contains("\"seq\"") || head.contains("\"library\"") || head.contains("\"completedByPlan\""))
        {
            return "route-bible".into();
        }
        if trimmed.starts_with('{')
            && head.contains("\"commentary\"")
            && (head.contains("\"books\"")
                || head.contains("\"chapter\"")
                || head.contains("\"commentaryId\"")
                || head.contains("\"availableFormats\""))
        {
            return "helloao".into();
        }
        if trimmed.starts_with('{')
            && head.contains("\"Metadata\"")
            && head.contains("\"Data\"")
            && (head.contains("\"CreedFormat\"")
                || head.contains("\"SourceAttribution\"")
                || head.contains("\"Proofs\""))
        {
            return "creeds".into();
        }
        if (head.contains("\"verse_reference\"") && head.contains("\"commentaries\""))
            || (head.contains("\"commentaries\"")
                && head.contains("\"author\"")
                && (head.contains("\"period\"") || head.contains("\"verses\"")))
        {
            return "patristic".into();
        }
        if head.contains("\"human_reference\"")
            || head.contains("\"version_abbreviation\"")
            || head.contains("\"usfm\"")
            || head.contains("\"references\"")
            || head.contains("\"passage_id\"")
            || head.contains("\"bible_id\"")
            || head.contains("\"youversion\"")
        {
            return "youversion".into();
        }
        let low = head.to_ascii_lowercase();
        if low.contains("\"anchor\"") || low.contains("\"notebook\"") || low.contains("\"highlightstyle\"") {
            return "logos".into();
        }
        return "json".into();
    }

    let first_line = head.lines().next().unwrap_or("").trim_start_matches('\u{feff}');
    let first_low = first_line.to_ascii_lowercase();
    if first_low.starts_with("reference\tid\ttags\tsupportreference")
        || first_low.starts_with("book\tchapter\tverse\tid\tsupportreference")
    {
        return "unfoldingword".into();
    }
    if ext == "tsv" || first_low.starts_with("from verse\tto verse") {
        if first_low.starts_with("from verse\tto verse") {
            return "tsk".into();
        }
        return "csv".into();
    }

    if head.contains("[[commentary]]") {
        return "patristic".into();
    }

    if ext == "csv" {
        let low = first_line.to_ascii_lowercase();
        if low.contains("anchor") && (low.contains("notebook") || low.contains("style")) {
            return "logos".into();
        }
        return "csv".into();
    }

    if first_line.contains('\t') {
        let parts: Vec<&str> = first_line.split('\t').collect();
        if parts.len() >= 2 && normalize_external_ref(parts[0]).is_some() && normalize_external_ref(parts[1]).is_some() {
            return "tsk".into();
        }
    }

    let low_trimmed = trimmed.to_ascii_lowercase();
    if ext == "html"
        || ext == "htm"
        || low_trimmed.starts_with("<!doctype html")
        || low_trimmed.starts_with("<html")
        || low_trimmed.starts_with("<head")
        || low_trimmed.starts_with("<body")
        || low_trimmed.starts_with("<article")
        || low_trimmed.starts_with("<section")
        || low_trimmed.starts_with("<div")
        || low_trimmed.starts_with("<table")
        || low_trimmed.starts_with("<h1")
        || low_trimmed.starts_with("<h2")
        || low_trimmed.starts_with("<h3")
        || low_trimmed.starts_with("<p>")
        || low_trimmed.starts_with("<p ")
    {
        return "html".into();
    }

    let low_head = head.to_ascii_lowercase();
    if (low_head.contains("bible:") || low_head.contains("anchor:"))
        && (low_head.contains("highlight:") || low_head.contains("notebook:") || low_head.contains("created:"))
    {
        return "logos".into();
    }

    if bible_rs::looks_like_bible_rs_markdown(&head) {
        return "bible-rs".into();
    }

    "markdown".into()
}

// ---------- Zero-dependency HTML -> Markdown/text normalizer ----------

pub(crate) fn decode_html_entities(s: &str) -> String {
    if !s.contains('&') {
        return s.to_string();
    }
    let mut out = String::with_capacity(s.len());
    let bytes = s.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'&' {
            if let Some(rel) = s[i + 1..].find(';') {
                if rel > 0 && rel <= 12 {
                    let ent = &s[i + 1..i + 1 + rel];
                    let decoded: Option<char> = match ent {
                        "amp" => Some('&'),
                        "lt" => Some('<'),
                        "gt" => Some('>'),
                        "quot" => Some('"'),
                        "apos" => Some('\''),
                        "nbsp" => Some(' '),
                        "mdash" => Some('—'),
                        "ndash" => Some('–'),
                        "rarr" => Some('→'),
                        "harr" => Some('↔'),
                        "ldquo" => Some('“'),
                        "rdquo" => Some('”'),
                        "lsquo" => Some('‘'),
                        "rsquo" => Some('’'),
                        "middot" => Some('·'),
                        _ if ent.starts_with("#x") || ent.starts_with("#X") => {
                            u32::from_str_radix(&ent[2..], 16).ok().and_then(char::from_u32)
                        }
                        _ if ent.starts_with('#') => {
                            ent[1..].parse::<u32>().ok().and_then(char::from_u32)
                        }
                        _ => None,
                    };
                    if let Some(ch) = decoded {
                        out.push(ch);
                        i = i + 1 + rel + 1;
                        continue;
                    }
                }
            }
        }
        let step = s[i..].chars().next().map(char::len_utf8).unwrap_or(1);
        out.push_str(&s[i..i + step]);
        i += step;
    }
    out
}

fn extract_href_attr(tag_inner: &str) -> Option<String> {
    let low = tag_inner.to_ascii_lowercase();
    let pos = low.find("href=")?;
    let rest = tag_inner[pos + 5..].trim_start();
    if let Some(after_q) = rest.strip_prefix('"') {
        after_q.split('"').next().map(str::to_string)
    } else if let Some(after_q) = rest.strip_prefix('\'') {
        after_q.split('\'').next().map(str::to_string)
    } else {
        rest.split_whitespace().next().map(str::to_string)
    }
}

fn extract_ref_from_href(href: &str) -> Option<String> {
    let low = href.to_ascii_lowercase();
    // Support https://ref.ly/Rom8.1-2, https://route.bible/rom.8.1-2, logosres:esv;ref=Bible.Rom8.1
    if let Some(idx) = low.find("ref.ly/") {
        let raw = href[idx + 7..].split(['?', '#', ';']).next().unwrap_or("");
        let clean = raw.replace("%20", " ").replace('+', " ");
        if let Some((canon, _)) = normalize_external_ref(&clean) {
            return Some(canon);
        }
    }
    if let Some(idx) = low.find("route.bible/") {
        let raw = href[idx + 12..].split(['?', '#']).next().unwrap_or("");
        if let Some((canon, _)) = normalize_external_ref(raw) {
            return Some(canon);
        }
    }
    if let Some(idx) = low.find("ref=bible") {
        let after = &href[idx + 9..];
        let after_dot = after.split_once('.').map(|(_, r)| r).unwrap_or(after);
        let raw = after_dot.split([';', '&', '#', '"']).next().unwrap_or("");
        let clean = raw.replace("%20", " ");
        if let Some((canon, _)) = normalize_external_ref(&clean) {
            return Some(canon);
        }
    }
    None
}

/// Extracts the verbatim `.leaf` source embedded by `export_to_html` inside
/// `<pre id="interleaf-source" ...>...</pre>` for 100% lossless round-trip import.
pub fn extract_embedded_leaf_from_html(html: &str) -> Option<String> {
    let lower = html.to_ascii_lowercase();
    let mut search_from = 0usize;
    while let Some(rel_open) = lower[search_from..].find("<pre") {
        let open_idx = search_from + rel_open;
        let after_pre = open_idx + 4;
        if let Some(next_byte) = lower.as_bytes().get(after_pre) {
            if !next_byte.is_ascii_whitespace() && *next_byte != b'>' {
                search_from = after_pre;
                continue;
            }
        }
        let rel_gt = lower[after_pre..].find('>')?;
        let tag_attrs = &lower[after_pre..after_pre + rel_gt];
        let content_start = after_pre + rel_gt + 1;
        if tag_attrs.contains("id=\"interleaf-source\"")
            || tag_attrs.contains("id='interleaf-source'")
        {
            let rel_close = lower[content_start..].find("</pre>")?;
            let raw_inner = &html[content_start..content_start + rel_close];
            let decoded = decode_html_entities(raw_inner);
            if !decoded.trim().is_empty() {
                return Some(decoded);
            }
            return None;
        }
        search_from = content_start;
    }
    None
}

/// Converts Logos Print/Export HTML, AndBible Study Pad HTML, Interleaf archival HTML,
/// EPUB XHTML chapters, or saved web pages into clean Markdown/text for `import_markdown_or_text`.
pub fn html_to_import_text(html: &str) -> String {
    html_to_import_text_with_options(html, false)
}

fn tag_has_class_token(tag_body: &str, token: &str) -> bool {
    let low = tag_body.to_ascii_lowercase();
    let Some(pos) = low.find("class=") else {
        return false;
    };
    let rest = tag_body[pos + 6..].trim_start();
    let val = if let Some(after) = rest.strip_prefix('"') {
        after.split('"').next().unwrap_or("")
    } else if let Some(after) = rest.strip_prefix('\'') {
        after.split('\'').next().unwrap_or("")
    } else {
        rest.split_whitespace().next().unwrap_or("")
    };
    val.split_whitespace()
        .any(|t| t.eq_ignore_ascii_case(token))
}

fn tag_is_noteref(tag_body: &str) -> bool {
    let low = tag_body.to_ascii_lowercase();
    low.contains("doc-noteref") || low.contains("epub:type=\"noteref\"") || low.contains("epub:type='noteref'")
}

fn looks_like_citation_label(txt: &str) -> bool {
    let t = txt.trim();
    if t.is_empty() {
        return true;
    }
    if t.len() <= 40 && t.chars().any(|c| c.is_ascii_digit()) {
        return true;
    }
    normalize_external_ref(t).is_some()
}

pub(crate) fn html_to_import_text_with_options(html: &str, preserve_italics: bool) -> String {
    let mut out = String::with_capacity(html.len());
    let mut i = 0usize;
    let bytes = html.as_bytes();
    let mut skip_tag: Option<&'static str> = None;
    let mut in_blockquote = false;
    let mut in_heading = false;
    let mut in_heading_num = false;
    let mut in_small_caps = false;
    let mut sc_buf = String::new();
    let mut in_italic = false;
    let mut italic_buf = String::new();
    let mut in_anchor_href: Option<String> = None;
    let mut in_noteref = false;
    let mut anchor_buf = String::new();
    let mut line_has_content = false;

    let push_nl = |dst: &mut String, has_content: &mut bool, bq: bool| {
        if *has_content || (!dst.is_empty() && !dst.ends_with('\n')) {
            dst.push('\n');
            if bq {
                dst.push_str("> ");
            }
            *has_content = false;
        }
    };

    while i < bytes.len() {
        if html[i..].starts_with("<!--") {
            if let Some(end) = html[i + 4..].find("-->") {
                i = i + 4 + end + 3;
                continue;
            }
            break;
        }

        if bytes[i] == b'<' {
            let Some(rel_end) = html[i + 1..].find('>') else {
                break;
            };
            let tag_raw = html[i + 1..i + 1 + rel_end].trim();
            i = i + 1 + rel_end + 1;

            let is_close = tag_raw.starts_with('/');
            let is_self_close = !is_close && tag_raw.ends_with('/');
            let tag_body = tag_raw.trim_start_matches('/').trim_end_matches('/').trim();
            let tag_name = tag_body
                .split(|c: char| c.is_ascii_whitespace() || c == '/')
                .next()
                .unwrap_or("")
                .to_ascii_lowercase();

            if let Some(skip) = skip_tag {
                if is_close && tag_name == skip {
                    skip_tag = None;
                }
                continue;
            }

            if !is_close && !is_self_close {
                match tag_name.as_str() {
                    "script" => { skip_tag = Some("script"); continue; }
                    "style" => { skip_tag = Some("style"); continue; }
                    "head" => { skip_tag = Some("head"); continue; }
                    "nav" => { skip_tag = Some("nav"); continue; }
                    "button" => { skip_tag = Some("button"); continue; }
                    _ => {}
                }
            }

            if !is_close {
                match tag_name.as_str() {
                    "h1" => { push_nl(&mut out, &mut line_has_content, false); out.push_str("# "); line_has_content = true; in_heading = true; }
                    "h2" => { push_nl(&mut out, &mut line_has_content, false); out.push_str("## "); line_has_content = true; in_heading = true; }
                    "h3" => { push_nl(&mut out, &mut line_has_content, false); out.push_str("### "); line_has_content = true; in_heading = true; }
                    "h4" | "h5" | "h6" => { push_nl(&mut out, &mut line_has_content, false); out.push_str("#### "); line_has_content = true; in_heading = true; }
                    "blockquote" => {
                        push_nl(&mut out, &mut line_has_content, false);
                        in_blockquote = true;
                        out.push_str("> ");
                    }
                    "li" => {
                        push_nl(&mut out, &mut line_has_content, in_blockquote);
                        out.push_str("- ");
                        line_has_content = true;
                    }
                    "br" => {
                        push_nl(&mut out, &mut line_has_content, in_blockquote);
                    }
                    "hr" => {
                        push_nl(&mut out, &mut line_has_content, false);
                        out.push_str("---\n");
                        line_has_content = false;
                    }
                    "p" | "div" | "tr" | "article" | "section" | "header" | "footer" => {
                        push_nl(&mut out, &mut line_has_content, in_blockquote);
                    }
                    "td" | "th" => {
                        if line_has_content {
                            out.push(' ');
                        }
                    }
                    "mark" => {
                        if in_anchor_href.is_some() {
                            anchor_buf.push_str("==");
                        } else {
                            out.push_str("==");
                            line_has_content = true;
                        }
                    }
                    "span" if !is_self_close => {
                        if in_heading && tag_has_class_token(tag_body, "num") {
                            in_heading_num = true;
                        } else if !in_heading
                            && in_anchor_href.is_none()
                            && (tag_has_class_token(tag_body, "sc")
                                || tag_has_class_token(tag_body, "smallcaps")
                                || tag_has_class_token(tag_body, "small-caps"))
                        {
                            in_small_caps = true;
                            sc_buf.clear();
                        }
                    }
                    "i" | "em" if preserve_italics && !is_self_close && !in_heading && in_anchor_href.is_none() => {
                        in_italic = true;
                        italic_buf.clear();
                    }
                    "a" if !is_self_close => {
                        if tag_is_noteref(tag_body) {
                            in_noteref = true;
                        } else {
                            in_anchor_href = extract_href_attr(tag_body);
                        }
                        anchor_buf.clear();
                    }
                    _ => {}
                }
            } else {
                match tag_name.as_str() {
                    "h1" | "h2" | "h3" | "h4" | "h5" | "h6" => {
                        in_heading = false;
                        in_heading_num = false;
                        push_nl(&mut out, &mut line_has_content, false);
                        if !out.ends_with("\n\n") {
                            out.push('\n');
                        }
                    }
                    "p" => {
                        push_nl(&mut out, &mut line_has_content, in_blockquote);
                        if !in_blockquote && !out.ends_with("\n\n") {
                            out.push('\n');
                        }
                    }
                    "div" | "li" | "tr" | "article" | "section" | "header" | "footer" => {
                        push_nl(&mut out, &mut line_has_content, in_blockquote);
                    }
                    "blockquote" => {
                        in_blockquote = false;
                        push_nl(&mut out, &mut line_has_content, false);
                    }
                    "mark" => {
                        if in_anchor_href.is_some() {
                            anchor_buf.push_str("==");
                        } else {
                            out.push_str("==");
                        }
                    }
                    "span" => {
                        if in_heading_num {
                            in_heading_num = false;
                            if !out.ends_with('.') && !out.ends_with(' ') {
                                out.push_str(". ");
                            } else if out.ends_with('.') {
                                out.push(' ');
                            }
                        } else if in_small_caps {
                            in_small_caps = false;
                            let trimmed_sc = sc_buf.trim_start();
                            let at_sentence_start = !line_has_content
                                || out.ends_with('\n')
                                || out.ends_with('‘')
                                || out.ends_with('\'')
                                || out.ends_with('“')
                                || out.ends_with('"');
                            if at_sentence_start && trimmed_sc.as_bytes().first().is_some_and(u8::is_ascii_lowercase) {
                                let mut cs = sc_buf.chars();
                                let mut fixed = String::with_capacity(sc_buf.len());
                                let mut capped = false;
                                for ch in cs.by_ref() {
                                    if !capped && ch.is_ascii_alphabetic() {
                                        fixed.push(ch.to_ascii_uppercase());
                                        capped = true;
                                    } else {
                                        fixed.push(ch);
                                    }
                                }
                                out.push_str(&fixed);
                            } else {
                                out.push_str(&sc_buf);
                            }
                            if sc_buf.chars().any(|c| !c.is_whitespace()) {
                                line_has_content = true;
                            }
                            sc_buf.clear();
                        }
                    }
                    "i" | "em" if in_italic => {
                        in_italic = false;
                        let lead_len = italic_buf.len() - italic_buf.trim_start().len();
                        let trail_len = italic_buf.len() - italic_buf.trim_end().len();
                        let lead = &italic_buf[..lead_len];
                        let body_trimmed = &italic_buf[lead_len..italic_buf.len().saturating_sub(trail_len)];
                        let trail = &italic_buf[italic_buf.len().saturating_sub(trail_len)..];
                        let core = body_trimmed.trim_end_matches(|c: char| matches!(c, '.' | ',' | ';' | ':' | '!' | '?'));
                        let punct = &body_trimmed[core.len()..];
                        if !core.is_empty() && !core.contains('*') {
                            out.push_str(lead);
                            out.push('*');
                            out.push_str(core);
                            out.push('*');
                            out.push_str(punct);
                            out.push_str(trail);
                            line_has_content = true;
                        } else if !italic_buf.is_empty() {
                            out.push_str(&italic_buf);
                            if italic_buf.chars().any(|c| !c.is_whitespace()) {
                                line_has_content = true;
                            }
                        }
                        italic_buf.clear();
                    }
                    "a" => {
                        if in_noteref {
                            in_noteref = false;
                            anchor_buf.clear();
                            continue;
                        }
                        let txt = anchor_buf.trim().to_string();
                        if let Some(href) = in_anchor_href.take() {
                            if let Some(canon) = extract_ref_from_href(&href) {
                                if in_heading {
                                    out.push_str(&canon);
                                } else if looks_like_citation_label(&txt) {
                                    out.push_str("[[");
                                    out.push_str(&canon);
                                    out.push_str("]]");
                                    if txt.ends_with("ff.") {
                                        out.push_str(" ff.");
                                    }
                                } else {
                                    out.push_str(&txt);
                                    out.push_str(" [[");
                                    out.push_str(&canon);
                                    out.push_str("]]");
                                }
                                line_has_content = true;
                            } else if !txt.is_empty() {
                                out.push_str(&txt);
                                line_has_content = true;
                            }
                        } else if !txt.is_empty() {
                            out.push_str(&txt);
                            line_has_content = true;
                        }
                        anchor_buf.clear();
                    }
                    _ => {}
                }
            }
            continue;
        }

        if skip_tag.is_some() {
            let next_lt = html[i..].find('<').map(|p| i + p).unwrap_or(bytes.len());
            i = next_lt;
            continue;
        }

        let next_lt = html[i..].find('<').map(|p| i + p).unwrap_or(bytes.len());
        let raw_chunk = &html[i..next_lt];
        i = next_lt;

        let decoded = decode_html_entities(raw_chunk);
        // Collapse internal whitespace runs into single spaces
        let mut collapsed = String::with_capacity(decoded.len());
        let mut prev_ws = false;
        for ch in decoded.chars() {
            if ch.is_whitespace() {
                if !prev_ws {
                    collapsed.push(' ');
                    prev_ws = true;
                }
            } else {
                collapsed.push(ch);
                prev_ws = false;
            }
        }

        if in_noteref {
            continue;
        }
        if in_anchor_href.is_some() {
            anchor_buf.push_str(&collapsed);
        } else if in_small_caps {
            sc_buf.push_str(&collapsed);
        } else if in_italic {
            italic_buf.push_str(&collapsed);
        } else {
            let text_piece = if !line_has_content {
                collapsed.trim_start()
            } else {
                collapsed.as_str()
            };
            if !text_piece.is_empty() {
                out.push_str(text_piece);
                if text_piece.chars().any(|c| !c.is_whitespace()) {
                    line_has_content = true;
                }
            }
        }
    }

    // Clean empty trailing `> ` prefixes and trim line endings
    let cleaned: Vec<String> = out
        .lines()
        .map(|l| {
            let t = l.trim_end();
            if t == ">" { String::new() } else { t.to_string() }
        })
        .collect();
    cleaned.join("\n")
}

// ---------- Zero-dependency RFC 4180 CSV/TSV parser ----------

fn parse_delimited_rows(content: &str, delim: char) -> Vec<Vec<String>> {
    let mut rows = Vec::new();
    let mut row = Vec::new();
    let mut field = String::new();
    let mut in_quotes = false;
    let mut chars = content.chars().peekable();

    while let Some(ch) = chars.next() {
        if in_quotes {
            if ch == '"' {
                if chars.peek() == Some(&'"') {
                    chars.next();
                    field.push('"');
                } else {
                    in_quotes = false;
                }
            } else {
                field.push(ch);
            }
        } else if ch == '"' {
            in_quotes = true;
        } else if ch == delim {
            row.push(std::mem::take(&mut field));
        } else if ch == '\r' {
            continue;
        } else if ch == '\n' {
            row.push(std::mem::take(&mut field));
            if row.iter().any(|c| !c.trim().is_empty()) {
                rows.push(std::mem::take(&mut row));
            } else {
                row.clear();
            }
        } else {
            field.push(ch);
        }
    }
    row.push(field);
    if row.iter().any(|c| !c.trim().is_empty()) {
        rows.push(row);
    }
    rows
}

// ---------- Zero-dependency recursive-descent JSON parser ----------


fn parse_json_tags(val: Option<&JsonVal>) -> Vec<String> {
    let Some(v) = val else { return Vec::new() };
    match v {
        JsonVal::Str(s) => parse_tags_str(s),
        JsonVal::Arr(arr) => {
            let mut out = Vec::new();
            for item in arr {
                if let Some(s) = item.as_str() {
                    if let Some(t) = normalize_tag(s) {
                        if !out.contains(&t) {
                            out.push(t);
                        }
                    }
                }
            }
            out
        }
        _ => Vec::new(),
    }
}

// ---------- Format importers ----------

fn extract_tr_from_book_title(title: &str) -> Option<String> {
    let t = title.trim();
    if t.is_empty() {
        return None;
    }
    if let Some(open) = t.rfind('(') {
        if let Some(close) = t[open + 1..].find(')') {
            let inside = t[open + 1..open + 1 + close].trim();
            if (2..=8).contains(&inside.len())
                && inside.chars().all(|c| c.is_ascii_uppercase() || c.is_ascii_digit())
                && inside.chars().any(|c| c.is_ascii_uppercase())
            {
                return Some(inside.to_string());
            }
        }
    }
    for tok in t.split(|c: char| !c.is_ascii_alphanumeric()) {
        if matches!(
            tok,
            "ESV" | "BSB" | "KJV" | "NKJV" | "NIV" | "NLT" | "CSB" | "NASB" | "LSB" | "NRSV" | "RSV" | "NET" | "AMP" | "WEB" | "ASV" | "YLT"
        ) {
            return Some(tok.to_string());
        }
    }
    None
}

fn extract_embedded_bible_ref(text: &str) -> Option<(String, Option<String>)> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Some(direct) = normalize_external_ref(trimmed) {
        if parse_ref(&direct.0).is_some_and(|p| p.chapter.is_some()) {
            return Some(direct);
        }
    }
    let words: Vec<&str> = trimmed.split_whitespace().collect();
    for i in 0..words.len() {
        let max_len = 4.min(words.len() - i);
        for span in (1..=max_len).rev() {
            let joined = words[i..i + span].join(" ");
            let clean = joined
                .trim_matches(|c: char| matches!(c, '(' | ')' | '[' | ']' | '{' | '}' | '"' | '\'' | ',' | ';' | '.' | '!' | '?' | '—' | '–' | '-'))
                .trim();
            if !(clean.contains(':') || (clean.contains('.') && clean.chars().any(|c| c.is_ascii_digit()))) {
                continue;
            }
            if !clean.chars().any(|c| c.is_ascii_alphabetic()) || !clean.chars().any(|c| c.is_ascii_digit()) {
                continue;
            }
            if let Some((canon, tr)) = normalize_external_ref(clean) {
                if parse_ref(&canon).is_some_and(|p| p.chapter.is_some() && p.verse_start.is_some()) {
                    return Some((canon, tr));
                }
            }
        }
    }
    None
}

fn import_csv(
    content: &str,
    default_style: &str,
    default_tr: Option<&str>,
    warnings: &mut Vec<String>,
) -> (Vec<RawEntry>, usize) {
    let first_line = content.lines().next().unwrap_or("");
    let delim = if first_line.contains('\t') && !first_line.contains(',') { '\t' } else { ',' };
    let rows = parse_delimited_rows(content, delim);
    if rows.len() < 2 {
        return (Vec::new(), 0);
    }

    let headers: Vec<String> = rows[0]
        .iter()
        .map(|h| {
            let mut s = String::new();
            let mut last_us = false;
            for ch in h.trim().chars() {
                if ch.is_ascii_alphanumeric() {
                    s.push(ch.to_ascii_lowercase());
                    last_us = false;
                } else if !last_us && !s.is_empty() {
                    s.push('_');
                    last_us = true;
                }
            }
            s.trim_matches('_').to_string()
        })
        .collect();

    let col = |names: &[&str]| -> Option<usize> {
        headers.iter().position(|h| names.contains(&h.as_str()))
    };

    let c_ref = col(&[
        "ref",
        "reference",
        "anchor",
        "verse",
        "passage",
        "location",
        "scripture",
        "bible_reference",
        "passage_reference",
        "scripture_reference",
        "bible_ref",
    ]);
    let c_book_title = col(&["book_title", "title", "resource", "book"]);
    let c_kind = col(&["kind", "type", "artifact", "annotation_type", "entry_type"]);
    let c_note = col(&[
        "note",
        "notes",
        "note_text",
        "my_notes",
        "notes_text",
        "personal_note",
        "content",
        "body",
        "comment",
        "text",
    ]);
    let c_quote = col(&[
        "quote",
        "highlight",
        "highlight_text",
        "verse_text",
        "selected_text",
        "selection",
        "excerpt",
        "passage_text",
        "quoted_text",
        "scripture_text",
    ]);
    let c_style = col(&["style", "color", "colour", "highlight_color", "highlight_colour", "highlight_style", "marker"]);
    let tag_col_names = ["tags", "tag", "labels", "label", "notebook", "folder", "topic", "category", "categories", "collection"];
    let c_tag_cols: Vec<usize> = headers
        .iter()
        .enumerate()
        .filter(|(_, h)| tag_col_names.contains(&h.as_str()))
        .map(|(i, _)| i)
        .collect();
    let c_date = col(&[
        "date",
        "date_created",
        "created_date",
        "created",
        "created_at",
        "highlighted_date",
        "highlighted_at",
        "date_added",
        "updated",
        "updated_at",
        "date_modified",
        "modified_date",
        "timestamp",
    ]);
    let c_tr = col(&["tr", "translation", "version", "bible_version"]);
    let c_plan = col(&["plan", "reading_plan"]);
    let c_xref = col(&["xref", "xrefs", "cross_reference", "cross_references", "to", "target"]);
    let c_rel = col(&["rel", "relation", "relationship"]);
    let c_by = col(&["by", "author", "source"]);
    let c_verified = col(&["verified", "verified_by", "verifiedby"]);
    let c_verified_date = col(&["verified_date", "verifieddate", "verified_at"]);

    if c_ref.is_none() && c_book_title.is_none() && c_quote.is_none() && c_note.is_none() {
        warnings.push("CSV/TSV missing a recognized reference column (expected Reference, Ref, Anchor, Verse, or Passage).".into());
        return (Vec::new(), rows.len() - 1);
    }

    fn cell<'a>(row: &'a [String], idx: Option<usize>) -> &'a str {
        idx.and_then(|i| row.get(i)).map(|s| s.trim()).unwrap_or("")
    }

    let mut entries = Vec::new();
    let mut skipped = 0usize;

    for (r_idx, row) in rows.iter().enumerate().skip(1) {
        let raw_ref = cell(row, c_ref);
        let book_title = cell(row, c_book_title);
        let note_text = cell(row, c_note);
        let quote_text = cell(row, c_quote);

        let resolved_ref = normalize_external_ref(raw_ref)
            .or_else(|| extract_embedded_bible_ref(book_title))
            .or_else(|| extract_embedded_bible_ref(note_text))
            .or_else(|| extract_embedded_bible_ref(quote_text));

        let Some((canon_ref, ref_tr)) = resolved_ref else {
            skipped += 1;
            let sample = if !raw_ref.is_empty() { raw_ref } else { book_title };
            warnings.push(format!("Row {}: skipped unrecognized Bible reference '{sample}'.", r_idx + 1));
            continue;
        };

        let kind_raw = cell(row, c_kind).to_ascii_lowercase();
        let style_raw = cell(row, c_style);
        let mut tags = Vec::new();
        for &tc in &c_tag_cols {
            for t in parse_tags_str(cell(row, Some(tc))) {
                if !tags.contains(&t) {
                    tags.push(t);
                }
            }
        }
        let date = normalize_date(Some(cell(row, c_date)));
        let tr = normalize_tr_code(Some(cell(row, c_tr)))
            .or(ref_tr)
            .or_else(|| extract_tr_from_book_title(book_title))
            .or_else(|| default_tr.map(str::to_string));
        let plan_str = cell(row, c_plan);
        let plan = if plan_str.is_empty() { None } else { Some(plan_str.to_string()) };
        let xref_raw = cell(row, c_xref);
        let rel_raw = cell(row, c_rel).to_ascii_lowercase();
        let rel = if matches!(rel_raw.as_str(), "quotes" | "alludes" | "fulfills" | "parallel" | "contrasts" | "see") {
            rel_raw
        } else {
            "see".into()
        };
        let by_raw = cell(row, c_by);
        let by = if !by_raw.is_empty() && parse_actor(by_raw).is_some() {
            Some(by_raw.to_string())
        } else {
            None
        };
        let verified_raw = cell(row, c_verified);
        let verified_by = if !verified_raw.is_empty()
            && verified_raw.starts_with("human:")
            && parse_actor(verified_raw).is_some()
        {
            Some(verified_raw.to_string())
        } else {
            None
        };
        let verified_date = normalize_date(Some(cell(row, c_verified_date)));

        if kind_raw == "read" || (note_text.is_empty() && quote_text.is_empty() && style_raw.is_empty() && xref_raw.is_empty() && plan.is_some()) {
            if let Some(dt) = date {
                entries.push(RawEntry {
                    ref_str: canon_ref,
                    kind: "read",
                    style: None,
                    quote: None,
                    text: None,
                    to: None,
                    bidirectional: false,
                    rel: None,
                    date: Some(dt),
                    plan,
                    tr,
                    tags: Vec::new(),
                    by,
                    verified_by,
                    verified_date,
                });
            } else {
                skipped += 1;
            }
            continue;
        }

        let mut emitted = false;
        if !xref_raw.is_empty() {
            for target_raw in xref_raw.split(|c| c == ';' || c == ',') {
                let t_trimmed = target_raw.trim();
                let (bidir, t_ref_str) = if let Some(rest) = t_trimmed.strip_prefix("<->") {
                    (true, rest.trim())
                } else if let Some(rest) = t_trimmed.strip_prefix("↔") {
                    (true, rest.trim())
                } else if let Some(rest) = t_trimmed.strip_prefix("->") {
                    (false, rest.trim())
                } else if let Some(rest) = t_trimmed.strip_prefix("→") {
                    (false, rest.trim())
                } else {
                    (false, t_trimmed)
                };
                if let Some((to_ref, _)) = normalize_external_ref(t_ref_str) {
                    entries.push(RawEntry {
                        ref_str: canon_ref.clone(),
                        kind: "xref",
                        style: None,
                        quote: None,
                        text: None,
                        to: Some(to_ref),
                        bidirectional: bidir,
                        rel: Some(rel.clone()),
                        date: date.clone(),
                        plan: None,
                        tr: None,
                        tags: Vec::new(),
                        by: by.clone(),
                        verified_by: verified_by.clone(),
                        verified_date: verified_date.clone(),
                    });
                    emitted = true;
                }
            }
        }
        let is_bookmark = kind_raw == "bookmark" || kind_raw == "ribbon";
        if is_bookmark {
            let bm_tag = "#bookmark".to_string();
            if !tags.contains(&bm_tag) {
                tags.push(bm_tag);
            }
        }
        if !quote_text.is_empty()
            || !style_raw.is_empty()
            || kind_raw == "highlight"
            || kind_raw == "mark"
            || is_bookmark
        {
            let fallback_st = if is_bookmark && style_raw.is_empty() { "none" } else { default_style };
            entries.push(RawEntry {
                ref_str: canon_ref.clone(),
                kind: "mark",
                style: Some(map_color_to_style(Some(style_raw), fallback_st)),
                quote: if quote_text.is_empty() { None } else { Some(quote_text.to_string()) },
                text: None,
                to: None,
                bidirectional: false,
                rel: None,
                date: date.clone(),
                plan: None,
                tr: tr.clone(),
                tags: tags.clone(),
                by: by.clone(),
                verified_by: verified_by.clone(),
                verified_date: verified_date.clone(),
            });
            emitted = true;
        }
        if !note_text.is_empty() {
            let mut note_tags = tags.clone();
            for t in extract_inline_tags(note_text) {
                if !note_tags.contains(&t) {
                    note_tags.push(t);
                }
            }
            entries.push(RawEntry {
                ref_str: canon_ref.clone(),
                kind: "note",
                style: None,
                quote: None,
                text: Some(note_text.to_string()),
                to: None,
                bidirectional: false,
                rel: None,
                date: date.clone(),
                plan: None,
                tr: None,
                tags: note_tags,
                by: by.clone(),
                verified_by: verified_by.clone(),
                verified_date: verified_date.clone(),
            });
            emitted = true;
        }
        if !emitted {
            let fallback_style = if !tags.is_empty() { "none" } else { default_style };
            entries.push(RawEntry {
                ref_str: canon_ref,
                kind: "mark",
                style: Some(fallback_style.to_string()),
                quote: None,
                text: None,
                to: None,
                bidirectional: false,
                rel: None,
                date,
                plan: None,
                tr,
                tags,
                by,
                verified_by,
                verified_date,
            });
        }
    }

    (entries, skipped)
}

fn import_tsk(content: &str, min_votes: i64, warnings: &mut Vec<String>) -> (Vec<RawEntry>, usize) {
    let mut entries = Vec::new();
    let mut skipped = 0usize;

    for (idx, raw) in content.lines().enumerate() {
        let line = raw.trim();
        if line.is_empty() || line.starts_with('#') || line.to_ascii_lowercase().starts_with("from verse") {
            continue;
        }
        if line.contains('\t') {
            let parts: Vec<&str> = line.split('\t').collect();
            if parts.len() < 2 {
                skipped += 1;
                continue;
            }
            if parts.len() >= 3 {
                if let Ok(votes) = parts[2].trim().parse::<i64>() {
                    if votes < min_votes {
                        skipped += 1;
                        continue;
                    }
                }
            }
            match (normalize_external_ref(parts[0]), normalize_external_ref(parts[1])) {
                (Some((from, _)), Some((to, _))) => {
                    entries.push(RawEntry {
                        ref_str: from,
                        kind: "xref",
                        style: None,
                        quote: None,
                        text: None,
                        to: Some(to),
                        bidirectional: false,
                        rel: Some("see".into()),
                        date: None,
                        plan: None,
                        tr: None,
                        tags: Vec::new(),
                        by: None,
                        ..Default::default()
                    });
                }
                _ => {
                    skipped += 1;
                    warnings.push(format!("Line {}: skipped TSK pair '{} -> {}'.", idx + 1, parts[0], parts[1]));
                }
            }
        } else if line.contains("<->") || line.contains("->") {
            let bidir = line.contains("<->");
            let sep = if bidir { "<->" } else { "->" };
            if let Some((lhs, rhs)) = line.split_once(sep) {
                if let Some((from, _)) = normalize_external_ref(lhs) {
                    for seg in rhs.split(',') {
                        if let Some((to, _)) = normalize_external_ref(seg) {
                            entries.push(RawEntry {
                                ref_str: from.clone(),
                                kind: "xref",
                                style: None,
                                quote: None,
                                text: None,
                                to: Some(to),
                                bidirectional: bidir,
                                rel: Some("see".into()),
                                date: None,
                                plan: None,
                                tr: None,
                                tags: Vec::new(),
                                by: None,
                                ..Default::default()
                            });
                        } else {
                            skipped += 1;
                        }
                    }
                } else {
                    skipped += 1;
                }
            }
        }
    }

    (entries, skipped)
}

fn collapse_strictly_contiguous_plus(parts: &[String]) -> Option<String> {
    let mut parsed: Vec<_> = parts.iter().filter_map(|r| parse_ref(r)).collect();
    if parsed.len() != parts.len() || parsed.len() < 2 {
        return None;
    }
    let book = parsed[0].book.clone();
    let chapter = parsed[0].chapter?;
    if !parsed.iter().all(|p| p.book == book && p.chapter == Some(chapter) && p.end_chapter.unwrap_or(chapter) == chapter && p.verse_start.is_some()) {
        return None;
    }
    parsed.sort_by_key(|p| p.verse_start.unwrap_or(0));
    let first_v = parsed[0].verse_start?;
    let mut run_end = parsed[0].verse_end.or(parsed[0].verse_start)?;
    for p in &parsed[1..] {
        let vs = p.verse_start?;
        let ve = p.verse_end.or(p.verse_start)?;
        if vs > run_end + 1 {
            return None;
        }
        if ve > run_end {
            run_end = ve;
        }
    }
    let cand = if first_v == run_end {
        format!("{book}.{chapter}.{first_v}")
    } else {
        format!("{book}.{chapter}.{first_v}-{run_end}")
    };
    parse_ref(&cand).map(|p| p.canonical)
}

fn resolve_json_item_refs(item: &JsonVal) -> Vec<(String, Option<String>)> {
    let mut out = Vec::new();
    let push_candidate = |raw: &str, dest: &mut Vec<(String, Option<String>)>| {
        if raw.contains('+') {
            let parts: Vec<String> = raw
                .split('+')
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .collect();
            if let Some(collapsed) = collapse_strictly_contiguous_plus(&parts) {
                if let Some(res) = normalize_external_ref(&collapsed) {
                    dest.push(res);
                    return;
                }
            }
            for part in &parts {
                if let Some(res) = normalize_external_ref(part) {
                    if !dest.iter().any(|(r, _)| r == &res.0) {
                        dest.push(res);
                    }
                }
            }
            return;
        }
        if let Some(res) = normalize_external_ref(raw) {
            dest.push(res);
        }
    };

    if let Some(arr_refs) = item.get("references").and_then(JsonVal::as_arr) {
        let usfms: Vec<String> = arr_refs
            .iter()
            .filter_map(|r| {
                r.as_str()
                    .or_else(|| r.get("usfm").and_then(JsonVal::as_str))
                    .or_else(|| r.get("human").and_then(JsonVal::as_str))
                    .map(str::to_string)
            })
            .collect();
        if let Some(c) = collapse_contiguous_refs(&usfms) {
            push_candidate(&c, &mut out);
        } else {
            for u in &usfms {
                push_candidate(u, &mut out);
            }
        }
        if !out.is_empty() {
            return out;
        }
    }

    if let Some(passage_obj) = item.get("passage") {
        for k in ["passage_id", "usfm", "human_reference", "ref", "reference"] {
            if let Some(s) = passage_obj.get(k).and_then(JsonVal::as_str) {
                push_candidate(s, &mut out);
                if !out.is_empty() {
                    return out;
                }
            }
        }
    }

    for k in ["passage_id", "human_reference", "usfm", "ref", "reference", "anchor"] {
        if let Some(s) = item.get(k).and_then(JsonVal::as_str) {
            push_candidate(s, &mut out);
            if !out.is_empty() {
                return out;
            }
        }
    }
    out
}

fn collect_json_array(
    arr: &[JsonVal],
    fallback_kind: &str,
    default_style: &str,
    default_tr: Option<&str>,
    entries: &mut Vec<RawEntry>,
    skipped: &mut usize,
) {
    for item in arr {
        let resolved_refs = resolve_json_item_refs(item);
        if resolved_refs.is_empty() {
            *skipped += 1;
            continue;
        }

        let date = ["created_dt", "updated_dt", "created_at", "date", "created"]
            .iter()
            .find_map(|k| normalize_date(item.get(k).and_then(JsonVal::as_str)));
        let item_tr = ["version_abbreviation", "translation", "tr", "version"]
            .iter()
            .find_map(|k| normalize_tr_code(item.get(k).and_then(JsonVal::as_str)))
            .or_else(|| {
                item.get("passage").and_then(|p| {
                    ["version_abbreviation", "translation", "tr", "version"]
                        .iter()
                        .find_map(|k| normalize_tr_code(p.get(k).and_then(JsonVal::as_str)))
                })
            });
        let tags = {
            let mut t = parse_json_tags(item.get("tags").or_else(|| item.get("labels")));
            if let Some(nb) = item.get("notebook").and_then(JsonVal::as_str) {
                if let Some(nt) = normalize_tag(nb) {
                    if !t.contains(&nt) {
                        t.push(nt);
                    }
                }
            }
            t
        };
        let color = item
            .get("color")
            .or_else(|| item.get("style"))
            .or_else(|| item.get("highlight_color"))
            .or_else(|| item.get("highlightStyle"))
            .and_then(JsonVal::as_str);
        let quote = ["quote", "verse_text", "selected_text", "highlight"]
            .iter()
            .find_map(|k| item.get(k).and_then(JsonVal::as_str))
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let note_title = item
            .get("title")
            .and_then(JsonVal::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let raw_note_body = ["note", "content", "body", "text"]
            .iter()
            .find_map(|k| item.get(k).and_then(JsonVal::as_str))
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let note_text = match (note_title, raw_note_body) {
            (Some(t), Some(b)) if !b.starts_with(&t) => Some(format!("{t}\n{b}")),
            (Some(t), None) => Some(t),
            (_, b) => b,
        };
        let by = item
            .get("by")
            .and_then(JsonVal::as_str)
            .filter(|s| parse_actor(s).is_some())
            .map(str::to_string);

        let explicit_note = item.get("note").is_some() || item.get("content").is_some();
        for (canon_ref, ref_tr) in resolved_refs {
            let tr = item_tr
                .clone()
                .or(ref_tr)
                .or_else(|| default_tr.map(str::to_string));

            if fallback_kind == "mark" || color.is_some() || quote.is_some() {
                entries.push(RawEntry {
                    ref_str: canon_ref.clone(),
                    kind: "mark",
                    style: Some(map_color_to_style(color, default_style)),
                    quote: quote.clone(),
                    text: None,
                    to: None,
                    bidirectional: false,
                    rel: None,
                    date: date.clone(),
                    plan: None,
                    tr: tr.clone(),
                    tags: tags.clone(),
                    by: by.clone(),
                    ..Default::default()
                });
            }
            if let Some(nt) = note_text.as_ref() {
                if fallback_kind == "note" || (quote.is_none() && color.is_none()) || explicit_note {
                    let mut ntags = tags.clone();
                    ntags.extend(extract_inline_tags(nt));
                    entries.push(RawEntry {
                        ref_str: canon_ref.clone(),
                        kind: "note",
                        style: None,
                        quote: None,
                        text: Some(nt.clone()),
                        to: None,
                        bidirectional: false,
                        rel: None,
                        date: date.clone(),
                        plan: None,
                        tr: None,
                        tags: ntags,
                        by: by.clone(),
                        ..Default::default()
                    });
                }
            }
        }
    }
}

fn import_json(
    content: &str,
    default_style: &str,
    default_tr: Option<&str>,
    warnings: &mut Vec<String>,
) -> (Vec<RawEntry>, usize) {
    let root = match parse_json(content) {
        Ok(v) => v,
        Err(e) => {
            warnings.push(format!("Invalid JSON: {e}"));
            return (Vec::new(), 1);
        }
    };

    let mut entries = Vec::new();
    let mut skipped = 0usize;

    // Interleaf ParsedDocument IR JSON
    if let Some(arts) = root.get("artifacts").and_then(JsonVal::as_arr) {
        for a in arts {
            let kind = a.get("kind").and_then(JsonVal::as_str).unwrap_or("");
            let blame = a.get("blame");
            let blame_by = blame
                .and_then(|b| b.get("by"))
                .and_then(JsonVal::as_str)
                .map(str::to_string);
            let blame_date = normalize_date(blame.and_then(|b| b.get("date")).and_then(JsonVal::as_str));
            let blame_vb = blame
                .and_then(|b| b.get("verifiedBy"))
                .and_then(JsonVal::as_str)
                .filter(|s| s.starts_with("human:") && parse_actor(s).is_some())
                .map(str::to_string);
            let blame_vd = normalize_date(blame.and_then(|b| b.get("verifiedDate")).and_then(JsonVal::as_str));
            match kind {
                "mark" => {
                    if let Some(r) = a.get("ref").and_then(JsonVal::as_str) {
                        entries.push(RawEntry {
                            ref_str: r.to_string(),
                            kind: "mark",
                            style: Some(map_color_to_style(a.get("style").and_then(JsonVal::as_str), default_style)),
                            quote: a.get("quote").and_then(JsonVal::as_str).map(str::to_string),
                            text: None,
                            to: None,
                            bidirectional: false,
                            rel: None,
                            date: blame_date,
                            plan: None,
                            tr: normalize_tr_code(a.get("tr").and_then(JsonVal::as_str)).or_else(|| default_tr.map(str::to_string)),
                            tags: parse_json_tags(a.get("tags")),
                            by: blame_by,
                            verified_by: blame_vb,
                            verified_date: blame_vd,
                        });
                    } else {
                        skipped += 1;
                    }
                }
                "note" => {
                    if let (Some(r), Some(t)) = (
                        a.get("ref").and_then(JsonVal::as_str),
                        a.get("text").and_then(JsonVal::as_str),
                    ) {
                        entries.push(RawEntry {
                            ref_str: r.to_string(),
                            kind: "note",
                            style: None,
                            quote: None,
                            text: Some(t.to_string()),
                            to: None,
                            bidirectional: false,
                            rel: None,
                            date: blame_date,
                            plan: None,
                            tr: None,
                            tags: parse_json_tags(a.get("tags")),
                            by: blame_by,
                            verified_by: blame_vb,
                            verified_date: blame_vd,
                        });
                    } else {
                        skipped += 1;
                    }
                }
                "xref" => {
                    if let (Some(f), Some(t)) = (
                        a.get("from").and_then(JsonVal::as_str),
                        a.get("to").and_then(JsonVal::as_str),
                    ) {
                        entries.push(RawEntry {
                            ref_str: f.to_string(),
                            kind: "xref",
                            style: None,
                            quote: None,
                            text: None,
                            to: Some(t.to_string()),
                            bidirectional: a.get("bidirectional").and_then(JsonVal::as_bool).unwrap_or(false),
                            rel: a.get("rel").and_then(JsonVal::as_str).map(str::to_string),
                            date: blame_date,
                            plan: None,
                            tr: None,
                            tags: Vec::new(),
                            by: blame_by,
                            verified_by: blame_vb,
                            verified_date: blame_vd,
                        });
                    } else {
                        skipped += 1;
                    }
                }
                "read" => {
                    if let (Some(r), Some(d)) = (
                        a.get("ref").and_then(JsonVal::as_str),
                        a.get("date").and_then(JsonVal::as_str),
                    ) {
                        entries.push(RawEntry {
                            ref_str: r.to_string(),
                            kind: "read",
                            style: None,
                            quote: None,
                            text: None,
                            to: None,
                            bidirectional: false,
                            rel: None,
                            date: Some(d.to_string()),
                            plan: a.get("plan").and_then(JsonVal::as_str).map(str::to_string),
                            tr: normalize_tr_code(a.get("tr").and_then(JsonVal::as_str)).or_else(|| default_tr.map(str::to_string)),
                            tags: Vec::new(),
                            by: blame_by,
                            verified_by: blame_vb,
                            verified_date: blame_vd,
                        });
                    } else {
                        skipped += 1;
                    }
                }
                _ => skipped += 1,
            }
        }
        return (entries, skipped);
    }

    if let Some(arr) = root.as_arr() {
        collect_json_array(arr, "auto", default_style, default_tr, &mut entries, &mut skipped);
    } else {
        if let Some(arr) = root.get("highlights").and_then(JsonVal::as_arr) {
            collect_json_array(arr, "mark", default_style, default_tr, &mut entries, &mut skipped);
        }
        if let Some(arr) = root.get("notes").and_then(JsonVal::as_arr) {
            collect_json_array(arr, "note", default_style, default_tr, &mut entries, &mut skipped);
        }
        if let Some(arr) = root.get("bookmarks").and_then(JsonVal::as_arr) {
            collect_json_array(arr, "mark", default_style, default_tr, &mut entries, &mut skipped);
        }
        if let Some(arr) = root.get("items").and_then(JsonVal::as_arr) {
            collect_json_array(arr, "auto", default_style, default_tr, &mut entries, &mut skipped);
        }
        if entries.is_empty() {
            if let Some(arr) = root.get("data").and_then(JsonVal::as_arr) {
                collect_json_array(arr, "auto", default_style, default_tr, &mut entries, &mut skipped);
            }
        }
        if let Some(results) = root.get("results").and_then(JsonVal::as_arr) {
            for book in results {
                if let Some(hls) = book.get("highlights").and_then(JsonVal::as_arr) {
                    collect_json_array(hls, "auto", default_style, default_tr, &mut entries, &mut skipped);
                }
            }
        }
    }

    (entries, skipped)
}

fn is_book_prefix(word: &str) -> bool {
    let low = word.trim_matches(|c| c == '[' || c == ']' || c == '*').to_ascii_lowercase();
    if matches!(low.as_str(), "1" | "2" | "3") {
        return true;
    }
    BOOKS.iter().any(|b| {
        b.code.eq_ignore_ascii_case(&low)
            || b.name.split_whitespace().next().is_some_and(|w| w.eq_ignore_ascii_case(&low))
            || b.aliases.iter().any(|a| a.split_whitespace().next() == Some(low.as_str()))
    })
}

fn try_extract_ref_line(trimmed: &str) -> Option<(String, Option<String>, String)> {
    if trimmed.is_empty() {
        return None;
    }
    // Markdown heading (`## Romans 8:1-2`, `### [Romans 8:1–2](https://route.bible/rom.8.1-2)`, or `## Romans 8:1 — Title`)
    if trimmed.starts_with('#') && trimmed.trim_start_matches('#').starts_with(' ') {
        let heading = strip_md_link_or_wikilink(trimmed.trim_start_matches('#').trim());
        for sep in [" — ", " – ", " - "] {
            if let Some((lhs, rhs)) = heading.split_once(sep) {
                let lhs_clean = strip_md_link_or_wikilink(lhs);
                if let Some((r, tr)) = normalize_external_ref(lhs_clean) {
                    return Some((r, tr, rhs.trim().to_string()));
                }
            }
        }
        return normalize_external_ref(heading).map(|(r, tr)| (r, tr, String::new()));
    }

    // Explicit Logos / YouVersion label (`Bible: Romans 8:1-2`, `Anchor: ROM.8.1`)
    let low = trimmed.to_ascii_lowercase();
    for pfx in ["bible:", "anchor:", "reference:", "passage:"] {
        if low.starts_with(pfx) {
            let rest = trimmed[pfx.len()..].trim();
            return normalize_external_ref(rest).map(|(r, tr)| (r, tr, String::new()));
        }
    }

    // Standalone reference line (`Romans 8:1 ESV`, `Ps 23:1-3`, `ROM.8.1: note text`)
    let first_word = trimmed.split(|c: char| c.is_whitespace() || c == '.' || c == ':').next().unwrap_or("");
    if is_book_prefix(first_word) {
        if let Some((r, tr)) = normalize_external_ref(trimmed) {
            return Some((r, tr, String::new()));
        }
        for sep in [" — ", " – ", ": ", " - "] {
            if let Some((lhs, rhs)) = trimmed.split_once(sep) {
                if let Some((r, tr)) = normalize_external_ref(lhs) {
                    return Some((r, tr, rhs.trim().to_string()));
                }
            }
        }
    }
    None
}

/// Unwraps auto-linked `[Ref](https://route.bible/...)` back to plain `Ref` on `.md -> .leaf`
/// round-trip while leaving any non-route.bible Markdown links untouched.
fn unlinkify_route_bible_md(text: &str) -> String {
    if !text.contains("https://route.bible/") {
        return text.to_string();
    }
    let mut out = String::with_capacity(text.len());
    let mut i = 0usize;
    let bytes = text.as_bytes();
    while i < bytes.len() {
        if bytes[i] == b'[' {
            if let Some(rel_mid) = text[i + 1..].find("](https://route.bible/") {
                let label = &text[i + 1..i + 1 + rel_mid];
                if !label.contains('\n') && !label.contains('[') && !label.contains(']') {
                    let url_start = i + 1 + rel_mid + 2;
                    if let Some(rel_end) = text[url_start..].find(')') {
                        let url_body = &text[url_start..url_start + rel_end];
                        if !url_body.contains('\n') && !url_body.chars().any(char::is_whitespace) {
                            out.push_str(label);
                            i = url_start + rel_end + 1;
                            continue;
                        }
                    }
                }
            }
        }
        let step = text[i..].chars().next().map(char::len_utf8).unwrap_or(1);
        out.push_str(&text[i..i + step]);
        i += step;
    }
    out
}

fn strip_md_link_or_wikilink(raw: &str) -> &str {
    let s = raw.trim();
    if let Some(inner) = s.strip_prefix("[[").and_then(|x| x.strip_suffix("]]")) {
        return inner.split('|').next().unwrap_or(inner).trim();
    }
    if let Some(rest) = s.strip_prefix('[') {
        if let Some((label, after)) = rest.split_once("](") {
            if after.ends_with(')') {
                return label.trim();
            }
        }
    }
    s
}

fn extract_md_tags(s: &str) -> Vec<String> {
    let mut tags = Vec::new();
    for tok in s.split(|c: char| c.is_whitespace() || c == ',' || c == ';' || c == '·') {
        let clean = tok.trim_matches(|c: char| c == '`' || c == '*' || c == '(' || c == ')');
        if clean.starts_with('#') {
            if let Some(nt) = normalize_tag(clean) {
                if !tags.contains(&nt) {
                    tags.push(nt);
                }
            }
        }
    }
    tags
}

fn parse_md_provenance_piece(
    raw: &str,
    by: &mut Option<String>,
    verified_by: &mut Option<String>,
    verified_date: &mut Option<String>,
) -> bool {
    let piece = raw.trim().trim_matches('`').trim();
    if piece.is_empty() {
        return false;
    }
    if piece.eq_ignore_ascii_case("proposed") {
        return true;
    }
    if let Some(rest) = piece.strip_prefix("verified ") {
        let rest_trim = rest.trim();
        // 1. Canonical/quoted wire form: `verified human:"Dylan Shade" 2026-12-20` or `verified human:dylan 2026-12-20`
        if let Some((who, rem)) = parse_actor_wire_prefix(rest_trim) {
            if parse_actor(&who).is_some() {
                if rem.is_empty() {
                    *verified_by = Some(who.into_owned());
                    return true;
                }
                if let Some(nd) = normalize_date(Some(rem)) {
                    *verified_by = Some(who.into_owned());
                    *verified_date = Some(nd);
                    return true;
                }
            }
        }
        // 2. Decoded multi-word Markdown export form: `verified human:Dylan Shade 2026-12-20` or `verified human:Dylan Shade`
        if let Some((head, tail)) = rest_trim.rsplit_once(char::is_whitespace) {
            if let Some(nd) = normalize_date(Some(tail.trim())) {
                let dec = decode_actor_wire_full(head);
                if parse_actor(&dec).is_some() {
                    *verified_by = Some(dec.into_owned());
                    *verified_date = Some(nd);
                    return true;
                }
            }
        }
        let dec = decode_actor_wire_full(rest_trim);
        if parse_actor(&dec).is_some() {
            *verified_by = Some(dec.into_owned());
            return true;
        }
        return false;
    }
    let dec = decode_actor_wire_full(piece);
    if parse_actor(&dec).is_some() {
        *by = Some(dec.into_owned());
        return true;
    }
    false
}

#[derive(Default)]
struct ParsedMdMeta {
    rel: Option<String>,
    plan: Option<String>,
    tr: Option<String>,
    tags: Vec<String>,
    by: Option<String>,
    verified_by: Option<String>,
    verified_date: Option<String>,
    date: Option<String>,
    all_recognized: bool,
}

fn parse_md_meta_pieces(raw: &str) -> ParsedMdMeta {
    let mut out = ParsedMdMeta {
        all_recognized: true,
        ..Default::default()
    };
    let mut any = false;
    for seg in raw.split('·') {
        let piece = seg.trim();
        if piece.is_empty() {
            continue;
        }
        any = true;
        if let Some(rest) = piece.strip_prefix("plan \"") {
            if let Some((p, _)) = rest.split_once('"') {
                out.plan = Some(p.to_string());
                continue;
            }
        }
        if matches!(
            piece,
            "quotes" | "alludes" | "fulfills" | "parallel" | "contrasts" | "see"
        ) {
            out.rel = Some(piece.to_string());
            continue;
        }
        if parse_md_provenance_piece(piece, &mut out.by, &mut out.verified_by, &mut out.verified_date)
        {
            continue;
        }
        if let Some(dt) = normalize_date(Some(piece)) {
            out.date = Some(dt);
            continue;
        }
        // Check if every whitespace token in this piece is a tag (`#tag` or `` `#tag` ``)
        let toks: Vec<&str> = piece.split_whitespace().collect();
        if !toks.is_empty()
            && toks.iter().all(|t| {
                let c = t.trim_matches('`');
                c.starts_with('#') && normalize_tag(c).is_some()
            })
        {
            for t in toks {
                if let Some(nt) = normalize_tag(t.trim_matches('`')) {
                    if !out.tags.contains(&nt) {
                        out.tags.push(nt);
                    }
                }
            }
            continue;
        }
        // Optional translation code like `BSB`, `ESV`, `KJV`
        let clean = piece.trim_matches(|c| c == '(' || c == ')' || c == '`');
        if (2..=12).contains(&clean.len())
            && clean.chars().all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '-' || c == '_')
            && clean.chars().any(|c| c.is_ascii_uppercase())
        {
            out.tr = Some(clean.to_string());
            continue;
        }
        out.all_recognized = false;
    }
    if !any {
        out.all_recognized = false;
    }
    out
}

fn split_trailing_italic_meta(raw: &str) -> (&str, Option<&str>) {
    let trimmed = raw.trim();
    if let Some(inner_start) = trimmed.rfind("*(") {
        if trimmed.ends_with(")*") && inner_start + 2 <= trimmed.len() - 2 {
            let before = trimmed[..inner_start].trim();
            let meta = trimmed[inner_start + 2..trimmed.len() - 2].trim();
            return (before, Some(meta));
        }
    }
    (trimmed, None)
}

/// Recognizes a standalone note metadata footer line such as:
/// `` `#route-bible` ``, `#route-bible #grace`, `*(human:other)*`, or
/// `` `#justification` · *(ai:claude · verified human:dylan 2026-12-16)* ``.
fn parse_md_note_footer(
    trimmed: &str,
) -> Option<(
    Vec<String>,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
)> {
    if trimmed.is_empty() {
        return None;
    }
    let mut tags: Vec<String> = Vec::new();
    let mut by: Option<String> = None;
    let mut verified_by: Option<String> = None;
    let mut verified_date: Option<String> = None;
    let mut date: Option<String> = None;
    let mut saw_any = false;

    // Split top-level ` · ` segments WITHOUT splitting inside `*(...)*`
    let mut segments: Vec<&str> = Vec::new();
    let mut in_paren = false;
    let mut start = 0usize;
    let bytes = trimmed.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() {
        if trimmed[i..].starts_with("*(") {
            in_paren = true;
            i += 2;
            continue;
        }
        if in_paren && trimmed[i..].starts_with(")*") {
            in_paren = false;
            i += 2;
            continue;
        }
        if !in_paren && trimmed[i..].starts_with('·') {
            segments.push(trimmed[start..i].trim());
            i += '·'.len_utf8();
            start = i;
            continue;
        }
        let ch_len = trimmed[i..].chars().next().map(char::len_utf8).unwrap_or(1);
        i += ch_len;
    }
    segments.push(trimmed[start..].trim());

    for seg in segments {
        if seg.is_empty() {
            return None;
        }
        if let Some(inner) = seg.strip_prefix("*(").and_then(|s| s.strip_suffix(")*")) {
            let mut inner_any = false;
            for piece in inner.split('·').map(str::trim).filter(|p| !p.is_empty()) {
                inner_any = true;
                if parse_md_provenance_piece(piece, &mut by, &mut verified_by, &mut verified_date) {
                    continue;
                }
                if let Some(dt) = normalize_date(Some(piece)) {
                    date = Some(dt);
                    continue;
                }
                return None;
            }
            if !inner_any {
                return None;
            }
            saw_any = true;
        } else {
            let toks: Vec<&str> = seg.split_whitespace().collect();
            if toks.is_empty() {
                return None;
            }
            for tok in toks {
                let clean = tok.trim_matches('`');
                if !clean.starts_with('#') {
                    return None;
                }
                let nt = normalize_tag(clean)?;
                if !tags.contains(&nt) {
                    tags.push(nt);
                }
            }
            saw_any = true;
        }
    }

    if saw_any && (!tags.is_empty() || by.is_some() || date.is_some()) {
        Some((tags, by, verified_by, verified_date, date))
    } else {
        None
    }
}

fn parse_md_highlight_spec(
    raw: &str,
    default_style: &str,
) -> (
    String,
    Option<String>,
    Vec<String>,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
) {
    let (raw_head, trailing_meta) = split_trailing_italic_meta(raw.trim());
    let head = raw_head.trim_matches('*').trim();

    // Format A: `blue · BSB · `#justification` · ai:claude · verified human:dylan 2026-12-16 · 2025-09-02`
    // Format B: `blue` with trailing `*(BSB · `#justification` · human:other · 2025-09-02)*`
    // Format C (legacy): `blue (BSB) #justification` with optional `*(human:other)*`
    let mut style = default_style.to_string();
    let mut tr: Option<String> = None;
    let mut tags: Vec<String> = Vec::new();
    let mut by: Option<String> = None;
    let mut verified_by: Option<String> = None;
    let mut verified_date: Option<String> = None;
    let mut date: Option<String> = None;

    if head.contains('·') {
        let mut parts = head.split('·');
        if let Some(first) = parts.next() {
            let tok = first.trim().split_whitespace().next().unwrap_or("");
            if !tok.is_empty() {
                style = map_color_to_style(Some(tok), default_style);
            }
        }
        let rest: String = parts.collect::<Vec<_>>().join(" · ");
        let parsed = parse_md_meta_pieces(&rest);
        tr = parsed.tr;
        tags.extend(parsed.tags);
        by = parsed.by;
        verified_by = parsed.verified_by;
        verified_date = parsed.verified_date;
        date = parsed.date;
    } else {
        let first_tok = head.split_whitespace().next().unwrap_or(head);
        if !first_tok.is_empty() {
            style = map_color_to_style(Some(first_tok), default_style);
        }
        if let (Some(lp), Some(rp)) = (head.find('('), head.find(')')) {
            if rp > lp + 1 {
                let code = head[lp + 1..rp].trim();
                if (2..=12).contains(&code.len())
                    && code
                        .chars()
                        .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
                {
                    tr = Some(code.to_ascii_uppercase());
                }
            }
        }
        tags.extend(extract_md_tags(head));
    }

    if let Some(mp) = trailing_meta {
        let mut pieces = mp.split('·').map(str::trim).filter(|p| !p.is_empty());
        let rest_owned: String;
        let meta_to_parse = if head.is_empty() {
            // Form: `- ==Highlight== *(blue · BSB · `#justification` · human:other · 2025-09-02)*`
            if let Some(first_color) = pieces.next() {
                style = map_color_to_style(Some(first_color), default_style);
            }
            rest_owned = pieces.collect::<Vec<_>>().join(" · ");
            rest_owned.as_str()
        } else {
            mp
        };
        let parsed = parse_md_meta_pieces(meta_to_parse);
        if parsed.tr.is_some() {
            tr = parsed.tr;
        }
        for t in parsed.tags {
            if !tags.contains(&t) {
                tags.push(t);
            }
        }
        if parsed.by.is_some() {
            by = parsed.by;
        }
        if parsed.verified_by.is_some() {
            verified_by = parsed.verified_by;
        }
        if parsed.verified_date.is_some() {
            verified_date = parsed.verified_date;
        }
        if parsed.date.is_some() {
            date = parsed.date;
        }
    }

    (style, tr, tags, by, verified_by, verified_date, date)
}

fn try_parse_plain_xref_line(trimmed: &str) -> Option<(bool, Vec<String>)> {
    let mut s = trimmed.trim();
    if let Some(rest) = s.strip_prefix("- ").or_else(|| s.strip_prefix("* ")) {
        s = rest.trim();
    }
    if s.is_empty() {
        return None;
    }

    let mut bidir = false;
    let rest = if let Some(r) = s.strip_prefix("<->").or_else(|| s.strip_prefix("↔")) {
        bidir = true;
        r.trim()
    } else if let Some(r) = s.strip_prefix("->").or_else(|| s.strip_prefix("→")) {
        r.trim()
    } else {
        let low = s.to_ascii_lowercase();
        let mut matched: Option<&str> = None;
        for cue in ["see also", "compare", "comp.", "xref", "cf.", "cf", "see"] {
            if low.starts_with(cue) {
                let after = &s[cue.len()..];
                if after.is_empty() {
                    return None;
                }
                let next_ch = after.chars().next().unwrap();
                let valid_sep = if cue.ends_with('.') {
                    next_ch.is_whitespace() || next_ch == ':'
                } else {
                    next_ch.is_whitespace() || next_ch == ':' || next_ch == '-' || next_ch == '<' || next_ch == '→' || next_ch == '↔'
                };
                if valid_sep {
                    let mut r = after.trim_start();
                    if let Some(stripped) = r.strip_prefix(':') {
                        r = stripped.trim_start();
                    }
                    if let Some(stripped) = r.strip_prefix("<->").or_else(|| r.strip_prefix("↔")) {
                        bidir = true;
                        r = stripped.trim_start();
                    } else if let Some(stripped) = r.strip_prefix("->").or_else(|| r.strip_prefix("→")) {
                        r = stripped.trim_start();
                    }
                    matched = Some(r.trim());
                    break;
                }
            }
        }
        matched?
    };

    if rest.is_empty() {
        return None;
    }

    let mut targets = Vec::new();
    let mut last_book_chap: Option<(String, u16)> = None;
    for raw_seg in rest.trim_end_matches(';').split(|c| c == ',' || c == ';') {
        let clean = strip_md_link_or_wikilink(raw_seg)
            .trim()
            .trim_end_matches('.')
            .trim();
        if clean.is_empty() {
            return None;
        }
        if let Some((to_ref, _)) = normalize_external_ref(clean) {
            let parsed = parse_ref(&to_ref)?;
            let chap = parsed.chapter?;
            last_book_chap = Some((parsed.book, chap));
            targets.push(to_ref);
        } else if let Some((ref bk, chap)) = last_book_chap {
            if clean.chars().all(|c| c.is_ascii_digit() || c == '-' || c == '–')
                && clean.chars().any(|c| c.is_ascii_digit())
            {
                let qualified = format!("{bk}.{chap}.{}", clean.replace('–', "-"));
                let parsed = parse_ref(&qualified)?;
                targets.push(parsed.canonical);
            } else {
                return None;
            }
        } else {
            return None;
        }
    }

    if targets.is_empty() {
        None
    } else {
        Some((bidir, targets))
    }
}

fn push_md_xref_group(
    raw: &str,
    active_ref: &str,
    current_date: &Option<String>,
    entries: &mut Vec<RawEntry>,
) {
    let mut s = raw.trim();
    if let Some(rest) = s.strip_prefix("- ").or_else(|| s.strip_prefix("* ")) {
        s = rest.trim();
    }
    if s.is_empty() {
        return;
    }
    // Support inline multiple arrow groups separated by ` · → ` or ` · ↔ `
    let mut chunks: Vec<&str> = Vec::new();
    let mut start = 0usize;
    let mut i = 0usize;
    while i < s.len() {
        if s[i..].starts_with(" · → ") || s[i..].starts_with(" · ↔ ") {
            chunks.push(s[start..i].trim());
            let sep_prefix = " · ".len();
            i += sep_prefix;
            start = i;
            continue;
        }
        let ch_len = s[i..].chars().next().map(char::len_utf8).unwrap_or(1);
        i += ch_len;
    }
    chunks.push(s[start..].trim());

    for chunk in chunks {
        let (mut bidir, rest) = if let Some(r) = chunk.strip_prefix("↔") {
            (true, r.trim())
        } else if let Some(r) = chunk.strip_prefix("<->") {
            (true, r.trim())
        } else if let Some(r) = chunk.strip_prefix("→") {
            (false, r.trim())
        } else if let Some(r) = chunk.strip_prefix("->") {
            (false, r.trim())
        } else {
            (false, chunk)
        };
        let (targets_part, meta_part) = split_trailing_italic_meta(rest);
        let mut rel = "see".to_string();
        let mut by_override: Option<String> = None;
        let mut verified_by: Option<String> = None;
        let mut verified_date: Option<String> = None;
        let mut xref_date: Option<String> = None;
        if let Some(mp) = meta_part {
            let parsed = parse_md_meta_pieces(mp);
            if let Some(r) = parsed.rel {
                rel = r;
            }
            by_override = parsed.by;
            verified_by = parsed.verified_by;
            verified_date = parsed.verified_date;
            xref_date = parsed.date;
        }
        // Legacy fallback if arrow was placed inside targets_part
        let targets_clean = if let Some(r) = targets_part.strip_prefix("↔") {
            bidir = true;
            r.trim()
        } else {
            targets_part
        };
        for seg in targets_clean.split(|c| c == ',' || c == ';') {
            let clean_seg = strip_md_link_or_wikilink(seg);
            if let Some((to_ref, _)) = normalize_external_ref(clean_seg) {
                entries.push(RawEntry {
                    ref_str: active_ref.to_string(),
                    kind: "xref",
                    to: Some(to_ref),
                    bidirectional: bidir,
                    rel: Some(rel.clone()),
                    date: xref_date.clone().or_else(|| current_date.clone()),
                    by: by_override.clone(),
                    verified_by: verified_by.clone(),
                    verified_date: verified_date.clone(),
                    ..Default::default()
                });
            }
        }
    }
}

fn push_md_read_group(
    raw: &str,
    active_ref: &str,
    current_tr: &Option<String>,
    entries: &mut Vec<RawEntry>,
) {
    let mut s = raw.trim();
    if let Some(rest) = s.strip_prefix("- ").or_else(|| s.strip_prefix("* ")) {
        s = rest.trim();
    }
    if s.is_empty() {
        return;
    }
    let (dates_part, meta_part) = split_trailing_italic_meta(s);
    let mut plan: Option<String> = None;
    let mut tr = current_tr.clone();
    let mut tags: Vec<String> = Vec::new();
    let mut by_override: Option<String> = None;
    let mut verified_by: Option<String> = None;
    let mut verified_date: Option<String> = None;
    if let Some(mp) = meta_part {
        let parsed = parse_md_meta_pieces(mp);
        plan = parsed.plan;
        if parsed.tr.is_some() {
            tr = parsed.tr;
        }
        tags = parsed.tags;
        by_override = parsed.by;
        verified_by = parsed.verified_by;
        verified_date = parsed.verified_date;
    }
    for seg in dates_part.split(|c| c == ',' || c == ';') {
        if let Some(dt) = normalize_date(Some(seg)) {
            entries.push(RawEntry {
                ref_str: active_ref.to_string(),
                kind: "read",
                date: Some(dt),
                plan: plan.clone(),
                tr: tr.clone(),
                tags: tags.clone(),
                by: by_override.clone(),
                verified_by: verified_by.clone(),
                verified_date: verified_date.clone(),
                ..Default::default()
            });
        }
    }
}

fn parse_md_rule_line(trimmed: &str) -> Option<RawRule> {
    let rest = trimmed
        .strip_prefix("- ")
        .or_else(|| trimmed.strip_prefix("* "))?
        .trim();
    let after_open = rest.strip_prefix("**")?;
    let (name_raw, after_name) = after_open.split_once("**")?;
    let name = unlinkify_route_bible_md(name_raw.trim());
    if name.is_empty() {
        return None;
    }
    let colon_idx = after_name
        .find(": `")
        .or_else(|| after_name.rfind(':'))?;
    let (before_colon, after_colon) = (&after_name[..colon_idx], &after_name[colon_idx + 1..]);
    let mut by: Option<String> = None;
    let mut verified_by: Option<String> = None;
    let mut verified_date: Option<String> = None;
    let mut date: Option<String> = None;
    if let Some(mp) = split_trailing_italic_meta(before_colon).1 {
        let parsed = parse_md_meta_pieces(mp);
        by = parsed.by;
        verified_by = parsed.verified_by;
        verified_date = parsed.verified_date;
        date = parsed.date;
    }

    let body = after_colon.trim();
    let where_start = body.find("`where ")?;
    let after_where = &body[where_start + 7..];
    let where_end = after_where.find('`')?;
    let where_expr = after_where[..where_end].trim().to_string();
    if where_expr.is_empty() {
        return None;
    }

    let mut style: Option<String> = None;
    let mut mark_tags: Vec<String> = Vec::new();
    let mut apply_tags: Vec<String> = Vec::new();
    let tail = &after_where[where_end + 1..];
    for clause in tail.split(|c| c == '→').flat_map(|s| s.split("->")) {
        let c = clause.trim();
        if let Some(st) = c.strip_prefix("mark ") {
            let mut toks = st.split_whitespace();
            if let Some(first) = toks.next() {
                let clean = first.trim_matches('`').trim();
                if !clean.is_empty() {
                    style = Some(clean.to_string());
                }
            }
            let rest_str: String = toks.collect::<Vec<_>>().join(" ");
            for t in extract_md_tags(&rest_str) {
                if !mark_tags.contains(&t) {
                    mark_tags.push(t);
                }
            }
        } else if let Some(tg) = c.strip_prefix("tag ") {
            for t in extract_md_tags(tg) {
                if !apply_tags.contains(&t) {
                    apply_tags.push(t);
                }
            }
        }
    }

    Some(RawRule {
        name,
        where_expr,
        style,
        mark_tags,
        apply_tags,
        by,
        verified_by,
        verified_date,
        date,
    })
}

fn try_extract_ref_line_with_book(
    trimmed: &str,
    current_book: Option<&str>,
) -> Option<(String, Option<String>, String)> {
    if let Some(found) = try_extract_ref_line(trimmed) {
        return Some(found);
    }
    // Support relative headings under a `## Book` header, e.g., `### 21:21` or `### 8:1–2`
    if let Some(bk) = current_book {
        if trimmed.starts_with("###") && trimmed.trim_start_matches('#').starts_with(' ') {
            let heading = trimmed.trim_start_matches('#').trim();
            if heading.chars().next().is_some_and(|c| c.is_ascii_digit()) {
                let qualified = format!("{bk} {heading}");
                if let Some((r, tr)) = normalize_external_ref(&qualified) {
                    return Some((r, tr, String::new()));
                }
            }
        }
    }
    None
}

fn import_markdown_or_text(
    content: &str,
    default_style: &str,
    default_tr: Option<&str>,
    default_title: Option<&str>,
    warnings: &mut Vec<String>,
) -> (Vec<RawEntry>, usize, MarkdownDocMeta) {
    let lines: Vec<&str> = content.lines().collect();
    let mut entries = Vec::new();
    let mut skipped = 0usize;
    let mut meta = MarkdownDocMeta::default();

    let mut doc_tags = Vec::new();
    let mut is_generated = false;
    let mut start_idx = 0usize;

    if lines.first().is_some_and(|l| l.trim() == "---") {
        for (i, line) in lines.iter().enumerate().skip(1) {
            let t = line.trim();
            if t == "---" {
                start_idx = i + 1;
                break;
            }
            let low = t.to_ascii_lowercase();
            if low.starts_with("title:") {
                if let Some((_, val)) = t.split_once(':') {
                    let clean = val.trim().trim_matches('"').trim_matches('\'').trim();
                    if !clean.is_empty() {
                        meta.title = Some(clean.to_string());
                    }
                }
            } else if low.starts_with("by:") {
                if let Some((_, val)) = t.split_once(':') {
                    let clean = val.trim().trim_matches('"').trim_matches('\'').trim();
                    if parse_actor(clean).is_some() {
                        meta.by = Some(clean.to_string());
                    }
                }
            } else if low.starts_with("v11n:") {
                if let Some((_, val)) = t.split_once(':') {
                    let clean = val.trim().to_ascii_lowercase();
                    if matches!(clean.as_str(), "eng" | "org") {
                        meta.v11n = Some(clean);
                    }
                }
            } else if low.starts_with("tags:") || low.starts_with("tag:") {
                if let Some((_, val)) = t.split_once(':') {
                    let clean = val.trim().trim_start_matches('[').trim_end_matches(']');
                    doc_tags.extend(parse_tags_str(clean));
                }
            } else if low.starts_with("date:") || low.starts_with("created:") {
                if let Some((_, val)) = t.split_once(':') {
                    meta.date = normalize_date(Some(val)).or(meta.date);
                }
            } else if low.starts_with("interleaf-generated:") {
                if let Some((_, val)) = t.split_once(':') {
                    if val.trim().eq_ignore_ascii_case("true") {
                        is_generated = true;
                    }
                }
            }
        }
    }

    if meta.title.is_none() {
        meta.title = default_title.map(str::to_string);
    }
    let frontmatter_or_default_title = meta.title.clone();

    // Do not stamp frontmatter union `tags:` from generated Interleaf vault files onto every verse
    if is_generated {
        doc_tags.clear();
    }

    #[derive(PartialEq, Eq)]
    enum SectionMode {
        Passages,
        Contents,
        Chains,
        Rules,
        IgnoredSummary,
    }
    #[derive(PartialEq, Eq)]
    enum ListMode {
        None,
        Xrefs,
        Reads,
    }

    let mut section_mode = SectionMode::Passages;
    let mut list_mode = ListMode::None;
    let mut in_toc_details = false;
    let mut in_toc_callout = false;
    let mut current_book: Option<String> = None;
    let mut current_ref: Option<String> = None;
    let mut current_tr: Option<String> = default_tr.map(str::to_string);
    let mut current_date: Option<String> = meta.date.clone();
    let mut current_style: Option<String> = None;
    let mut current_tags: Vec<String> = doc_tags.clone();
    let mut note_buf: Vec<String> = Vec::new();
    let mut last_mark_idx: Option<usize> = None;

    // Pending chain state under `## Chains`
    let mut pending_chain: Option<(
        String,
        String,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<String>,
    )> = None;

    let flush_note_with = |cur_ref: &Option<String>,
                           cur_tr: &Option<String>,
                           cur_date: &Option<String>,
                           cur_style: &mut Option<String>,
                           cur_tags: &[String],
                           buf: &mut Vec<String>,
                           extra_tags: Vec<String>,
                           by_override: Option<String>,
                           verified_by: Option<String>,
                           verified_date: Option<String>,
                           out: &mut Vec<RawEntry>| {
        while buf.first().is_some_and(|l| l.trim().is_empty()) {
            buf.remove(0);
        }
        while buf.last().is_some_and(|l| l.trim().is_empty()) {
            buf.pop();
        }
        if let Some(r) = cur_ref {
            if !buf.is_empty() {
                let mut text = unlinkify_route_bible_md(&buf.join("\n"));
                let mut note_by = by_override;
                let mut note_vb = verified_by;
                let mut note_vd = verified_date;

                // Strip legacy inline trailing provenance `*(human:other · 2025-09-02)*` on single-line notes
                let mut note_date = cur_date.clone();
                if note_by.is_none() {
                    let (before, maybe_meta) = split_trailing_italic_meta(&text);
                    if let Some(mp) = maybe_meta {
                        let mut pb = None;
                        let mut pvb = None;
                        let mut pvd = None;
                        let mut pdate = None;
                        let pieces: Vec<&str> = mp
                            .split('·')
                            .map(str::trim)
                            .filter(|p| !p.is_empty())
                            .collect();
                        if !pieces.is_empty()
                            && pieces.iter().all(|p| {
                                if parse_md_provenance_piece(p, &mut pb, &mut pvb, &mut pvd) {
                                    true
                                } else if let Some(dt) = normalize_date(Some(p)) {
                                    pdate = Some(dt);
                                    true
                                } else {
                                    false
                                }
                            })
                            && (pb.is_some() || pdate.is_some())
                        {
                            text = before.to_string();
                            note_by = pb;
                            note_vb = pvb;
                            note_vd = pvd;
                            if pdate.is_some() {
                                note_date = pdate;
                            }
                        }
                    }
                }

                let mut tags = cur_tags.to_vec();
                for t in extra_tags {
                    if !tags.contains(&t) {
                        tags.push(t);
                    }
                }
                for t in extract_inline_tags(&text) {
                    if !tags.contains(&t) {
                        tags.push(t);
                    }
                }
                out.push(RawEntry {
                    ref_str: r.clone(),
                    kind: "note",
                    text: Some(text),
                    date: note_date,
                    tags,
                    by: note_by,
                    verified_by: note_vb,
                    verified_date: note_vd,
                    ..Default::default()
                });
            } else if let Some(st) = cur_style.as_ref() {
                out.push(RawEntry {
                    ref_str: r.clone(),
                    kind: "mark",
                    style: Some(st.clone()),
                    date: cur_date.clone(),
                    tr: cur_tr.clone(),
                    tags: cur_tags.to_vec(),
                    ..Default::default()
                });
            }
        }
        buf.clear();
        *cur_style = None;
    };

    for raw in &lines[start_idx..] {
        let trimmed = raw.trim();

        // Skip collapsible `<details>...</details>` and folded Obsidian `> [!summary]-` ToC blocks
        if in_toc_details {
            if trimmed.eq_ignore_ascii_case("</details>") {
                in_toc_details = false;
            }
            continue;
        }
        if in_toc_callout {
            if trimmed.starts_with('>') {
                continue;
            }
            in_toc_callout = false;
        }
        if current_ref.is_none() && current_book.is_none() {
            let low_start = trimmed.to_ascii_lowercase();
            if low_start.starts_with("<details") {
                in_toc_details = true;
                continue;
            }
            if trimmed.starts_with("> [!") {
                in_toc_callout = true;
                continue;
            }
        }

        // Horizontal rule flushes active note / ends active list mode
        if trimmed.len() >= 3
            && (trimmed.chars().all(|c| c == '-')
                || trimmed.chars().all(|c| c == '*')
                || trimmed.chars().all(|c| c == '_'))
        {
            flush_note_with(
                &current_ref,
                &current_tr,
                &current_date,
                &mut current_style,
                &current_tags,
                &mut note_buf,
                Vec::new(),
                None,
                None,
                None,
                &mut entries,
            );
            list_mode = ListMode::None;
            last_mark_idx = None;
            continue;
        }

        // Top-level H2 section transitions (`## Contents`, `## Chains`, `## Rules`, `## Books`, `## <Book>`)
        if let Some(h2) = trimmed.strip_prefix("## ") {
            let heading = h2.trim();
            let heading_low = heading.to_ascii_lowercase();
            flush_note_with(
                &current_ref,
                &current_tr,
                &current_date,
                &mut current_style,
                &current_tags,
                &mut note_buf,
                Vec::new(),
                None,
                None,
                None,
                &mut entries,
            );
            list_mode = ListMode::None;
            last_mark_idx = None;
            pending_chain = None;

            if matches!(heading_low.as_str(), "contents" | "table of contents" | "toc") {
                section_mode = SectionMode::Contents;
                current_ref = None;
                continue;
            }
            if heading_low == "chains" {
                section_mode = SectionMode::Chains;
                current_ref = None;
                continue;
            }
            if heading_low == "rules" {
                section_mode = SectionMode::Rules;
                current_ref = None;
                continue;
            }
            if matches!(heading_low.as_str(), "books" | "reading log") {
                section_mode = SectionMode::IgnoredSummary;
                current_ref = None;
                continue;
            }
            // Book grouping header (`## Deuteronomy`, `## 1 Corinthians`) with no chapter/verse
            if let Some((canon, _)) = normalize_external_ref(heading) {
                if parse_ref(&canon).is_some_and(|p| p.chapter.is_none()) {
                    section_mode = SectionMode::Passages;
                    current_book = Some(canon);
                    current_ref = None;
                    current_tr = default_tr.map(str::to_string);
                    current_date = meta.date.clone();
                    current_tags = doc_tags.clone();
                    continue;
                }
            }
            // Otherwise fall through into Passages mode for verse headings like `## Romans 8:1-2`
            section_mode = SectionMode::Passages;
        }

        // Skip document-level H1 title (`# DPS Prim Library`, `# Romans 8 — Life in the Spirit`),
        // unless the entire H1 is itself a Scripture passage or book reference (`# Romans 8:1`).
        if let Some(h1) = trimmed.strip_prefix("# ") {
            if !h1.starts_with('#') {
                let heading = h1.trim();
                let is_pure_ref_h1 = !is_generated && normalize_external_ref(heading).is_some();
                if is_pure_ref_h1 {
                    if let Some((canon, _)) = normalize_external_ref(heading) {
                        if parse_ref(&canon).is_some_and(|p| p.chapter.is_none()) {
                            if meta.title.is_none() && current_ref.is_none() {
                                meta.title = Some(heading.to_string());
                            }
                            section_mode = SectionMode::Passages;
                            current_book = Some(canon);
                            current_ref = None;
                            current_tr = default_tr.map(str::to_string);
                            current_date = meta.date.clone();
                            current_tags = doc_tags.clone();
                            continue;
                        }
                        section_mode = SectionMode::Passages;
                    }
                } else {
                    if meta.title.is_none() && current_ref.is_none() {
                        meta.title = Some(heading.to_string());
                        continue;
                    }
                    if meta
                        .title
                        .as_deref()
                        .is_some_and(|dt| dt.eq_ignore_ascii_case(heading))
                    {
                        continue;
                    }
                }
            }
        }

        match section_mode {
            SectionMode::Contents | SectionMode::IgnoredSummary => continue,
            SectionMode::Chains => {
                if let Some(h3) = trimmed.strip_prefix("### ") {
                    let (name_raw, maybe_meta) = split_trailing_italic_meta(h3);
                    let name = unlinkify_route_bible_md(name_raw);
                    let mut rel = "see".to_string();
                    let mut by = None;
                    let mut vb = None;
                    let mut vd = None;
                    let mut cdate = None;
                    if let Some(mp) = maybe_meta {
                        let parsed = parse_md_meta_pieces(mp);
                        if let Some(r) = parsed.rel {
                            rel = r;
                        }
                        by = parsed.by;
                        vb = parsed.verified_by;
                        vd = parsed.verified_date;
                        cdate = parsed.date;
                    }
                    pending_chain = Some((name, rel, by, vb, vd, cdate));
                    continue;
                }
                if let Some((name, mut rel, mut by, mut vb, mut vd, mut cdate)) =
                    pending_chain.clone()
                {
                    let line_clean = trimmed
                        .strip_prefix("- ")
                        .or_else(|| trimmed.strip_prefix("* "))
                        .unwrap_or(trimmed);
                    if line_clean.contains('→') || line_clean.contains("->") {
                        let (hops_part, maybe_meta) = split_trailing_italic_meta(line_clean);
                        if let Some(mp) = maybe_meta {
                            let parsed = parse_md_meta_pieces(mp);
                            if let Some(r) = parsed.rel {
                                rel = r;
                            }
                            if parsed.by.is_some() {
                                by = parsed.by;
                            }
                            if parsed.verified_by.is_some() {
                                vb = parsed.verified_by;
                            }
                            if parsed.verified_date.is_some() {
                                vd = parsed.verified_date;
                            }
                            if parsed.date.is_some() {
                                cdate = parsed.date;
                            }
                        }
                        let mut refs = Vec::new();
                        for seg in hops_part.split('→').flat_map(|s| s.split("->")) {
                            let clean = strip_md_link_or_wikilink(seg);
                            if let Some((canon, _)) = normalize_external_ref(clean) {
                                refs.push(canon);
                            }
                        }
                        if refs.len() >= 2 {
                            meta.chains.push(RawChain {
                                name,
                                rel,
                                refs,
                                by,
                                verified_by: vb,
                                verified_date: vd,
                                date: cdate,
                            });
                            pending_chain = None;
                        }
                    }
                }
                continue;
            }
            SectionMode::Rules => {
                if let Some(rule) = parse_md_rule_line(trimmed) {
                    meta.rules.push(rule);
                }
                continue;
            }
            SectionMode::Passages => {}
        }

        // Passage heading or standalone reference anchor
        if let Some((r, tr, rest)) =
            try_extract_ref_line_with_book(trimmed, current_book.as_deref())
        {
            flush_note_with(
                &current_ref,
                &current_tr,
                &current_date,
                &mut current_style,
                &current_tags,
                &mut note_buf,
                Vec::new(),
                None,
                None,
                None,
                &mut entries,
            );
            list_mode = ListMode::None;
            last_mark_idx = None;
            current_ref = Some(r);
            current_tr = tr.or_else(|| default_tr.map(str::to_string));
            current_date = meta.date.clone();
            current_tags = doc_tags.clone();
            if !rest.is_empty() {
                note_buf.push(rest);
            }
            continue;
        }

        // Skip document summary line (`*3 books · 42 passages*`) before any book/passage
        if current_ref.is_none() && current_book.is_none() {
            if trimmed.starts_with('*') && trimmed.ends_with('*') && trimmed.len() > 2 {
                continue;
            }
            if !trimmed.is_empty() && !trimmed.starts_with('#') {
                skipped += 1;
            }
            continue;
        }

        // If prose appears directly under `## <Book>` without a `###` passage heading, anchor it to the book
        if current_ref.is_none() {
            if trimmed.is_empty() {
                continue;
            }
            if let Some(ref bk) = current_book {
                current_ref = Some(bk.clone());
            } else {
                continue;
            }
        }
        let active_ref = current_ref.as_ref().unwrap().clone();

        // Indented continuation items under `- **Cross-references:**` or `- **Read:**`
        if list_mode != ListMode::None {
            if trimmed.is_empty() {
                list_mode = ListMode::None;
                continue;
            }
            let is_indented = raw.starts_with(' ') || raw.starts_with('\t');
            if is_indented && (trimmed.starts_with("- ") || trimmed.starts_with("* ")) {
                match list_mode {
                    ListMode::Xrefs => {
                        push_md_xref_group(trimmed, &active_ref, &current_date, &mut entries);
                        continue;
                    }
                    ListMode::Reads => {
                        push_md_read_group(trimmed, &active_ref, &current_tr, &mut entries);
                        continue;
                    }
                    ListMode::None => {}
                }
            } else {
                list_mode = ListMode::None;
            }
        }

        // Structured editorial bullets: `- **Highlight:**`, `- **Cross-references:**`, `- **Read:**`
        if let Some(bullet_body) = trimmed
            .strip_prefix("- ")
            .or_else(|| trimmed.strip_prefix("* "))
        {
            let b = bullet_body.trim();
            if let Some(rest) = b
                .strip_prefix("==Highlight==")
                .or_else(|| b.strip_prefix("**Highlight:**"))
                .or_else(|| b.strip_prefix("**Highlight**:"))
            {
                flush_note_with(
                    &current_ref,
                    &current_tr,
                    &current_date,
                    &mut current_style,
                    &current_tags,
                    &mut note_buf,
                    Vec::new(),
                    None,
                    None,
                    None,
                    &mut entries,
                );
                last_mark_idx = None;
                let (style, tr, mut tags, by, vb, vd, mark_date) =
                    parse_md_highlight_spec(rest, default_style);
                for t in &current_tags {
                    if !tags.contains(t) {
                        tags.push(t.clone());
                    }
                }
                entries.push(RawEntry {
                    ref_str: active_ref,
                    kind: "mark",
                    style: Some(style),
                    date: mark_date.or_else(|| current_date.clone()),
                    tr: tr.or_else(|| current_tr.clone()),
                    tags,
                    by,
                    verified_by: vb,
                    verified_date: vd,
                    ..Default::default()
                });
                continue;
            }
            if let Some(rest) = b
                .strip_prefix("**Cross-references:**")
                .or_else(|| b.strip_prefix("**Cross-references**:"))
                .or_else(|| b.strip_prefix("**Xref:**"))
                .or_else(|| b.strip_prefix("**Xrefs:**"))
            {
                flush_note_with(
                    &current_ref,
                    &current_tr,
                    &current_date,
                    &mut current_style,
                    &current_tags,
                    &mut note_buf,
                    Vec::new(),
                    None,
                    None,
                    None,
                    &mut entries,
                );
                last_mark_idx = None;
                if rest.trim().is_empty() {
                    list_mode = ListMode::Xrefs;
                } else {
                    push_md_xref_group(rest, &active_ref, &current_date, &mut entries);
                }
                continue;
            }
            if let Some(rest) = b
                .strip_prefix("**Read:**")
                .or_else(|| b.strip_prefix("**Read**:"))
                .or_else(|| b.strip_prefix("**Reads:**"))
            {
                flush_note_with(
                    &current_ref,
                    &current_tr,
                    &current_date,
                    &mut current_style,
                    &current_tags,
                    &mut note_buf,
                    Vec::new(),
                    None,
                    None,
                    None,
                    &mut entries,
                );
                last_mark_idx = None;
                if rest.trim().is_empty() {
                    list_mode = ListMode::Reads;
                } else {
                    push_md_read_group(rest, &active_ref, &current_tr, &mut entries);
                }
                continue;
            }
        }

        // Legacy key: value lines (`Highlight:`, `Read:`, `Xref:`, `Date:`, `Tags:`, `Note:`)
        let low = trimmed.to_ascii_lowercase();
        if let Some((_, val)) = trimmed.split_once(':') {
            let key = low.split(':').next().unwrap_or("");
            if matches!(key, "highlight" | "color" | "style") {
                if let Some(prev_st) = current_style.take() {
                    entries.push(RawEntry {
                        ref_str: active_ref.clone(),
                        kind: "mark",
                        style: Some(prev_st),
                        date: current_date.clone(),
                        tr: current_tr.clone(),
                        tags: current_tags.clone(),
                        ..Default::default()
                    });
                }
                let (style, tr, tags, _by, _vb, _vd, _dt) = parse_md_highlight_spec(val, default_style);
                current_style = Some(style);
                if tr.is_some() {
                    current_tr = tr;
                }
                for t in tags {
                    if !current_tags.contains(&t) {
                        current_tags.push(t);
                    }
                }
                last_mark_idx = None;
                continue;
            }
            if matches!(key, "date" | "created" | "updated") {
                current_date = normalize_date(Some(val)).or(current_date);
                continue;
            }
            if matches!(key, "tag" | "tags" | "label" | "labels" | "notebook") {
                current_tags.extend(parse_tags_str(val));
                continue;
            }
            if matches!(key, "read" | "reads") {
                flush_note_with(
                    &current_ref,
                    &current_tr,
                    &current_date,
                    &mut current_style,
                    &current_tags,
                    &mut note_buf,
                    Vec::new(),
                    None,
                    None,
                    None,
                    &mut entries,
                );
                last_mark_idx = None;
                push_md_read_group(val, &active_ref, &current_tr, &mut entries);
                continue;
            }
            if matches!(
                key,
                "xref" | "cross-ref" | "cross-reference" | "cross-references" | "see"
            ) {
                flush_note_with(
                    &current_ref,
                    &current_tr,
                    &current_date,
                    &mut current_style,
                    &current_tags,
                    &mut note_buf,
                    Vec::new(),
                    None,
                    None,
                    None,
                    &mut entries,
                );
                last_mark_idx = None;
                push_md_xref_group(val, &active_ref, &current_date, &mut entries);
                continue;
            }
            if key == "note" {
                last_mark_idx = None;
                let v = val.trim();
                if !v.is_empty() {
                    note_buf.push(v.to_string());
                }
                continue;
            }
        }

        // Plain-text shorthand cross-references (`cf. John 3:18`, `see John 3:18`, `compare 1 Sam 17:47`, `-> ROM.5.1`)
        if let Some((bidir, targets)) = try_parse_plain_xref_line(trimmed) {
            flush_note_with(
                &current_ref,
                &current_tr,
                &current_date,
                &mut current_style,
                &current_tags,
                &mut note_buf,
                Vec::new(),
                None,
                None,
                None,
                &mut entries,
            );
            last_mark_idx = None;
            for to_ref in targets {
                entries.push(RawEntry {
                    ref_str: active_ref.clone(),
                    kind: "xref",
                    to: Some(to_ref),
                    bidirectional: bidir,
                    rel: Some("see".to_string()),
                    date: current_date.clone(),
                    ..Default::default()
                });
            }
            continue;
        }

        // Blockquotes (`> "quote"` and attribution `> — *Highlight: blue · BSB · ...*`)
        if let Some(bq) = trimmed.strip_prefix('>') {
            let bq_trimmed = bq.trim();
            if let Some(attr_rest) = bq_trimmed
                .strip_prefix('—')
                .or_else(|| bq_trimmed.strip_prefix("--"))
            {
                let attr = attr_rest.trim().trim_matches('*').trim();
                let attr_low = attr.to_ascii_lowercase();
                if let Some(spec) = attr_low
                    .strip_prefix("highlight:")
                    .map(|_| attr[10..].trim())
                {
                    if let Some(idx) = last_mark_idx.take() {
                        let (style, tr, tags, by, vb, vd, mark_date) =
                            parse_md_highlight_spec(spec, default_style);
                        if let Some(mark) = entries.get_mut(idx) {
                            mark.style = Some(style);
                            if tr.is_some() {
                                mark.tr = tr;
                            }
                            for t in tags {
                                if !mark.tags.contains(&t) {
                                    mark.tags.push(t);
                                }
                            }
                            if by.is_some() {
                                mark.by = by;
                            }
                            if vb.is_some() {
                                mark.verified_by = vb;
                            }
                            if vd.is_some() {
                                mark.verified_date = vd;
                            }
                            if mark_date.is_some() {
                                mark.date = mark_date;
                            }
                        }
                        continue;
                    }
                }
            }
            let q_inner = bq_trimmed
                .strip_prefix("==")
                .and_then(|s| s.strip_suffix("=="))
                .unwrap_or(bq_trimmed)
                .trim();
            let q_clean = unlinkify_route_bible_md(
                q_inner
                    .trim_matches(|c| c == '"' || c == '“' || c == '”')
                    .trim(),
            );
            let q = q_clean.trim();
            if !q.is_empty() {
                entries.push(RawEntry {
                    ref_str: active_ref,
                    kind: "mark",
                    style: Some(
                        current_style
                            .take()
                            .unwrap_or_else(|| default_style.to_string()),
                    ),
                    quote: Some(q.to_string()),
                    date: current_date.clone(),
                    tr: current_tr.clone(),
                    tags: current_tags.clone(),
                    ..Default::default()
                });
                last_mark_idx = Some(entries.len() - 1);
            }
            continue;
        }

        // Only treat a bare quoted line as a highlight quote when immediately preceded by `Highlight:`
        if current_style.is_some() {
            let is_quoted_line = (trimmed.starts_with('"') && trimmed.ends_with('"'))
                || (trimmed.starts_with('“') && trimmed.ends_with('”'));
            if is_quoted_line && note_buf.is_empty() && trimmed.len() >= 6 && trimmed.len() <= 200 {
                let q = trimmed
                    .trim_matches(|c| c == '"' || c == '“' || c == '”')
                    .trim();
                if !q.is_empty() {
                    entries.push(RawEntry {
                        ref_str: active_ref,
                        kind: "mark",
                        style: Some(
                            current_style
                                .take()
                                .unwrap_or_else(|| default_style.to_string()),
                        ),
                        quote: Some(q.to_string()),
                        date: current_date.clone(),
                        tr: current_tr.clone(),
                        tags: current_tags.clone(),
                        ..Default::default()
                    });
                    last_mark_idx = Some(entries.len() - 1);
                    continue;
                }
            }
        }

        // Standalone note metadata footer line (`#route-bible`, `` `#tag` · *(ai:claude · verified ... · 2025-09-02)* ``)
        if !note_buf.is_empty() {
            if let Some((footer_tags, by, vb, vd, footer_date)) = parse_md_note_footer(trimmed) {
                let effective_date = footer_date.or_else(|| current_date.clone());
                flush_note_with(
                    &current_ref,
                    &current_tr,
                    &effective_date,
                    &mut current_style,
                    &current_tags,
                    &mut note_buf,
                    footer_tags,
                    by,
                    vb,
                    vd,
                    &mut entries,
                );
                last_mark_idx = None;
                continue;
            }
        }

        if !trimmed.is_empty() {
            last_mark_idx = None;
            note_buf.push(raw.trim_end().to_string());
        } else if !note_buf.is_empty() {
            note_buf.push(String::new());
        }
    }

    flush_note_with(
        &current_ref,
        &current_tr,
        &current_date,
        &mut current_style,
        &current_tags,
        &mut note_buf,
        Vec::new(),
        None,
        None,
        None,
        &mut entries,
    );

    if entries.is_empty() && meta.chains.is_empty() && meta.rules.is_empty() && !content.trim().is_empty() {
        meta.title = frontmatter_or_default_title;
        let (prose_entries, prose_skipped) =
            import_thematic_prose_lines(&lines[start_idx..], &doc_tags, &mut meta);
        if !prose_entries.is_empty() {
            return (prose_entries, prose_skipped, meta);
        }
        warnings.push("No Bible reference headings or passage anchors found in text/Markdown input.".into());
    }

    (entries, skipped, meta)
}

fn strip_heading_prefix_for_tag(raw: &str) -> &str {
    let t = raw.trim().trim_matches('*').trim();
    // Strip leading "Chapter N:", "Part I.", "I.", "II.", "1.", "1)"
    let lower = t.to_ascii_lowercase();
    let after_kw = if lower.starts_with("chapter ") || lower.starts_with("section ") {
        t[8..].trim_start()
    } else if lower.starts_with("part ") {
        t[5..].trim_start()
    } else {
        t
    };
    let mut parts = after_kw.splitn(2, char::is_whitespace);
    let first = parts.next().unwrap_or("");
    let rest = parts.next().map(str::trim).unwrap_or("");
    if !rest.is_empty() {
        let stripped = first.trim_end_matches(|c: char| matches!(c, '.' | ':' | ')' | '—' | '–' | '-'));
        let is_num = !stripped.is_empty() && stripped.chars().all(|c| c.is_ascii_digit());
        let is_roman = !stripped.is_empty()
            && stripped.len() <= 6
            && stripped
                .chars()
                .all(|c| matches!(c, 'I' | 'V' | 'X' | 'L' | 'C'));
        if is_num || is_roman {
            let rest_clean = rest
                .trim_start_matches(|c: char| matches!(c, '.' | ':' | '—' | '–' | '-' | ' '))
                .trim();
            if !rest_clean.is_empty() {
                return rest_clean;
            }
        }
    }
    t
}

fn section_tag_from_heading(heading: &str) -> Option<String> {
    let cleaned = strip_heading_prefix_for_tag(heading);
    // Drop leading English article ("The Day with Others" -> "Day with Others") for compact tags
    let trimmed = cleaned
        .strip_prefix("The ")
        .or_else(|| cleaned.strip_prefix("the "))
        .or_else(|| cleaned.strip_prefix("A "))
        .or_else(|| cleaned.strip_prefix("An "))
        .unwrap_or(cleaned);
    let tag = normalize_tag(trimmed)?;
    if tag.len() > 2 && tag.len() <= 36 {
        Some(tag)
    } else {
        None
    }
}

/// Tier 3 Treatise Inversion: converts thematic prose (books, essays, sermons, EPUB chapters)
/// whose headings are topics rather than Scripture references into a deduplicated `.leaf` layer:
/// - Each cited paragraph is emitted **once** under its lead `@REF` with `H1 — H2` breadcrumb
///   and clickable `[[CANON_REF]]` inline links.
/// - Companion references in the same paragraph become deduplicated bidirectional `xref <->` edges.
/// - Chapters/sections with `>= 2` distinct citations emit an ordered `chain`.
/// - Uncited prose paragraphs are skipped cleanly (zero false-positive verse guessing).
fn import_thematic_prose_lines(
    lines: &[&str],
    doc_tags: &[String],
    meta: &mut MarkdownDocMeta,
) -> (Vec<RawEntry>, usize) {
    use interleaf_core::refs::extract_inline_refs;
    use std::collections::HashSet;

    let h1_count = lines
        .iter()
        .filter(|l| {
            let t = l.trim();
            t.starts_with("# ") && !t.starts_with("##")
        })
        .count();
    let multi_chapter = h1_count >= 2;

    let mut entries: Vec<RawEntry> = Vec::new();
    let mut skipped = 0usize;
    let mut current_h1: Option<String> = None;
    let mut current_h2: Option<String> = None;
    let mut para_lines: Vec<String> = Vec::new();
    let mut seen_xref_pairs: HashSet<(String, String)> = HashSet::new();
    let mut chapter_order: Vec<String> = Vec::new();
    let mut chapter_refs: BTreeMap<String, Vec<String>> = BTreeMap::new();

    let flush_para = |para_lines: &mut Vec<String>,
                      current_h1: &Option<String>,
                      current_h2: &Option<String>,
                      doc_tags: &[String],
                      meta: &MarkdownDocMeta,
                      entries: &mut Vec<RawEntry>,
                      skipped: &mut usize,
                      seen_xref_pairs: &mut HashSet<(String, String)>,
                      chapter_order: &mut Vec<String>,
                      chapter_refs: &mut BTreeMap<String, Vec<String>>| {
        if para_lines.is_empty() {
            return;
        }
        let joined = para_lines.join(" ");
        para_lines.clear();
        let raw_para = joined.trim();
        if raw_para.is_empty() {
            return;
        }
        let unlinked = unlinkify_route_bible_md(raw_para);
        let linked = commentary::link_inline_refs(&unlinked);
        let raw_refs = extract_inline_refs(&linked);
        let mut canons: Vec<String> = Vec::new();
        for r in raw_refs {
            if !canons.contains(&r) {
                canons.push(r);
            }
        }
        if canons.is_empty() {
            *skipped += 1;
            return;
        }

        let anchor = canons[0].clone();
        for comp in &canons[1..] {
            let pair = if anchor <= *comp {
                (anchor.clone(), comp.clone())
            } else {
                (comp.clone(), anchor.clone())
            };
            if seen_xref_pairs.insert(pair) {
                entries.push(RawEntry {
                    ref_str: anchor.clone(),
                    kind: "xref",
                    to: Some(comp.clone()),
                    bidirectional: true,
                    rel: Some("see".into()),
                    date: meta.date.clone(),
                    ..Default::default()
                });
            }
        }

        let breadcrumb = match (current_h1.as_deref(), current_h2.as_deref()) {
            (Some(h1), Some(h2)) => {
                if !multi_chapter && meta.title.as_deref().is_some_and(|t| t.eq_ignore_ascii_case(h1)) {
                    Some(h2.to_string())
                } else {
                    Some(format!("{h1} — {h2}"))
                }
            }
            (Some(h1), None) => {
                if !multi_chapter && meta.title.as_deref().is_some_and(|t| t.eq_ignore_ascii_case(h1)) {
                    None
                } else {
                    Some(h1.to_string())
                }
            }
            (None, Some(h2)) => Some(h2.to_string()),
            (None, None) => None,
        };

        let note_text = match breadcrumb {
            Some(ref crumb) => format!("{crumb}\n{linked}"),
            None => linked.clone(),
        };

        let mut tags = doc_tags.to_vec();
        if multi_chapter {
            if let Some(h1) = current_h1.as_deref() {
                if let Some(ctag) = section_tag_from_heading(h1) {
                    if !tags.contains(&ctag) {
                        tags.push(ctag);
                    }
                }
            }
        } else if let Some(h2) = current_h2.as_deref() {
            if let Some(stag) = section_tag_from_heading(h2) {
                if !tags.contains(&stag) {
                    tags.push(stag);
                }
            }
        }
        for t in extract_inline_tags(&linked) {
            if !tags.contains(&t) {
                tags.push(t);
            }
        }

        entries.push(RawEntry {
            ref_str: anchor,
            kind: "note",
            text: Some(note_text),
            date: meta.date.clone(),
            tags,
            ..Default::default()
        });

        let chain_key = if multi_chapter {
            current_h1
                .clone()
                .or_else(|| meta.title.clone())
                .unwrap_or_else(|| "Scripture Thread".into())
        } else {
            meta.title
                .clone()
                .or_else(|| current_h1.clone())
                .unwrap_or_else(|| "Scripture Thread".into())
        };
        if !chapter_refs.contains_key(&chain_key) {
            chapter_order.push(chain_key.clone());
        }
        let list = chapter_refs.entry(chain_key).or_default();
        for c in canons {
            if !list.contains(&c) {
                list.push(c);
            }
        }
    };

    for raw in lines {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            flush_para(
                &mut para_lines,
                &current_h1,
                &current_h2,
                doc_tags,
                meta,
                &mut entries,
                &mut skipped,
                &mut seen_xref_pairs,
                &mut chapter_order,
                &mut chapter_refs,
            );
            continue;
        }
        // Horizontal rule separates sections/paragraphs
        if trimmed.len() >= 3
            && (trimmed.chars().all(|c| c == '-')
                || trimmed.chars().all(|c| c == '*')
                || trimmed.chars().all(|c| c == '_'))
        {
            flush_para(
                &mut para_lines,
                &current_h1,
                &current_h2,
                doc_tags,
                meta,
                &mut entries,
                &mut skipped,
                &mut seen_xref_pairs,
                &mut chapter_order,
                &mut chapter_refs,
            );
            continue;
        }
        if let Some(h1_raw) = trimmed.strip_prefix("# ").filter(|_| !trimmed.starts_with("##")) {
            flush_para(
                &mut para_lines,
                &current_h1,
                &current_h2,
                doc_tags,
                meta,
                &mut entries,
                &mut skipped,
                &mut seen_xref_pairs,
                &mut chapter_order,
                &mut chapter_refs,
            );
            let clean = h1_raw.trim().trim_matches('*').trim().to_string();
            if !clean.is_empty() {
                if !multi_chapter && meta.title.is_none() {
                    meta.title = Some(clean.clone());
                }
                current_h1 = Some(clean);
                current_h2 = None;
            }
            continue;
        }
        if let Some(h_rest) = trimmed
            .strip_prefix("## ")
            .or_else(|| trimmed.strip_prefix("### "))
            .or_else(|| trimmed.strip_prefix("#### "))
        {
            flush_para(
                &mut para_lines,
                &current_h1,
                &current_h2,
                doc_tags,
                meta,
                &mut entries,
                &mut skipped,
                &mut seen_xref_pairs,
                &mut chapter_order,
                &mut chapter_refs,
            );
            let clean = h_rest.trim().trim_matches('*').trim().to_string();
            if !clean.is_empty() {
                current_h2 = Some(clean);
            }
            continue;
        }

        let clean_line = trimmed.strip_prefix("> ").unwrap_or(trimmed).trim();
        if !clean_line.is_empty() {
            para_lines.push(clean_line.to_string());
        }
    }

    flush_para(
        &mut para_lines,
        &current_h1,
        &current_h2,
        doc_tags,
        meta,
        &mut entries,
        &mut skipped,
        &mut seen_xref_pairs,
        &mut chapter_order,
        &mut chapter_refs,
    );

    if !entries.is_empty() {
        for key in chapter_order {
            if let Some(refs) = chapter_refs.remove(&key) {
                if refs.len() >= 2 {
                    let chain_name = match meta.title.as_deref() {
                        Some(t) if !t.eq_ignore_ascii_case(&key) && !key.starts_with(t) => {
                            format!("{t} — {key}")
                        }
                        _ => key,
                    };
                    meta.chains.push(RawChain {
                        name: chain_name,
                        rel: "see".into(),
                        refs,
                        by: None,
                        verified_by: None,
                        verified_date: None,
                        date: meta.date.clone(),
                    });
                }
            }
        }
    }

    (entries, skipped)
}

pub(crate) fn import_treatise_text(
    content: &str,
    default_title: Option<&str>,
    default_by: Option<&str>,
    default_date: Option<&str>,
    extra_tags: &[String],
) -> (Vec<RawEntry>, usize, MarkdownDocMeta) {
    let lines: Vec<&str> = content.lines().collect();
    let mut meta = MarkdownDocMeta {
        title: default_title.map(str::to_string),
        by: default_by.map(str::to_string),
        date: default_date.map(str::to_string),
        ..Default::default()
    };
    let (entries, skipped) = import_thematic_prose_lines(&lines, extra_tags, &mut meta);
    (entries, skipped, meta)
}

fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719468;
    let era = if z >= 0 { z } else { z - 146096 } / 146097;
    let doe = (z - era * 146097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if m <= 2 { y + 1 } else { y };
    (year, m as u32, d as u32)
}

fn days_from_civil(y: i64, m: u32, d: u32) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = (y - era * 400) as u64;
    let m = m as u64;
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d as u64 - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146097 + doe as i64 - 719468
}

pub(crate) fn iso_date_from_ms(ms: i64) -> Option<String> {
    if ms <= 0 {
        return None;
    }
    let days = ms.div_euclid(86_400_000);
    let (y, m, d) = civil_from_days(days);
    if (1000..=9999).contains(&y) {
        Some(format!("{y:04}-{m:02}-{d:02}"))
    } else {
        None
    }
}

pub(crate) fn iso_date_from_secs(secs: i64) -> Option<String> {
    if secs <= 0 {
        return None;
    }
    let days = secs.div_euclid(86_400);
    let (y, m, d) = civil_from_days(days);
    if (1000..=9999).contains(&y) {
        Some(format!("{y:04}-{m:02}-{d:02}"))
    } else {
        None
    }
}

pub(crate) fn add_days_iso(start_iso: &str, delta_days: i64) -> Option<String> {
    if start_iso.len() < 10 {
        return None;
    }
    let y: i64 = start_iso[0..4].parse().ok()?;
    let m: u32 = start_iso[5..7].parse().ok()?;
    let d: u32 = start_iso[8..10].parse().ok()?;
    let base = days_from_civil(y, m, d);
    let (ny, nm, nd) = civil_from_days(base + delta_days);
    Some(format!("{ny:04}-{nm:02}-{nd:02}"))
}

fn filter_vault_tags(val: Option<&JsonVal>) -> Vec<String> {
    let Some(arr) = val.and_then(JsonVal::as_arr) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for item in arr {
        if let Some(s) = item.as_str() {
            let low = s.to_ascii_lowercase();
            if low.starts_with("book:") || low.starts_with("card:") || low.starts_with("plan:") {
                continue;
            }
            if let Some(t) = normalize_tag(s) {
                if !out.contains(&t) {
                    out.push(t);
                }
            }
        }
    }
    out
}

/// Imports a `route.bible` / Selah Vault v2 export:
/// - Streamed `.jsonl` / `.ndjson` backups (`GET /v2/export`, `route-bible-account-*.jsonl`, `route-bible-vault-*.jsonl`)
///   replayed in deterministic `(ts, id)` LWW order per `selah-vault/SPEC.md`
/// - Materialized `/v2/bootstrap` JSON snapshots
fn import_route_bible(
    content: &str,
    default_style: &str,
    default_tr: Option<&str>,
    warnings: &mut Vec<String>,
) -> (Vec<RawEntry>, usize, Option<String>) {
    use std::collections::{HashMap, HashSet};

    let trimmed = content.trim();
    if trimmed.is_empty() {
        return (Vec::new(), 0, None);
    }

    struct VaultEv {
        id: String,
        ts: i64,
        kind: String,
        ref_str: Option<String>,
        tags: Vec<String>,
        data: JsonVal,
    }

    let mut detected_title: Option<String> = None;
    let mut events: Vec<VaultEv> = Vec::new();
    let mut bootstrap: Option<JsonVal> = None;
    let mut skipped = 0usize;

    let raw_lines: Vec<&str> = trimmed.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
    if raw_lines.len() == 1 && trimmed.starts_with('{') {
        match parse_json(trimmed) {
            Ok(val) => {
                if let Some(k) = val.get("kind").and_then(JsonVal::as_str) {
                    events.push(VaultEv {
                        id: val.get("id").and_then(JsonVal::as_str).unwrap_or("ev_0").into(),
                        ts: val.get("ts").and_then(JsonVal::as_i64).unwrap_or(0),
                        kind: k.into(),
                        ref_str: val.get("ref").and_then(JsonVal::as_str).map(str::to_string),
                        tags: filter_vault_tags(val.get("tags")),
                        data: val.get("data").cloned().unwrap_or(JsonVal::Obj(Vec::new())),
                    });
                } else {
                    bootstrap = Some(val);
                }
            }
            Err(e) => {
                warnings.push(format!("Invalid route.bible JSON: {e}"));
                return (Vec::new(), 1, None);
            }
        }
    } else {
        let mut parsed_whole: Option<JsonVal> = None;
        if trimmed.starts_with('{') && trimmed.ends_with('}') {
            if let Ok(val) = parse_json(trimmed) {
                if val.get("highlights").is_some()
                    || val.get("blocks").is_some()
                    || val.get("passages").is_some()
                {
                    parsed_whole = Some(val);
                }
            }
        }
        if let Some(bw) = parsed_whole {
            bootstrap = Some(bw);
        } else {
            for (i, line) in raw_lines.iter().enumerate() {
                match parse_json(line) {
                    Ok(val) => {
                        if val.get("selah-vault").is_some() {
                            if let Some(n) = val.get("name").and_then(JsonVal::as_str) {
                                if !n.trim().is_empty() {
                                    detected_title = Some(n.trim().to_string());
                                }
                            }
                            continue;
                        }
                        if let Some(k) = val.get("kind").and_then(JsonVal::as_str) {
                            events.push(VaultEv {
                                id: val
                                    .get("id")
                                    .and_then(JsonVal::as_str)
                                    .map(str::to_string)
                                    .unwrap_or_else(|| format!("ev_{i}")),
                                ts: val.get("ts").and_then(JsonVal::as_i64).unwrap_or(0),
                                kind: k.into(),
                                ref_str: val.get("ref").and_then(JsonVal::as_str).map(str::to_string),
                                tags: filter_vault_tags(val.get("tags")),
                                data: val.get("data").cloned().unwrap_or(JsonVal::Obj(Vec::new())),
                            });
                        }
                    }
                    Err(_) => {
                        skipped += 1;
                        warnings.push(format!("Line {}: skipped malformed JSONL line.", i + 1));
                    }
                }
            }
        }
    }

    struct HlState {
        ref_str: String,
        color: String,
        quote: Option<String>,
        date: Option<String>,
        tags: Vec<String>,
    }
    #[derive(Clone)]
    struct BlockState {
        id: String,
        outline_id: String,
        parent_id: Option<String>,
        rank: String,
        text: String,
        bullet: bool,
        date: Option<String>,
        tags: Vec<String>,
    }
    struct PlanReading {
        day: Option<i64>,
        date: Option<String>,
        reading: String,
    }
    struct PlanState {
        name: String,
        readings: Vec<PlanReading>,
    }

    let mut colors: HashMap<String, (String, Option<String>)> = HashMap::new();
    let mut highlights: BTreeMap<String, HlState> = BTreeMap::new();
    let mut saved_passages: BTreeMap<String, Option<String>> = BTreeMap::new();
    let mut blocks: HashMap<String, BlockState> = HashMap::new();
    let mut plans: HashMap<String, PlanState> = HashMap::new();
    let mut completed_days: HashMap<String, BTreeMap<String, bool>> = HashMap::new();
    let mut schedule_start_date: Option<String> = None;

    if let Some(root) = bootstrap {
        if let Some(n) = root
            .get("library")
            .and_then(|l| l.get("name"))
            .and_then(JsonVal::as_str)
        {
            if !n.trim().is_empty() {
                detected_title = Some(n.trim().to_string());
            }
        }
        if let Some(arr) = root.get("colors").and_then(JsonVal::as_arr) {
            for c in arr {
                if let Some(id) = c.get("id").and_then(JsonVal::as_str) {
                    let name = c.get("name").and_then(JsonVal::as_str).unwrap_or(id).to_string();
                    let hex = c.get("hex").and_then(JsonVal::as_str).map(str::to_string);
                    colors.insert(id.to_string(), (name, hex));
                }
            }
        }
        if let Some(arr) = root.get("highlights").and_then(JsonVal::as_arr) {
            for h in arr {
                let Some(raw_r) = h.get("ref").and_then(JsonVal::as_str) else {
                    skipped += 1;
                    continue;
                };
                let Some((r, _)) = normalize_external_ref(raw_r) else {
                    skipped += 1;
                    continue;
                };
                let ts = h
                    .get("updatedTs")
                    .or_else(|| h.get("createdTs"))
                    .and_then(JsonVal::as_i64)
                    .unwrap_or(0);
                highlights.insert(
                    r.clone(),
                    HlState {
                        ref_str: r,
                        color: h.get("color").and_then(JsonVal::as_str).unwrap_or("").into(),
                        quote: h
                            .get("quote")
                            .and_then(JsonVal::as_str)
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .map(str::to_string),
                        date: iso_date_from_ms(ts),
                        tags: Vec::new(),
                    },
                );
            }
        }
        if let Some(arr) = root.get("passages").and_then(JsonVal::as_arr) {
            for p in arr {
                let raw_r = p.as_str().or_else(|| p.get("ref").and_then(JsonVal::as_str));
                if let Some((r, _)) = raw_r.and_then(normalize_external_ref) {
                    let ts = p
                        .get("createdTs")
                        .or_else(|| p.get("updatedTs"))
                        .and_then(JsonVal::as_i64)
                        .unwrap_or(0);
                    saved_passages.insert(r, iso_date_from_ms(ts));
                }
            }
        }
        if let Some(arr) = root.get("blocks").and_then(JsonVal::as_arr) {
            for b in arr {
                let id = b.get("id").and_then(JsonVal::as_str).unwrap_or("");
                let outline_raw = b
                    .get("outlineId")
                    .or_else(|| b.get("ref"))
                    .and_then(JsonVal::as_str)
                    .unwrap_or("");
                let text = b.get("text").and_then(JsonVal::as_str).unwrap_or("").trim();
                if id.is_empty() || text.is_empty() {
                    continue;
                }
                let Some((norm_r, _)) = normalize_external_ref(outline_raw) else {
                    continue;
                };
                let bullet = b
                    .get("apps")
                    .and_then(|a| a.get("bullet"))
                    .and_then(JsonVal::as_bool)
                    .unwrap_or(true);
                let ts = b
                    .get("updatedTs")
                    .or_else(|| b.get("createdTs"))
                    .and_then(JsonVal::as_i64)
                    .unwrap_or(0);
                blocks.insert(
                    id.to_string(),
                    BlockState {
                        id: id.to_string(),
                        outline_id: norm_r,
                        parent_id: b.get("parentId").and_then(JsonVal::as_str).map(str::to_string),
                        rank: b.get("rank").and_then(JsonVal::as_str).unwrap_or("").into(),
                        text: text.to_string(),
                        bullet,
                        date: iso_date_from_ms(ts),
                        tags: extract_inline_tags(text),
                    },
                );
            }
        }
        if let Some(sched) = root.get("schedules") {
            if let Some(sd) = sched
                .get("prefs")
                .and_then(|p| p.get("startDate"))
                .and_then(JsonVal::as_str)
            {
                schedule_start_date = normalize_date(Some(sd));
            }
            if let Some(arr) = sched.get("plans").and_then(JsonVal::as_arr) {
                for pl in arr {
                    if let (Some(id), Some(rarr)) = (
                        pl.get("id").and_then(JsonVal::as_str),
                        pl.get("readings").and_then(JsonVal::as_arr),
                    ) {
                        let name = pl
                            .get("name")
                            .and_then(JsonVal::as_str)
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .unwrap_or(id)
                            .to_string();
                        let readings = rarr
                            .iter()
                            .filter_map(|r| {
                                let reading = r.get("reading").and_then(JsonVal::as_str)?.to_string();
                                Some(PlanReading {
                                    day: r.get("day").and_then(JsonVal::as_i64),
                                    date: r.get("date").and_then(JsonVal::as_str).map(str::to_string),
                                    reading,
                                })
                            })
                            .collect();
                        plans.insert(id.to_string(), PlanState { name, readings });
                    }
                }
            }
            if let Some(cbp) = sched.get("completedByPlan").and_then(JsonVal::as_obj) {
                for (plan_id, dates_val) in cbp {
                    let mut map = BTreeMap::new();
                    if let Some(arr) = dates_val.as_arr() {
                        for dv in arr {
                            if let Some(nd) = normalize_date(dv.as_str()) {
                                map.insert(nd, true);
                            }
                        }
                    }
                    completed_days.insert(plan_id.clone(), map);
                }
            }
        }
    } else {
        events.sort_by(|a, b| a.ts.cmp(&b.ts).then_with(|| a.id.cmp(&b.id)));
        for ev in events {
            let d = &ev.data;
            let ev_date = iso_date_from_ms(ev.ts);
            match ev.kind.as_str() {
                "library.renamed" => {
                    if let Some(n) = d.get("name").and_then(JsonVal::as_str) {
                        if !n.trim().is_empty() {
                            detected_title = Some(n.trim().to_string());
                        }
                    }
                }
                "color.set" => {
                    if let Some(id) = d.get("id").and_then(JsonVal::as_str) {
                        let name = d.get("name").and_then(JsonVal::as_str).unwrap_or(id).to_string();
                        let hex = d.get("hex").and_then(JsonVal::as_str).map(str::to_string);
                        colors.insert(id.to_string(), (name, hex));
                    }
                }
                "color.removed" => {
                    if let Some(id) = d.get("id").and_then(JsonVal::as_str) {
                        colors.remove(id);
                    }
                }
                "highlight.set" => {
                    let Some((r, _)) = ev.ref_str.as_deref().and_then(normalize_external_ref) else {
                        skipped += 1;
                        continue;
                    };
                    highlights.insert(
                        r.clone(),
                        HlState {
                            ref_str: r,
                            color: d.get("color").and_then(JsonVal::as_str).unwrap_or("").into(),
                            quote: d
                                .get("quote")
                                .and_then(JsonVal::as_str)
                                .map(str::trim)
                                .filter(|s| !s.is_empty())
                                .map(str::to_string),
                            date: ev_date,
                            tags: ev.tags,
                        },
                    );
                }
                "highlight.removed" => {
                    if let Some((r, _)) = ev.ref_str.as_deref().and_then(normalize_external_ref) {
                        highlights.remove(&r);
                    }
                }
                "passage.saved" => {
                    if let Some((r, _)) = ev.ref_str.as_deref().and_then(normalize_external_ref) {
                        saved_passages.insert(r, ev_date);
                    }
                }
                "passage.removed" => {
                    if let Some((r, _)) = ev.ref_str.as_deref().and_then(normalize_external_ref) {
                        saved_passages.remove(&r);
                    }
                }
                "note.block.set" => {
                    let id = d.get("id").and_then(JsonVal::as_str).unwrap_or("");
                    let outline_raw = d
                        .get("outlineId")
                        .and_then(JsonVal::as_str)
                        .or(ev.ref_str.as_deref())
                        .unwrap_or("");
                    let Some((norm_r, _)) = normalize_external_ref(outline_raw) else {
                        skipped += 1;
                        continue;
                    };
                    if id.is_empty() {
                        skipped += 1;
                        continue;
                    }
                    let text = d.get("text").and_then(JsonVal::as_str).unwrap_or("").trim();
                    if text.is_empty() {
                        blocks.remove(id);
                        continue;
                    }
                    let bullet = d
                        .get("apps")
                        .and_then(|a| a.get("bullet"))
                        .and_then(JsonVal::as_bool)
                        .unwrap_or(true);
                    let mut ntags = ev.tags;
                    ntags.extend(extract_inline_tags(text));
                    blocks.insert(
                        id.to_string(),
                        BlockState {
                            id: id.to_string(),
                            outline_id: norm_r,
                            parent_id: d.get("parentId").and_then(JsonVal::as_str).map(str::to_string),
                            rank: d.get("rank").and_then(JsonVal::as_str).unwrap_or("").into(),
                            text: text.to_string(),
                            bullet,
                            date: ev_date,
                            tags: ntags,
                        },
                    );
                }
                "note.block.deleted" => {
                    if let Some(id) = d.get("id").and_then(JsonVal::as_str) {
                        blocks.remove(id);
                    }
                }
                "schedule.plan.set" => {
                    if let (Some(id), Some(rarr)) = (
                        d.get("id").and_then(JsonVal::as_str),
                        d.get("readings").and_then(JsonVal::as_arr),
                    ) {
                        let name = d
                            .get("name")
                            .and_then(JsonVal::as_str)
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .unwrap_or(id)
                            .to_string();
                        let readings = rarr
                            .iter()
                            .filter_map(|r| {
                                let reading = r.get("reading").and_then(JsonVal::as_str)?.to_string();
                                Some(PlanReading {
                                    day: r.get("day").and_then(JsonVal::as_i64),
                                    date: r.get("date").and_then(JsonVal::as_str).map(str::to_string),
                                    reading,
                                })
                            })
                            .collect();
                        plans.insert(id.to_string(), PlanState { name, readings });
                    }
                }
                "schedule.plan.removed" => {
                    if let Some(id) = d.get("id").and_then(JsonVal::as_str) {
                        plans.remove(id);
                    }
                }
                "schedule.prefs.set" => {
                    if let Some(sd) = d.get("startDate").and_then(JsonVal::as_str) {
                        if let Some(nd) = normalize_date(Some(sd)) {
                            schedule_start_date = Some(nd);
                        }
                    }
                }
                "schedule.day.set" => {
                    if let (Some(plan_id), Some(dt)) = (
                        d.get("planId").and_then(JsonVal::as_str),
                        normalize_date(d.get("date").and_then(JsonVal::as_str)),
                    ) {
                        let entry = completed_days.entry(plan_id.to_string()).or_default();
                        if d.get("done").and_then(JsonVal::as_bool) == Some(true) {
                            entry.insert(dt, true);
                        } else {
                            entry.remove(&dt);
                        }
                    }
                }
                "schedule.progress.cleared" => {
                    if let Some(plan_id) = d.get("planId").and_then(JsonVal::as_str) {
                        completed_days.remove(plan_id);
                    }
                }
                _ => {}
            }
        }
    }

    let resolve_style = |raw_color: &str| -> String {
        if let Some((name, hex)) = colors.get(raw_color) {
            let fallback = map_color_to_style(hex.as_deref(), default_style);
            map_color_to_style(Some(name.as_str()), &fallback)
        } else {
            map_color_to_style(Some(raw_color), default_style)
        }
    };

    let mut entries = Vec::new();
    let mut highlighted_refs = HashSet::new();

    struct SingleHl {
        book: String,
        chapter: u16,
        verse: u16,
        style: String,
        date: Option<String>,
        tags: Vec<String>,
    }
    let mut single_hls = Vec::new();

    for h in highlights.values() {
        highlighted_refs.insert(h.ref_str.clone());
        let style = resolve_style(&h.color);
        if h.quote.is_none() {
            if let Some(p) = parse_ref(&h.ref_str) {
                if let (Some(ch), Some(vs)) = (p.chapter, p.verse_start) {
                    let single_ch = p.end_chapter.is_none() || p.end_chapter == Some(ch);
                    let single_v = p.verse_end.is_none() || p.verse_end == Some(vs);
                    if single_ch && single_v {
                        single_hls.push(SingleHl {
                            book: p.book,
                            chapter: ch,
                            verse: vs,
                            style,
                            date: h.date.clone(),
                            tags: h.tags.clone(),
                        });
                        continue;
                    }
                }
            }
        }
        entries.push(RawEntry {
            ref_str: h.ref_str.clone(),
            kind: "mark",
            style: Some(style),
            quote: h.quote.clone(),
            text: None,
            to: None,
            bidirectional: false,
            rel: None,
            date: h.date.clone(),
            plan: None,
            tr: default_tr.map(str::to_string),
            tags: h.tags.clone(),
            by: None,
            ..Default::default()
        });
    }

    // Group contiguous single-verse highlights of identical (book, chapter, style, tags)
    single_hls.sort_by(|a, b| {
        a.book
            .cmp(&b.book)
            .then_with(|| a.chapter.cmp(&b.chapter))
            .then_with(|| a.verse.cmp(&b.verse))
    });
    let mut idx = 0;
    while idx < single_hls.len() {
        let first = &single_hls[idx];
        let mut last_v = first.verse;
        let mut latest_date = first.date.clone();
        while idx + 1 < single_hls.len()
            && single_hls[idx + 1].book == first.book
            && single_hls[idx + 1].chapter == first.chapter
            && single_hls[idx + 1].verse == last_v + 1
            && single_hls[idx + 1].style == first.style
            && single_hls[idx + 1].tags == first.tags
        {
            idx += 1;
            last_v = single_hls[idx].verse;
            if let Some(ref d) = single_hls[idx].date {
                if latest_date.as_deref().is_none_or(|ld| d.as_str() > ld) {
                    latest_date = Some(d.clone());
                }
            }
        }
        let ref_str = if first.verse == last_v {
            format!("{}.{}.{}", first.book, first.chapter, first.verse)
        } else {
            format!("{}.{}.{}-{}", first.book, first.chapter, first.verse, last_v)
        };
        entries.push(RawEntry {
            ref_str,
            kind: "mark",
            style: Some(first.style.clone()),
            quote: None,
            text: None,
            to: None,
            bidirectional: false,
            rel: None,
            date: latest_date,
            plan: None,
            tr: default_tr.map(str::to_string),
            tags: first.tags.clone(),
            by: None,
            ..Default::default()
        });
        idx += 1;
    }

    // Saved passages not already highlighted
    for (r, dt) in saved_passages {
        if !highlighted_refs.contains(&r) {
            entries.push(RawEntry {
                ref_str: r,
                kind: "mark",
                style: Some("underline".into()),
                quote: None,
                text: None,
                to: None,
                bidirectional: false,
                rel: None,
                date: dt,
                plan: None,
                tr: None,
                tags: vec!["#saved".into()],
                by: None,
                ..Default::default()
            });
        }
    }

    // Project note block trees per outlineId in (rank ASC, id ASC) order
    let mut by_outline: BTreeMap<String, Vec<BlockState>> = BTreeMap::new();
    for b in blocks.into_values() {
        by_outline.entry(b.outline_id.clone()).or_default().push(b);
    }
    for (outline_ref, outline_blocks) in by_outline {
        let id_set: HashSet<String> = outline_blocks.iter().map(|b| b.id.clone()).collect();
        let mut children: HashMap<Option<String>, Vec<BlockState>> = HashMap::new();
        for b in outline_blocks {
            let pkey = b.parent_id.as_ref().filter(|pid| id_set.contains(*pid)).cloned();
            children.entry(pkey).or_default().push(b);
        }
        for list in children.values_mut() {
            list.sort_by(|a, b| a.rank.cmp(&b.rank).then_with(|| a.id.cmp(&b.id)));
        }

        fn walk_tree(
            parent: Option<&str>,
            depth: usize,
            children: &HashMap<Option<String>, Vec<BlockState>>,
            visited: &mut HashSet<String>,
            out: &mut Vec<(usize, BlockState)>,
        ) {
            let key = parent.map(str::to_string);
            if let Some(list) = children.get(&key) {
                for ch in list {
                    if !visited.insert(ch.id.clone()) {
                        continue;
                    }
                    out.push((depth, ch.clone()));
                    walk_tree(Some(&ch.id), depth + 1, children, visited, out);
                }
            }
        }

        let mut ordered = Vec::new();
        let mut visited = HashSet::new();
        walk_tree(None, 0, &children, &mut visited, &mut ordered);
        if ordered.is_empty() {
            continue;
        }

        let mut all_tags = Vec::new();
        let mut latest_date: Option<String> = None;
        for (_, b) in &ordered {
            for t in &b.tags {
                if !all_tags.contains(t) {
                    all_tags.push(t.clone());
                }
            }
            if let Some(ref d) = b.date {
                if latest_date.as_deref().is_none_or(|ld| d.as_str() > ld) {
                    latest_date = Some(d.clone());
                }
            }
        }

        let text = if ordered.len() == 1 && ordered[0].0 == 0 {
            ordered[0].1.text.clone()
        } else {
            ordered
                .iter()
                .map(|(depth, b)| {
                    if !b.bullet {
                        b.text.clone()
                    } else if *depth == 0 {
                        format!("- {}", b.text)
                    } else {
                        let dashes = "-".repeat((*depth + 1).min(4));
                        format!("{dashes} {}", b.text)
                    }
                })
                .collect::<Vec<_>>()
                .join("\n")
        };

        entries.push(RawEntry {
            ref_str: outline_ref,
            kind: "note",
            style: None,
            quote: None,
            text: Some(text),
            to: None,
            bidirectional: false,
            rel: None,
            date: latest_date,
            plan: None,
            tr: None,
            tags: all_tags,
            by: None,
            ..Default::default()
        });
    }

    // Completed reading schedule days -> `read YYYY-MM-DD [plan "<name>"]`
    for (plan_id, day_map) in completed_days {
        let Some(plan) = plans.get(&plan_id) else {
            continue;
        };
        let mut date_to_reading: HashMap<String, String> = HashMap::new();
        for r in &plan.readings {
            if let Some(ref rd) = r.date {
                if let Some(nd) = normalize_date(Some(rd)) {
                    date_to_reading.insert(nd, r.reading.clone());
                }
            } else if let (Some(day), Some(ref sd)) = (r.day, schedule_start_date.as_ref()) {
                if let Some(dt) = add_days_iso(sd, day - 1) {
                    date_to_reading.insert(dt, r.reading.clone());
                }
            }
        }
        for (dt, done) in day_map {
            if !done {
                continue;
            }
            if let Some(reading_str) = date_to_reading.get(&dt) {
                for part in reading_str.split(|c| c == ';' || c == ',') {
                    if let Some((canon_ref, _)) = normalize_external_ref(part) {
                        entries.push(RawEntry {
                            ref_str: canon_ref,
                            kind: "read",
                            style: None,
                            quote: None,
                            text: None,
                            to: None,
                            bidirectional: false,
                            rel: None,
                            date: Some(dt.clone()),
                            plan: Some(plan.name.clone()),
                            tr: default_tr.map(str::to_string),
                            tags: Vec::new(),
                            by: None,
                            ..Default::default()
                        });
                    }
                }
            }
        }
    }

    (entries, skipped, detected_title)
}

fn escape_quoted(s: &str) -> String {
    s.replace('\\', "\\\\").replace('"', "\\\"")
}

fn entries_to_leaf_source(
    entries: &[RawEntry],
    header_by: &str,
    title: Option<&str>,
    extra_tags: &[String],
    doc_meta: Option<&MarkdownDocMeta>,
) -> String {
    let v11n = "eng";
    let header_date = doc_meta.and_then(|m| m.date.as_deref());

    let mut lines = Vec::new();
    if let Some(t) = title {
        lines.push(format!("title \"{}\"", escape_quoted(t)));
    }
    lines.push(format!("v11n {v11n}"));
    lines.push(format!("by {}", format_actor(header_by)));
    if let Some(d) = header_date {
        lines.push(format!("date {d}"));
    }

    let mut by_ref: BTreeMap<String, Vec<&RawEntry>> = BTreeMap::new();
    for e in entries {
        by_ref.entry(e.ref_str.clone()).or_default().push(e);
    }

    for (ref_key, list) in by_ref {
        lines.push(String::new());
        lines.push(format!("@{ref_key}"));
        for e in list {
            let mut meta = Vec::new();
            if e.kind == "xref" {
                if let Some(ref r) = e.rel {
                    if r != "see" {
                        meta.push(format!("rel {r}"));
                    }
                }
            }
            if e.kind == "read" {
                if let Some(ref p) = e.plan {
                    meta.push(format!("plan \"{}\"", escape_quoted(p)));
                }
            }
            if let Some(ref b) = e.by {
                if b != header_by {
                    meta.push(format!("by {}", format_actor(b)));
                }
            }
            if let Some(ref vb) = e.verified_by {
                let fvb = format_actor(vb);
                match e.verified_date {
                    Some(ref vd) => meta.push(format!("verified {fvb} {vd}")),
                    None => meta.push(format!("verified {fvb}")),
                }
            }
            if e.kind != "read" {
                if let Some(ref d) = e.date {
                    if header_date != Some(d.as_str()) {
                        meta.push(format!("date {d}"));
                    }
                }
            }
            if matches!(e.kind, "mark" | "read") {
                if let Some(ref tr) = e.tr {
                    meta.push(format!("tr {tr}"));
                }
            }
            let meta_str = if meta.is_empty() {
                String::new()
            } else {
                format!(" [{}]", meta.join(", "))
            };

            let mut all_tags = Vec::new();
            for raw_t in e.tags.iter().chain(extra_tags.iter()) {
                if let Some(nt) = normalize_tag(raw_t) {
                    if !all_tags.contains(&nt) {
                        all_tags.push(nt);
                    }
                }
            }
            let tag_str = if all_tags.is_empty() {
                String::new()
            } else {
                format!(" {}", all_tags.join(" "))
            };

            match e.kind {
                "mark" => {
                    let st = e.style.as_deref().unwrap_or("gold");
                    let q = e
                        .quote
                        .as_deref()
                        .map(|s| {
                            let flat: String = s.split_whitespace().collect::<Vec<_>>().join(" ");
                            format!(" \"{}\"", escape_quoted(&flat))
                        })
                        .unwrap_or_default();
                    if st == "none" && q.is_empty() && !tag_str.is_empty() {
                        lines.push(format!("  mark{tag_str}{meta_str}"));
                    } else {
                        let resolved_st = if st == "none" { "gold" } else { st };
                        lines.push(format!("  mark {resolved_st}{q}{tag_str}{meta_str}"));
                    }
                }
                "xref" => {
                    if let Some(ref to) = e.to {
                        let arrow = if e.bidirectional { "<->" } else { "->" };
                        lines.push(format!("  xref {arrow} {to}{meta_str}"));
                    }
                }
                "read" => {
                    if let Some(ref d) = e.date {
                        lines.push(format!("  read {d}{tag_str}{meta_str}"));
                    }
                }
                "note" => {
                    if let Some(ref text) = e.text {
                        let t = text.trim_end();
                        lines.push(format!("  note:{tag_str}{meta_str}"));
                        for nl in t.lines() {
                            if nl.trim().is_empty() {
                                lines.push(String::new());
                            } else {
                                lines.push(format!("    {}", nl.trim_end()));
                            }
                        }
                    }
                }
                _ => {}
            }
        }
    }

    if let Some(dm) = doc_meta {
        for c in &dm.chains {
            let mut meta = Vec::new();
            if c.rel != "see" {
                meta.push(format!("rel {}", c.rel));
            }
            if let Some(ref b) = c.by {
                if b != header_by {
                    meta.push(format!("by {}", format_actor(b)));
                }
            }
            if let Some(ref vb) = c.verified_by {
                let fvb = format_actor(vb);
                match c.verified_date {
                    Some(ref vd) => meta.push(format!("verified {fvb} {vd}")),
                    None => meta.push(format!("verified {fvb}")),
                }
            }
            if let Some(ref d) = c.date {
                if header_date != Some(d.as_str()) {
                    meta.push(format!("date {d}"));
                }
            }
            let meta_str = if meta.is_empty() {
                String::new()
            } else {
                format!(" [{}]", meta.join(", "))
            };
            lines.push(String::new());
            lines.push(format!("chain \"{}\"{meta_str}", escape_quoted(&c.name)));
            lines.push(format!("  {}", c.refs.join(" -> ")));
        }

        for r in &dm.rules {
            let mut meta = Vec::new();
            if let Some(ref b) = r.by {
                if b != header_by {
                    meta.push(format!("by {}", format_actor(b)));
                }
            }
            if let Some(ref vb) = r.verified_by {
                let fvb = format_actor(vb);
                match r.verified_date {
                    Some(ref vd) => meta.push(format!("verified {fvb} {vd}")),
                    None => meta.push(format!("verified {fvb}")),
                }
            }
            if let Some(ref d) = r.date {
                if header_date != Some(d.as_str()) {
                    meta.push(format!("date {d}"));
                }
            }
            let meta_str = if meta.is_empty() {
                String::new()
            } else {
                format!(" [{}]", meta.join(", "))
            };
            lines.push(String::new());
            lines.push(format!("rule \"{}\"{meta_str}", escape_quoted(&r.name)));
            lines.push(format!("  where {}", r.where_expr));
            if let Some(ref st) = r.style {
                if r.mark_tags.is_empty() {
                    lines.push(format!("  mark {st}"));
                } else {
                    lines.push(format!("  mark {st} {}", r.mark_tags.join(" ")));
                }
            }
            if !r.apply_tags.is_empty() {
                lines.push(format!("  tag {}", r.apply_tags.join(" ")));
            }
        }
    }

    let raw = lines.join("\n");
    combine_documents_to_source(
        &[LeafSourceFile { name: "import.leaf".into(), source: raw }],
        &CombineOptions {
            title: title.map(str::to_string),
            by: Some(header_by.to_string()),
            date: header_date.map(str::to_string),
            extra_tags: Vec::new(),
            tag_from_filename: false,
            dedupe: true,
            ..Default::default()
        },
    )
    .source
}

pub fn import_to_leaf(content: &str, opts: &ImportOptions) -> ImportResult {
    let fmt = match opts.format.as_deref().map(str::to_ascii_lowercase).as_deref() {
        None | Some("") | Some("auto") => detect_import_format(content, opts.filename.as_deref()),
        Some("md") => "markdown".into(),
        Some("htm") => "html".into(),
        Some("yv") => "youversion".into(),
        Some("route.bible") | Some("routebible") | Some("selah-vault") | Some("vault") | Some("jsonl") => "route-bible".into(),
        Some("bible-rs") | Some("biblers") | Some("simplymybible") | Some("bible.rasmic.xyz") => "bible-rs".into(),
        Some("readwise") | Some("olive-tree") | Some("olivetree") => "csv".into(),
        Some("openbible") | Some("xrefs") => "tsk".into(),
        Some("free-use-bible") | Some("helloao-commentary") => "helloao".into(),
        Some("creed") | Some("confession") | Some("catechism") | Some("creeds-json") => "creeds".into(),
        Some("utn") | Some("uw-tn") | Some("en-tn") => "unfoldingword".into(),
        Some("catena-bible") | Some("church-fathers") | Some("hcf") => "patristic".into(),
        Some("ccel") | Some("thml-xml") => "thml".into(),
        Some("andcross-points") | Some("andcross-tsv") => "andcross".into(),
        Some(other) => other.to_string(),
    };

    let mut warnings = Vec::new();
    let default_style = opts.default_style.as_deref().unwrap_or("gold");
    let default_tr = normalize_tr_code(opts.default_tr.as_deref());

    let mut extra_tags = Vec::new();
    for t in &opts.extra_tags {
        if let Some(nt) = normalize_tag(t) {
            if !extra_tags.contains(&nt) {
                extra_tags.push(nt);
            }
        }
    }
    if opts.tag_from_filename {
        if let Some(fname) = opts.filename.as_deref() {
            if let Some(ft) = tag_from_filename(fname) {
                if !extra_tags.contains(&ft) {
                    extra_tags.push(ft);
                }
            }
        }
    }

    let embedded_html_leaf = if fmt == "html" {
        extract_embedded_leaf_from_html(content)
    } else {
        None
    };
    if fmt == "leaf" || embedded_html_leaf.is_some() {
        let leaf_src = embedded_html_leaf.as_deref().unwrap_or(content);
        let formatted = if !extra_tags.is_empty() || opts.by.is_some() || opts.title.is_some() {
            combine_documents_to_source(
                &[LeafSourceFile {
                    name: opts.filename.clone().unwrap_or_else(|| "imported.leaf".into()),
                    source: leaf_src.to_string(),
                }],
                &CombineOptions {
                    title: opts.title.clone(),
                    by: opts.by.clone(),
                    date: None,
                    extra_tags,
                    tag_from_filename: false,
                    dedupe: true,
                    ..Default::default()
                },
            )
            .source
        } else {
            format_document(leaf_src)
        };
        let doc = parse_document(&formatted);
        return ImportResult {
            format: fmt,
            source: formatted,
            imported_marks: doc.artifacts.iter().filter(|a| matches!(a, Artifact::Mark { .. })).count(),
            imported_notes: doc.artifacts.iter().filter(|a| matches!(a, Artifact::Note { .. })).count(),
            imported_xrefs: doc.artifacts.iter().filter(|a| matches!(a, Artifact::Xref { .. })).count(),
            imported_reads: doc.artifacts.iter().filter(|a| matches!(a, Artifact::Read { .. })).count(),
            skipped: 0,
            warnings: doc
                .diagnostics
                .iter()
                .filter(|d| d.severity == "error")
                .map(|d| format!("Line {} [{}]: {}", d.line, d.code, d.message))
                .collect(),
        };
    }

    let mut detected_title: Option<String> = None;
    let mut md_meta: Option<MarkdownDocMeta> = None;
    if fmt == "json" {
        if let Ok(root) = parse_json(content) {
            if root.get("artifacts").and_then(JsonVal::as_arr).is_some()
                && (root.get("header").is_some()
                    || root.get("chains").is_some()
                    || root.get("rules").is_some())
            {
                let mut doc = interleaf_core::parsed_document_from_json(&root);
                if doc.header.by.is_none() {
                    if let Some(by) = opts.by.as_deref().filter(|b| parse_actor(b).is_some()) {
                        doc.header.by = Some(by.to_string());
                    }
                }
                if doc.header.title.is_none() {
                    if let Some(t) = opts.title.clone() {
                        doc.header.title = Some(t);
                    }
                }
                let source = interleaf_core::serialize_document(&doc);
                let reparsed = parse_document(&source);
                return ImportResult {
                    format: fmt,
                    source,
                    imported_marks: reparsed
                        .artifacts
                        .iter()
                        .filter(|a| matches!(a, Artifact::Mark { .. }))
                        .count(),
                    imported_notes: reparsed
                        .artifacts
                        .iter()
                        .filter(|a| matches!(a, Artifact::Note { .. }))
                        .count(),
                    imported_xrefs: reparsed
                        .artifacts
                        .iter()
                        .filter(|a| matches!(a, Artifact::Xref { .. }))
                        .count(),
                    imported_reads: reparsed
                        .artifacts
                        .iter()
                        .filter(|a| matches!(a, Artifact::Read { .. }))
                        .count(),
                    skipped: 0,
                    warnings,
                };
            }
        }
    }

    let (mut entries, mut skipped) = match fmt.as_str() {
        "route-bible" => {
            let (e, s, t) = import_route_bible(content, default_style, default_tr.as_deref(), &mut warnings);
            detected_title = t;
            (e, s)
        }
        "bible-rs" => bible_rs::import_bible_rs(content, default_style, default_tr.as_deref(), &mut warnings),
        "csv" | "tsv" => import_csv(content, default_style, default_tr.as_deref(), &mut warnings),
        "tsk" => import_tsk(content, opts.min_votes, &mut warnings),
        "helloao" => {
            let (e, s, m) = commentary::import_helloao(content, &mut warnings);
            detected_title = m.title.clone();
            md_meta = Some(m);
            (e, s)
        }
        "creeds" => {
            let (e, s, m) = commentary::import_creeds(content, &mut warnings);
            detected_title = m.title.clone();
            md_meta = Some(m);
            (e, s)
        }
        "unfoldingword" => {
            let (e, s, m) = commentary::import_unfoldingword(content, opts.filename.as_deref(), &mut warnings);
            detected_title = m.title.clone();
            md_meta = Some(m);
            (e, s)
        }
        "patristic" => {
            let (e, s, m) = commentary::import_patristic(content, opts.filename.as_deref(), &mut warnings);
            detected_title = m.title.clone();
            md_meta = Some(m);
            (e, s)
        }
        "thml" => {
            let (e, s, m) = thml::import_thml(content, &mut warnings);
            detected_title = m.title.clone();
            md_meta = Some(m);
            (e, s)
        }
        "andcross" => {
            let (e, s, m) = andcross::import_andcross(content, &mut warnings);
            detected_title = m.title.clone();
            md_meta = Some(m);
            (e, s)
        }
        "json" => import_json(content, default_style, default_tr.as_deref(), &mut warnings),
        "youversion" => {
            let trimmed = content.trim_start();
            if trimmed.starts_with('{') || trimmed.starts_with('[') {
                import_json(content, default_style, default_tr.as_deref(), &mut warnings)
            } else {
                let (e, s, m) = import_markdown_or_text(
                    content,
                    default_style,
                    default_tr.as_deref(),
                    opts.title.as_deref(),
                    &mut warnings,
                );
                detected_title = m.title.clone();
                md_meta = Some(m);
                (e, s)
            }
        }
        "html" => {
            let md_text = html_to_import_text_with_options(content, true);
            let (e, s, m) = import_markdown_or_text(
                &md_text,
                default_style,
                default_tr.as_deref(),
                opts.title.as_deref(),
                &mut warnings,
            );
            detected_title = m.title.clone();
            md_meta = Some(m);
            (e, s)
        }
        "treatise" => {
            let md_text = if content.trim_start().starts_with('<') {
                html_to_import_text_with_options(content, true)
            } else {
                content.to_string()
            };
            let (e, s, m) = import_treatise_text(
                &md_text,
                opts.title.as_deref(),
                opts.by.as_deref(),
                None,
                &[],
            );
            detected_title = m.title.clone();
            md_meta = Some(m);
            (e, s)
        }
        "logos" => {
            let trimmed = content.trim_start();
            let first_line = trimmed.lines().next().unwrap_or("");
            if trimmed.starts_with('{') || trimmed.starts_with('[') {
                import_json(content, default_style, default_tr.as_deref(), &mut warnings)
            } else if trimmed.starts_with('<') {
                let md_text = html_to_import_text(content);
                let (e, s, m) = import_markdown_or_text(
                    &md_text,
                    default_style,
                    default_tr.as_deref(),
                    opts.title.as_deref(),
                    &mut warnings,
                );
                detected_title = m.title.clone();
                md_meta = Some(m);
                (e, s)
            } else if first_line.contains(',') && !first_line.contains(':') {
                import_csv(content, default_style, default_tr.as_deref(), &mut warnings)
            } else {
                let (e, s, m) = import_markdown_or_text(
                    content,
                    default_style,
                    default_tr.as_deref(),
                    opts.title.as_deref(),
                    &mut warnings,
                );
                detected_title = m.title.clone();
                md_meta = Some(m);
                (e, s)
            }
        }
        _ => {
            let (e, s, m) = import_markdown_or_text(
                content,
                default_style,
                default_tr.as_deref(),
                opts.title.as_deref(),
                &mut warnings,
            );
            detected_title = m.title.clone();
            md_meta = Some(m);
            (e, s)
        }
    };

    let header_by = opts
        .by
        .as_deref()
        .filter(|b| parse_actor(b).is_some())
        .map(str::to_string)
        .or_else(|| md_meta.as_ref().and_then(|m| m.by.clone()))
        .unwrap_or_else(|| if fmt == "tsk" { "source:tsk".into() } else { "human:reader".into() });

    if !opts.reference_verses.is_empty() {
        commentary::scrub_entries_with_reference_verses(
            &mut entries,
            &mut skipped,
            &fmt,
            Some(header_by.as_str()),
            &opts.reference_verses,
        );
    }

    let title = opts.title.clone().or(detected_title).or_else(|| {
        opts.filename.as_deref().map(|f| {
            let base = f.rsplit(['/', '\\']).next().unwrap_or(f);
            format!("Imported from {base}")
        })
    });

    let source = entries_to_leaf_source(
        &entries,
        &header_by,
        title.as_deref(),
        &extra_tags,
        md_meta.as_ref(),
    );
    let doc = parse_document(&source);

    ImportResult {
        format: fmt,
        source,
        imported_marks: doc.artifacts.iter().filter(|a| matches!(a, Artifact::Mark { .. })).count(),
        imported_notes: doc.artifacts.iter().filter(|a| matches!(a, Artifact::Note { .. })).count(),
        imported_xrefs: doc.artifacts.iter().filter(|a| matches!(a, Artifact::Xref { .. })).count(),
        imported_reads: doc.artifacts.iter().filter(|a| matches!(a, Artifact::Read { .. })).count(),
        skipped,
        warnings,
    }
}

