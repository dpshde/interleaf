use std::borrow::Cow;

use crate::json::JsonVal;
use crate::query::validate_where_expr as validate_query_where_expr;
use crate::refs::{extract_inline_refs, parse_ref_canonical};

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ActorKind {
    Human,
    Source,
    Ai,
    Group,
    Rule,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Blame {
    pub by: String,
    pub actor_kind: ActorKind,
    pub status: &'static str, // "verified" | "proposed"
    pub verified_by: Option<String>,
    pub verified_date: Option<String>,
    pub date: Option<String>,
    /// Preserved unrecognized `[key value]` bracket segments for lossless forward compatibility.
    pub extra_meta: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Artifact {
    Mark {
        line: usize,
        ref_str: String,
        style: String,
        quote: Option<String>,
        tr: Option<String>,
        tags: Vec<String>,
        computed_tags: Vec<String>,
        blame: Blame,
        source_file: Option<String>,
    },
    Xref {
        line: usize,
        from: String,
        to: String,
        bidirectional: bool,
        rel: String,
        blame: Blame,
        from_chain: bool,
        source_file: Option<String>,
    },
    Note {
        line: usize,
        end_line: usize,
        ref_str: String,
        text: String,
        inline_refs: Vec<String>,
        tags: Vec<String>,
        computed_tags: Vec<String>,
        blame: Blame,
        source_file: Option<String>,
    },
    Read {
        line: usize,
        ref_str: String,
        date: String,
        plan: Option<String>,
        tr: Option<String>,
        blame: Blame,
        source_file: Option<String>,
    },
}

impl Artifact {
    pub fn source_file(&self) -> Option<&str> {
        match self {
            Artifact::Mark { source_file, .. }
            | Artifact::Xref { source_file, .. }
            | Artifact::Note { source_file, .. }
            | Artifact::Read { source_file, .. } => source_file.as_deref(),
        }
    }

    pub fn set_source_file(&mut self, name: Option<String>) {
        match self {
            Artifact::Mark { source_file, .. }
            | Artifact::Xref { source_file, .. }
            | Artifact::Note { source_file, .. }
            | Artifact::Read { source_file, .. } => *source_file = name,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ChainDef {
    pub name: String,
    pub line: usize,
    pub end_line: usize,
    pub refs: Vec<String>,
    pub rel: String,
    pub blame: Blame,
    pub source_file: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RuleDef {
    pub name: String,
    pub line: usize,
    pub end_line: usize,
    pub where_expr: String,
    pub style: Option<String>,
    pub tags: Vec<String>,
    pub apply_tags: Vec<String>,
    pub blame: Blame,
    pub source_file: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Diagnostic {
    pub line: usize,
    pub severity: &'static str, // "error" | "warning"
    pub code: &'static str,
    pub message: String,
    pub source_file: Option<String>,
}

impl Diagnostic {
    pub fn new(line: usize, severity: &'static str, code: &'static str, message: impl Into<String>) -> Self {
        Self {
            line,
            severity,
            code,
            message: message.into(),
            source_file: None,
        }
    }
}

#[derive(Debug, Clone, Default)]
pub struct DocHeader {
    pub title: Option<String>,
    pub v11n: String,
    pub by: Option<String>,
    pub date: Option<String>,
}

#[derive(Debug, Clone)]
pub struct ParsedDocument {
    pub header: DocHeader,
    pub artifacts: Vec<Artifact>,
    pub chains: Vec<ChainDef>,
    pub rules: Vec<RuleDef>,
    pub diagnostics: Vec<Diagnostic>,
}

const RELS: &[&str] = &["quotes", "alludes", "fulfills", "parallel", "contrasts", "see"];

/// Curated table of unambiguous human typos automatically converted by both the
/// `.leaf` parser and canonical formatter (`format_document`):
/// - Mark color/style aliases (`yellow`/`amber` -> `gold`, `red`/`rose`/`crimson` -> `pink`,
///   `violet`/`lavender` -> `purple`, `cyan`/`teal` -> `blue`, `u`/`ul`/`under` -> `underline`)
/// - Capitalized keywords (`Note:`, `Mark`, `Xref`, `Read`, `Title`, `By`, `Chain`, `Rule`, `Where`, `Tag`)
/// - Smart/curly punctuation (`“`/`”` -> `"`, `–`/`—` in refs -> `-`)
/// - Shorthand keywords & arrows (`hl`/`highlight` -> `mark`, bare `->`/`<->`/`=>`/`→`/`↔` and `link`/`cf` + arrow -> `xref`)
/// - Legacy inline quoted notes (`note "..." [#tags] [meta]` -> canonical `note: [#tags] [meta]\n    ...`)
pub fn canonical_mark_style(raw: &str) -> Option<&'static str> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "gold" | "yellow" | "amber" => Some("gold"),
        "blue" | "cyan" | "teal" => Some("blue"),
        "green" | "olive" | "sage" => Some("green"),
        "pink" | "red" | "rose" | "crimson" => Some("pink"),
        "purple" | "violet" | "lavender" => Some("purple"),
        "orange" | "peach" => Some("orange"),
        "underline" | "u" | "ul" | "under" => Some("underline"),
        _ => None,
    }
}

fn canonical_v11n(raw: &str) -> Option<&'static str> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "eng" | "english" => Some("eng"),
        _ => None,
    }
}

fn normalize_smart_quotes(s: &str) -> Cow<'_, str> {
    if !s.contains(['\u{201C}', '\u{201D}']) {
        return Cow::Borrowed(s);
    }
    Cow::Owned(s.replace(['\u{201C}', '\u{201D}'], "\""))
}

fn normalize_ref_dashes(s: &str) -> Cow<'_, str> {
    if !s.contains(['\u{2013}', '\u{2014}']) {
        return Cow::Borrowed(s);
    }
    Cow::Owned(s.replace(['\u{2013}', '\u{2014}'], "-"))
}

fn normalize_actor_prefix(raw: &str) -> String {
    let trimmed = raw.trim();
    if let Some((prefix, id)) = trimmed.split_once(':') {
        let low = prefix.to_ascii_lowercase();
        if matches!(low.as_str(), "human" | "source" | "ai" | "group" | "rule") {
            return format!("{low}:{id}");
        }
    }
    trimmed.to_string()
}

fn strip_kw_ci<'a>(s: &'a str, kw: &str) -> Option<&'a str> {
    let bytes = s.as_bytes();
    let klen = kw.len();
    if bytes.len() <= klen {
        return None;
    }
    if !s.is_char_boundary(klen) || !s[..klen].eq_ignore_ascii_case(kw) {
        return None;
    }
    if !bytes[klen].is_ascii_whitespace() {
        return None;
    }
    Some(s[klen + 1..].trim_start())
}

fn strip_note_colon_ci<'a>(s: &'a str) -> Option<&'a str> {
    if s.len() < 5 || !s.is_char_boundary(4) || !s[..4].eq_ignore_ascii_case("note") {
        return None;
    }
    let after_note = s[4..].trim_start_matches([' ', '\t']);
    let after_colon = after_note.strip_prefix(':')?;
    if after_colon.is_empty() {
        return Some("");
    }
    if after_colon.as_bytes()[0].is_ascii_whitespace() {
        return Some(after_colon.trim());
    }
    None
}

fn strip_leading_arrow(s: &str) -> Option<(bool, &str)> {
    let trimmed = s.trim_start();
    for (pat, bidir) in [
        ("<-->", true),
        ("<->", true),
        ("<=>", true),
        ("↔", true),
        ("-->", false),
        ("->", false),
        ("=>", false),
        ("→", false),
    ] {
        if let Some(rest) = trimmed.strip_prefix(pat) {
            return Some((bidir, rest.trim()));
        }
    }
    None
}

fn split_chain_segments(s: &str) -> Vec<String> {
    let normalized = s
        .replace("<-->", "->")
        .replace("<->", "->")
        .replace("<=>", "->")
        .replace('↔', "->")
        .replace("-->", "->")
        .replace("=>", "->")
        .replace('→', "->");
    normalized
        .split("->")
        .map(|seg| normalize_ref_dashes(seg.trim()).into_owned())
        .collect()
}

fn contains_chain_arrow(s: &str) -> bool {
    s.contains("->") || s.contains("=>") || s.contains('→') || s.contains('↔')
}

/// Normalizes a `@REF`-block statement body (before trailing `[meta]`) using our
/// curated table of unambiguous typos. Returns `Cow::Borrowed` on already-clean lines.
pub(crate) fn normalize_ref_statement_body(raw_body: &str) -> Cow<'_, str> {
    if let Some(tail) = strip_note_colon_ci(raw_body) {
        if raw_body == "note:" || (raw_body.starts_with("note: ") && tail == &raw_body[6..]) {
            return Cow::Borrowed(raw_body);
        }
        return Cow::Owned(if tail.is_empty() {
            "note:".to_string()
        } else {
            format!("note: {tail}")
        });
    }

    if let Some(rest) = strip_kw_ci(raw_body, "note") {
        if raw_body.starts_with("note ") {
            return Cow::Borrowed(raw_body);
        }
        return Cow::Owned(format!("note {rest}"));
    }

    if let Some(rest) = strip_kw_ci(raw_body, "mark")
        .or_else(|| strip_kw_ci(raw_body, "hl"))
        .or_else(|| strip_kw_ci(raw_body, "highlight"))
    {
        let (st, after_style) = match rest.find(char::is_whitespace) {
            Some(i) => (&rest[..i], rest[i..].trim()),
            None => (rest, ""),
        };
        let resolved = canonical_mark_style(st).unwrap_or(st);
        if raw_body.starts_with("mark ") && resolved == st {
            return Cow::Borrowed(raw_body);
        }
        return Cow::Owned(if after_style.is_empty() {
            format!("mark {resolved}")
        } else {
            format!("mark {resolved} {after_style}")
        });
    }

    if let Some(rest) = strip_kw_ci(raw_body, "xref") {
        if let Some((bidir, targets)) = strip_leading_arrow(rest) {
            let arrow = if bidir { "<->" } else { "->" };
            let targets_norm = normalize_ref_dashes(targets);
            let rebuilt = format!("xref {arrow} {targets_norm}");
            if rebuilt == raw_body {
                return Cow::Borrowed(raw_body);
            }
            return Cow::Owned(rebuilt);
        }
        if raw_body.starts_with("xref ") {
            return Cow::Borrowed(raw_body);
        }
        return Cow::Owned(format!("xref {rest}"));
    }

    if let Some(rest) = strip_kw_ci(raw_body, "link").or_else(|| strip_kw_ci(raw_body, "cf")) {
        if let Some((bidir, targets)) = strip_leading_arrow(rest) {
            if !targets.is_empty() {
                let arrow = if bidir { "<->" } else { "->" };
                let targets_norm = normalize_ref_dashes(targets);
                return Cow::Owned(format!("xref {arrow} {targets_norm}"));
            }
        }
    }

    if let Some((bidir, targets)) = strip_leading_arrow(raw_body) {
        if !targets.is_empty() {
            let arrow = if bidir { "<->" } else { "->" };
            let targets_norm = normalize_ref_dashes(targets);
            return Cow::Owned(format!("xref {arrow} {targets_norm}"));
        }
    }

    if let Some(rest) = strip_kw_ci(raw_body, "read") {
        if raw_body.starts_with("read ") {
            return Cow::Borrowed(raw_body);
        }
        return Cow::Owned(format!("read {rest}"));
    }

    Cow::Borrowed(raw_body)
}

fn normalize_rule_line(raw: &str) -> Cow<'_, str> {
    if let Some(rest) = strip_kw_ci(raw, "where") {
        return if raw.starts_with("where ") {
            Cow::Borrowed(raw)
        } else {
            Cow::Owned(format!("where {rest}"))
        };
    }
    if let Some(rest) = strip_kw_ci(raw, "mark")
        .or_else(|| strip_kw_ci(raw, "hl"))
        .or_else(|| strip_kw_ci(raw, "highlight"))
    {
        let (st, after_style) = match rest.find(char::is_whitespace) {
            Some(i) => (&rest[..i], rest[i..].trim()),
            None => (rest, ""),
        };
        let resolved = canonical_mark_style(st).unwrap_or(st);
        if raw.starts_with("mark ") && resolved == st {
            return Cow::Borrowed(raw);
        }
        return Cow::Owned(if after_style.is_empty() {
            format!("mark {resolved}")
        } else {
            format!("mark {resolved} {after_style}")
        });
    }
    if let Some(rest) = strip_kw_ci(raw, "tag") {
        return if raw.starts_with("tag ") {
            Cow::Borrowed(raw)
        } else {
            Cow::Owned(format!("tag {rest}"))
        };
    }
    Cow::Borrowed(raw)
}

pub fn parse_actor(raw: &str) -> Option<(ActorKind, &str)> {
    let (prefix, id) = raw.trim().split_once(':')?;
    if id.is_empty() || !id.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-')) {
        return None;
    }
    let kind = match prefix {
        "human" => ActorKind::Human,
        "source" => ActorKind::Source,
        "ai" => ActorKind::Ai,
        "group" => ActorKind::Group,
        "rule" => ActorKind::Rule,
        _ => return None,
    };
    Some((kind, id))
}

#[derive(Default)]
struct Meta {
    by: Option<String>,
    deprecated_status: Option<String>,
    verified_by: Option<String>,
    verified_date: Option<String>,
    rel: Option<String>,
    date: Option<String>,
    plan: Option<String>,
    tr: Option<String>,
    invalid: Vec<String>,
}

fn for_each_meta_part<'a>(raw: &'a str, mut f: impl FnMut(&'a str)) {
    let bytes = raw.as_bytes();
    let mut in_quote = false;
    let mut prev = b' ';
    let mut start = 0;
    for (i, &b) in bytes.iter().enumerate() {
        if b == b'"' && prev != b'\\' {
            in_quote = !in_quote;
        } else if b == b',' && !in_quote {
            let seg = raw[start..i].trim();
            if !seg.is_empty() {
                f(seg);
            }
            start = i + 1;
        }
        prev = b;
    }
    let tail = raw[start..].trim();
    if !tail.is_empty() {
        f(tail);
    }
}

fn is_iso_date(raw: &str) -> bool {
    let b = raw.trim().as_bytes();
    if b.len() != 10 || b[4] != b'-' || b[7] != b'-' {
        return false;
    }
    let Ok(mo) = raw[5..7].parse::<u8>() else { return false };
    let Ok(dy) = raw[8..10].parse::<u8>() else { return false };
    b[0..4].iter().all(u8::is_ascii_digit) && (1..=12).contains(&mo) && (1..=31).contains(&dy)
}

/// Strictly parses trailing `[...]` ONLY when brackets are outside quotes (catches `]` inside `"..."`!)
fn split_trailing_bracket<'a>(line: &'a str) -> (&'a str, Option<Meta>, Option<&'static str>) {
    let trimmed = line.trim_end();
    if !trimmed.ends_with(']') {
        return (trimmed.trim(), None, None);
    }
    // Scan left-to-right tracking string quotes to find the real matching `[` outside quotes
    let mut in_quote = false;
    let mut escaped = false;
    let mut open_idx = None;
    for (i, ch) in trimmed.char_indices() {
        if escaped {
            escaped = false;
            continue;
        }
        if ch == '\\' && in_quote {
            escaped = true;
            continue;
        }
        if ch == '"' {
            in_quote = !in_quote;
            continue;
        }
        if !in_quote && ch == '[' {
            open_idx = Some(i);
        }
    }
    if in_quote {
        return (trimmed.trim(), None, Some("unterminated quote before ']'"));
    }
    let Some(start) = open_idx else {
        return (trimmed.trim(), None, Some("unmatched ']'"));
    };
    let inside = &trimmed[start + 1..trimmed.len() - 1];
    let mut meta = Meta::default();
    for_each_meta_part(inside, |part| {
        if let Some(rest) = strip_kw_ci(part, "plan") {
            if let Some((plan_name, rem)) = parse_quoted_prefix(rest.trim()) {
                if rem.is_empty() {
                    meta.plan = Some(plan_name);
                    return;
                }
            }
        }
        let mut ws = part.split_whitespace();
        let t0 = ws.next().map(str::to_ascii_lowercase);
        let t1 = ws.next();
        let t2 = ws.next();
        let t3 = ws.next();
        match (t0.as_deref(), t1, t2, t3) {
            (Some("by"), Some(val), None, None) => meta.by = Some(normalize_actor_prefix(val)),
            (Some("status"), Some(val), None, None) => meta.deprecated_status = Some(val.to_ascii_lowercase()),
            (Some("verified"), Some(who), None, None) => meta.verified_by = Some(normalize_actor_prefix(who)),
            (Some("verified"), Some(who), Some(dt), None) => {
                meta.verified_by = Some(normalize_actor_prefix(who));
                meta.verified_date = Some(dt.to_string());
            }
            (Some("rel"), Some(val), None, None) => {
                let low = val.to_ascii_lowercase();
                if RELS.contains(&low.as_str()) {
                    meta.rel = Some(low);
                } else {
                    meta.invalid.push(format!("unknown rel '{val}'"));
                }
            }
            (Some("date"), Some(dt), None, None) => meta.date = Some(dt.to_string()),
            (Some("tr" | "translation"), Some(code), None, None) => {
                let valid = (2..=12).contains(&code.len())
                    && code.as_bytes()[0].is_ascii_alphanumeric()
                    && code.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-');
                if valid {
                    meta.tr = Some(code.to_ascii_uppercase());
                } else {
                    meta.invalid.push(format!("invalid tr '{code}'"));
                }
            }
            _ => meta.invalid.push(part.to_string()),
        }
    });
    (trimmed[..start].trim(), Some(meta), None)
}

#[inline]
fn strip_comment(line: &str) -> &str {
    let bytes = line.as_bytes();
    if !bytes.contains(&b'#') {
        return line;
    }
    let mut in_quote = false;
    let mut in_regex = false;
    let mut prev = b' ';
    for (i, &b) in bytes.iter().enumerate() {
        if b == b'"' && !in_regex && prev != b'\\' {
            in_quote = !in_quote;
        } else if b == b'/' && !in_quote && prev != b'\\' {
            in_regex = !in_regex;
        } else if b == b'#' && !in_quote && !in_regex {
            let next = bytes.get(i + 1).copied();
            if (i == 0 || prev.is_ascii_whitespace()) && matches!(next, None | Some(b' ') | Some(b'\t') | Some(b'#')) {
                return &line[..i];
            }
        }
        prev = b;
    }
    line
}

#[inline]
fn is_valid_tag(tok: &str) -> bool {
    let b = tok.as_bytes();
    b.len() >= 2
        && b[0] == b'#'
        && b[1].is_ascii_alphabetic()
        && b[2..].iter().all(|c| c.is_ascii_alphanumeric() || *c == b'_' || *c == b'-')
}

fn parse_tags_strict(raw: &str, line: usize, diags: &mut Vec<Diagnostic>) -> Vec<String> {
    if raw.is_empty() {
        return Vec::new();
    }
    let mut tags = Vec::new();
    for tok in raw.split_whitespace() {
        if is_valid_tag(tok) {
            tags.push(tok.to_string());
        } else {
            diags.push(Diagnostic::new(
                line,
                "error",
                "E018",
                format!("Unrecognized trailing token '{tok}'. Only #tags or [...] metadata are allowed here."),
            ));
        }
    }
    tags
}

fn find_quoted_prefix_end(s: &str) -> Option<usize> {
    if !s.starts_with('"') {
        return None;
    }
    let mut escaped = false;
    for (i, ch) in s[1..].char_indices() {
        if escaped {
            escaped = false;
            continue;
        }
        if ch == '\\' {
            escaped = true;
            continue;
        }
        if ch == '"' {
            return Some(i + 1);
        }
    }
    None
}

fn canonicalize_tag_tail(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Some(String::new());
    }
    let mut tags: Vec<&str> = Vec::new();
    for tok in trimmed.split_whitespace() {
        if !is_valid_tag(tok) {
            return None;
        }
        tags.push(tok);
    }
    tags.sort();
    tags.dedup();
    Some(tags.join(" "))
}

fn canonicalize_statement_tags(body: &str) -> String {
    if body == "note:" {
        return "note:".to_string();
    }
    if let Some(rest) = body.strip_prefix("note: ") {
        if let Some(sorted) = canonicalize_tag_tail(rest) {
            return if sorted.is_empty() {
                "note:".to_string()
            } else {
                format!("note: {sorted}")
            };
        }
        return body.to_string();
    }
    if let Some(rest) = body.strip_prefix("tag ") {
        if let Some(sorted) = canonicalize_tag_tail(rest) {
            if !sorted.is_empty() {
                return format!("tag {sorted}");
            }
        }
        return body.to_string();
    }
    if let Some(rest) = body.strip_prefix("mark ") {
        let rest = rest.trim();
        let (st, after_style) = match rest.find(char::is_whitespace) {
            Some(i) => (&rest[..i], rest[i..].trim()),
            None => (rest, ""),
        };
        if after_style.is_empty() {
            return format!("mark {st}");
        }
        if after_style.starts_with('"') {
            if let Some(end_idx) = find_quoted_prefix_end(after_style) {
                let quote_slice = &after_style[..=end_idx];
                let tail = after_style[end_idx + 1..].trim();
                if let Some(sorted) = canonicalize_tag_tail(tail) {
                    return if sorted.is_empty() {
                        format!("mark {st} {quote_slice}")
                    } else {
                        format!("mark {st} {quote_slice} {sorted}")
                    };
                }
            }
            return body.to_string();
        }
        if let Some(sorted) = canonicalize_tag_tail(after_style) {
            return if sorted.is_empty() {
                format!("mark {st}")
            } else {
                format!("mark {st} {sorted}")
            };
        }
        return body.to_string();
    }
    if let Some(rest) = body.strip_prefix("note ") {
        let rest = rest.trim();
        if let Some(end_idx) = find_quoted_prefix_end(rest) {
            let quote_slice = &rest[..=end_idx];
            let tail = rest[end_idx + 1..].trim();
            if let Some(sorted) = canonicalize_tag_tail(tail) {
                return if sorted.is_empty() {
                    format!("note {quote_slice}")
                } else {
                    format!("note {quote_slice} {sorted}")
                };
            }
        }
        return body.to_string();
    }
    body.to_string()
}

fn parse_quoted_prefix(s: &str) -> Option<(String, &str)> {
    let rest = s.strip_prefix('"')?;
    let bytes = rest.as_bytes();
    // Fast path: no backslash escapes before closing quote -> single memcpy allocation
    for (i, &b) in bytes.iter().enumerate() {
        if b == b'\\' {
            break;
        }
        if b == b'"' {
            return Some((rest[..i].to_string(), rest[i + 1..].trim()));
        }
    }
    let mut out = String::with_capacity(rest.len().min(128));
    let mut escaped = false;
    for (i, ch) in rest.char_indices() {
        if escaped {
            out.push(ch);
            escaped = false;
            continue;
        }
        if ch == '\\' {
            escaped = true;
            continue;
        }
        if ch == '"' {
            return Some((out, rest[i + 1..].trim()));
        }
        out.push(ch);
    }
    None
}

/// Parses legacy inline `note "..." [#tags]` while recovering unescaped inner double quotes
/// (e.g. `note ""God's kingdom is His sovereign rule" - Frank Stagg" #route-bible`)
/// by peeling valid trailing `#tags` from the end when the first closing quote leaves non-tag prose.
fn parse_legacy_note_quoted(s: &str) -> Option<(String, &str)> {
    let first = parse_quoted_prefix(s)?;
    if first.1.is_empty() || first.1.split_whitespace().all(is_valid_tag) {
        return Some(first);
    }
    let trimmed = s.trim_end();
    let mut end = trimmed.len();
    while end > 1 {
        let trimmed_slice = trimmed[..end].trim_end();
        if trimmed_slice.is_empty() {
            break;
        }
        let tok_start = trimmed_slice
            .rfind(|c: char| c.is_ascii_whitespace())
            .map(|i| i + 1)
            .unwrap_or(0);
        let tok = &trimmed_slice[tok_start..];
        if is_valid_tag(tok) {
            end = tok_start;
        } else {
            end = trimmed_slice.len();
            break;
        }
    }
    let before_tags = trimmed[..end].trim_end();
    if before_tags.len() >= 2 && before_tags.starts_with('"') && before_tags.ends_with('"') {
        let inner_raw = &before_tags[1..before_tags.len() - 1];
        let text = if inner_raw.contains('\\') {
            let mut out = String::with_capacity(inner_raw.len());
            let mut escaped = false;
            for ch in inner_raw.chars() {
                if escaped {
                    out.push(ch);
                    escaped = false;
                } else if ch == '\\' {
                    escaped = true;
                } else {
                    out.push(ch);
                }
            }
            out
        } else {
            inner_raw.to_string()
        };
        let tag_tail = trimmed[before_tags.len()..].trim();
        return Some((text, tag_tail));
    }
    Some(first)
}

fn resolve_blame(header: &DocHeader, meta: Option<&Meta>, line: usize, diags: &mut Vec<Diagnostic>) -> Blame {
    let raw_by_str = meta
        .and_then(|m| m.by.as_deref())
        .or(header.by.as_deref())
        .unwrap_or("human:unknown");
    let raw_by = raw_by_str.to_string();

    let actor_kind = match parse_actor(raw_by_str) {
        Some((k, _)) => k,
        None => {
            if meta.and_then(|m| m.by.as_deref()).is_some() {
                diags.push(Diagnostic::new(line, "error", "E002", format!("Invalid actor '{raw_by_str}'")));
            }
            ActorKind::Human
        }
    };

    let verified_by_str = meta.and_then(|m| m.verified_by.as_deref());
    let verified_by = verified_by_str.map(str::to_string);
    let verified_date = meta.and_then(|m| m.verified_date.as_deref()).map(str::to_string);

    if let Some(vb) = verified_by_str {
        if !matches!(parse_actor(vb), Some((ActorKind::Human, _))) {
            diags.push(Diagnostic::new(line, "error", "E005", format!("Only human:<id> can verify (got '{vb}')")));
        }
    }

    if let Some(st) = meta.and_then(|m| m.deprecated_status.as_deref()) {
        if actor_kind == ActorKind::Ai && st == "verified" && verified_by.is_none() {
            diags.push(Diagnostic::new(line, "error", "E003", format!("AI actor '{raw_by_str}' cannot claim 'status verified'")));
        } else {
            diags.push(Diagnostic::new(line, "warning", "W005", format!("Redundant 'status {st}'")));
        }
    }

    let status = if actor_kind == ActorKind::Ai && verified_by.is_none() {
        "proposed"
    } else {
        "verified"
    };

    let mut extra_meta = Vec::new();
    if let Some(m) = meta {
        for raw_ext in &m.invalid {
            let trimmed = raw_ext.trim();
            if !trimmed.is_empty() && !extra_meta.iter().any(|e| e == trimmed) {
                extra_meta.push(trimmed.to_string());
            }
        }
    }

    Blame {
        by: raw_by,
        actor_kind,
        status,
        verified_by,
        verified_date,
        date: meta.and_then(|m| m.date.as_deref()).map(str::to_string).or_else(|| header.date.clone()),
        extra_meta,
    }
}

/// Strict recursive-descent validator for `where` expressions (delegates to `query::validate_where_expr`)
pub fn validate_where_expr(expr: &str) -> Result<(), String> {
    validate_query_where_expr(expr)
}

fn is_shorthand_bullet_line(trimmed: &str) -> bool {
    trimmed
        .strip_prefix('-')
        .is_some_and(|rest| (rest.starts_with(' ') || rest.starts_with('\t')) && !rest.trim().is_empty())
}

fn looks_like_ref_statement_start(trimmed: &str) -> bool {
    strip_note_colon_ci(trimmed).is_some()
        || strip_kw_ci(trimmed, "note").is_some()
        || strip_kw_ci(trimmed, "mark").is_some()
        || strip_kw_ci(trimmed, "hl").is_some()
        || strip_kw_ci(trimmed, "highlight").is_some()
        || strip_kw_ci(trimmed, "xref").is_some()
        || strip_kw_ci(trimmed, "link").is_some()
        || strip_kw_ci(trimmed, "cf").is_some()
        || strip_kw_ci(trimmed, "read").is_some()
        || strip_leading_arrow(trimmed).is_some()
}

pub fn parse_document(source: &str) -> ParsedDocument {
    let mut header = DocHeader {
        title: None,
        v11n: "eng".into(),
        by: None,
        date: None,
    };
    let mut artifacts = Vec::with_capacity(source.len() / 64);
    let mut chains = Vec::new();
    let mut rules = Vec::new();
    let mut diags = Vec::new();

    enum Block {
        Ref(String),
        Chain { name: String, line: usize, end_line: usize, rel: String, blame: Blame, refs: Vec<String> },
        Rule {
            name: String,
            line: usize,
            end_line: usize,
            where_line: usize,
            blame: Blame,
            where_expr: String,
            style: Option<String>,
            tags: Vec<String>,
            apply_tags: Vec<String>,
        },
    }
    struct OpenNote {
        ref_str: String,
        line: usize,
        end_line: usize,
        indent: usize,
        shorthand_bullet: bool,
        tags: Vec<String>,
        blame: Blame,
        lines: Vec<(usize, String)>,
    }

    let mut header_actor_kind = ActorKind::Human;
    let mut block: Option<Block> = None;
    let mut open_note: Option<OpenNote> = None;

    let flush_note = |open: &mut Option<OpenNote>, arts: &mut Vec<Artifact>, ds: &mut Vec<Diagnostic>| {
        if let Some(n) = open.take() {
            if n.lines.is_empty() {
                ds.push(Diagnostic::new(n.line, "warning", "W006", "Empty note: block"));
            } else {
                let min_indent = n
                    .lines
                    .iter()
                    .filter(|(_, s)| !s.is_empty())
                    .map(|(ind, _)| *ind)
                    .min()
                    .unwrap_or(0);
                let normalized: Vec<String> = n
                    .lines
                    .into_iter()
                    .map(|(ind, s)| {
                        if s.is_empty() {
                            String::new()
                        } else {
                            let extra = ind.saturating_sub(min_indent);
                            if extra == 0 {
                                s
                            } else {
                                format!("{}{s}", " ".repeat(extra))
                            }
                        }
                    })
                    .collect();
                let text = normalized.join("\n");
                let inline_refs = extract_inline_refs(&text);
                arts.push(Artifact::Note {
                    line: n.line,
                    end_line: n.end_line,
                    ref_str: n.ref_str,
                    text,
                    inline_refs,
                    tags: n.tags,
                    computed_tags: Vec::new(),
                    blame: n.blame,
                    source_file: None,
                });
            }
        }
    };

    let flush_block = |blk: &mut Option<Block>,
                       open: &mut Option<OpenNote>,
                       arts: &mut Vec<Artifact>,
                       chs: &mut Vec<ChainDef>,
                       rls: &mut Vec<RuleDef>,
                       ds: &mut Vec<Diagnostic>| {
        flush_note(open, arts, ds);
        if let Some(b) = blk.take() {
            match b {
                Block::Ref(_) => {}
                Block::Chain { name, line, end_line, rel, blame, refs } => {
                    if refs.len() < 2 {
                        ds.push(Diagnostic::new(line, "warning", "W001", "Chain needs >= 2 refs"));
                    } else {
                        for pair in refs.windows(2) {
                            arts.push(Artifact::Xref {
                                line,
                                from: pair[0].clone(),
                                to: pair[1].clone(),
                                bidirectional: false,
                                rel: rel.clone(),
                                blame: blame.clone(),
                                from_chain: true,
                                source_file: None,
                            });
                        }
                        chs.push(ChainDef { name, line, end_line, refs, rel, blame, source_file: None });
                    }
                }
                Block::Rule { name, line, end_line, where_line, blame, where_expr, style, tags, apply_tags } => {
                    if where_expr.is_empty() || (style.is_none() && apply_tags.is_empty()) {
                        ds.push(Diagnostic::new(line, "error", "E006", "Rule requires where + mark or tag"));
                    } else {
                        if let Err(e) = validate_where_expr(&where_expr) {
                            ds.push(Diagnostic::new(where_line, "error", "E016", format!("Invalid where: {e}")));
                        }
                        rls.push(RuleDef { name, line, end_line, where_expr, style, tags, apply_tags, blame, source_file: None });
                    }
                }
            }
        }
    };

    let all_lines: Vec<&str> = source.lines().collect();
    for (idx, raw_line) in all_lines.iter().enumerate() {
        let line_num = idx + 1;
        let indent = raw_line.len() - raw_line.trim_start().len();

        if let Some(ref mut n) = open_note {
            if n.shorthand_bullet {
                let raw_trimmed = raw_line.trim();
                if raw_trimmed.is_empty() {
                    flush_note(&mut open_note, &mut artifacts, &mut diags);
                    continue;
                }
                if indent >= n.indent && is_shorthand_bullet_line(raw_trimmed) {
                    n.lines.push((indent, raw_trimmed.to_string()));
                    n.end_line = line_num;
                    continue;
                }
                if indent > n.indent && !looks_like_ref_statement_start(raw_trimmed) {
                    n.lines.push((indent, raw_trimmed.to_string()));
                    n.end_line = line_num;
                    continue;
                }
                flush_note(&mut open_note, &mut artifacts, &mut diags);
            } else {
                if raw_line.trim().is_empty() {
                    let mut next_indent = 0usize;
                    for later in &all_lines[idx + 1..] {
                        if !later.trim().is_empty() {
                            next_indent = later.len() - later.trim_start().len();
                            break;
                        }
                    }
                    if next_indent > n.indent {
                        n.lines.push((0, String::new()));
                        n.end_line = line_num;
                        continue;
                    }
                    flush_note(&mut open_note, &mut artifacts, &mut diags);
                    continue;
                }
                if indent > n.indent {
                    n.lines.push((indent, raw_line.trim().to_string()));
                    n.end_line = line_num;
                    continue;
                }
                flush_note(&mut open_note, &mut artifacts, &mut diags);
            }
        }

        // Shorthand bare bullet line (`- ...`) inside an `@REF` block auto-parses as a `note:` block
        // (preserving URLs, `#fragments`, and prose verbatim before comment stripping).
        if let Some(Block::Ref(ref anchor)) = block {
            let raw_trimmed = raw_line.trim();
            if is_shorthand_bullet_line(raw_trimmed) {
                let blame = resolve_blame(&header, None, line_num, &mut diags);
                open_note = Some(OpenNote {
                    ref_str: anchor.clone(),
                    line: line_num,
                    end_line: line_num,
                    indent,
                    shorthand_bullet: true,
                    tags: Vec::new(),
                    blame,
                    lines: vec![(indent, raw_trimmed.to_string())],
                });
                continue;
            }
        }

        let clean = strip_comment(raw_line).trim_end();
        if clean.trim().is_empty() {
            continue;
        }
        let trimmed_raw = clean.trim();
        let trimmed_cow = normalize_smart_quotes(trimmed_raw);
        let trimmed = trimmed_cow.as_ref();

        if indent == 0 {
            flush_block(&mut block, &mut open_note, &mut artifacts, &mut chains, &mut rules, &mut diags);

            if let Some(rest) = strip_kw_ci(trimmed, "title") {
                if let Some((t, tail)) = parse_quoted_prefix(rest.trim()) {
                    if tail.is_empty() {
                        header.title = Some(t);
                        continue;
                    }
                }
            } else if let Some(rest) = strip_kw_ci(trimmed, "v11n") {
                let v = rest.trim();
                if let Some(canon_v) = canonical_v11n(v) {
                    header.v11n = canon_v.into();
                } else {
                    diags.push(Diagnostic::new(
                        line_num,
                        "error",
                        "E007",
                        format!(
                            "Unsupported v11n '{v}' — Interleaf uses canonical 'v11n eng' (all 85 books); translate versification at the corpus display edge"
                        ),
                    ));
                }
                continue;
            } else if let Some(rest) = strip_kw_ci(trimmed, "translation") {
                let code = rest.trim().to_ascii_uppercase();
                diags.push(Diagnostic::new(
                    line_num,
                    "warning",
                    "W002",
                    format!(
                        "File-level 'translation {code}' is deprecated — Interleaf files are translation-agnostic; use per-statement [tr {code}] instead"
                    ),
                ));
                continue;
            } else if let Some(rest) = strip_kw_ci(trimmed, "by") {
                let actor = normalize_actor_prefix(rest);
                header.by = Some(actor.clone());
                match parse_actor(&actor) {
                    Some((k, _)) => header_actor_kind = k,
                    None => diags.push(Diagnostic::new(line_num, "error", "E002", format!("Invalid header actor '{actor}'"))),
                }
                continue;
            } else if let Some(rest) = strip_kw_ci(trimmed, "status") {
                let st = rest.trim().to_ascii_lowercase();
                let is_ai = header.by.as_deref().and_then(parse_actor).is_some_and(|(k, _)| k == ActorKind::Ai);
                if is_ai && st == "verified" {
                    diags.push(Diagnostic::new(line_num, "error", "E003", "AI header cannot set status verified"));
                } else {
                    diags.push(Diagnostic::new(line_num, "warning", "W005", format!("Redundant status '{st}'")));
                }
                continue;
            } else if let Some(rest) = strip_kw_ci(trimmed, "date") {
                header.date = Some(rest.trim().into());
                continue;
            } else if let Some(raw_ref) = trimmed.strip_prefix('@') {
                let ref_norm = normalize_ref_dashes(raw_ref);
                match parse_ref_canonical(&ref_norm) {
                    Some(canon) => {
                        if canon != raw_ref.trim() {
                            diags.push(Diagnostic::new(line_num, "warning", "W003", format!("Non-canonical ref '@{raw_ref}'")));
                        }
                        block = Some(Block::Ref(canon));
                    }
                    None => diags.push(Diagnostic::new(line_num, "error", "E004", format!("Invalid ref '@{raw_ref}'"))),
                }
                continue;
            } else if let Some(rest) = strip_kw_ci(trimmed, "chain") {
                let (body, meta, err) = split_trailing_bracket(rest);
                if let Some(e) = err {
                    diags.push(Diagnostic::new(line_num, "error", "E017", e));
                }
                if let Some(ref m) = meta {
                    if !m.invalid.is_empty() {
                        diags.push(Diagnostic::new(
                            line_num,
                            "warning",
                            "W004",
                            format!("Unrecognized metadata: {}", m.invalid.join(", ")),
                        ));
                    }
                }
                if let Some((name, _)) = parse_quoted_prefix(body) {
                    let rel = meta.as_ref().and_then(|m| m.rel.as_deref()).unwrap_or("see").to_string();
                    let blame = resolve_blame(&header, meta.as_ref(), line_num, &mut diags);
                    block = Some(Block::Chain { name, line: line_num, end_line: line_num, rel, blame, refs: Vec::new() });
                    continue;
                }
            } else if let Some(rest) = strip_kw_ci(trimmed, "rule") {
                let (body, meta, err) = split_trailing_bracket(rest);
                if let Some(e) = err {
                    diags.push(Diagnostic::new(line_num, "error", "E017", e));
                }
                if let Some(ref m) = meta {
                    if !m.invalid.is_empty() {
                        diags.push(Diagnostic::new(
                            line_num,
                            "warning",
                            "W004",
                            format!("Unrecognized metadata: {}", m.invalid.join(", ")),
                        ));
                    }
                }
                if let Some((name, _)) = parse_quoted_prefix(body) {
                    let blame = resolve_blame(&header, meta.as_ref(), line_num, &mut diags);
                    block = Some(Block::Rule {
                        name,
                        line: line_num,
                        end_line: line_num,
                        where_line: line_num,
                        blame,
                        where_expr: String::new(),
                        style: None,
                        tags: Vec::new(),
                        apply_tags: Vec::new(),
                    });
                    continue;
                }
            }

            diags.push(Diagnostic::new(line_num, "error", "E009", format!("Unexpected top-level '{trimmed}'")));
            continue;
        }

        // Indented body
        match block {
            None => diags.push(Diagnostic::new(line_num, "error", "E010", "Indented outside block")),
            Some(Block::Chain { ref mut refs, ref mut end_line, .. }) => {
                *end_line = line_num;
                for seg in split_chain_segments(trimmed) {
                    match parse_ref_canonical(&seg) {
                        Some(canon) => refs.push(canon),
                        None => diags.push(Diagnostic::new(line_num, "error", "E004", format!("Invalid chain ref '{seg}'"))),
                    }
                }
            }
            Some(Block::Rule { ref mut end_line, ref mut where_line, ref mut where_expr, ref mut style, ref mut tags, ref mut apply_tags, .. }) => {
                *end_line = line_num;
                let rule_line_cow = normalize_rule_line(trimmed);
                let rule_line = rule_line_cow.as_ref();
                if let Some(w) = rule_line.strip_prefix("where ") {
                    *where_line = line_num;
                    *where_expr = w.trim().to_string();
                } else if let Some(m) = rule_line.strip_prefix("mark ") {
                    let mut parts = m.split_whitespace();
                    let st = parts.next().unwrap_or("");
                    if let Some(canon_st) = canonical_mark_style(st) {
                        *style = Some(canon_st.to_string());
                        *tags = parts.filter(|t| t.starts_with('#')).map(str::to_string).collect();
                    } else {
                        diags.push(Diagnostic::new(line_num, "error", "E011", format!("Unknown style '{st}'")));
                    }
                } else if let Some(t_rest) = rule_line.strip_prefix("tag ") {
                    let parsed_tags = parse_tags_strict(t_rest, line_num, &mut diags);
                    if parsed_tags.is_empty() {
                        diags.push(Diagnostic::new(line_num, "error", "E012", "Expected at least one #tag after 'tag' in rule"));
                    } else {
                        for t in parsed_tags {
                            if !apply_tags.contains(&t) {
                                apply_tags.push(t);
                            }
                        }
                    }
                } else {
                    diags.push(Diagnostic::new(line_num, "error", "E012", "Expected where, mark, or tag in rule"));
                }
            }
            Some(Block::Ref(ref anchor)) => {
                let (raw_body, meta, err) = split_trailing_bracket(trimmed);
                if let Some(e) = err {
                    diags.push(Diagnostic::new(line_num, "error", "E017", e));
                    continue;
                }
                if let Some(ref m) = meta {
                    if !m.invalid.is_empty() {
                        diags.push(Diagnostic::new(
                            line_num,
                            "warning",
                            "W004",
                            format!("Unrecognized metadata: {}", m.invalid.join(", ")),
                        ));
                    }
                }
                let blame = if meta.is_none() {
                    let status = if header_actor_kind == ActorKind::Ai { "proposed" } else { "verified" };
                    Blame {
                        by: header.by.clone().unwrap_or_else(|| "human:unknown".to_string()),
                        actor_kind: header_actor_kind.clone(),
                        status,
                        verified_by: None,
                        verified_date: None,
                        date: header.date.clone(),
                        extra_meta: Vec::new(),
                    }
                } else {
                    resolve_blame(&header, meta.as_ref(), line_num, &mut diags)
                };

                let body_cow = normalize_ref_statement_body(raw_body);
                let body = body_cow.as_ref();

                if let Some(rest) = body.strip_prefix("mark ") {
                    let rest = rest.trim();
                    let (st, after_style) = match rest.find(char::is_whitespace) {
                        Some(i) => (&rest[..i], rest[i..].trim()),
                        None => (rest, ""),
                    };
                    let Some(canon_st) = canonical_mark_style(st) else {
                        diags.push(Diagnostic::new(line_num, "error", "E011", format!("Unknown mark style '{st}'")));
                        continue;
                    };
                    let (quote, tag_str) = if after_style.starts_with('"') {
                        match parse_quoted_prefix(after_style) {
                            Some((q, rem)) => (Some(q), rem),
                            None => {
                                diags.push(Diagnostic::new(line_num, "error", "E017", "Unterminated quote in mark"));
                                continue;
                            }
                        }
                    } else {
                        (None, after_style)
                    };
                    let tags = parse_tags_strict(tag_str, line_num, &mut diags);
                    let tr = meta.as_ref().and_then(|m| m.tr.clone());
                    artifacts.push(Artifact::Mark { line: line_num, ref_str: anchor.clone(), style: canon_st.into(), quote, tr, tags, computed_tags: Vec::new(), blame, source_file: None });
                } else if let Some(rest) = body.strip_prefix("xref ") {
                    let rest = rest.trim();
                    let (bidir, targets) = if let Some(t) = rest.strip_prefix("<->") {
                        (true, t.trim())
                    } else if let Some(t) = rest.strip_prefix("->") {
                        (false, t.trim())
                    } else {
                        diags.push(Diagnostic::new(line_num, "error", "E013", "Expected -> or <-> in xref"));
                        continue;
                    };
                    let rel = meta.as_ref().and_then(|m| m.rel.as_deref()).unwrap_or("see").to_string();
                    for t in targets.split(',') {
                        match parse_ref_canonical(t) {
                            Some(canon) => artifacts.push(Artifact::Xref {
                                line: line_num,
                                from: anchor.clone(),
                                to: canon,
                                bidirectional: bidir,
                                rel: rel.clone(),
                                blame: blame.clone(),
                                from_chain: false,
                                source_file: None,
                            }),
                            None => diags.push(Diagnostic::new(line_num, "error", "E004", format!("Invalid xref target '{t}'"))),
                        }
                    }
                } else if body == "note:" || body.starts_with("note: ") {
                    let tags = parse_tags_strict(&body[5..], line_num, &mut diags);
                    open_note = Some(OpenNote {
                        ref_str: anchor.clone(),
                        line: line_num,
                        end_line: line_num,
                        indent,
                        shorthand_bullet: false,
                        tags,
                        blame,
                        lines: Vec::new(),
                    });
                } else if let Some(rest) = body.strip_prefix("note ") {
                    match parse_legacy_note_quoted(rest.trim()) {
                        Some((text, tag_str)) => {
                            let tags = parse_tags_strict(tag_str, line_num, &mut diags);
                            let inline_refs = extract_inline_refs(&text);
                            artifacts.push(Artifact::Note {
                                line: line_num,
                                end_line: line_num,
                                ref_str: anchor.clone(),
                                text,
                                inline_refs,
                                tags,
                                computed_tags: Vec::new(),
                                blame,
                                source_file: None,
                            });
                        }
                        None => diags.push(Diagnostic::new(line_num, "error", "E014", "Malformed note string")),
                    }
                } else if let Some(rest) = body.strip_prefix("read ") {
                    let dates: Vec<&str> = rest.split(',').map(str::trim).filter(|s| !s.is_empty()).collect();
                    if dates.is_empty() {
                        diags.push(Diagnostic::new(line_num, "error", "E019", "Expected ISO date after 'read'"));
                        continue;
                    }
                    let plan = meta.as_ref().and_then(|m| m.plan.clone());
                    let tr = meta.as_ref().and_then(|m| m.tr.clone());
                    for dt in dates {
                        if !is_iso_date(dt) {
                            diags.push(Diagnostic::new(line_num, "error", "E019", format!("Invalid read date '{dt}'")));
                        } else {
                            let mut rb = blame.clone();
                            rb.date = Some(dt.to_string());
                            artifacts.push(Artifact::Read {
                                line: line_num,
                                ref_str: anchor.clone(),
                                date: dt.to_string(),
                                plan: plan.clone(),
                                tr: tr.clone(),
                                blame: rb,
                                source_file: None,
                            });
                        }
                    }
                } else {
                    diags.push(Diagnostic::new(line_num, "error", "E015", format!("Unknown statement '{body}'")));
                }
            }
        }
    }

    flush_block(&mut block, &mut open_note, &mut artifacts, &mut chains, &mut rules, &mut diags);

    if header.by.is_none() {
        diags.insert(0, Diagnostic::new(1, "error", "E001", "Missing top-level 'by <actor>' header"));
    }

    ParsedDocument { header, artifacts, chains, rules, diagnostics: diags }
}

fn format_meta(meta: &Meta) -> String {
    let mut parts = Vec::new();
    if let Some(ref r) = meta.rel {
        parts.push(format!("rel {r}"));
    }
    if let Some(ref p) = meta.plan {
        parts.push(format!("plan \"{p}\""));
    }
    if let Some(ref b) = meta.by {
        parts.push(format!("by {b}"));
    }
    if let Some(ref v) = meta.verified_by {
        match meta.verified_date {
            Some(ref d) => parts.push(format!("verified {v} {d}")),
            None => parts.push(format!("verified {v}")),
        }
    }
    if let Some(ref d) = meta.date {
        parts.push(format!("date {d}"));
    }
    if let Some(ref tr) = meta.tr {
        parts.push(format!("tr {tr}"));
    }
    for ext in &meta.invalid {
        let trimmed = ext.trim();
        if !trimmed.is_empty() && !parts.iter().any(|p| p == trimmed) {
            parts.push(trimmed.to_string());
        }
    }
    parts.join(", ")
}

/// Canonical, idempotent `.leaf` formatter (`interleaf fmt`).
/// Also auto-converts legacy `note "..."` lines and curated common syntax typos
/// (capitalized keywords, smart quotes, color aliases, arrow variants) into the
/// single canonical `.leaf` grammar.
pub fn format_document(source: &str) -> String {
    let lines: Vec<&str> = source.lines().collect();
    let mut out: Vec<String> = Vec::new();
    let mut in_note = false;
    let mut note_indent = 0usize;
    let mut note_body_base: Option<usize> = None;
    let mut in_shorthand_bullet = false;
    let mut shorthand_indent = 0usize;
    let mut in_ref = false;
    let mut in_rule = false;
    let mut in_chain = false;

    for (i, raw) in lines.iter().enumerate() {
        let indent = raw.len() - raw.trim_start().len();
        let trimmed_raw = raw.trim();

        if in_shorthand_bullet {
            if trimmed_raw.is_empty() {
                in_shorthand_bullet = false;
                if out.last().is_some_and(|l| !l.is_empty()) {
                    out.push(String::new());
                }
                continue;
            }
            if indent >= shorthand_indent && is_shorthand_bullet_line(trimmed_raw) {
                let extra = indent.saturating_sub(shorthand_indent);
                out.push(format!("    {}{trimmed_raw}", " ".repeat(extra)));
                continue;
            }
            if indent > shorthand_indent && !looks_like_ref_statement_start(trimmed_raw) {
                let extra = indent.saturating_sub(shorthand_indent);
                out.push(format!("    {}{trimmed_raw}", " ".repeat(extra)));
                continue;
            }
            in_shorthand_bullet = false;
        }

        if in_note {
            if trimmed_raw.is_empty() {
                let mut next_indent = 0usize;
                for later in &lines[i + 1..] {
                    if !later.trim().is_empty() {
                        next_indent = later.len() - later.trim_start().len();
                        break;
                    }
                }
                if next_indent > note_indent {
                    out.push(String::new());
                    continue;
                }
                in_note = false;
                note_body_base = None;
                if out.last().is_some_and(|l| !l.is_empty()) {
                    out.push(String::new());
                }
                continue;
            }
            if indent > note_indent {
                let base = match note_body_base {
                    Some(b) => b.min(indent),
                    None => {
                        note_body_base = Some(indent);
                        indent
                    }
                };
                let extra = indent.saturating_sub(base);
                out.push(format!("    {}{trimmed_raw}", " ".repeat(extra)));
                continue;
            }
            in_note = false;
            note_body_base = None;
        }

        if trimmed_raw.is_empty() {
            if out.last().is_some_and(|l| !l.is_empty()) {
                out.push(String::new());
            }
            continue;
        }
        if trimmed_raw.starts_with('#') {
            out.push(trimmed_raw.to_string());
            continue;
        }

        if in_ref && !in_rule && !in_chain && is_shorthand_bullet_line(trimmed_raw) {
            out.push("  note:".to_string());
            out.push(format!("    {trimmed_raw}"));
            in_shorthand_bullet = true;
            shorthand_indent = indent;
            continue;
        }

        let trimmed_cow = normalize_smart_quotes(trimmed_raw);
        let trimmed = trimmed_cow.as_ref();

        if indent == 0 {
            in_rule = false;
            in_chain = false;
            if strip_kw_ci(trimmed, "status").is_some() || strip_kw_ci(trimmed, "translation").is_some() {
                in_ref = false;
                continue;
            }
            if let Some(rest) = strip_kw_ci(trimmed, "title") {
                in_ref = false;
                out.push(format!("title {}", rest.trim()));
                continue;
            }
            if let Some(rest) = strip_kw_ci(trimmed, "v11n") {
                in_ref = false;
                let v = rest.trim();
                let canon_v = canonical_v11n(v).unwrap_or(v);
                out.push(format!("v11n {canon_v}"));
                continue;
            }
            if let Some(rest) = strip_kw_ci(trimmed, "by") {
                in_ref = false;
                out.push(format!("by {}", normalize_actor_prefix(rest)));
                continue;
            }
            if let Some(rest) = strip_kw_ci(trimmed, "date") {
                in_ref = false;
                out.push(format!("date {}", rest.trim()));
                continue;
            }
            if let Some(raw_ref) = trimmed.strip_prefix('@') {
                if out.last().is_some_and(|l| !l.is_empty() && !l.starts_with('#')) {
                    out.push(String::new());
                }
                let ref_norm = normalize_ref_dashes(raw_ref);
                let canon = parse_ref_canonical(&ref_norm).unwrap_or_else(|| ref_norm.trim().to_string());
                out.push(format!("@{canon}"));
                in_ref = true;
                continue;
            }
            if let Some(rest) = strip_kw_ci(trimmed, "chain") {
                if rest.starts_with('"') {
                    let (body, meta, _) = split_trailing_bracket(rest);
                    if out.last().is_some_and(|l| !l.is_empty() && !l.starts_with('#')) {
                        out.push(String::new());
                    }
                    let fm = meta.as_ref().map(format_meta).unwrap_or_default();
                    out.push(if fm.is_empty() { format!("chain {body}") } else { format!("chain {body} [{fm}]") });
                    in_ref = false;
                    in_chain = true;
                    continue;
                }
            }
            if let Some(rest) = strip_kw_ci(trimmed, "rule") {
                if rest.starts_with('"') {
                    let (body, meta, _) = split_trailing_bracket(rest);
                    if out.last().is_some_and(|l| !l.is_empty() && !l.starts_with('#')) {
                        out.push(String::new());
                    }
                    let fm = meta.as_ref().map(format_meta).unwrap_or_default();
                    out.push(if fm.is_empty() { format!("rule {body}") } else { format!("rule {body} [{fm}]") });
                    in_ref = false;
                    in_rule = true;
                    continue;
                }
            }
        }

        if in_chain && contains_chain_arrow(trimmed) {
            let chain_refs: Vec<String> = split_chain_segments(trimmed)
                .into_iter()
                .map(|t| parse_ref_canonical(&t).unwrap_or(t))
                .collect();
            out.push(format!("  {}", chain_refs.join(" -> ")));
            continue;
        }

        if in_rule {
            let rule_cow = normalize_rule_line(trimmed);
            let (body, meta, _) = split_trailing_bracket(&rule_cow);
            let body = canonicalize_statement_tags(body);
            let fm = meta.as_ref().map(format_meta).unwrap_or_default();
            out.push(if fm.is_empty() { format!("  {body}") } else { format!("  {body} [{fm}]") });
            continue;
        }

        let (raw_body, meta, _) = split_trailing_bracket(trimmed);
        let body_cow = normalize_ref_statement_body(raw_body);
        let body = body_cow.as_ref();

        if body == "note:" || body.starts_with("note: ") {
            let body = canonicalize_statement_tags(body);
            let fm = meta.as_ref().map(format_meta).unwrap_or_default();
            out.push(if fm.is_empty() { format!("  {body}") } else { format!("  {body} [{fm}]") });
            in_note = true;
            note_indent = indent;
            continue;
        }

        // Auto-convert legacy inline quoted `note "..." [#tags] [meta]` -> canonical `note:` block
        if let Some(rest) = body.strip_prefix("note ") {
            if let Some((text, tag_tail)) = parse_legacy_note_quoted(rest.trim()) {
                if !text.trim().is_empty() {
                    if let Some(sorted_tags) = canonicalize_tag_tail(tag_tail) {
                        let tag_part = if sorted_tags.is_empty() {
                            String::new()
                        } else {
                            format!(" {sorted_tags}")
                        };
                        let fm = meta.as_ref().map(format_meta).unwrap_or_default();
                        let meta_part = if fm.is_empty() {
                            String::new()
                        } else {
                            format!(" [{fm}]")
                        };
                        out.push(format!("  note:{tag_part}{meta_part}"));
                        for nl in text.replace("\r\n", "\n").split('\n') {
                            if nl.trim().is_empty() {
                                out.push(String::new());
                            } else {
                                out.push(format!("    {}", nl.trim_end()));
                            }
                        }
                        continue;
                    }
                }
            }
        }

        if let Some(rest) = body.strip_prefix("xref ") {
            let rest = rest.trim();
            let (arrow, targets) = if let Some(t) = rest.strip_prefix("<->") {
                ("<->", t)
            } else if let Some(t) = rest.strip_prefix("->") {
                ("->", t)
            } else {
                ("->", rest)
            };
            let canon_targets: Vec<String> = targets
                .split(',')
                .map(|t| {
                    let norm = normalize_ref_dashes(t.trim());
                    parse_ref_canonical(&norm).unwrap_or_else(|| norm.into_owned())
                })
                .collect();
            let fm = meta.as_ref().map(format_meta).unwrap_or_default();
            let base = format!("  xref {arrow} {}", canon_targets.join(", "));
            out.push(if fm.is_empty() { base } else { format!("{base} [{fm}]") });
            continue;
        }

        if contains_chain_arrow(trimmed) && !body.starts_with("note ") && !body.starts_with("where ") {
            let chain_refs: Vec<String> = split_chain_segments(trimmed)
                .into_iter()
                .map(|t| parse_ref_canonical(&t).unwrap_or(t))
                .collect();
            out.push(format!("  {}", chain_refs.join(" -> ")));
            continue;
        }

        let body = canonicalize_statement_tags(body);
        let fm = meta.as_ref().map(format_meta).unwrap_or_default();
        out.push(if fm.is_empty() { format!("  {body}") } else { format!("  {body} [{fm}]") });
    }

    while out.last().is_some_and(|l| l.is_empty()) {
        out.pop();
    }
    let mut joined = out.join("\n");
    joined.push('\n');
    joined
}

fn push_json_str(out: &mut String, s: &str) {
    out.push('"');
    for ch in s.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => {
                const HEX: &[u8; 16] = b"0123456789abcdef";
                let v = c as u32;
                out.push_str("\\u");
                out.push(HEX[((v >> 12) & 0xf) as usize] as char);
                out.push(HEX[((v >> 8) & 0xf) as usize] as char);
                out.push(HEX[((v >> 4) & 0xf) as usize] as char);
                out.push(HEX[(v & 0xf) as usize] as char);
            }
            c => out.push(c),
        }
    }
    out.push('"');
}

fn push_json_opt_str(out: &mut String, v: Option<&str>) {
    match v {
        Some(s) => push_json_str(out, s),
        None => out.push_str("null"),
    }
}

fn push_json_str_array(out: &mut String, items: &[String]) {
    out.push('[');
    for (i, s) in items.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        push_json_str(out, s);
    }
    out.push(']');
}

fn push_json_usize(out: &mut String, mut n: usize) {
    if n == 0 {
        out.push('0');
        return;
    }
    let mut buf = [0u8; 20];
    let mut i = 20;
    while n > 0 {
        i -= 1;
        buf[i] = b'0' + (n % 10) as u8;
        n /= 10;
    }
    out.push_str(unsafe { std::str::from_utf8_unchecked(&buf[i..]) });
}

fn actor_kind_str(kind: &ActorKind) -> &'static str {
    match kind {
        ActorKind::Human => "human",
        ActorKind::Source => "source",
        ActorKind::Ai => "ai",
        ActorKind::Group => "group",
        ActorKind::Rule => "rule",
    }
}

fn push_json_blame(out: &mut String, b: &Blame) {
    let actor_id = b.by.split_once(':').map(|(_, id)| id).unwrap_or(b.by.as_str());
    out.push_str("{\"by\":");
    push_json_str(out, &b.by);
    out.push_str(",\"actorKind\":");
    push_json_str(out, actor_kind_str(&b.actor_kind));
    out.push_str(",\"actorId\":");
    push_json_str(out, actor_id);
    out.push_str(",\"status\":");
    push_json_str(out, b.status);
    out.push_str(",\"verifiedBy\":");
    push_json_opt_str(out, b.verified_by.as_deref());
    out.push_str(",\"verifiedDate\":");
    push_json_opt_str(out, b.verified_date.as_deref());
    out.push_str(",\"date\":");
    push_json_opt_str(out, b.date.as_deref());
    if !b.extra_meta.is_empty() {
        out.push_str(",\"extraMeta\":");
        push_json_str_array(out, &b.extra_meta);
    }
    out.push('}');
}

impl ParsedDocument {
    pub fn to_json(&self) -> String {
        let mut out = String::with_capacity(self.artifacts.len() * 192 + 256);
        out.push_str("{\"header\":{\"title\":");
        push_json_opt_str(&mut out, self.header.title.as_deref());
        out.push_str(",\"v11n\":");
        push_json_str(&mut out, &self.header.v11n);
        out.push_str(",\"by\":");
        push_json_opt_str(&mut out, self.header.by.as_deref());
        out.push_str(",\"date\":");
        push_json_opt_str(&mut out, self.header.date.as_deref());
        out.push_str("},\"artifacts\":[");

        for (idx, a) in self.artifacts.iter().enumerate() {
            if idx > 0 {
                out.push(',');
            }
            match a {
                Artifact::Mark {
                    line,
                    ref_str,
                    style,
                    quote,
                    tr,
                    tags,
                    computed_tags,
                    blame,
                    source_file,
                } => {
                    out.push_str("{\"kind\":\"mark\",\"id\":\"");
                    if let Some(sf) = source_file {
                        // Prefix id with file name when multi-file merged
                        for ch in sf.chars() {
                            if ch == '"' || ch == '\\' { out.push('_'); } else { out.push(ch); }
                        }
                        out.push(':');
                    }
                    out.push_str("mark:");
                    push_json_usize(&mut out, *line);
                    out.push(':');
                    push_json_usize(&mut out, idx);
                    out.push_str("\",\"line\":");
                    push_json_usize(&mut out, *line);
                    out.push_str(",\"endLine\":");
                    push_json_usize(&mut out, *line);
                    out.push_str(",\"ref\":");
                    push_json_str(&mut out, ref_str);
                    out.push_str(",\"style\":");
                    push_json_str(&mut out, style);
                    out.push_str(",\"quote\":");
                    push_json_opt_str(&mut out, quote.as_deref());
                    out.push_str(",\"tr\":");
                    push_json_opt_str(&mut out, tr.as_deref());
                    out.push_str(",\"tags\":");
                    push_json_str_array(&mut out, tags);
                    if !computed_tags.is_empty() {
                        out.push_str(",\"computedTags\":");
                        push_json_str_array(&mut out, computed_tags);
                    }
                    out.push_str(",\"blame\":");
                    push_json_blame(&mut out, blame);
                    if let Some(sf) = source_file {
                        out.push_str(",\"sourceFile\":");
                        push_json_str(&mut out, sf);
                    }
                    out.push('}');
                }
                Artifact::Xref {
                    line,
                    from,
                    to,
                    bidirectional,
                    rel,
                    blame,
                    from_chain,
                    source_file,
                } => {
                    out.push_str("{\"kind\":\"xref\",\"id\":");
                    let id = match (source_file, *from_chain) {
                        (Some(sf), true) => format!("{sf}:chain:{line}:{from}:{to}:{idx}"),
                        (Some(sf), false) => format!("{sf}:xref:{line}:{to}:{idx}"),
                        (None, true) => format!("chain:{line}:{from}:{to}:{idx}"),
                        (None, false) => format!("xref:{line}:{to}:{idx}"),
                    };
                    push_json_str(&mut out, &id);
                    out.push_str(",\"line\":");
                    push_json_usize(&mut out, *line);
                    out.push_str(",\"endLine\":");
                    push_json_usize(&mut out, *line);
                    out.push_str(",\"from\":");
                    push_json_str(&mut out, from);
                    out.push_str(",\"to\":");
                    push_json_str(&mut out, to);
                    out.push_str(",\"bidirectional\":");
                    out.push_str(if *bidirectional { "true" } else { "false" });
                    out.push_str(",\"rel\":");
                    push_json_str(&mut out, rel);
                    out.push_str(",\"blame\":");
                    push_json_blame(&mut out, blame);
                    if let Some(sf) = source_file {
                        out.push_str(",\"sourceFile\":");
                        push_json_str(&mut out, sf);
                    }
                    out.push('}');
                }
                Artifact::Note {
                    line,
                    end_line,
                    ref_str,
                    text,
                    inline_refs,
                    tags,
                    computed_tags,
                    blame,
                    source_file,
                } => {
                    out.push_str("{\"kind\":\"note\",\"id\":");
                    let id = match source_file {
                        Some(sf) => format!("{sf}:note:{line}:{idx}"),
                        None => format!("note:{line}:{idx}"),
                    };
                    push_json_str(&mut out, &id);
                    out.push_str(",\"line\":");
                    push_json_usize(&mut out, *line);
                    out.push_str(",\"endLine\":");
                    push_json_usize(&mut out, *end_line);
                    out.push_str(",\"ref\":");
                    push_json_str(&mut out, ref_str);
                    out.push_str(",\"text\":");
                    push_json_str(&mut out, text);
                    if *end_line > *line {
                        let outline: Vec<String> = text.lines().map(str::to_string).collect();
                        out.push_str(",\"outlineLines\":");
                        push_json_str_array(&mut out, &outline);
                    }
                    out.push_str(",\"inlineRefs\":");
                    push_json_str_array(&mut out, inline_refs);
                    out.push_str(",\"tags\":");
                    push_json_str_array(&mut out, tags);
                    if !computed_tags.is_empty() {
                        out.push_str(",\"computedTags\":");
                        push_json_str_array(&mut out, computed_tags);
                    }
                    out.push_str(",\"blame\":");
                    push_json_blame(&mut out, blame);
                    if let Some(sf) = source_file {
                        out.push_str(",\"sourceFile\":");
                        push_json_str(&mut out, sf);
                    }
                    out.push('}');
                }
                Artifact::Read {
                    line,
                    ref_str,
                    date,
                    plan,
                    tr,
                    blame,
                    source_file,
                } => {
                    out.push_str("{\"kind\":\"read\",\"id\":");
                    let id = match source_file {
                        Some(sf) => format!("{sf}:read:{line}:{date}:{idx}"),
                        None => format!("read:{line}:{date}:{idx}"),
                    };
                    push_json_str(&mut out, &id);
                    out.push_str(",\"line\":");
                    push_json_usize(&mut out, *line);
                    out.push_str(",\"endLine\":");
                    push_json_usize(&mut out, *line);
                    out.push_str(",\"ref\":");
                    push_json_str(&mut out, ref_str);
                    out.push_str(",\"date\":");
                    push_json_str(&mut out, date);
                    out.push_str(",\"plan\":");
                    push_json_opt_str(&mut out, plan.as_deref());
                    out.push_str(",\"tr\":");
                    push_json_opt_str(&mut out, tr.as_deref());
                    out.push_str(",\"blame\":");
                    push_json_blame(&mut out, blame);
                    if let Some(sf) = source_file {
                        out.push_str(",\"sourceFile\":");
                        push_json_str(&mut out, sf);
                    }
                    out.push('}');
                }
            }
        }

        out.push_str("],\"chains\":[");
        for (idx, c) in self.chains.iter().enumerate() {
            if idx > 0 {
                out.push(',');
            }
            out.push_str("{\"name\":");
            push_json_str(&mut out, &c.name);
            out.push_str(",\"line\":");
            push_json_usize(&mut out, c.line);
            out.push_str(",\"endLine\":");
            push_json_usize(&mut out, c.end_line);
            out.push_str(",\"refs\":");
            push_json_str_array(&mut out, &c.refs);
            out.push_str(",\"rel\":");
            push_json_str(&mut out, &c.rel);
            out.push_str(",\"blame\":");
            push_json_blame(&mut out, &c.blame);
            if let Some(ref sf) = c.source_file {
                out.push_str(",\"sourceFile\":");
                push_json_str(&mut out, sf);
            }
            out.push('}');
        }

        out.push_str("],\"rules\":[");
        for (idx, r) in self.rules.iter().enumerate() {
            if idx > 0 {
                out.push(',');
            }
            out.push_str("{\"name\":");
            push_json_str(&mut out, &r.name);
            out.push_str(",\"line\":");
            push_json_usize(&mut out, r.line);
            out.push_str(",\"endLine\":");
            push_json_usize(&mut out, r.end_line);
            out.push_str(",\"whereExpr\":");
            push_json_str(&mut out, &r.where_expr);
            out.push_str(",\"style\":");
            push_json_opt_str(&mut out, r.style.as_deref());
            out.push_str(",\"tags\":");
            push_json_str_array(&mut out, &r.tags);
            out.push_str(",\"applyTags\":");
            push_json_str_array(&mut out, &r.apply_tags);
            out.push_str(",\"blame\":");
            push_json_blame(&mut out, &r.blame);
            if let Some(ref sf) = r.source_file {
                out.push_str(",\"sourceFile\":");
                push_json_str(&mut out, sf);
            }
            out.push('}');
        }

        out.push_str("],\"diagnostics\":[");
        for (idx, d) in self.diagnostics.iter().enumerate() {
            if idx > 0 {
                out.push(',');
            }
            out.push_str("{\"line\":");
            push_json_usize(&mut out, d.line);
            out.push_str(",\"severity\":");
            push_json_str(&mut out, d.severity);
            out.push_str(",\"code\":");
            push_json_str(&mut out, d.code);
            out.push_str(",\"message\":");
            push_json_str(&mut out, &d.message);
            if let Some(ref sf) = d.source_file {
                out.push_str(",\"sourceFile\":");
                push_json_str(&mut out, sf);
            }
            out.push('}');
        }
        out.push_str("]}");
        out
    }
}

pub fn push_json_blame_pub(out: &mut String, b: &Blame) {
    push_json_blame(out, b);
}

fn json_opt_nonempty(val: Option<&JsonVal>) -> Option<String> {
    val.and_then(JsonVal::as_str)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

fn json_str_vec(val: Option<&JsonVal>) -> Vec<String> {
    val.and_then(JsonVal::as_arr)
        .map(|arr| {
            arr.iter()
                .filter_map(JsonVal::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default()
}

pub fn blame_from_json(val: Option<&JsonVal>, default_by: &str) -> Blame {
    let by = val
        .and_then(|b| b.get("by"))
        .and_then(JsonVal::as_str)
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(default_by)
        .to_string();
    let actor_kind = parse_actor(&by).map(|(k, _)| k).unwrap_or(ActorKind::Human);
    let verified_by = json_opt_nonempty(val.and_then(|b| b.get("verifiedBy")));
    let verified_date = json_opt_nonempty(val.and_then(|b| b.get("verifiedDate")));
    let date = json_opt_nonempty(val.and_then(|b| b.get("date")));
    let status = match val.and_then(|b| b.get("status")).and_then(JsonVal::as_str) {
        Some("proposed") => "proposed",
        Some("verified") if actor_kind != ActorKind::Ai || verified_by.is_some() => "verified",
        _ => {
            if actor_kind == ActorKind::Ai && verified_by.is_none() {
                "proposed"
            } else {
                "verified"
            }
        }
    };
    let extra_meta = json_str_vec(val.and_then(|b| b.get("extraMeta")));
    Blame {
        by,
        actor_kind,
        status,
        verified_by,
        verified_date,
        date,
        extra_meta,
    }
}

/// Reconstructs a `ParsedDocument` from JSON emitted by `ParsedDocument::to_json()`
/// or from a flat `{ title, v11n, by, date, artifacts, chains, rules }` object.
pub fn parsed_document_from_json(val: &JsonVal) -> ParsedDocument {
    let hdr_obj = val.get("header").unwrap_or(val);
    let default_by = hdr_obj
        .get("by")
        .and_then(JsonVal::as_str)
        .filter(|s| !s.trim().is_empty())
        .unwrap_or("human:reader")
        .to_string();
    let header = DocHeader {
        title: json_opt_nonempty(hdr_obj.get("title")),
        v11n: hdr_obj
            .get("v11n")
            .and_then(JsonVal::as_str)
            .filter(|s| !s.trim().is_empty())
            .unwrap_or("eng")
            .to_string(),
        by: json_opt_nonempty(hdr_obj.get("by")).or_else(|| Some(default_by.clone())),
        date: json_opt_nonempty(hdr_obj.get("date")),
    };

    let mut artifacts = Vec::new();
    if let Some(arr) = val.get("artifacts").and_then(JsonVal::as_arr) {
        for item in arr {
            let kind = item.get("kind").and_then(JsonVal::as_str).unwrap_or("");
            let line = item
                .get("line")
                .and_then(JsonVal::as_i64)
                .map(|n| n.max(0) as usize)
                .unwrap_or(0);
            let end_line = item
                .get("endLine")
                .and_then(JsonVal::as_i64)
                .map(|n| n.max(0) as usize)
                .unwrap_or(line);
            let blame = blame_from_json(item.get("blame"), &default_by);
            let source_file = json_opt_nonempty(item.get("sourceFile"));
            match kind {
                "mark" => artifacts.push(Artifact::Mark {
                    line,
                    ref_str: item
                        .get("ref")
                        .and_then(JsonVal::as_str)
                        .unwrap_or("")
                        .to_string(),
                    style: item
                        .get("style")
                        .and_then(JsonVal::as_str)
                        .unwrap_or("gold")
                        .to_string(),
                    quote: json_opt_nonempty(item.get("quote")),
                    tr: json_opt_nonempty(item.get("tr")),
                    tags: json_str_vec(item.get("tags")),
                    computed_tags: json_str_vec(item.get("computedTags")),
                    blame,
                    source_file,
                }),
                "xref" => {
                    let id = item.get("id").and_then(JsonVal::as_str).unwrap_or("");
                    let from_chain = id.starts_with("chain:")
                        || id.contains(":chain:")
                        || item
                            .get("fromChain")
                            .and_then(JsonVal::as_bool)
                            .unwrap_or(false);
                    artifacts.push(Artifact::Xref {
                        line,
                        from: item
                            .get("from")
                            .and_then(JsonVal::as_str)
                            .unwrap_or("")
                            .to_string(),
                        to: item
                            .get("to")
                            .and_then(JsonVal::as_str)
                            .unwrap_or("")
                            .to_string(),
                        bidirectional: item
                            .get("bidirectional")
                            .and_then(JsonVal::as_bool)
                            .unwrap_or(false),
                        rel: item
                            .get("rel")
                            .and_then(JsonVal::as_str)
                            .unwrap_or("see")
                            .to_string(),
                        blame,
                        from_chain,
                        source_file,
                    });
                }
                "note" => {
                    let text = item
                        .get("text")
                        .and_then(JsonVal::as_str)
                        .unwrap_or("")
                        .to_string();
                    let mut inline_refs = json_str_vec(item.get("inlineRefs"));
                    if inline_refs.is_empty() && text.contains("[[") {
                        inline_refs = extract_inline_refs(&text);
                    }
                    artifacts.push(Artifact::Note {
                        line,
                        end_line,
                        ref_str: item
                            .get("ref")
                            .and_then(JsonVal::as_str)
                            .unwrap_or("")
                            .to_string(),
                        text,
                        inline_refs,
                        tags: json_str_vec(item.get("tags")),
                        computed_tags: json_str_vec(item.get("computedTags")),
                        blame,
                        source_file,
                    });
                }
                "read" => artifacts.push(Artifact::Read {
                    line,
                    ref_str: item
                        .get("ref")
                        .and_then(JsonVal::as_str)
                        .unwrap_or("")
                        .to_string(),
                    date: item
                        .get("date")
                        .and_then(JsonVal::as_str)
                        .unwrap_or("")
                        .to_string(),
                    plan: json_opt_nonempty(item.get("plan")),
                    tr: json_opt_nonempty(item.get("tr")),
                    blame,
                    source_file,
                }),
                _ => {}
            }
        }
    }

    let mut chains = Vec::new();
    if let Some(arr) = val.get("chains").and_then(JsonVal::as_arr) {
        for c in arr {
            let line = c
                .get("line")
                .and_then(JsonVal::as_i64)
                .map(|n| n.max(0) as usize)
                .unwrap_or(0);
            let end_line = c
                .get("endLine")
                .and_then(JsonVal::as_i64)
                .map(|n| n.max(0) as usize)
                .unwrap_or(line);
            chains.push(ChainDef {
                name: c
                    .get("name")
                    .and_then(JsonVal::as_str)
                    .unwrap_or("")
                    .to_string(),
                line,
                end_line,
                refs: json_str_vec(c.get("refs")),
                rel: c
                    .get("rel")
                    .and_then(JsonVal::as_str)
                    .unwrap_or("see")
                    .to_string(),
                blame: blame_from_json(c.get("blame"), &default_by),
                source_file: json_opt_nonempty(c.get("sourceFile")),
            });
        }
    }

    let mut rules = Vec::new();
    if let Some(arr) = val.get("rules").and_then(JsonVal::as_arr) {
        for r in arr {
            let line = r
                .get("line")
                .and_then(JsonVal::as_i64)
                .map(|n| n.max(0) as usize)
                .unwrap_or(0);
            let end_line = r
                .get("endLine")
                .and_then(JsonVal::as_i64)
                .map(|n| n.max(0) as usize)
                .unwrap_or(line);
            rules.push(RuleDef {
                name: r
                    .get("name")
                    .and_then(JsonVal::as_str)
                    .unwrap_or("")
                    .to_string(),
                line,
                end_line,
                where_expr: r
                    .get("whereExpr")
                    .and_then(JsonVal::as_str)
                    .unwrap_or("")
                    .to_string(),
                style: json_opt_nonempty(r.get("style")),
                tags: json_str_vec(r.get("tags")),
                apply_tags: json_str_vec(r.get("applyTags")),
                blame: blame_from_json(r.get("blame"), &default_by),
                source_file: json_opt_nonempty(r.get("sourceFile")),
            });
        }
    }

    ParsedDocument {
        header,
        artifacts,
        chains,
        rules,
        diagnostics: Vec::new(),
    }
}
