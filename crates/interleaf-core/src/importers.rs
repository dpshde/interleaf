use crate::parser::{format_document, parse_actor, parse_document, Artifact};
use crate::refs::{parse_ref, BOOKS};
use crate::workspace::{
    combine_documents_to_source, normalize_tag, tag_from_filename, CombineOptions, LeafSourceFile,
};
use std::collections::BTreeMap;

#[derive(Debug, Clone, Default)]
pub struct ImportOptions {
    pub format: Option<String>, // auto | leaf | markdown | obsidian | csv | tsv | youversion | logos | tsk | json
    pub filename: Option<String>,
    pub by: Option<String>,
    pub title: Option<String>,
    pub default_style: Option<String>,
    pub default_tr: Option<String>,
    pub extra_tags: Vec<String>,
    pub tag_from_filename: bool,
    pub min_votes: i64,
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

#[derive(Debug, Clone)]
struct RawEntry {
    ref_str: String,
    kind: &'static str, // mark | note | xref | read
    style: Option<String>,
    quote: Option<String>,
    text: Option<String>,
    to: Option<String>,
    bidirectional: bool,
    rel: Option<String>,
    date: Option<String>,
    plan: Option<String>,
    tr: Option<String>,
    tags: Vec<String>,
    by: Option<String>,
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
        "gold" | "blue" | "green" | "pink" | "purple" | "orange" | "underline"
    ) {
        return s;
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
            let mo: u8 = s[5..7].parse().ok()?;
            let dy: u8 = s[8..10].parse().ok()?;
            if (1..=12).contains(&mo) && (1..=31).contains(&dy) {
                return Some(s[..10].to_string());
            }
        }
    }
    // YYYY/M/D or M/D/YYYY
    let slash: Vec<&str> = s.split(|c: char| c == '/' || c.is_whitespace()).collect();
    if slash.len() >= 3 {
        if let (Ok(a), Ok(b), Ok(c)) = (
            slash[0].parse::<u16>(),
            slash[1].parse::<u16>(),
            slash[2].parse::<u16>(),
        ) {
            if a >= 1000 && (1..=12).contains(&b) && (1..=31).contains(&c) {
                return Some(format!("{a:04}-{b:02}-{c:02}"));
            }
            if c >= 1000 && (1..=12).contains(&a) && (1..=31).contains(&b) {
                return Some(format!("{c:04}-{a:02}-{b:02}"));
            }
        }
    }
    // Month DD, YYYY
    let words: Vec<&str> = s.split_whitespace().collect();
    if words.len() >= 3 {
        let mo = match words[0].to_ascii_lowercase().as_str() {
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
        };
        if let Some(m) = mo {
            let day: u8 = words[1].trim_end_matches(',').parse().ok()?;
            let year: u16 = words[2].trim_end_matches(',').parse().ok()?;
            if (1..=31).contains(&day) && year >= 1000 {
                return Some(format!("{year:04}-{m:02}-{day:02}"));
            }
        }
    }
    None
}

fn normalize_tr_code(raw: Option<&str>) -> Option<String> {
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

fn extract_inline_tags(text: &str) -> Vec<String> {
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

    if ext == "json" || trimmed.starts_with('{') || trimmed.starts_with('[') {
        if (head.contains("\"highlights\"") || head.contains("\"blocks\"") || head.contains("\"passages\""))
            && (head.contains("\"seq\"") || head.contains("\"library\"") || head.contains("\"completedByPlan\""))
        {
            return "route-bible".into();
        }
        if head.contains("\"human_reference\"")
            || head.contains("\"version_abbreviation\"")
            || head.contains("\"usfm\"")
            || head.contains("\"references\"")
        {
            return "youversion".into();
        }
        let low = head.to_ascii_lowercase();
        if low.contains("\"anchor\"") || low.contains("\"notebook\"") || low.contains("\"highlightstyle\"") {
            return "logos".into();
        }
        return "json".into();
    }

    let first_line = head.lines().next().unwrap_or("");
    if ext == "tsv" || first_line.to_ascii_lowercase().starts_with("from verse\tto verse") {
        if first_line.to_ascii_lowercase().starts_with("from verse\tto verse") {
            return "tsk".into();
        }
        return "csv".into();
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

    let low_head = head.to_ascii_lowercase();
    if (low_head.contains("bible:") || low_head.contains("anchor:"))
        && (low_head.contains("highlight:") || low_head.contains("notebook:") || low_head.contains("created:"))
    {
        return "logos".into();
    }

    "markdown".into()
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

#[derive(Debug, Clone)]
pub(crate) enum JsonVal {
    Null,
    Bool(bool),
    Num(f64),
    Str(String),
    Arr(Vec<JsonVal>),
    Obj(Vec<(String, JsonVal)>),
}

impl JsonVal {
    pub(crate) fn as_str(&self) -> Option<&str> {
        match self {
            JsonVal::Str(s) => Some(s.as_str()),
            _ => None,
        }
    }
    pub(crate) fn as_bool(&self) -> Option<bool> {
        match self {
            JsonVal::Bool(b) => Some(*b),
            _ => None,
        }
    }
    pub(crate) fn as_f64(&self) -> Option<f64> {
        match self {
            JsonVal::Num(n) => Some(*n),
            _ => None,
        }
    }
    pub(crate) fn as_i64(&self) -> Option<i64> {
        self.as_f64().map(|n| n as i64)
    }
    pub(crate) fn as_arr(&self) -> Option<&[JsonVal]> {
        match self {
            JsonVal::Arr(a) => Some(a.as_slice()),
            _ => None,
        }
    }
    pub(crate) fn as_obj(&self) -> Option<&[(String, JsonVal)]> {
        match self {
            JsonVal::Obj(entries) => Some(entries.as_slice()),
            _ => None,
        }
    }
    pub(crate) fn get(&self, key: &str) -> Option<&JsonVal> {
        match self {
            JsonVal::Obj(entries) => entries.iter().find(|(k, _)| k == key).map(|(_, v)| v),
            _ => None,
        }
    }
}

#[cfg(test)]
pub(crate) fn parse_json(s: &str) -> Result<JsonVal, String> {
    JsonParser::new(s).parse_val()
}

struct JsonParser<'a> {
    bytes: &'a [u8],
    pos: usize,
}

impl<'a> JsonParser<'a> {
    fn new(s: &'a str) -> Self {
        Self { bytes: s.as_bytes(), pos: 0 }
    }
    fn skip_ws(&mut self) {
        while self.pos < self.bytes.len() && self.bytes[self.pos].is_ascii_whitespace() {
            self.pos += 1;
        }
    }
    fn peek(&self) -> Option<u8> {
        self.bytes.get(self.pos).copied()
    }
    fn parse_val(&mut self) -> Result<JsonVal, String> {
        self.skip_ws();
        match self.peek() {
            Some(b'"') => self.parse_str().map(JsonVal::Str),
            Some(b'[') => self.parse_arr(),
            Some(b'{') => self.parse_obj(),
            Some(b't') => self.expect_lit(b"true").map(|_| JsonVal::Bool(true)),
            Some(b'f') => self.expect_lit(b"false").map(|_| JsonVal::Bool(false)),
            Some(b'n') => self.expect_lit(b"null").map(|_| JsonVal::Null),
            Some(b'-') | Some(b'0'..=b'9') => self.parse_num(),
            Some(c) => Err(format!("Unexpected byte '{}' at {}", c as char, self.pos)),
            None => Err("Unexpected end of JSON".into()),
        }
    }
    fn expect_lit(&mut self, lit: &[u8]) -> Result<(), String> {
        if self.bytes[self.pos..].starts_with(lit) {
            self.pos += lit.len();
            Ok(())
        } else {
            Err(format!("Invalid literal at {}", self.pos))
        }
    }
    fn parse_str(&mut self) -> Result<String, String> {
        if self.peek() != Some(b'"') {
            return Err("Expected '\"'".into());
        }
        self.pos += 1;
        let mut out = String::new();
        while self.pos < self.bytes.len() {
            let b = self.bytes[self.pos];
            if b == b'"' {
                self.pos += 1;
                return Ok(out);
            }
            if b == b'\\' {
                self.pos += 1;
                if self.pos >= self.bytes.len() {
                    return Err("Unterminated escape".into());
                }
                match self.bytes[self.pos] {
                    b'"' => { out.push('"'); self.pos += 1; }
                    b'\\' => { out.push('\\'); self.pos += 1; }
                    b'/' => { out.push('/'); self.pos += 1; }
                    b'n' => { out.push('\n'); self.pos += 1; }
                    b'r' => { out.push('\r'); self.pos += 1; }
                    b't' => { out.push('\t'); self.pos += 1; }
                    b'b' => { out.push('\u{0008}'); self.pos += 1; }
                    b'f' => { out.push('\u{000C}'); self.pos += 1; }
                    b'u' => {
                        self.pos += 1;
                        if self.pos + 4 > self.bytes.len() {
                            return Err("Truncated \\u escape".into());
                        }
                        let hex = std::str::from_utf8(&self.bytes[self.pos..self.pos + 4])
                            .map_err(|_| "Invalid UTF-8 in \\u escape".to_string())?;
                        let code = u32::from_str_radix(hex, 16)
                            .map_err(|_| "Invalid hex in \\u escape".to_string())?;
                        self.pos += 4;
                        if let Some(ch) = char::from_u32(code) {
                            out.push(ch);
                        }
                    }
                    other => {
                        out.push(other as char);
                        self.pos += 1;
                    }
                }
            } else {
                let s = std::str::from_utf8(&self.bytes[self.pos..])
                    .map_err(|_| "Invalid UTF-8 in JSON string".to_string())?;
                let ch = s.chars().next().unwrap();
                out.push(ch);
                self.pos += ch.len_utf8();
            }
        }
        Err("Unterminated JSON string".into())
    }
    fn parse_num(&mut self) -> Result<JsonVal, String> {
        let start = self.pos;
        while self.pos < self.bytes.len()
            && matches!(
                self.bytes[self.pos],
                b'-' | b'+' | b'.' | b'e' | b'E' | b'0'..=b'9'
            )
        {
            self.pos += 1;
        }
        let s = std::str::from_utf8(&self.bytes[start..self.pos]).map_err(|_| "Bad number")?;
        let n: f64 = s.parse().map_err(|_| format!("Invalid number '{s}'"))?;
        Ok(JsonVal::Num(n))
    }
    fn parse_arr(&mut self) -> Result<JsonVal, String> {
        self.pos += 1; // '['
        let mut items = Vec::new();
        self.skip_ws();
        if self.peek() == Some(b']') {
            self.pos += 1;
            return Ok(JsonVal::Arr(items));
        }
        loop {
            items.push(self.parse_val()?);
            self.skip_ws();
            match self.peek() {
                Some(b',') => self.pos += 1,
                Some(b']') => { self.pos += 1; return Ok(JsonVal::Arr(items)); }
                _ => return Err(format!("Expected ',' or ']' at {}", self.pos)),
            }
        }
    }
    fn parse_obj(&mut self) -> Result<JsonVal, String> {
        self.pos += 1; // '{'
        let mut pairs = Vec::new();
        self.skip_ws();
        if self.peek() == Some(b'}') {
            self.pos += 1;
            return Ok(JsonVal::Obj(pairs));
        }
        loop {
            self.skip_ws();
            let key = self.parse_str()?;
            self.skip_ws();
            if self.peek() != Some(b':') {
                return Err(format!("Expected ':' at {}", self.pos));
            }
            self.pos += 1;
            let val = self.parse_val()?;
            pairs.push((key, val));
            self.skip_ws();
            match self.peek() {
                Some(b',') => self.pos += 1,
                Some(b'}') => { self.pos += 1; return Ok(JsonVal::Obj(pairs)); }
                _ => return Err(format!("Expected ',' or '}}' at {}", self.pos)),
            }
        }
    }
}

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

    let Some(c_ref) = col(&["ref", "reference", "anchor", "verse", "passage", "location", "scripture", "bible_reference"]) else {
        warnings.push("CSV/TSV missing a recognized reference column (expected Reference, Ref, Anchor, Verse, or Passage).".into());
        return (Vec::new(), rows.len() - 1);
    };

    let c_kind = col(&["kind", "type", "artifact", "category"]);
    let c_note = col(&["note", "notes", "content", "body", "comment", "text"]);
    let c_quote = col(&["quote", "highlight", "selected_text", "selection", "excerpt", "passage_text"]);
    let c_style = col(&["style", "color", "highlight_color", "highlight_style", "marker"]);
    let c_tags = col(&["tags", "tag", "labels", "label", "notebook", "folder", "topic"]);
    let c_date = col(&["date", "created", "created_at", "updated", "updated_at", "highlighted_at", "timestamp"]);
    let c_tr = col(&["tr", "translation", "version", "bible_version"]);
    let c_plan = col(&["plan", "reading_plan"]);
    let c_xref = col(&["xref", "xrefs", "cross_reference", "cross_references", "to", "target"]);
    let c_rel = col(&["rel", "relation", "relationship"]);
    let c_by = col(&["by", "author", "source"]);

    fn cell<'a>(row: &'a [String], idx: Option<usize>) -> &'a str {
        idx.and_then(|i| row.get(i)).map(|s| s.trim()).unwrap_or("")
    }

    let mut entries = Vec::new();
    let mut skipped = 0usize;

    for (r_idx, row) in rows.iter().enumerate().skip(1) {
        let raw_ref = cell(row, Some(c_ref));
        let Some((canon_ref, ref_tr)) = normalize_external_ref(raw_ref) else {
            skipped += 1;
            warnings.push(format!("Row {}: skipped unrecognized Bible reference '{raw_ref}'.", r_idx + 1));
            continue;
        };

        let kind_raw = cell(row, c_kind).to_ascii_lowercase();
        let note_text = cell(row, c_note);
        let quote_text = cell(row, c_quote);
        let style_raw = cell(row, c_style);
        let tags = parse_tags_str(cell(row, c_tags));
        let date = normalize_date(Some(cell(row, c_date)));
        let tr = normalize_tr_code(Some(cell(row, c_tr)))
            .or(ref_tr)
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
                });
            } else {
                skipped += 1;
            }
            continue;
        }

        let mut emitted = false;
        if !xref_raw.is_empty() {
            for target in xref_raw.split(|c| c == ';' || c == ',') {
                if let Some((to_ref, _)) = normalize_external_ref(target) {
                    entries.push(RawEntry {
                        ref_str: canon_ref.clone(),
                        kind: "xref",
                        style: None,
                        quote: None,
                        text: None,
                        to: Some(to_ref),
                        bidirectional: false,
                        rel: Some(rel.clone()),
                        date: date.clone(),
                        plan: None,
                        tr: None,
                        tags: Vec::new(),
                        by: by.clone(),
                    });
                    emitted = true;
                }
            }
        }
        if !quote_text.is_empty() || !style_raw.is_empty() || kind_raw == "highlight" || kind_raw == "mark" {
            entries.push(RawEntry {
                ref_str: canon_ref.clone(),
                kind: "mark",
                style: Some(map_color_to_style(Some(style_raw), default_style)),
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
            });
            emitted = true;
        }
        if !note_text.is_empty() {
            let mut note_tags = tags.clone();
            note_tags.extend(extract_inline_tags(note_text));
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
            });
            emitted = true;
        }
        if !emitted {
            entries.push(RawEntry {
                ref_str: canon_ref,
                kind: "mark",
                style: Some(default_style.to_string()),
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

fn collect_json_array(
    arr: &[JsonVal],
    fallback_kind: &str,
    default_style: &str,
    default_tr: Option<&str>,
    entries: &mut Vec<RawEntry>,
    skipped: &mut usize,
) {
    for item in arr {
        let mut ref_candidates = Vec::new();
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
                ref_candidates.push(c);
            }
        }
        for k in ["human_reference", "usfm", "ref", "reference", "anchor"] {
            if let Some(s) = item.get(k).and_then(JsonVal::as_str) {
                ref_candidates.push(s.to_string());
            }
        }
        let resolved = ref_candidates.iter().find_map(|c| normalize_external_ref(c));
        let Some((canon_ref, ref_tr)) = resolved else {
            *skipped += 1;
            continue;
        };

        let date = ["created_dt", "updated_dt", "created_at", "date", "created"]
            .iter()
            .find_map(|k| normalize_date(item.get(k).and_then(JsonVal::as_str)));
        let tr = ["version_abbreviation", "translation", "tr", "version"]
            .iter()
            .find_map(|k| normalize_tr_code(item.get(k).and_then(JsonVal::as_str)))
            .or(ref_tr)
            .or_else(|| default_tr.map(str::to_string));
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
        let note_text = ["note", "content", "body", "text"]
            .iter()
            .find_map(|k| item.get(k).and_then(JsonVal::as_str))
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let by = item
            .get("by")
            .and_then(JsonVal::as_str)
            .filter(|s| parse_actor(s).is_some())
            .map(str::to_string);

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
            });
        }
        let explicit_note = item.get("note").is_some() || item.get("content").is_some();
        if let Some(nt) = note_text {
            if fallback_kind == "note" || (quote.is_none() && color.is_none()) || explicit_note {
                let mut ntags = tags.clone();
                ntags.extend(extract_inline_tags(&nt));
                entries.push(RawEntry {
                    ref_str: canon_ref.clone(),
                    kind: "note",
                    style: None,
                    quote: None,
                    text: Some(nt),
                    to: None,
                    bidirectional: false,
                    rel: None,
                    date: date.clone(),
                    plan: None,
                    tr: None,
                    tags: ntags,
                    by: by.clone(),
                });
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
    let mut parser = JsonParser::new(content);
    let root = match parser.parse_val() {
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
            let blame_by = a
                .get("blame")
                .and_then(|b| b.get("by"))
                .and_then(JsonVal::as_str)
                .map(str::to_string);
            let blame_date = normalize_date(a.get("blame").and_then(|b| b.get("date")).and_then(JsonVal::as_str));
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
    // Markdown heading (`## Romans 8:1-2` or `## Romans 8:1 — Title`)
    if trimmed.starts_with('#') && trimmed.trim_start_matches('#').starts_with(' ') {
        let heading = trimmed.trim_start_matches('#').trim();
        for sep in [" — ", " – ", " - "] {
            if let Some((lhs, rhs)) = heading.split_once(sep) {
                if let Some((r, tr)) = normalize_external_ref(lhs) {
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

fn import_markdown_or_text(
    content: &str,
    default_style: &str,
    default_tr: Option<&str>,
    warnings: &mut Vec<String>,
) -> (Vec<RawEntry>, usize) {
    let lines: Vec<&str> = content.lines().collect();
    let mut entries = Vec::new();
    let mut skipped = 0usize;

    let mut doc_tags = Vec::new();
    let mut doc_date: Option<String> = None;
    let mut start_idx = 0usize;

    if lines.first().is_some_and(|l| l.trim() == "---") {
        for (i, line) in lines.iter().enumerate().skip(1) {
            let t = line.trim();
            if t == "---" {
                start_idx = i + 1;
                break;
            }
            let low = t.to_ascii_lowercase();
            if low.starts_with("tags:") || low.starts_with("tag:") {
                if let Some((_, val)) = t.split_once(':') {
                    let clean = val.trim().trim_start_matches('[').trim_end_matches(']');
                    doc_tags.extend(parse_tags_str(clean));
                }
            } else if low.starts_with("date:") || low.starts_with("created:") {
                if let Some((_, val)) = t.split_once(':') {
                    doc_date = normalize_date(Some(val)).or(doc_date);
                }
            }
        }
    }

    let mut current_ref: Option<String> = None;
    let mut current_tr: Option<String> = default_tr.map(str::to_string);
    let mut current_date: Option<String> = doc_date.clone();
    let mut current_style: Option<String> = None;
    let mut current_tags: Vec<String> = doc_tags.clone();
    let mut note_buf: Vec<String> = Vec::new();

    let flush_note = |cur_ref: &Option<String>,
                      cur_tr: &Option<String>,
                      cur_date: &Option<String>,
                      cur_style: &mut Option<String>,
                      cur_tags: &[String],
                      buf: &mut Vec<String>,
                      out: &mut Vec<RawEntry>| {
        while buf.first().is_some_and(|l| l.trim().is_empty()) {
            buf.remove(0);
        }
        while buf.last().is_some_and(|l| l.trim().is_empty()) {
            buf.pop();
        }
        if let Some(r) = cur_ref {
            if !buf.is_empty() {
                let text = buf.join("\n");
                let mut tags = cur_tags.to_vec();
                tags.extend(extract_inline_tags(&text));
                out.push(RawEntry {
                    ref_str: r.clone(),
                    kind: "note",
                    style: None,
                    quote: None,
                    text: Some(text),
                    to: None,
                    bidirectional: false,
                    rel: None,
                    date: cur_date.clone(),
                    plan: None,
                    tr: None,
                    tags,
                    by: None,
                });
            } else if let Some(st) = cur_style.as_ref() {
                out.push(RawEntry {
                    ref_str: r.clone(),
                    kind: "mark",
                    style: Some(st.clone()),
                    quote: None,
                    text: None,
                    to: None,
                    bidirectional: false,
                    rel: None,
                    date: cur_date.clone(),
                    plan: None,
                    tr: cur_tr.clone(),
                    tags: cur_tags.to_vec(),
                    by: None,
                });
            }
        }
        buf.clear();
        *cur_style = None;
    };

    for raw in &lines[start_idx..] {
        let trimmed = raw.trim();
        if trimmed.len() >= 3 && (trimmed.chars().all(|c| c == '-') || trimmed.chars().all(|c| c == '*') || trimmed.chars().all(|c| c == '_')) {
            flush_note(&current_ref, &current_tr, &current_date, &mut current_style, &current_tags, &mut note_buf, &mut entries);
            continue;
        }

        if let Some((r, tr, rest)) = try_extract_ref_line(trimmed) {
            flush_note(&current_ref, &current_tr, &current_date, &mut current_style, &current_tags, &mut note_buf, &mut entries);
            current_ref = Some(r);
            current_tr = tr.or_else(|| default_tr.map(str::to_string));
            current_date = doc_date.clone();
            current_tags = doc_tags.clone();
            if !rest.is_empty() {
                note_buf.push(rest);
            }
            continue;
        }

        let Some(ref active_ref) = current_ref else {
            if !trimmed.is_empty() && !trimmed.starts_with('#') {
                skipped += 1;
            }
            continue;
        };

        let low = trimmed.to_ascii_lowercase();
        if let Some((_, val)) = trimmed.split_once(':') {
            if matches!(low.split(':').next(), Some("highlight" | "color" | "style")) {
                current_style = Some(map_color_to_style(Some(val), default_style));
                continue;
            }
            if matches!(low.split(':').next(), Some("date" | "created" | "updated")) {
                current_date = normalize_date(Some(val)).or(current_date);
                continue;
            }
            if matches!(low.split(':').next(), Some("tag" | "tags" | "label" | "labels" | "notebook")) {
                current_tags.extend(parse_tags_str(val));
                continue;
            }
            if matches!(low.split(':').next(), Some("xref" | "cross-ref" | "cross-reference" | "cross-references" | "see")) {
                for seg in val.split(|c| c == ',' || c == ';') {
                    if let Some((to_ref, _)) = normalize_external_ref(seg) {
                        entries.push(RawEntry {
                            ref_str: active_ref.clone(),
                            kind: "xref",
                            style: None,
                            quote: None,
                            text: None,
                            to: Some(to_ref),
                            bidirectional: false,
                            rel: Some("see".into()),
                            date: current_date.clone(),
                            plan: None,
                            tr: None,
                            tags: Vec::new(),
                            by: None,
                        });
                    }
                }
                continue;
            }
            if low.starts_with("note:") {
                let v = val.trim();
                if !v.is_empty() {
                    note_buf.push(v.to_string());
                }
                continue;
            }
        }

        if let Some(bq) = trimmed.strip_prefix('>') {
            let q = bq.trim().trim_matches(|c| c == '"' || c == '“' || c == '”').trim();
            if !q.is_empty() {
                entries.push(RawEntry {
                    ref_str: active_ref.clone(),
                    kind: "mark",
                    style: Some(current_style.take().unwrap_or_else(|| default_style.to_string())),
                    quote: Some(q.to_string()),
                    text: None,
                    to: None,
                    bidirectional: false,
                    rel: None,
                    date: current_date.clone(),
                    plan: None,
                    tr: current_tr.clone(),
                    tags: current_tags.clone(),
                    by: None,
                });
            }
            continue;
        }

        let is_quoted_line = (trimmed.starts_with('"') && trimmed.ends_with('"'))
            || (trimmed.starts_with('“') && trimmed.ends_with('”'));
        if is_quoted_line && note_buf.is_empty() && trimmed.len() >= 6 && trimmed.len() <= 200 {
            let q = trimmed.trim_matches(|c| c == '"' || c == '“' || c == '”').trim();
            if !q.is_empty() {
                entries.push(RawEntry {
                    ref_str: active_ref.clone(),
                    kind: "mark",
                    style: Some(current_style.take().unwrap_or_else(|| default_style.to_string())),
                    quote: Some(q.to_string()),
                    text: None,
                    to: None,
                    bidirectional: false,
                    rel: None,
                    date: current_date.clone(),
                    plan: None,
                    tr: current_tr.clone(),
                    tags: current_tags.clone(),
                    by: None,
                });
                continue;
            }
        }

        if !trimmed.is_empty() || !note_buf.is_empty() {
            note_buf.push(trimmed.to_string());
        }
    }

    flush_note(&current_ref, &current_tr, &current_date, &mut current_style, &current_tags, &mut note_buf, &mut entries);

    if entries.is_empty() && !content.trim().is_empty() {
        warnings.push("No Bible reference headings or passage anchors found in text/Markdown input.".into());
    }

    (entries, skipped)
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

fn iso_date_from_ms(ms: i64) -> Option<String> {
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

fn add_days_iso(start_iso: &str, delta_days: i64) -> Option<String> {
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
        let mut p = JsonParser::new(trimmed);
        match p.parse_val() {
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
            let mut p = JsonParser::new(trimmed);
            if let Ok(val) = p.parse_val() {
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
                let mut p = JsonParser::new(line);
                match p.parse_val() {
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
) -> String {
    let mut lines = Vec::new();
    if let Some(t) = title {
        lines.push(format!("title \"{}\"", escape_quoted(t)));
    }
    lines.push("v11n eng".into());
    lines.push(format!("by {header_by}"));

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
                    meta.push(format!("by {b}"));
                }
            }
            if e.kind != "read" {
                if let Some(ref d) = e.date {
                    meta.push(format!("date {d}"));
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
                    lines.push(format!("  mark {st}{q}{tag_str}{meta_str}"));
                }
                "xref" => {
                    if let Some(ref to) = e.to {
                        let arrow = if e.bidirectional { "<->" } else { "->" };
                        lines.push(format!("  xref {arrow} {to}{meta_str}"));
                    }
                }
                "read" => {
                    if let Some(ref d) = e.date {
                        lines.push(format!("  read {d}{meta_str}"));
                    }
                }
                "note" => {
                    if let Some(ref text) = e.text {
                        let t = text.trim();
                        if t.contains('\n') || t.contains('"') {
                            lines.push(format!("  note:{tag_str}{meta_str}"));
                            for nl in t.lines() {
                                if nl.trim().is_empty() {
                                    lines.push(String::new());
                                } else {
                                    lines.push(format!("    {}", nl.trim()));
                                }
                            }
                        } else {
                            lines.push(format!("  note \"{}\"{tag_str}{meta_str}", escape_quoted(t)));
                        }
                    }
                }
                _ => {}
            }
        }
    }

    let raw = lines.join("\n");
    combine_documents_to_source(
        &[LeafSourceFile { name: "import.leaf".into(), source: raw }],
        &CombineOptions {
            title: title.map(str::to_string),
            by: Some(header_by.to_string()),
            date: None,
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
        Some("yv") => "youversion".into(),
        Some("route.bible") | Some("routebible") | Some("selah-vault") | Some("vault") | Some("jsonl") => "route-bible".into(),
        Some("readwise") => "csv".into(),
        Some("openbible") | Some("xrefs") => "tsk".into(),
        Some(other) => other.to_string(),
    };

    let mut warnings = Vec::new();
    let default_style = opts.default_style.as_deref().unwrap_or("gold");
    let default_tr = normalize_tr_code(opts.default_tr.as_deref());
    let header_by = opts
        .by
        .as_deref()
        .filter(|b| parse_actor(b).is_some())
        .map(str::to_string)
        .unwrap_or_else(|| if fmt == "tsk" { "source:tsk".into() } else { "human:dylan".into() });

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

    if fmt == "leaf" {
        let formatted = if !extra_tags.is_empty() || opts.by.is_some() || opts.title.is_some() {
            combine_documents_to_source(
                &[LeafSourceFile {
                    name: opts.filename.clone().unwrap_or_else(|| "imported.leaf".into()),
                    source: content.to_string(),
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
            format_document(content)
        };
        let doc = parse_document(&formatted);
        return ImportResult {
            format: "leaf".into(),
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
    let (entries, skipped) = match fmt.as_str() {
        "route-bible" => {
            let (e, s, t) = import_route_bible(content, default_style, default_tr.as_deref(), &mut warnings);
            detected_title = t;
            (e, s)
        }
        "csv" | "tsv" => import_csv(content, default_style, default_tr.as_deref(), &mut warnings),
        "tsk" => import_tsk(content, opts.min_votes, &mut warnings),
        "json" => import_json(content, default_style, default_tr.as_deref(), &mut warnings),
        "youversion" => {
            let trimmed = content.trim_start();
            if trimmed.starts_with('{') || trimmed.starts_with('[') {
                import_json(content, default_style, default_tr.as_deref(), &mut warnings)
            } else {
                import_markdown_or_text(content, default_style, default_tr.as_deref(), &mut warnings)
            }
        }
        "logos" => {
            let trimmed = content.trim_start();
            let first_line = trimmed.lines().next().unwrap_or("");
            if trimmed.starts_with('{') || trimmed.starts_with('[') {
                import_json(content, default_style, default_tr.as_deref(), &mut warnings)
            } else if first_line.contains(',') && !first_line.contains(':') {
                import_csv(content, default_style, default_tr.as_deref(), &mut warnings)
            } else {
                import_markdown_or_text(content, default_style, default_tr.as_deref(), &mut warnings)
            }
        }
        _ => import_markdown_or_text(content, default_style, default_tr.as_deref(), &mut warnings),
    };

    let title = opts.title.clone().or(detected_title).or_else(|| {
        opts.filename.as_deref().map(|f| {
            let base = f.rsplit(['/', '\\']).next().unwrap_or(f);
            format!("Imported from {base}")
        })
    });

    let source = entries_to_leaf_source(&entries, &header_by, title.as_deref(), &extra_tags);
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
