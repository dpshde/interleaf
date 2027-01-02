use std::borrow::Cow;

use crate::json::{
    push_json_escaped, push_json_escaped_inner, push_json_opt_str, push_json_str_array,
    push_json_usize, JsonVal,
};
use crate::where_syntax::validate_where_expr as validate_query_where_expr;
use crate::refs::{extract_inline_refs, parse_ref_canonical, push_canonical_ref};

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ActorKind {
    Human,
    Source,
    Ai,
    Group,
    Rule,
    Tool,
}

pub(crate) fn is_placeholder_actor(actor: &str) -> bool {
    matches!(
        actor.trim().to_ascii_lowercase().as_str(),
        "" | "human:reader" | "human:unknown" | "human:you"
    )
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Blame {
    pub by: String,
    pub actor_kind: ActorKind,
    pub via: Option<String>,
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
        tags: Vec<String>,
        computed_tags: Vec<String>,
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
pub struct DraftDef {
    pub line: usize,
    pub end_line: usize,
    pub owner_ref: Option<String>,
    pub hint: Option<String>,
    pub text: String,
    pub inline_refs: Vec<String>,
    pub tags: Vec<String>,
    pub computed_tags: Vec<String>,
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
    pub drafts: Vec<DraftDef>,
    pub diagnostics: Vec<Diagnostic>,
}

#[inline]
fn canonical_rel(raw: &str) -> Option<&'static str> {
    match raw {
        "quotes" => return Some("quotes"),
        "alludes" => return Some("alludes"),
        "fulfills" => return Some("fulfills"),
        "parallel" => return Some("parallel"),
        "contrasts" => return Some("contrasts"),
        "see" => return Some("see"),
        _ => {}
    }
    if raw.eq_ignore_ascii_case("quotes") {
        Some("quotes")
    } else if raw.eq_ignore_ascii_case("alludes") {
        Some("alludes")
    } else if raw.eq_ignore_ascii_case("fulfills") {
        Some("fulfills")
    } else if raw.eq_ignore_ascii_case("parallel") {
        Some("parallel")
    } else if raw.eq_ignore_ascii_case("contrasts") {
        Some("contrasts")
    } else if raw.eq_ignore_ascii_case("see") {
        Some("see")
    } else {
        None
    }
}

/// Curated table of unambiguous human typos automatically converted by both the
/// `.leaf` parser and canonical formatter (`format_document`):
/// - Mark color/style aliases (`yellow`/`amber` -> `gold`, `red`/`rose`/`crimson` -> `pink`,
///   `violet`/`lavender` -> `purple`, `cyan`/`teal` -> `blue`, `u`/`ul`/`under` -> `underline`)
/// - Capitalized keywords (`Note:`, `Mark`, `Xref`, `Read`, `Title`, `By`, `Chain`, `Rule`, `Where`, `Tag`)
/// - Smart/curly punctuation (`“`/`”` -> `"`, `–`/`—` in refs -> `-`)
/// - Shorthand keywords & arrows (`hl`/`highlight` -> `mark`, bare `->`/`<->`/`=>`/`→`/`↔` and `link`/`cf` + arrow -> `xref`)
/// - Legacy inline quoted notes (`note "..." [#tags] [meta]` -> canonical `note: [#tags] [meta]\n    ...`)
#[inline]
pub fn canonical_mark_style(raw: &str) -> Option<&'static str> {
    let s = raw.trim();
    match s {
        "gold" => return Some("gold"),
        "blue" => return Some("blue"),
        "green" => return Some("green"),
        "pink" => return Some("pink"),
        "purple" => return Some("purple"),
        "orange" => return Some("orange"),
        "underline" => return Some("underline"),
        _ => {}
    }
    if s.eq_ignore_ascii_case("gold") || s.eq_ignore_ascii_case("yellow") || s.eq_ignore_ascii_case("amber") {
        Some("gold")
    } else if s.eq_ignore_ascii_case("blue") || s.eq_ignore_ascii_case("cyan") || s.eq_ignore_ascii_case("teal") {
        Some("blue")
    } else if s.eq_ignore_ascii_case("green") || s.eq_ignore_ascii_case("olive") || s.eq_ignore_ascii_case("sage") {
        Some("green")
    } else if s.eq_ignore_ascii_case("pink")
        || s.eq_ignore_ascii_case("red")
        || s.eq_ignore_ascii_case("rose")
        || s.eq_ignore_ascii_case("crimson")
    {
        Some("pink")
    } else if s.eq_ignore_ascii_case("purple")
        || s.eq_ignore_ascii_case("violet")
        || s.eq_ignore_ascii_case("lavender")
    {
        Some("purple")
    } else if s.eq_ignore_ascii_case("orange") || s.eq_ignore_ascii_case("peach") {
        Some("orange")
    } else if s.eq_ignore_ascii_case("underline")
        || s.eq_ignore_ascii_case("u")
        || s.eq_ignore_ascii_case("ul")
        || s.eq_ignore_ascii_case("under")
    {
        Some("underline")
    } else {
        None
    }
}

#[inline]
fn canonical_v11n(raw: &str) -> Option<&'static str> {
    let s = raw.trim();
    if s.eq_ignore_ascii_case("eng") || s.eq_ignore_ascii_case("english") {
        Some("eng")
    } else {
        None
    }
}

#[inline]
fn normalize_smart_quotes(s: &str) -> Cow<'_, str> {
    if !s.as_bytes().contains(&0xE2) || !s.contains(['\u{201C}', '\u{201D}']) {
        return Cow::Borrowed(s);
    }
    // Quote-state-aware folding: convert typographic quotes used as outer string delimiters,
    // while preserving interior “/” inside an already-opened straight "..." string (e.g. BSB ROM.8.15).
    // Tracking ConvertedSmart keeps output straight-quote parity invariant so folding is idempotent.
    #[derive(Clone, Copy, PartialEq, Eq)]
    enum QuoteState {
        None,
        Straight,
        ConvertedSmart,
    }
    let mut out = String::with_capacity(s.len());
    let mut state = QuoteState::None;
    let mut escaped = false;
    for ch in s.chars() {
        match state {
            QuoteState::Straight => {
                if escaped {
                    escaped = false;
                } else if ch == '\\' {
                    escaped = true;
                } else if ch == '"' {
                    state = QuoteState::None;
                }
                out.push(ch);
            }
            QuoteState::ConvertedSmart => {
                if escaped {
                    escaped = false;
                    out.push(ch);
                } else if ch == '\\' {
                    escaped = true;
                    out.push(ch);
                } else if ch == '"' || ch == '\u{201C}' || ch == '\u{201D}' {
                    state = QuoteState::None;
                    out.push('"');
                } else {
                    out.push(ch);
                }
            }
            QuoteState::None => {
                if ch == '"' {
                    state = QuoteState::Straight;
                    out.push('"');
                } else if ch == '\u{201C}' || ch == '\u{201D}' {
                    state = QuoteState::ConvertedSmart;
                    out.push('"');
                } else {
                    out.push(ch);
                }
            }
        }
    }
    Cow::Owned(out)
}

#[inline]
fn normalize_ref_dashes(s: &str) -> Cow<'_, str> {
    if !s.as_bytes().contains(&0xE2) || !s.contains(['\u{2013}', '\u{2014}']) {
        return Cow::Borrowed(s);
    }
    Cow::Owned(s.replace(['\u{2013}', '\u{2014}'], "-"))
}

#[inline]
fn canonical_actor_prefix(prefix: &str) -> Option<&'static str> {
    if prefix.eq_ignore_ascii_case("human") {
        Some("human")
    } else if prefix.eq_ignore_ascii_case("source") {
        Some("source")
    } else if prefix.eq_ignore_ascii_case("ai") {
        Some("ai")
    } else if prefix.eq_ignore_ascii_case("group") {
        Some("group")
    } else if prefix.eq_ignore_ascii_case("rule") {
        Some("rule")
    } else if prefix.eq_ignore_ascii_case("tool") {
        Some("tool")
    } else {
        None
    }
}

#[inline]
fn normalize_actor_prefix(raw: &str) -> Cow<'_, str> {
    let trimmed = raw.trim();
    if let Some((prefix, id)) = trimmed.split_once(':') {
        match prefix {
            "human" | "source" | "ai" | "group" | "rule" | "tool" => return Cow::Borrowed(trimmed),
            _ => {}
        }
        if let Some(low) = canonical_actor_prefix(prefix) {
            return Cow::Owned(format!("{low}:{id}"));
        }
    }
    Cow::Borrowed(trimmed)
}

/// True when an actor ID needs no quoting on the `.leaf` wire (`[A-Za-z0-9._-]+`).
#[inline]
pub fn is_bare_actor_id(id: &str) -> bool {
    !id.is_empty() && id.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
}

/// True when a decoded `human:`, `source:`, or `group:` ID is valid (supports real names
/// with single internal spaces, apostrophes, periods, `&`, commas, and Unicode letters).
#[inline]
fn is_valid_named_actor_id(id: &str) -> bool {
    if id.is_empty() || id != id.trim() || id.contains("  ") {
        return false;
    }
    let mut has_alnum = false;
    for ch in id.chars() {
        if ch.is_alphanumeric() {
            has_alnum = true;
        } else if has_alnum && crate::phrase::is_combining_word_mark(ch) {
            // Combining marks (NFD accents, Devanagari virama/matras, Hebrew/Arabic points, etc.)
        } else if matches!(ch, ' ' | '.' | '_' | '-' | '\'' | '\u{2019}' | '&' | ',') {
            // Allowed name punctuation and single spaces; forbids `/`, `\`, `"`, `:`, `[`, `]`, `|`, `*`, control chars
        } else {
            return false;
        }
    }
    has_alnum
}

/// Parses a single wire-formatted actor token at the start of `s`, returning
/// `(decoded_actor, remaining_trimmed)`.
///
/// Supports:
/// - `<kind>:"<name>"` (canonical quoted form, e.g. `human:"Dylan Shade"`)
/// - `"<kind>:<name>"` (outer-quoted form, e.g. `"human:Dylan Shade"`)
/// - `<kind>:<bare>` (classic bare token, e.g. `human:dylan`, `ai:claude-sonnet-4`)
pub fn parse_actor_wire_prefix(s: &str) -> Option<(Cow<'_, str>, &str)> {
    let trimmed = s.trim_start();
    if trimmed.is_empty() {
        return None;
    }
    if trimmed.starts_with('"') {
        let (inner, rem) = parse_quoted_prefix(trimmed)?;
        return Some((Cow::Owned(normalize_actor_prefix(&inner).into_owned()), rem));
    }
    // Check `<prefix>:"..."` before first whitespace
    let first_ws = trimmed.find(char::is_whitespace).unwrap_or(trimmed.len());
    let head = &trimmed[..first_ws];
    if let Some(colon_idx) = head.find(':') {
        let prefix = &trimmed[..colon_idx];
        let after_colon = &trimmed[colon_idx + 1..];
        if !prefix.is_empty()
            && prefix.bytes().all(|b| b.is_ascii_alphabetic())
            && after_colon.starts_with('"')
        {
            let (inner, rem) = parse_quoted_prefix(after_colon)?;
            let canon_prefix = canonical_actor_prefix(prefix).unwrap_or(prefix);
            return Some((Cow::Owned(format!("{canon_prefix}:{inner}")), rem));
        }
    }
    let rem = trimmed[first_ws..].trim_start();
    Some((normalize_actor_prefix(head), rem))
}

/// Decodes a full actor value from a top-level `by <actor>` line or a comma-delimited
/// `[by <actor>]` / `[via <actor>]` metadata segment.
///
/// Accepts canonical `human:"Dylan Shade"`, outer-quoted `"human:Dylan Shade"`, bare
/// `human:dylan`, and lenient unquoted multi-word `human:Dylan Shade`.
pub fn decode_actor_wire_full(raw: &str) -> Cow<'_, str> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Cow::Borrowed("");
    }
    if trimmed.starts_with('"') {
        if let Some((inner, rem)) = parse_quoted_prefix(trimmed) {
            if rem.is_empty() {
                return Cow::Owned(normalize_actor_prefix(&inner).into_owned());
            }
        }
    }
    if let Some(colon_idx) = trimmed.find(':') {
        let prefix = &trimmed[..colon_idx];
        let after_colon = &trimmed[colon_idx + 1..];
        if !prefix.is_empty()
            && prefix.bytes().all(|b| b.is_ascii_alphabetic())
            && after_colon.starts_with('"')
        {
            if let Some((inner, rem)) = parse_quoted_prefix(after_colon) {
                if rem.is_empty() {
                    let canon_prefix = canonical_actor_prefix(prefix).unwrap_or(prefix);
                    return Cow::Owned(format!("{canon_prefix}:{inner}"));
                }
            }
        }
    }
    normalize_actor_prefix(trimmed)
}

/// Formats a decoded (or wire) actor into canonical `.leaf` wire syntax:
/// - Bare when ID matches `[A-Za-z0-9._-]+` (`human:dylan`, `human:Dylan`, `ai:claude-sonnet-4`)
/// - `<kind>:"<name>"` when a valid `human:`/`source:`/`group:` ID contains spaces or punctuation
///   (`human:"Dylan Shade"`, `source:"C. S. Lewis"`, `group:"Men's Thursday"`).
pub fn format_actor(raw: &str) -> Cow<'_, str> {
    let trimmed = raw.trim();
    let decoded = decode_actor_wire_full(trimmed);
    if let Some((prefix, id)) = decoded.split_once(':') {
        if let Some(canon) = canonical_actor_prefix(prefix) {
            if is_bare_actor_id(id) {
                if trimmed == decoded.as_ref() && prefix == canon {
                    return Cow::Borrowed(trimmed);
                }
                return Cow::Owned(format!("{canon}:{id}"));
            }
            if matches!(canon, "human" | "source" | "group") && is_valid_named_actor_id(id) {
                return Cow::Owned(format!("{canon}:\"{id}\""));
            }
        }
    }
    Cow::Borrowed(trimmed)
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
    let Some(&first) = raw_body.as_bytes().first() else {
        return Cow::Borrowed(raw_body);
    };
    match first {
        b'm' | b'M' => {
            if let Some(rest) = strip_kw_ci(raw_body, "mark") {
                let (st, after_style) = match rest.find(char::is_whitespace) {
                    Some(i) => (&rest[..i], rest[i..].trim()),
                    None => (rest, ""),
                };
                if st.eq_ignore_ascii_case("none") && !after_style.is_empty() && !after_style.starts_with('"') {
                    return Cow::Owned(format!("mark {after_style}"));
                }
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
            return Cow::Borrowed(raw_body);
        }
        b'x' | b'X' => {
            if let Some(rest) = strip_kw_ci(raw_body, "xref") {
                if let Some((bidir, targets)) = strip_leading_arrow(rest) {
                    let arrow = if bidir { "<->" } else { "->" };
                    let targets_norm = normalize_ref_dashes(targets);
                    let canon_prefix = if bidir { "xref <-> " } else { "xref -> " };
                    if raw_body.strip_prefix(canon_prefix) == Some(targets_norm.as_ref()) {
                        return Cow::Borrowed(raw_body);
                    }
                    return Cow::Owned(format!("xref {arrow} {targets_norm}"));
                }
                if raw_body.starts_with("xref ") {
                    return Cow::Borrowed(raw_body);
                }
                return Cow::Owned(format!("xref {rest}"));
            }
            return Cow::Borrowed(raw_body);
        }
        b'n' | b'N' => {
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
            return Cow::Borrowed(raw_body);
        }
        b'r' | b'R' => {
            if let Some(rest) = strip_kw_ci(raw_body, "read") {
                if raw_body.starts_with("read ") {
                    return Cow::Borrowed(raw_body);
                }
                return Cow::Owned(format!("read {rest}"));
            }
            return Cow::Borrowed(raw_body);
        }
        b'h' | b'H' => {
            if let Some(rest) = strip_kw_ci(raw_body, "hl").or_else(|| strip_kw_ci(raw_body, "highlight")) {
                let (st, after_style) = match rest.find(char::is_whitespace) {
                    Some(i) => (&rest[..i], rest[i..].trim()),
                    None => (rest, ""),
                };
                if st.eq_ignore_ascii_case("none") && !after_style.is_empty() && !after_style.starts_with('"') {
                    return Cow::Owned(format!("mark {after_style}"));
                }
                let resolved = canonical_mark_style(st).unwrap_or(st);
                return Cow::Owned(if after_style.is_empty() {
                    format!("mark {resolved}")
                } else {
                    format!("mark {resolved} {after_style}")
                });
            }
            return Cow::Borrowed(raw_body);
        }
        b'l' | b'L' | b'c' | b'C' => {
            if let Some(rest) = strip_kw_ci(raw_body, "link").or_else(|| strip_kw_ci(raw_body, "cf")) {
                if let Some((bidir, targets)) = strip_leading_arrow(rest) {
                    if !targets.is_empty() {
                        let arrow = if bidir { "<->" } else { "->" };
                        let targets_norm = normalize_ref_dashes(targets);
                        return Cow::Owned(format!("xref {arrow} {targets_norm}"));
                    }
                }
            }
            return Cow::Borrowed(raw_body);
        }
        _ => {}
    }

    if let Some((bidir, targets)) = strip_leading_arrow(raw_body) {
        if !targets.is_empty() {
            let arrow = if bidir { "<->" } else { "->" };
            let targets_norm = normalize_ref_dashes(targets);
            return Cow::Owned(format!("xref {arrow} {targets_norm}"));
        }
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
    let kind = match prefix {
        "human" => ActorKind::Human,
        "source" => ActorKind::Source,
        "ai" => ActorKind::Ai,
        "group" => ActorKind::Group,
        "rule" => ActorKind::Rule,
        "tool" => ActorKind::Tool,
        _ => return None,
    };
    let valid = match kind {
        ActorKind::Human | ActorKind::Source | ActorKind::Group => {
            is_bare_actor_id(id) || is_valid_named_actor_id(id)
        }
        ActorKind::Ai | ActorKind::Rule | ActorKind::Tool => is_bare_actor_id(id),
    };
    if !valid {
        return None;
    }
    Some((kind, id))
}

#[derive(Default)]
struct Meta<'a> {
    by: Option<Cow<'a, str>>,
    via: Option<Cow<'a, str>>,
    deprecated_status: Option<&'a str>,
    verified_by: Option<Cow<'a, str>>,
    verified_date: Option<&'a str>,
    rel: Option<&'static str>,
    date: Option<&'a str>,
    plan: Option<Cow<'a, str>>,
    tr: Option<Cow<'a, str>>,
    invalid: Vec<Cow<'a, str>>,
}

fn for_each_meta_part<'a>(raw: &'a str, mut f: impl FnMut(&'a str)) {
    let bytes = raw.as_bytes();
    let mut in_quote = false;
    let mut escaped = false;
    let mut start = 0;
    for (i, &b) in bytes.iter().enumerate() {
        if in_quote {
            if escaped {
                escaped = false;
                continue;
            }
            if b == b'\\' {
                escaped = true;
                continue;
            }
            if b == b'"' {
                in_quote = false;
            }
            continue;
        }
        if b == b'"' {
            in_quote = true;
        } else if b == b',' {
            let seg = raw[start..i].trim();
            if !seg.is_empty() {
                f(seg);
            }
            start = i + 1;
        }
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
    if !b[0..4].iter().all(u8::is_ascii_digit)
        || !b[5].is_ascii_digit()
        || !b[6].is_ascii_digit()
        || !b[8].is_ascii_digit()
        || !b[9].is_ascii_digit()
    {
        return false;
    }
    let mo = (b[5] - b'0') * 10 + (b[6] - b'0');
    let dy = (b[8] - b'0') * 10 + (b[9] - b'0');
    (1..=12).contains(&mo) && (1..=31).contains(&dy)
}

/// Strictly parses trailing `[...]` ONLY when brackets are outside quotes (catches `]` inside `"..."`!)
fn split_trailing_bracket<'a>(line: &'a str) -> (&'a str, Option<Meta<'a>>, Option<&'static str>) {
    let trimmed = line.trim_end();
    if !trimmed.ends_with(']') {
        return (trimmed.trim(), None, None);
    }
    let bytes = trimmed.as_bytes();
    // Fast path: when there are no quotes anywhere on the line, the matching `[` is simply the last `[`.
    let open_idx = if !bytes.contains(&b'"') {
        bytes.iter().rposition(|&b| b == b'[')
    } else {
        // Scan left-to-right tracking string quotes to find the real matching `[` outside quotes.
        // Safe on bytes because `"`, `\`, `[` are ASCII (< 0x80) and cannot appear inside multi-byte UTF-8.
        let mut in_quote = false;
        let mut escaped = false;
        let mut idx = None;
        for (i, &b) in bytes.iter().enumerate() {
            if escaped {
                escaped = false;
                continue;
            }
            if b == b'\\' && in_quote {
                escaped = true;
                continue;
            }
            if b == b'"' {
                in_quote = !in_quote;
                continue;
            }
            if !in_quote && b == b'[' {
                idx = Some(i);
            }
        }
        if in_quote {
            return (trimmed.trim(), None, Some("unterminated quote before ']'"));
        }
        idx
    };
    let Some(start) = open_idx else {
        return (trimmed.trim(), None, Some("unmatched ']'"));
    };
    let inside = &trimmed[start + 1..trimmed.len() - 1];
    let mut meta = Meta::default();
    for_each_meta_part(inside, |part| {
        if let Some(rest) = strip_kw_ci(part, "plan") {
            if let Some((plan_name, rem)) = parse_quoted_prefix_cow(rest.trim()) {
                if rem.is_empty() {
                    meta.plan = Some(plan_name);
                    return;
                }
            }
        }
        if let Some(rest) = strip_kw_ci(part, "by") {
            let trimmed_rest = rest.trim();
            if !trimmed_rest.is_empty() {
                meta.by = Some(decode_actor_wire_full(trimmed_rest));
                return;
            }
        }
        if let Some(rest) = strip_kw_ci(part, "via") {
            let trimmed_rest = rest.trim();
            if !trimmed_rest.is_empty() {
                meta.via = Some(decode_actor_wire_full(trimmed_rest));
                return;
            }
        }
        if let Some(rest) = strip_kw_ci(part, "verified") {
            if let Some((who, rem)) = parse_actor_wire_prefix(rest) {
                if rem.is_empty() {
                    meta.verified_by = Some(who);
                    return;
                }
                if !rem.contains(char::is_whitespace) {
                    meta.verified_by = Some(who);
                    meta.verified_date = Some(rem);
                    return;
                }
            }
            meta.invalid.push(Cow::Borrowed(part));
            return;
        }
        let mut ws = part.split_whitespace();
        let (Some(k), Some(t1)) = (ws.next(), ws.next()) else {
            meta.invalid.push(Cow::Borrowed(part));
            return;
        };
        let t2 = ws.next();
        let t3 = ws.next();
        if t3.is_some() {
            meta.invalid.push(Cow::Borrowed(part));
            return;
        }
        if t2.is_none() {
            if k.eq_ignore_ascii_case("status") {
                meta.deprecated_status = Some(t1);
            } else if k.eq_ignore_ascii_case("rel") {
                if let Some(r) = canonical_rel(t1) {
                    meta.rel = Some(r);
                } else {
                    meta.invalid.push(Cow::Borrowed(part));
                }
            } else if k.eq_ignore_ascii_case("date") {
                meta.date = Some(t1);
            } else if k.eq_ignore_ascii_case("tr") || k.eq_ignore_ascii_case("translation") {
                let valid = (2..=12).contains(&t1.len())
                    && t1.as_bytes()[0].is_ascii_alphanumeric()
                    && t1.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-');
                if valid {
                    meta.tr = if t1.bytes().any(|b| b.is_ascii_lowercase()) {
                        Some(Cow::Owned(t1.to_ascii_uppercase()))
                    } else {
                        Some(Cow::Borrowed(t1))
                    };
                } else {
                    meta.invalid.push(Cow::Borrowed(part));
                }
            } else {
                meta.invalid.push(Cow::Borrowed(part));
            }
        } else {
            meta.invalid.push(Cow::Borrowed(part));
        }
    });
    (trimmed[..start].trim(), Some(meta), None)
}

#[inline]
pub(crate) fn strip_comment(line: &str) -> &str {
    let bytes = line.as_bytes();
    let Some(first_hash) = bytes.iter().position(|&b| b == b'#') else {
        return line;
    };
    // Fast pre-check: a `#` can only start a comment if preceded by start-of-line/whitespace
    // AND followed by EOL, space, tab, or another `#`. Tagged lines (`#study #grace`) bail immediately.
    let mut has_comment_candidate = false;
    let mut idx = first_hash;
    while idx < bytes.len() {
        if bytes[idx] == b'#' {
            let prev_ok = idx == 0 || bytes[idx - 1].is_ascii_whitespace();
            let next = bytes.get(idx + 1).copied();
            if prev_ok && matches!(next, None | Some(b' ') | Some(b'\t') | Some(b'#')) {
                has_comment_candidate = true;
                break;
            }
        }
        idx += 1;
    }
    if !has_comment_candidate {
        return line;
    }
    let mut in_quote = false;
    let mut in_regex = false;
    let mut escaped = false;
    let mut prev = b' ';
    for (i, &b) in bytes.iter().enumerate() {
        if in_quote {
            if escaped {
                escaped = false;
            } else if b == b'\\' {
                escaped = true;
            } else if b == b'"' {
                in_quote = false;
            }
            prev = b;
            continue;
        }
        if in_regex {
            if escaped {
                escaped = false;
            } else if b == b'\\' {
                escaped = true;
            } else if b == b'/' {
                in_regex = false;
            }
            prev = b;
            continue;
        }
        if b == b'"' {
            in_quote = true;
        } else if b == b'/'
            && (i == 0 || prev.is_ascii_whitespace() || matches!(prev, b'~' | b'(' | b'!'))
            && bytes[i + 1..].contains(&b'/')
        {
            in_regex = true;
        } else if b == b'#' {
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
pub(crate) fn split_inline_comment(line: &str) -> (&str, Option<&str>) {
    let stripped = strip_comment(line);
    if stripped.len() < line.len() {
        (stripped.trim_end(), Some(line[stripped.len()..].trim_end()))
    } else {
        (line, None)
    }
}

#[inline]
pub(crate) fn is_valid_tag(tok: &str) -> bool {
    let Some(rest) = tok.strip_prefix('#') else {
        return false;
    };
    let mut chars = rest.chars();
    let Some(first) = chars.next() else {
        return false;
    };
    if !first.is_alphabetic() {
        return false;
    }
    chars.all(|ch| {
        ch.is_alphanumeric()
            || crate::phrase::is_combining_word_mark(ch)
            || ch == '_'
            || ch == '-'
    })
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

#[inline]
fn find_quoted_prefix_end(s: &str) -> Option<usize> {
    let bytes = s.as_bytes();
    if bytes.first() != Some(&b'"') {
        return None;
    }
    let mut escaped = false;
    for (i, &b) in bytes[1..].iter().enumerate() {
        if escaped {
            escaped = false;
            continue;
        }
        if b == b'\\' {
            escaped = true;
            continue;
        }
        if b == b'"' {
            return Some(i + 1);
        }
    }
    None
}

/// Validates, sorts, and deduplicates `#tags` in `raw`.
/// Returns `Ok(false)` if empty, `Ok(true)` after writing `prefix_if_nonempty` + sorted tags
/// into `out`, or `Err(())` if any token is not a valid `#tag` (writing nothing to `out`).
fn push_sorted_tags_into(out: &mut String, prefix_if_nonempty: &str, raw: &str) -> Result<bool, ()> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(false);
    }
    let mut stack = [""; 8];
    let mut stack_len = 0usize;
    let mut heap: Vec<&str> = Vec::new();
    for tok in trimmed.split_whitespace() {
        if !is_valid_tag(tok) {
            return Err(());
        }
        if heap.is_empty() && stack_len < stack.len() {
            stack[stack_len] = tok;
            stack_len += 1;
        } else {
            if heap.is_empty() {
                heap.extend_from_slice(&stack[..stack_len]);
            }
            heap.push(tok);
        }
    }
    out.push_str(prefix_if_nonempty);
    if heap.is_empty() {
        let slice = &mut stack[..stack_len];
        if slice.len() > 1 {
            slice.sort_unstable();
        }
        let mut prev: Option<&str> = None;
        for &t in slice.iter() {
            if prev == Some(t) {
                continue;
            }
            if prev.is_some() {
                out.push(' ');
            }
            out.push_str(t);
            prev = Some(t);
        }
    } else {
        heap.sort_unstable();
        heap.dedup();
        for (i, &t) in heap.iter().enumerate() {
            if i > 0 {
                out.push(' ');
            }
            out.push_str(t);
        }
    }
    Ok(true)
}

/// Splits a `read` statement body (after `read `, before `[...]`) into `(dates_part, tags_part)`
/// at the first `#` at start-of-string or preceded by ASCII whitespace.
#[inline]
fn split_read_dates_and_tags(rest: &str) -> (&str, &str) {
    let bytes = rest.as_bytes();
    for (i, &b) in bytes.iter().enumerate() {
        if b == b'#' && (i == 0 || bytes[i - 1].is_ascii_whitespace()) {
            return (rest[..i].trim(), rest[i..].trim());
        }
    }
    (rest.trim(), "")
}

fn push_canonical_statement_tags(out: &mut String, body: &str) {
    match body.as_bytes().first() {
        Some(b'm') => {
            if let Some(rest) = body.strip_prefix("mark ") {
                let rest = rest.trim();
                if rest.starts_with('#') {
                    let saved = out.len();
                    if push_sorted_tags_into(out, "mark ", rest).is_ok() {
                        return;
                    }
                    out.truncate(saved);
                    out.push_str(body);
                    return;
                }
                let (st, after_style) = match rest.find(char::is_whitespace) {
                    Some(i) => (&rest[..i], rest[i..].trim()),
                    None => (rest, ""),
                };
                if st.eq_ignore_ascii_case("none") && !after_style.is_empty() && !after_style.starts_with('"') {
                    let saved = out.len();
                    if push_sorted_tags_into(out, "mark ", after_style).is_ok() {
                        return;
                    }
                    out.truncate(saved);
                    out.push_str(body);
                    return;
                }
                if after_style.is_empty() {
                    out.push_str("mark ");
                    out.push_str(st);
                    return;
                }
                if after_style.starts_with('"') {
                    if let Some(end_idx) = find_quoted_prefix_end(after_style) {
                        let quote_slice = &after_style[..=end_idx];
                        let tail = after_style[end_idx + 1..].trim();
                        let saved = out.len();
                        out.push_str("mark ");
                        out.push_str(st);
                        out.push(' ');
                        out.push_str(quote_slice);
                        if push_sorted_tags_into(out, " ", tail).is_ok() {
                            return;
                        }
                        out.truncate(saved);
                    }
                    out.push_str(body);
                    return;
                }
                let saved = out.len();
                out.push_str("mark ");
                out.push_str(st);
                if push_sorted_tags_into(out, " ", after_style).is_ok() {
                    return;
                }
                out.truncate(saved);
                out.push_str(body);
                return;
            }
        }
        Some(b'n') => {
            if body == "note:" {
                out.push_str("note:");
                return;
            }
            if let Some(rest) = body.strip_prefix("note: ") {
                match push_sorted_tags_into(out, "note: ", rest) {
                    Ok(true) => {}
                    Ok(false) => out.push_str("note:"),
                    Err(()) => out.push_str(body),
                }
                return;
            }
            if let Some(rest) = body.strip_prefix("note ") {
                let rest = rest.trim();
                if let Some(end_idx) = find_quoted_prefix_end(rest) {
                    let quote_slice = &rest[..=end_idx];
                    let tail = rest[end_idx + 1..].trim();
                    let saved = out.len();
                    out.push_str("note ");
                    out.push_str(quote_slice);
                    if push_sorted_tags_into(out, " ", tail).is_ok() {
                        return;
                    }
                    out.truncate(saved);
                }
                out.push_str(body);
                return;
            }
        }
        Some(b'r') => {
            if let Some(rest) = body.strip_prefix("read ") {
                let (dates_part, tags_part) = split_read_dates_and_tags(rest);
                if !dates_part.is_empty() && !tags_part.is_empty() {
                    let saved = out.len();
                    out.push_str("read ");
                    out.push_str(dates_part);
                    if push_sorted_tags_into(out, " ", tags_part).is_ok() {
                        return;
                    }
                    out.truncate(saved);
                }
                out.push_str(body);
                return;
            }
        }
        Some(b't') => {
            if let Some(rest) = body.strip_prefix("tag ") {
                match push_sorted_tags_into(out, "tag ", rest) {
                    Ok(true) => {}
                    Ok(false) | Err(()) => out.push_str(body),
                }
                return;
            }
        }
        _ => {}
    }
    out.push_str(body);
}

#[inline]
fn parse_quoted_prefix_cow(s: &str) -> Option<(Cow<'_, str>, &str)> {
    let rest = s.strip_prefix('"')?;
    let bytes = rest.as_bytes();
    // Fast path: no backslash escapes before closing quote -> zero-allocation borrow
    for (i, &b) in bytes.iter().enumerate() {
        if b == b'\\' {
            break;
        }
        if b == b'"' {
            return Some((Cow::Borrowed(&rest[..i]), rest[i + 1..].trim()));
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
            return Some((Cow::Owned(out), rest[i + 1..].trim()));
        }
        out.push(ch);
    }
    None
}

#[inline]
fn parse_quoted_prefix(s: &str) -> Option<(String, &str)> {
    parse_quoted_prefix_cow(s).map(|(c, rem)| (c.into_owned(), rem))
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

fn resolve_blame(
    header: &DocHeader,
    header_actor_kind: &ActorKind,
    header_actor_valid: bool,
    meta: Option<&Meta<'_>>,
    inherit_header_date: bool,
    line: usize,
    diags: &mut Vec<Diagnostic>,
) -> Blame {
    let meta_by = meta.and_then(|m| m.by.as_deref());
    let (raw_by_str, actor_kind, invalid_by) = match meta_by {
        Some(mb) => match parse_actor(mb) {
            Some((k, _)) => (mb, k, false),
            None => {
                diags.push(Diagnostic::new(line, "error", "E002", format!("Invalid actor '{mb}'")));
                (mb, ActorKind::Human, true)
            }
        },
        None => (
            header.by.as_deref().unwrap_or("human:unknown"),
            header_actor_kind.clone(),
            !header_actor_valid,
        ),
    };
    let raw_by = raw_by_str.to_string();

    let via_str = meta.and_then(|m| m.via.as_deref());
    let mut via_kind: Option<ActorKind> = None;
    let mut invalid_via = false;
    if let Some(v) = via_str {
        match parse_actor(v) {
            Some((k, _)) => via_kind = Some(k),
            None => {
                invalid_via = true;
                diags.push(Diagnostic::new(line, "error", "E002", format!("Invalid via actor '{v}'")));
            }
        }
    }
    let via = via_str.map(str::to_string);

    let verified_by_str = meta.and_then(|m| m.verified_by.as_deref());
    let verified_by = verified_by_str.map(str::to_string);
    let verified_date = meta.and_then(|m| m.verified_date).map(str::to_string);
    let verifier_is_human = verified_by_str
        .is_some_and(|vb| matches!(parse_actor(vb), Some((ActorKind::Human, _))));

    if let Some(vb) = verified_by_str {
        if !verifier_is_human {
            diags.push(Diagnostic::new(line, "error", "E005", format!("Only human:<id> can verify (got '{vb}')")));
        }
    }

    let needs_verification = matches!(actor_kind, ActorKind::Ai | ActorKind::Tool)
        || matches!(via_kind, Some(ActorKind::Ai | ActorKind::Tool))
        || invalid_by
        || invalid_via;

    if let Some(st) = meta.and_then(|m| m.deprecated_status) {
        let st_low = st.to_ascii_lowercase();
        if needs_verification && st_low == "verified" && !verifier_is_human {
            diags.push(Diagnostic::new(
                line,
                "error",
                "E003",
                format!("Unverified AI/tool actor '{}' cannot claim 'status verified'", via.as_deref().unwrap_or(raw_by_str)),
            ));
        } else {
            diags.push(Diagnostic::new(line, "warning", "W005", format!("Redundant 'status {st_low}'")));
        }
    }

    let status = if needs_verification && !verifier_is_human {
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

    let date = meta
        .and_then(|m| m.date)
        .map(str::to_string)
        .or_else(|| if inherit_header_date { header.date.clone() } else { None });

    Blame {
        by: raw_by,
        actor_kind,
        via,
        status,
        verified_by,
        verified_date,
        date,
        extra_meta,
    }
}

/// Zero-allocation line cursor matching `str::lines()` semantics while exposing the remaining
/// slice for O(1) forward lookahead on blank lines inside `note:` blocks.
struct LineIter<'a> {
    src: &'a str,
    pos: usize,
}

impl<'a> LineIter<'a> {
    #[inline]
    fn new(src: &'a str) -> Self {
        Self { src, pos: 0 }
    }

    #[inline]
    fn next_line(&mut self) -> Option<&'a str> {
        let bytes = self.src.as_bytes();
        if self.pos >= bytes.len() {
            return None;
        }
        let start = self.pos;
        let rem = &bytes[start..];
        // `str::find` with a char searches a word at a time, unlike a byte-by-byte `position`.
        match self.src[start..].find('\n') {
            Some(rel) => {
                self.pos = start + rel + 1;
                let end = if rel > 0 && rem[rel - 1] == b'\r' {
                    start + rel - 1
                } else {
                    start + rel
                };
                Some(&self.src[start..end])
            }
            None => {
                self.pos = bytes.len();
                Some(&self.src[start..])
            }
        }
    }

    #[inline]
    fn rest(&self) -> &'a str {
        &self.src[self.pos..]
    }
}

#[inline]
pub(crate) fn leading_indent_cols(line: &str) -> usize {
    let mut cols = 0usize;
    for b in line.bytes() {
        match b {
            b' ' => cols += 1,
            b'\t' => cols = (cols / 4 + 1) * 4,
            _ => break,
        }
    }
    cols
}

#[inline]
fn next_nonempty_indent(rest: &str) -> usize {
    let mut it = LineIter::new(rest);
    while let Some(later) = it.next_line() {
        let trimmed = later.trim_start();
        if !trimmed.is_empty() {
            return leading_indent_cols(later);
        }
    }
    0
}

#[inline]
fn push_spaces(out: &mut String, mut n: usize) {
    const SPACES: &str = "                                ";
    while n >= SPACES.len() {
        out.push_str(SPACES);
        n -= SPACES.len();
    }
    if n > 0 {
        out.push_str(&SPACES[..n]);
    }
}

fn join_invalid_meta(items: &[Cow<'_, str>]) -> String {
    let mut out = String::new();
    for (i, item) in items.iter().enumerate() {
        if i > 0 {
            out.push_str(", ");
        }
        out.push_str(item);
    }
    out
}

/// Strict recursive-descent validator for `where` expressions (delegates to `query::validate_where_expr`)
pub fn validate_where_expr(expr: &str) -> Result<(), String> {
    validate_query_where_expr(expr)
}

/// Matches a fenced draft container opening line (`::: [optional ref / #tags]`, or >=3 colons),
/// allowing leading spaces when the caller has already ruled out an open `note:` body.
/// Returns `(leading_indent_cols, colon_count, trimmed_hint)`.
#[inline]
pub(crate) fn draft_fence_open(raw_line: &str) -> Option<(usize, usize, &str)> {
    let indent = leading_indent_cols(raw_line);
    let s = raw_line.trim_start();
    let colons = s.bytes().take_while(|&b| b == b':').count();
    if colons >= 3 {
        Some((indent, colons, s[colons..].trim()))
    } else {
        None
    }
}

/// Column-0-only variant for top-level block partitioning (never matches indented lines inside blocks).
#[inline]
#[cfg(feature = "full")]
pub(crate) fn draft_fence_open_col0(raw_line: &str) -> Option<(usize, &str)> {
    let colons = raw_line.bytes().take_while(|&b| b == b':').count();
    if colons >= 3 {
        Some((colons, raw_line[colons..].trim()))
    } else {
        None
    }
}

#[inline]
pub(crate) fn is_draft_fence_close_with(raw_line: &str, max_indent: usize, min_colons: usize) -> bool {
    let indent = leading_indent_cols(raw_line);
    if indent > max_indent {
        return false;
    }
    let s = raw_line.trim_start();
    let colons = s.bytes().take_while(|&b| b == b':').count();
    colons >= min_colons.max(3) && s[colons..].trim().is_empty()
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

#[cfg(feature = "full")]
pub(crate) fn split_fence_hint_date(raw_hint: &str) -> (&str, Option<&str>) {
    let (body, meta, _) = split_trailing_bracket(raw_hint.trim());
    (body, meta.and_then(|m| m.date))
}

fn parse_draft_fence_header<'a>(raw_hint: &'a str) -> (Option<String>, Vec<String>, Option<Meta<'a>>) {
    let (body_no_meta, meta, _) = split_trailing_bracket(raw_hint.trim());
    let mut tags: Vec<String> = Vec::new();
    let mut ref_tokens: Vec<&str> = Vec::new();
    for tok in body_no_meta.split_whitespace() {
        if let Some(rest) = tok.strip_prefix('#') {
            let clean = rest
                .trim_end_matches(|c: char| matches!(c, ',' | ';' | '.' | ':'))
                .to_ascii_lowercase();
            if !clean.is_empty()
                && clean
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'/'))
            {
                let tag = format!("#{clean}");
                if !tags.contains(&tag) {
                    tags.push(tag);
                }
            }
        } else {
            ref_tokens.push(tok);
        }
    }
    let hint = if ref_tokens.is_empty() {
        None
    } else {
        let joined = ref_tokens.join(" ");
        let clean = joined.trim().trim_start_matches('@').trim();
        parse_ref_canonical(clean)
    };
    (hint, tags, meta)
}

fn strip_leading_indent_cols(line: &str, max_cols: usize) -> &str {
    if max_cols == 0 {
        return line;
    }
    let mut cols = 0usize;
    let mut byte_idx = 0usize;
    for (idx, b) in line.bytes().enumerate() {
        if cols >= max_cols {
            break;
        }
        match b {
            b' ' => {
                cols += 1;
                byte_idx = idx + 1;
            }
            b'\t' => {
                cols += 2;
                byte_idx = idx + 1;
            }
            _ => break,
        }
    }
    &line[byte_idx..]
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
    let mut drafts = Vec::new();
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
    }
    struct OpenDraftFence {
        line: usize,
        indent: usize,
        fence_len: usize,
        owner_ref: Option<String>,
        raw_hint: String,
        body_lines: Vec<String>,
    }

    let mut header_actor_kind = ActorKind::Human;
    let mut header_actor_valid = true;
    let mut block: Option<Block> = None;
    let mut open_note: Option<OpenNote> = None;
    let mut note_lines: Vec<(usize, &str)> = Vec::with_capacity(8);
    let mut open_draft_fence: Option<OpenDraftFence> = None;

    let flush_note = |open: &mut Option<OpenNote>,
                      nlines: &mut Vec<(usize, &str)>,
                      arts: &mut Vec<Artifact>,
                      ds: &mut Vec<Diagnostic>| {
        if let Some(n) = open.take() {
            if nlines.is_empty() {
                ds.push(Diagnostic::new(n.line, "warning", "W006", "Empty note: block"));
            } else {
                let min_indent = nlines
                    .iter()
                    .filter(|(_, s)| !s.is_empty())
                    .map(|(ind, _)| *ind)
                    .min()
                    .unwrap_or(0);
                let cap: usize = nlines
                    .iter()
                    .map(|(ind, s)| {
                        if s.is_empty() {
                            1
                        } else {
                            ind.saturating_sub(min_indent) + s.len() + 1
                        }
                    })
                    .sum();
                let mut text = String::with_capacity(cap);
                for (i, &(ind, s)) in nlines.iter().enumerate() {
                    if i > 0 {
                        text.push('\n');
                    }
                    if !s.is_empty() {
                        let extra = ind.saturating_sub(min_indent);
                        if extra > 0 {
                            push_spaces(&mut text, extra);
                        }
                        text.push_str(s);
                    }
                }
                nlines.clear();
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
        } else {
            nlines.clear();
        }
    };

    let flush_block = |blk: &mut Option<Block>,
                       open: &mut Option<OpenNote>,
                       nlines: &mut Vec<(usize, &str)>,
                       arts: &mut Vec<Artifact>,
                       chs: &mut Vec<ChainDef>,
                       rls: &mut Vec<RuleDef>,
                       ds: &mut Vec<Diagnostic>| {
        flush_note(open, nlines, arts, ds);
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

    let mut lines = LineIter::new(source);
    let mut line_num = 0usize;
    let mut header_status_lines: Vec<(usize, String)> = Vec::new();
    while let Some(raw_line) = lines.next_line() {
        line_num += 1;
        if let Some(ref mut fence) = open_draft_fence {
            if is_draft_fence_close_with(raw_line, fence.indent, fence.fence_len) {
                let closed = open_draft_fence.take().unwrap();
                let mut trimmed_lines: Vec<&str> = closed
                    .body_lines
                    .iter()
                    .map(|l| strip_leading_indent_cols(l, closed.indent).trim_end())
                    .collect();
                while trimmed_lines.first().is_some_and(|l| l.trim().is_empty()) {
                    trimmed_lines.remove(0);
                }
                while trimmed_lines.last().is_some_and(|l| l.trim().is_empty()) {
                    trimmed_lines.pop();
                }
                if !trimmed_lines.is_empty() {
                    let text = trimmed_lines.join("\n");
                    let (hint, tags, meta) = parse_draft_fence_header(&closed.raw_hint);
                    let inline_refs = extract_inline_refs(&text);
                    let blame = resolve_blame(
                        &header,
                        &header_actor_kind,
                        header_actor_valid,
                        meta.as_ref(),
                        true,
                        closed.line,
                        &mut diags,
                    );
                    drafts.push(DraftDef {
                        line: closed.line,
                        end_line: line_num,
                        owner_ref: closed.owner_ref,
                        hint,
                        text,
                        inline_refs,
                        tags,
                        computed_tags: Vec::new(),
                        blame,
                        source_file: None,
                    });
                    diags.push(Diagnostic::new(
                        closed.line,
                        "warning",
                        "W007",
                        "Unconverted draft block — click Convert to propose @REF entries",
                    ));
                }
            } else {
                fence.body_lines.push(raw_line.trim_end().to_string());
            }
            continue;
        }
        let trimmed_start = raw_line.trim_start();
        let indent = leading_indent_cols(raw_line);

        if let Some(ref mut n) = open_note {
            if n.shorthand_bullet {
                let raw_trimmed = trimmed_start.trim_end();
                if raw_trimmed.is_empty() {
                    flush_note(&mut open_note, &mut note_lines, &mut artifacts, &mut diags);
                    continue;
                }
                if indent >= n.indent && is_shorthand_bullet_line(raw_trimmed) {
                    note_lines.push((indent, raw_trimmed));
                    n.end_line = line_num;
                    continue;
                }
                if indent > n.indent && !looks_like_ref_statement_start(raw_trimmed) {
                    note_lines.push((indent, raw_trimmed));
                    n.end_line = line_num;
                    continue;
                }
                flush_note(&mut open_note, &mut note_lines, &mut artifacts, &mut diags);
            } else {
                let raw_trimmed = trimmed_start.trim_end();
                if raw_trimmed.is_empty() {
                    if next_nonempty_indent(lines.rest()) > n.indent {
                        note_lines.push((0, ""));
                        n.end_line = line_num;
                        continue;
                    }
                    flush_note(&mut open_note, &mut note_lines, &mut artifacts, &mut diags);
                    continue;
                }
                if indent > n.indent {
                    note_lines.push((indent, raw_trimmed));
                    n.end_line = line_num;
                    continue;
                }
                flush_note(&mut open_note, &mut note_lines, &mut artifacts, &mut diags);
            }
        }

        // Fenced draft block (`::: ... :::`, or >=3 colons):
        // - Indented `    :::` inside an open `note:` body is consumed above as literal note prose.
        // - Indented `  :::` inside an `@REF` block stays owned by that `@REF` block (preserves `Block::Ref`).
        // - Column-0 `:::` is a standalone top-level draft block.
        if let Some((open_indent, fence_len, raw_hint)) = draft_fence_open(raw_line) {
            let owner_ref = if open_indent > 0 {
                if let Some(Block::Ref(ref anchor)) = block {
                    Some(anchor.clone())
                } else {
                    None
                }
            } else {
                None
            };
            if owner_ref.is_none() {
                flush_block(&mut block, &mut open_note, &mut note_lines, &mut artifacts, &mut chains, &mut rules, &mut diags);
            }
            open_draft_fence = Some(OpenDraftFence {
                line: line_num,
                indent: open_indent,
                fence_len,
                owner_ref,
                raw_hint: raw_hint.to_string(),
                body_lines: Vec::new(),
            });
            continue;
        }

        // Shorthand bare bullet line (`- ...`) inside an `@REF` block auto-parses as a `note:` block
        // (preserving URLs, `#fragments`, and prose verbatim before comment stripping).
        if let Some(Block::Ref(ref anchor)) = block {
            let raw_trimmed = trimmed_start.trim_end();
            if is_shorthand_bullet_line(raw_trimmed) {
                let blame = resolve_blame(&header, &header_actor_kind, header_actor_valid, None, true, line_num, &mut diags);
                note_lines.clear();
                note_lines.push((indent, raw_trimmed));
                open_note = Some(OpenNote {
                    ref_str: anchor.clone(),
                    line: line_num,
                    end_line: line_num,
                    indent,
                    shorthand_bullet: true,
                    tags: Vec::new(),
                    blame,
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
            flush_block(&mut block, &mut open_note, &mut note_lines, &mut artifacts, &mut chains, &mut rules, &mut diags);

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
                let actor = decode_actor_wire_full(rest).into_owned();
                match parse_actor(&actor) {
                    Some((k, _)) => {
                        header_actor_kind = k;
                        header_actor_valid = true;
                    }
                    None => {
                        header_actor_kind = ActorKind::Human;
                        header_actor_valid = false;
                        diags.push(Diagnostic::new(line_num, "error", "E002", format!("Invalid header actor '{actor}'")));
                    }
                }
                header.by = Some(actor);
                continue;
            } else if let Some(rest) = strip_kw_ci(trimmed, "status") {
                let st = rest.trim().to_ascii_lowercase();
                header_status_lines.push((line_num, st));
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
                            format!("Unrecognized metadata: {}", join_invalid_meta(&m.invalid)),
                        ));
                    }
                }
                if let Some((name, _)) = parse_quoted_prefix(body) {
                    let rel = meta.as_ref().and_then(|m| m.rel).unwrap_or("see").to_string();
                    let blame = resolve_blame(&header, &header_actor_kind, header_actor_valid, meta.as_ref(), true, line_num, &mut diags);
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
                            format!("Unrecognized metadata: {}", join_invalid_meta(&m.invalid)),
                        ));
                    }
                }
                if let Some((name, _)) = parse_quoted_prefix(body) {
                    let blame = resolve_blame(&header, &header_actor_kind, header_actor_valid, meta.as_ref(), true, line_num, &mut diags);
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
                            format!("Unrecognized metadata: {}", join_invalid_meta(&m.invalid)),
                        ));
                    }
                }
                let body_cow = normalize_ref_statement_body(raw_body);
                let body = body_cow.as_ref();
                let is_read_stmt = body.starts_with("read ");

                let blame = if meta.is_none() {
                    let status = if matches!(header_actor_kind, ActorKind::Ai | ActorKind::Tool) || !header_actor_valid {
                        "proposed"
                    } else {
                        "verified"
                    };
                    Blame {
                        by: header.by.clone().unwrap_or_else(|| "human:unknown".to_string()),
                        actor_kind: header_actor_kind.clone(),
                        via: None,
                        status,
                        verified_by: None,
                        verified_date: None,
                        date: if is_read_stmt { None } else { header.date.clone() },
                        extra_meta: Vec::new(),
                    }
                } else {
                    resolve_blame(&header, &header_actor_kind, header_actor_valid, meta.as_ref(), !is_read_stmt, line_num, &mut diags)
                };

                if let Some(rest) = body.strip_prefix("mark ") {
                    let rest = rest.trim();
                    if rest.starts_with('#') {
                        let tags = parse_tags_strict(rest, line_num, &mut diags);
                        if tags.is_empty() {
                            continue;
                        }
                        let tr = meta.and_then(|m| m.tr).map(Cow::into_owned);
                        artifacts.push(Artifact::Mark { line: line_num, ref_str: anchor.clone(), style: "none".into(), quote: None, tr, tags, computed_tags: Vec::new(), blame, source_file: None });
                        continue;
                    }
                    let (st, after_style) = match rest.find(char::is_whitespace) {
                        Some(i) => (&rest[..i], rest[i..].trim()),
                        None => (rest, ""),
                    };
                    if st.eq_ignore_ascii_case("none") {
                        if after_style.is_empty() || after_style.starts_with('"') {
                            diags.push(Diagnostic::new(line_num, "error", "E011", "Styleless mark requires at least one #tag (e.g. mark #bookmark)"));
                            continue;
                        }
                        let prev_diags = diags.len();
                        let tags = parse_tags_strict(after_style, line_num, &mut diags);
                        if tags.is_empty() {
                            if diags.len() == prev_diags {
                                diags.push(Diagnostic::new(line_num, "error", "E011", "Styleless mark requires at least one #tag (e.g. mark #bookmark)"));
                            }
                            continue;
                        }
                        let tr = meta.and_then(|m| m.tr).map(Cow::into_owned);
                        artifacts.push(Artifact::Mark { line: line_num, ref_str: anchor.clone(), style: "none".into(), quote: None, tr, tags, computed_tags: Vec::new(), blame, source_file: None });
                        continue;
                    }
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
                    let tr = meta.and_then(|m| m.tr).map(Cow::into_owned);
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
                    let rel_str = meta.as_ref().and_then(|m| m.rel).unwrap_or("see");
                    if !targets.as_bytes().contains(&b',') {
                        match parse_ref_canonical(targets) {
                            Some(canon) => artifacts.push(Artifact::Xref {
                                line: line_num,
                                from: anchor.clone(),
                                to: canon,
                                bidirectional: bidir,
                                rel: rel_str.to_string(),
                                blame,
                                from_chain: false,
                                source_file: None,
                            }),
                            None => diags.push(Diagnostic::new(line_num, "error", "E004", format!("Invalid xref target '{targets}'"))),
                        }
                    } else {
                        let mut iter = targets.split(',').peekable();
                        let mut blame_opt = Some(blame);
                        while let Some(t) = iter.next() {
                            let is_last = iter.peek().is_none();
                            match parse_ref_canonical(t) {
                                Some(canon) => {
                                    let b = if is_last {
                                        blame_opt.take().unwrap()
                                    } else {
                                        blame_opt.as_ref().unwrap().clone()
                                    };
                                    artifacts.push(Artifact::Xref {
                                        line: line_num,
                                        from: anchor.clone(),
                                        to: canon,
                                        bidirectional: bidir,
                                        rel: rel_str.to_string(),
                                        blame: b,
                                        from_chain: false,
                                        source_file: None,
                                    });
                                }
                                None => diags.push(Diagnostic::new(line_num, "error", "E004", format!("Invalid xref target '{t}'"))),
                            }
                        }
                    }
                } else if body == "note:" || body.starts_with("note: ") {
                    let tags = parse_tags_strict(&body[5..], line_num, &mut diags);
                    note_lines.clear();
                    open_note = Some(OpenNote {
                        ref_str: anchor.clone(),
                        line: line_num,
                        end_line: line_num,
                        indent,
                        shorthand_bullet: false,
                        tags,
                        blame,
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
                    let (plan, tr) = match meta {
                        Some(m) => (m.plan.map(Cow::into_owned), m.tr.map(Cow::into_owned)),
                        None => (None, None),
                    };
                    let (dates_part, tags_part) = split_read_dates_and_tags(rest);
                    let tags = if tags_part.is_empty() {
                        Vec::new()
                    } else {
                        parse_tags_strict(tags_part, line_num, &mut diags)
                    };
                    if !dates_part.as_bytes().contains(&b',') {
                        if dates_part.is_empty() {
                            diags.push(Diagnostic::new(line_num, "error", "E019", "Expected ISO date after 'read'"));
                            continue;
                        }
                        if !is_iso_date(dates_part) {
                            diags.push(Diagnostic::new(line_num, "error", "E019", format!("Invalid read date '{dates_part}'")));
                        } else {
                            let mut rb = blame;
                            rb.date = Some(dates_part.to_string());
                            artifacts.push(Artifact::Read {
                                line: line_num,
                                ref_str: anchor.clone(),
                                date: dates_part.to_string(),
                                plan,
                                tr,
                                tags,
                                computed_tags: Vec::new(),
                                blame: rb,
                                source_file: None,
                            });
                        }
                    } else {
                        let mut any_date = false;
                        let mut iter = dates_part.split(',').map(str::trim).filter(|s| !s.is_empty()).peekable();
                        let mut blame_opt = Some(blame);
                        let mut plan_opt = plan;
                        let mut tr_opt = tr;
                        let mut tags_opt = Some(tags);
                        while let Some(dt) = iter.next() {
                            any_date = true;
                            let is_last = iter.peek().is_none();
                            if !is_iso_date(dt) {
                                diags.push(Diagnostic::new(line_num, "error", "E019", format!("Invalid read date '{dt}'")));
                            } else {
                                let (mut rb, p, t, rtags) = if is_last {
                                    (
                                        blame_opt.take().unwrap(),
                                        plan_opt.take(),
                                        tr_opt.take(),
                                        tags_opt.take().unwrap(),
                                    )
                                } else {
                                    (
                                        blame_opt.as_ref().unwrap().clone(),
                                        plan_opt.clone(),
                                        tr_opt.clone(),
                                        tags_opt.as_ref().unwrap().clone(),
                                    )
                                };
                                rb.date = Some(dt.to_string());
                                artifacts.push(Artifact::Read {
                                    line: line_num,
                                    ref_str: anchor.clone(),
                                    date: dt.to_string(),
                                    plan: p,
                                    tr: t,
                                    tags: rtags,
                                    computed_tags: Vec::new(),
                                    blame: rb,
                                    source_file: None,
                                });
                            }
                        }
                        if !any_date {
                            diags.push(Diagnostic::new(line_num, "error", "E019", "Expected ISO date after 'read'"));
                        }
                    }
                } else {
                    diags.push(Diagnostic::new(line_num, "error", "E015", format!("Unknown statement '{body}'")));
                }
            }
        }
    }

    flush_block(&mut block, &mut open_note, &mut note_lines, &mut artifacts, &mut chains, &mut rules, &mut diags);

    if let Some(fence) = open_draft_fence.take() {
        diags.push(Diagnostic::new(
            fence.line,
            "error",
            "E017",
            "Unterminated fenced draft block (missing closing :::)",
        ));
    }

    if !header_status_lines.is_empty() {
        let header_needs_verify = header.by.as_deref().is_some_and(|b| {
            matches!(
                parse_actor(b),
                Some((ActorKind::Ai | ActorKind::Tool, _)) | None
            )
        });
        for (ln, st) in header_status_lines {
            if header_needs_verify && st == "verified" {
                diags.push(Diagnostic::new(
                    ln,
                    "error",
                    "E003",
                    "AI/tool header cannot set status verified",
                ));
            } else {
                diags.push(Diagnostic::new(
                    ln,
                    "warning",
                    "W005",
                    format!("Redundant status '{st}'"),
                ));
            }
        }
        diags.sort_by_key(|d| d.line);
    }

    if header.by.is_none() {
        diags.insert(0, Diagnostic::new(1, "error", "E001", "Missing top-level 'by <actor>' header"));
    }

    ParsedDocument { header, artifacts, chains, rules, drafts, diagnostics: diags }
}

#[derive(Debug, Clone)]
pub struct ProposalValidation {
    pub ok: bool,
    /// `"ok"`, `"validation_error"`, `"strict_meta"`, or `"forbidden_actor"`
    pub kind: &'static str,
    pub error: Option<String>,
    pub diagnostics: Vec<Diagnostic>,
}

impl ProposalValidation {
    pub fn to_json(&self) -> String {
        let mut out = String::with_capacity(256);
        out.push_str("{\"ok\":");
        out.push_str(if self.ok { "true" } else { "false" });
        out.push_str(",\"kind\":");
        push_json_escaped(&mut out, self.kind);
        out.push_str(",\"error\":");
        push_json_opt_str(&mut out, self.error.as_deref());
        out.push_str(",\"diagnostics\":[");
        for (i, d) in self.diagnostics.iter().enumerate() {
            if i > 0 {
                out.push(',');
            }
            out.push_str("{\"line\":");
            push_json_usize(&mut out, d.line);
            out.push_str(",\"severity\":");
            push_json_escaped(&mut out, d.severity);
            out.push_str(",\"code\":");
            push_json_escaped(&mut out, d.code);
            out.push_str(",\"message\":");
            push_json_escaped(&mut out, &d.message);
            out.push('}');
        }
        out.push_str("]}");
        out
    }
}

fn check_proposal_blame(blame: &Blame) -> Option<String> {
    let via_kind = blame.via.as_deref().and_then(parse_actor).map(|(k, _)| k);
    let direct_non_human = matches!(
        blame.actor_kind,
        ActorKind::Ai | ActorKind::Source | ActorKind::Tool
    );
    let mediated_by_ai_or_tool = matches!(via_kind, Some(ActorKind::Ai | ActorKind::Tool));
    if !direct_non_human && !mediated_by_ai_or_tool {
        return Some(format!(
            "Actor '{}' is not allowed under leaf:propose; attribute proposals to ai:<id>, tool:<id>, source:<id>, or via tool:<id>/ai:<id>.",
            blame.by
        ));
    }
    if blame.verified_by.is_some()
        || ((matches!(blame.actor_kind, ActorKind::Ai | ActorKind::Tool) || mediated_by_ai_or_tool)
            && blame.status != "proposed")
    {
        return Some(
            "Artifacts written under leaf:propose cannot carry human verification.".to_string(),
        );
    }
    None
}

/// Single-source strict validation for `leaf:propose` / MCP `leaf_propose` fragments.
///
/// Enforces:
/// 1. Zero parser errors (`E001`–`E019`).
/// 2. Zero unrecognized metadata keys (`W004`) or unconverted draft fences (`W007`).
/// 3. Every artifact, chain, and rule is strictly attributed to `ai:<id>`, `tool:<id>`,
///    `source:<id>`, or mediated via `[via tool:<id>]` / `[via ai:<id>]` with zero human verification.
pub fn validate_proposal_fragment(source: &str) -> ProposalValidation {
    let doc = parse_document(source);
    if let Some(err) = doc.diagnostics.iter().find(|d| d.severity == "error") {
        let msg = format!("Validation failed ({}): {}", err.code, err.message);
        return ProposalValidation {
            ok: false,
            kind: "validation_error",
            error: Some(msg),
            diagnostics: doc.diagnostics,
        };
    }
    if let Some(warn) = doc.diagnostics.iter().find(|d| d.code == "W004" || d.code == "W007") {
        let msg = format!("Strict proposal check failed ({}): {}", warn.code, warn.message);
        return ProposalValidation {
            ok: false,
            kind: "strict_meta",
            error: Some(msg),
            diagnostics: doc.diagnostics,
        };
    }
    for a in &doc.artifacts {
        if matches!(a, Artifact::Xref { from_chain: true, .. }) {
            continue;
        }
        let blame = match a {
            Artifact::Mark { blame, .. }
            | Artifact::Xref { blame, .. }
            | Artifact::Note { blame, .. }
            | Artifact::Read { blame, .. } => blame,
        };
        if let Some(detail) = check_proposal_blame(blame) {
            return ProposalValidation {
                ok: false,
                kind: "forbidden_actor",
                error: Some(detail),
                diagnostics: doc.diagnostics,
            };
        }
    }
    for c in &doc.chains {
        if let Some(detail) = check_proposal_blame(&c.blame) {
            return ProposalValidation {
                ok: false,
                kind: "forbidden_actor",
                error: Some(detail),
                diagnostics: doc.diagnostics,
            };
        }
    }
    for r in &doc.rules {
        if let Some(detail) = check_proposal_blame(&r.blame) {
            return ProposalValidation {
                ok: false,
                kind: "forbidden_actor",
                error: Some(detail),
                diagnostics: doc.diagnostics,
            };
        }
    }
    if doc.artifacts.is_empty() && doc.chains.is_empty() && doc.rules.is_empty() {
        if let Some(ref hb) = doc.header.by {
            if !matches!(
                parse_actor(hb),
                Some((ActorKind::Ai | ActorKind::Source | ActorKind::Tool, _))
            ) {
                return ProposalValidation {
                    ok: false,
                    kind: "forbidden_actor",
                    error: Some(
                        "leaf:propose tokens must attribute fragments to ai:<id>, tool:<id>, or source:<id>."
                            .to_string(),
                    ),
                    diagnostics: doc.diagnostics,
                };
            }
        }
    }
    ProposalValidation {
        ok: true,
        kind: "ok",
        error: None,
        diagnostics: doc.diagnostics,
    }
}

#[inline]
fn push_leaf_quoted(out: &mut String, s: &str) {
    let bytes = s.as_bytes();
    let mut start = 0;
    for (i, &b) in bytes.iter().enumerate() {
        if matches!(b, b'\\' | b'"' | b'\r' | b'\n') {
            if i > start {
                out.push_str(&s[start..i]);
            }
            match b {
                b'\\' => out.push_str("\\\\"),
                b'"' => out.push_str("\\\""),
                _ => out.push(' '),
            }
            start = i + 1;
        }
    }
    if start < bytes.len() {
        out.push_str(&s[start..]);
    }
}

fn format_meta(meta: &Meta<'_>) -> String {
    let mut parts = Vec::new();
    if let Some(r) = meta.rel {
        parts.push(format!("rel {r}"));
    }
    if let Some(ref p) = meta.plan {
        let mut s = String::with_capacity(p.len() + 7);
        s.push_str("plan \"");
        push_leaf_quoted(&mut s, p);
        s.push('"');
        parts.push(s);
    }
    if let Some(ref b) = meta.by {
        parts.push(format!("by {}", format_actor(b)));
    }
    if let Some(ref via) = meta.via {
        parts.push(format!("via {}", format_actor(via)));
    }
    if let Some(ref v) = meta.verified_by {
        let fv = format_actor(v);
        match meta.verified_date {
            Some(d) => parts.push(format!("verified {fv} {d}")),
            None => parts.push(format!("verified {fv}")),
        }
    }
    if let Some(d) = meta.date {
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

#[inline]
fn push_meta_bracket(out: &mut String, meta: &Meta<'_>) {
    if !meta.invalid.is_empty() {
        let fm = format_meta(meta);
        if !fm.is_empty() {
            out.push_str(" [");
            out.push_str(&fm);
            out.push(']');
        }
        return;
    }
    let mut any = false;
    let mut sep = |out: &mut String| {
        if any {
            out.push_str(", ");
        } else {
            out.push_str(" [");
            any = true;
        }
    };
    if let Some(r) = meta.rel {
        sep(out);
        out.push_str("rel ");
        out.push_str(r);
    }
    if let Some(ref p) = meta.plan {
        sep(out);
        out.push_str("plan \"");
        push_leaf_quoted(out, p);
        out.push('"');
    }
    if let Some(ref b) = meta.by {
        sep(out);
        out.push_str("by ");
        out.push_str(&format_actor(b));
    }
    if let Some(ref via) = meta.via {
        sep(out);
        out.push_str("via ");
        out.push_str(&format_actor(via));
    }
    if let Some(ref v) = meta.verified_by {
        sep(out);
        out.push_str("verified ");
        out.push_str(&format_actor(v));
        if let Some(d) = meta.verified_date {
            out.push(' ');
            out.push_str(d);
        }
    }
    if let Some(d) = meta.date {
        sep(out);
        out.push_str("date ");
        out.push_str(d);
    }
    if let Some(ref tr) = meta.tr {
        sep(out);
        out.push_str("tr ");
        out.push_str(tr);
    }
    if any {
        out.push(']');
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum LastLine {
    None,
    Blank,
    Comment,
    Content,
}

/// Single-buffer streaming writer for `format_document`, replacing per-line `Vec<String>`
/// allocations with O(1) trailing-blank truncation via `last_nonempty_end`.
struct FmtWriter {
    buf: String,
    last: LastLine,
    last_nonempty_end: usize,
}

impl FmtWriter {
    #[inline]
    fn with_capacity(cap: usize) -> Self {
        Self {
            buf: String::with_capacity(cap),
            last: LastLine::None,
            last_nonempty_end: 0,
        }
    }

    #[inline]
    fn finish_content_line(&mut self) {
        self.buf.push('\n');
        self.last = LastLine::Content;
        self.last_nonempty_end = self.buf.len();
    }

    #[inline]
    fn push_comment_line(&mut self, line: &str) {
        self.buf.push_str(line);
        self.buf.push('\n');
        self.last = LastLine::Comment;
        self.last_nonempty_end = self.buf.len();
    }

    #[inline]
    fn push_blank(&mut self) {
        self.buf.push('\n');
        self.last = LastLine::Blank;
    }

    #[inline]
    fn push_blank_if_nonempty(&mut self) {
        if matches!(self.last, LastLine::Content | LastLine::Comment) {
            self.push_blank();
        }
    }

    #[inline]
    fn push_blank_if_content(&mut self) {
        if self.last == LastLine::Content {
            self.push_blank();
        }
    }

    #[inline]
    fn finish(mut self) -> String {
        self.buf.truncate(self.last_nonempty_end);
        if self.buf.is_empty() {
            self.buf.push('\n');
        }
        self.buf
    }
}

fn push_chain_line(w: &mut FmtWriter, trimmed: &str) {
    w.buf.push_str("  ");
    for (idx, seg) in split_chain_segments(trimmed).iter().enumerate() {
        if idx > 0 {
            w.buf.push_str(" -> ");
        }
        if !push_canonical_ref(&mut w.buf, seg) {
            w.buf.push_str(seg);
        }
    }
    w.finish_content_line();
}

/// Canonical, idempotent `.leaf` formatter (`interleaf fmt`).
/// Also auto-converts legacy `note "..."` lines and curated common syntax typos
/// (capitalized keywords, smart quotes, color aliases, arrow variants) into the
/// single canonical `.leaf` grammar.
pub fn format_document(source: &str) -> String {
    let mut lines = LineIter::new(source);
    let mut w = FmtWriter::with_capacity(source.len().saturating_add(64));
    let mut in_note = false;
    let mut note_indent = 0usize;
    let mut note_body_base: Option<usize> = None;
    let mut in_shorthand_bullet = false;
    let mut shorthand_indent = 0usize;
    let mut in_ref = false;
    let mut in_rule = false;
    let mut in_chain = false;
    let mut draft_fence: Option<(usize, usize, bool)> = None;

    while let Some(raw) = lines.next_line() {
        if let Some((open_indent, min_colons, owned_by_ref)) = draft_fence {
            if is_draft_fence_close_with(raw, open_indent, min_colons) {
                if owned_by_ref {
                    w.buf.push_str("  ");
                }
                w.buf.push_str(raw.trim());
                w.finish_content_line();
                draft_fence = None;
            } else {
                let line_out = raw.trim_end();
                if line_out.is_empty() {
                    w.push_blank();
                } else {
                    w.buf.push_str(line_out);
                    w.finish_content_line();
                }
            }
            continue;
        }
        let trimmed_start = raw.trim_start();
        let indent = leading_indent_cols(raw);
        let trimmed_raw = trimmed_start.trim_end();

        if in_shorthand_bullet {
            if trimmed_raw.is_empty() {
                in_shorthand_bullet = false;
                w.push_blank_if_nonempty();
                continue;
            }
            if indent >= shorthand_indent && is_shorthand_bullet_line(trimmed_raw) {
                let extra = indent.saturating_sub(shorthand_indent);
                w.buf.push_str("    ");
                push_spaces(&mut w.buf, extra);
                w.buf.push_str(trimmed_raw);
                w.finish_content_line();
                continue;
            }
            if indent > shorthand_indent && !looks_like_ref_statement_start(trimmed_raw) {
                let extra = indent.saturating_sub(shorthand_indent);
                w.buf.push_str("    ");
                push_spaces(&mut w.buf, extra);
                w.buf.push_str(trimmed_raw);
                w.finish_content_line();
                continue;
            }
            in_shorthand_bullet = false;
        }

        if in_note {
            if trimmed_raw.is_empty() {
                if next_nonempty_indent(lines.rest()) > note_indent {
                    w.push_blank();
                    continue;
                }
                in_note = false;
                note_body_base = None;
                w.push_blank_if_nonempty();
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
                w.buf.push_str("    ");
                push_spaces(&mut w.buf, extra);
                w.buf.push_str(trimmed_raw);
                w.finish_content_line();
                continue;
            }
            in_note = false;
            note_body_base = None;
        }

        if let Some((open_indent, colons, _)) = draft_fence_open(raw) {
            let owned_by_ref = open_indent > 0 && in_ref && !in_rule && !in_chain;
            if owned_by_ref {
                w.buf.push_str("  ");
                w.buf.push_str(raw.trim());
                w.finish_content_line();
            } else {
                in_ref = false;
                in_rule = false;
                in_chain = false;
                w.push_blank_if_content();
                w.buf.push_str(raw.trim());
                w.finish_content_line();
            }
            draft_fence = Some((open_indent, colons, owned_by_ref));
            continue;
        }

        if trimmed_raw.is_empty() {
            w.push_blank_if_nonempty();
            continue;
        }
        if trimmed_raw.starts_with('#') {
            if indent > 0 && (in_ref || in_rule || in_chain) {
                w.buf.push_str("  ");
                w.buf.push_str(trimmed_raw);
                w.finish_content_line();
            } else {
                w.push_comment_line(trimmed_raw);
            }
            continue;
        }

        if in_ref && !in_rule && !in_chain && is_shorthand_bullet_line(trimmed_raw) {
            w.buf.push_str("  note:");
            w.finish_content_line();
            w.buf.push_str("    ");
            w.buf.push_str(trimmed_raw);
            w.finish_content_line();
            in_shorthand_bullet = true;
            shorthand_indent = indent;
            continue;
        }

        let (code_raw, inline_comment) = split_inline_comment(trimmed_raw);
        let trimmed_cow = normalize_smart_quotes(code_raw);
        let trimmed = trimmed_cow.as_ref();
        let push_comment_tail = |buf: &mut String, ic: Option<&str>| {
            if let Some(c) = ic {
                buf.push(' ');
                buf.push_str(c);
            }
        };

        if indent == 0 {
            in_rule = false;
            in_chain = false;
            if strip_kw_ci(trimmed, "status").is_some() || strip_kw_ci(trimmed, "translation").is_some() {
                in_ref = false;
                continue;
            }
            if let Some(rest) = strip_kw_ci(trimmed, "title") {
                in_ref = false;
                w.buf.push_str("title ");
                w.buf.push_str(rest.trim());
                push_comment_tail(&mut w.buf, inline_comment);
                w.finish_content_line();
                continue;
            }
            if let Some(rest) = strip_kw_ci(trimmed, "v11n") {
                in_ref = false;
                let v = rest.trim();
                let canon_v = canonical_v11n(v).unwrap_or(v);
                w.buf.push_str("v11n ");
                w.buf.push_str(canon_v);
                push_comment_tail(&mut w.buf, inline_comment);
                w.finish_content_line();
                continue;
            }
            if let Some(rest) = strip_kw_ci(trimmed, "by") {
                in_ref = false;
                let actor = format_actor(rest);
                w.buf.push_str("by ");
                w.buf.push_str(&actor);
                push_comment_tail(&mut w.buf, inline_comment);
                w.finish_content_line();
                continue;
            }
            if let Some(rest) = strip_kw_ci(trimmed, "date") {
                in_ref = false;
                w.buf.push_str("date ");
                w.buf.push_str(rest.trim());
                push_comment_tail(&mut w.buf, inline_comment);
                w.finish_content_line();
                continue;
            }
            if let Some(raw_ref) = trimmed.strip_prefix('@') {
                w.push_blank_if_content();
                let ref_norm = normalize_ref_dashes(raw_ref);
                w.buf.push('@');
                if !push_canonical_ref(&mut w.buf, &ref_norm) {
                    w.buf.push_str(ref_norm.trim());
                }
                push_comment_tail(&mut w.buf, inline_comment);
                w.finish_content_line();
                in_ref = true;
                continue;
            }
            if let Some(rest) = strip_kw_ci(trimmed, "chain") {
                if rest.starts_with('"') {
                    let (body, meta, _) = split_trailing_bracket(rest);
                    w.push_blank_if_content();
                    w.buf.push_str("chain ");
                    w.buf.push_str(body);
                    if let Some(ref m) = meta {
                        push_meta_bracket(&mut w.buf, m);
                    }
                    push_comment_tail(&mut w.buf, inline_comment);
                    w.finish_content_line();
                    in_ref = false;
                    in_chain = true;
                    continue;
                }
            }
            if let Some(rest) = strip_kw_ci(trimmed, "rule") {
                if rest.starts_with('"') {
                    let (body, meta, _) = split_trailing_bracket(rest);
                    w.push_blank_if_content();
                    w.buf.push_str("rule ");
                    w.buf.push_str(body);
                    if let Some(ref m) = meta {
                        push_meta_bracket(&mut w.buf, m);
                    }
                    push_comment_tail(&mut w.buf, inline_comment);
                    w.finish_content_line();
                    in_ref = false;
                    in_rule = true;
                    continue;
                }
            }
        }

        if in_chain && contains_chain_arrow(trimmed) {
            push_chain_line(&mut w, trimmed);
            if let Some(c) = inline_comment {
                w.buf.pop(); // remove trailing '\n'
                push_comment_tail(&mut w.buf, Some(c));
                w.finish_content_line();
            }
            continue;
        }

        if in_rule {
            let rule_cow = normalize_rule_line(trimmed);
            let (body, meta, _) = split_trailing_bracket(&rule_cow);
            w.buf.push_str("  ");
            push_canonical_statement_tags(&mut w.buf, body);
            if let Some(ref m) = meta {
                push_meta_bracket(&mut w.buf, m);
            }
            push_comment_tail(&mut w.buf, inline_comment);
            w.finish_content_line();
            continue;
        }

        let (raw_body, meta, _) = split_trailing_bracket(trimmed);
        let body_cow = normalize_ref_statement_body(raw_body);
        let body = body_cow.as_ref();

        if body == "note:" || body.starts_with("note: ") {
            w.buf.push_str("  ");
            push_canonical_statement_tags(&mut w.buf, body);
            if let Some(ref m) = meta {
                push_meta_bracket(&mut w.buf, m);
            }
            push_comment_tail(&mut w.buf, inline_comment);
            w.finish_content_line();
            in_note = true;
            note_indent = indent;
            continue;
        }

        // Auto-convert legacy inline quoted `note "..." [#tags] [meta]` -> canonical `note:` block
        if let Some(rest) = body.strip_prefix("note ") {
            if let Some((text, tag_tail)) = parse_legacy_note_quoted(rest.trim()) {
                if !text.trim().is_empty() {
                    let saved = w.buf.len();
                    w.buf.push_str("  note:");
                    if push_sorted_tags_into(&mut w.buf, " ", tag_tail).is_ok() {
                        if let Some(ref m) = meta {
                            push_meta_bracket(&mut w.buf, m);
                        }
                        push_comment_tail(&mut w.buf, inline_comment);
                        w.finish_content_line();
                        for raw_nl in text.split('\n') {
                            let nl = raw_nl.strip_suffix('\r').unwrap_or(raw_nl);
                            if nl.trim().is_empty() {
                                w.push_blank();
                            } else {
                                w.buf.push_str("    ");
                                w.buf.push_str(nl.trim_end());
                                w.finish_content_line();
                            }
                        }
                        continue;
                    }
                    w.buf.truncate(saved);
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
            w.buf.push_str("  xref ");
            w.buf.push_str(arrow);
            w.buf.push(' ');
            for (idx, t) in targets.split(',').enumerate() {
                if idx > 0 {
                    w.buf.push_str(", ");
                }
                let norm = normalize_ref_dashes(t.trim());
                if !push_canonical_ref(&mut w.buf, &norm) {
                    w.buf.push_str(&norm);
                }
            }
            if let Some(ref m) = meta {
                push_meta_bracket(&mut w.buf, m);
            }
            push_comment_tail(&mut w.buf, inline_comment);
            w.finish_content_line();
            continue;
        }

        if !body.starts_with("mark ")
            && !body.starts_with("read ")
            && !body.starts_with("note ")
            && !body.starts_with("where ")
            && contains_chain_arrow(trimmed)
            && split_chain_segments(trimmed)
                .first()
                .is_some_and(|first| parse_ref_canonical(first).is_some())
        {
            push_chain_line(&mut w, trimmed);
            if let Some(c) = inline_comment {
                w.buf.pop();
                push_comment_tail(&mut w.buf, Some(c));
                w.finish_content_line();
            }
            continue;
        }

        w.buf.push_str("  ");
        push_canonical_statement_tags(&mut w.buf, body);
        if let Some(ref m) = meta {
            push_meta_bracket(&mut w.buf, m);
        }
        push_comment_tail(&mut w.buf, inline_comment);
        w.finish_content_line();
    }

    w.finish()
}

fn actor_kind_str(kind: &ActorKind) -> &'static str {
    match kind {
        ActorKind::Human => "human",
        ActorKind::Source => "source",
        ActorKind::Ai => "ai",
        ActorKind::Group => "group",
        ActorKind::Rule => "rule",
        ActorKind::Tool => "tool",
    }
}

fn push_json_blame(out: &mut String, b: &Blame) {
    let actor_id = b.by.split_once(':').map(|(_, id)| id).unwrap_or(b.by.as_str());
    out.push_str("{\"by\":");
    push_json_escaped(out, &b.by);
    out.push_str(",\"actorKind\":\"");
    out.push_str(actor_kind_str(&b.actor_kind));
    out.push_str("\",\"actorId\":");
    push_json_escaped(out, actor_id);
    if let Some(ref via) = b.via {
        out.push_str(",\"via\":");
        push_json_escaped(out, via);
    }
    out.push_str(",\"status\":");
    push_json_escaped(out, b.status);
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
        let cap = self
            .artifacts
            .len()
            .saturating_mul(360)
            .saturating_add(self.chains.len().saturating_mul(160))
            .saturating_add(self.rules.len().saturating_mul(200))
            .saturating_add(self.diagnostics.len().saturating_mul(96))
            .saturating_add(512);
        let mut out = String::with_capacity(cap);
        out.push_str("{\"header\":{\"title\":");
        push_json_opt_str(&mut out, self.header.title.as_deref());
        out.push_str(",\"v11n\":");
        push_json_escaped(&mut out, &self.header.v11n);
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
                    push_json_escaped(&mut out, ref_str);
                    out.push_str(",\"style\":");
                    push_json_escaped(&mut out, style);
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
                        push_json_escaped(&mut out, sf);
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
                    out.push_str("{\"kind\":\"xref\",\"id\":\"");
                    if let Some(sf) = source_file {
                        push_json_escaped_inner(&mut out, sf);
                        out.push(':');
                    }
                    if *from_chain {
                        out.push_str("chain:");
                        push_json_usize(&mut out, *line);
                        out.push(':');
                        push_json_escaped_inner(&mut out, from);
                        out.push(':');
                        push_json_escaped_inner(&mut out, to);
                        out.push(':');
                        push_json_usize(&mut out, idx);
                    } else {
                        out.push_str("xref:");
                        push_json_usize(&mut out, *line);
                        out.push(':');
                        push_json_escaped_inner(&mut out, to);
                        out.push(':');
                        push_json_usize(&mut out, idx);
                    }
                    out.push_str("\",\"line\":");
                    push_json_usize(&mut out, *line);
                    out.push_str(",\"endLine\":");
                    push_json_usize(&mut out, *line);
                    out.push_str(",\"from\":");
                    push_json_escaped(&mut out, from);
                    out.push_str(",\"to\":");
                    push_json_escaped(&mut out, to);
                    out.push_str(",\"bidirectional\":");
                    out.push_str(if *bidirectional { "true" } else { "false" });
                    out.push_str(",\"rel\":");
                    push_json_escaped(&mut out, rel);
                    out.push_str(",\"blame\":");
                    push_json_blame(&mut out, blame);
                    if let Some(sf) = source_file {
                        out.push_str(",\"sourceFile\":");
                        push_json_escaped(&mut out, sf);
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
                    out.push_str("{\"kind\":\"note\",\"id\":\"");
                    if let Some(sf) = source_file {
                        push_json_escaped_inner(&mut out, sf);
                        out.push(':');
                    }
                    out.push_str("note:");
                    push_json_usize(&mut out, *line);
                    out.push(':');
                    push_json_usize(&mut out, idx);
                    out.push_str("\",\"line\":");
                    push_json_usize(&mut out, *line);
                    out.push_str(",\"endLine\":");
                    push_json_usize(&mut out, *end_line);
                    out.push_str(",\"ref\":");
                    push_json_escaped(&mut out, ref_str);
                    out.push_str(",\"text\":");
                    push_json_escaped(&mut out, text);
                    if *end_line > *line {
                        out.push_str(",\"outlineLines\":[");
                        for (i, ol) in text.lines().enumerate() {
                            if i > 0 {
                                out.push(',');
                            }
                            push_json_escaped(&mut out, ol);
                        }
                        out.push(']');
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
                        push_json_escaped(&mut out, sf);
                    }
                    out.push('}');
                }
                Artifact::Read {
                    line,
                    ref_str,
                    date,
                    plan,
                    tr,
                    tags,
                    computed_tags,
                    blame,
                    source_file,
                } => {
                    out.push_str("{\"kind\":\"read\",\"id\":\"");
                    if let Some(sf) = source_file {
                        push_json_escaped_inner(&mut out, sf);
                        out.push(':');
                    }
                    out.push_str("read:");
                    push_json_usize(&mut out, *line);
                    out.push(':');
                    push_json_escaped_inner(&mut out, date);
                    out.push(':');
                    push_json_usize(&mut out, idx);
                    out.push_str("\",\"line\":");
                    push_json_usize(&mut out, *line);
                    out.push_str(",\"endLine\":");
                    push_json_usize(&mut out, *line);
                    out.push_str(",\"ref\":");
                    push_json_escaped(&mut out, ref_str);
                    out.push_str(",\"date\":");
                    push_json_escaped(&mut out, date);
                    out.push_str(",\"plan\":");
                    push_json_opt_str(&mut out, plan.as_deref());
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
                        push_json_escaped(&mut out, sf);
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
            push_json_escaped(&mut out, &c.name);
            out.push_str(",\"line\":");
            push_json_usize(&mut out, c.line);
            out.push_str(",\"endLine\":");
            push_json_usize(&mut out, c.end_line);
            out.push_str(",\"refs\":");
            push_json_str_array(&mut out, &c.refs);
            out.push_str(",\"rel\":");
            push_json_escaped(&mut out, &c.rel);
            out.push_str(",\"blame\":");
            push_json_blame(&mut out, &c.blame);
            if let Some(ref sf) = c.source_file {
                out.push_str(",\"sourceFile\":");
                push_json_escaped(&mut out, sf);
            }
            out.push('}');
        }

        out.push_str("],\"rules\":[");
        for (idx, r) in self.rules.iter().enumerate() {
            if idx > 0 {
                out.push(',');
            }
            out.push_str("{\"name\":");
            push_json_escaped(&mut out, &r.name);
            out.push_str(",\"line\":");
            push_json_usize(&mut out, r.line);
            out.push_str(",\"endLine\":");
            push_json_usize(&mut out, r.end_line);
            out.push_str(",\"whereExpr\":");
            push_json_escaped(&mut out, &r.where_expr);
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
                push_json_escaped(&mut out, sf);
            }
            out.push('}');
        }

        out.push_str("],\"drafts\":[");
        for (idx, d) in self.drafts.iter().enumerate() {
            if idx > 0 {
                out.push(',');
            }
            out.push_str("{\"id\":\"");
            if let Some(ref sf) = d.source_file {
                push_json_escaped_inner(&mut out, sf);
                out.push(':');
            }
            out.push_str("draft:");
            push_json_usize(&mut out, d.line);
            out.push(':');
            push_json_usize(&mut out, idx);
            out.push_str("\",\"line\":");
            push_json_usize(&mut out, d.line);
            out.push_str(",\"endLine\":");
            push_json_usize(&mut out, d.end_line);
            out.push_str(",\"ownerRef\":");
            push_json_opt_str(&mut out, d.owner_ref.as_deref());
            out.push_str(",\"hint\":");
            push_json_opt_str(&mut out, d.hint.as_deref());
            out.push_str(",\"text\":");
            push_json_escaped(&mut out, &d.text);
            out.push_str(",\"inlineRefs\":");
            push_json_str_array(&mut out, &d.inline_refs);
            out.push_str(",\"tags\":");
            push_json_str_array(&mut out, &d.tags);
            if !d.computed_tags.is_empty() {
                out.push_str(",\"computedTags\":");
                push_json_str_array(&mut out, &d.computed_tags);
            }
            out.push_str(",\"blame\":");
            push_json_blame(&mut out, &d.blame);
            if let Some(ref sf) = d.source_file {
                out.push_str(",\"sourceFile\":");
                push_json_escaped(&mut out, sf);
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
            push_json_escaped(&mut out, d.severity);
            out.push_str(",\"code\":");
            push_json_escaped(&mut out, d.code);
            out.push_str(",\"message\":");
            push_json_escaped(&mut out, &d.message);
            if let Some(ref sf) = d.source_file {
                out.push_str(",\"sourceFile\":");
                push_json_escaped(&mut out, sf);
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
    let (actor_kind, invalid_by) = match parse_actor(&by) {
        Some((k, _)) => (k, false),
        None => (ActorKind::Human, true),
    };
    let via = json_opt_nonempty(val.and_then(|b| b.get("via")));
    let (via_kind, invalid_via) = match via.as_deref() {
        Some(v) => match parse_actor(v) {
            Some((k, _)) => (Some(k), false),
            None => (None, true),
        },
        None => (None, false),
    };
    let verified_by = json_opt_nonempty(val.and_then(|b| b.get("verifiedBy")));
    let verifier_is_human = verified_by
        .as_deref()
        .is_some_and(|vb| matches!(parse_actor(vb), Some((ActorKind::Human, _))));
    let verified_date = json_opt_nonempty(val.and_then(|b| b.get("verifiedDate")));
    let date = json_opt_nonempty(val.and_then(|b| b.get("date")));
    let needs_verification = matches!(actor_kind, ActorKind::Ai | ActorKind::Tool)
        || matches!(via_kind, Some(ActorKind::Ai | ActorKind::Tool))
        || invalid_by
        || invalid_via;
    let status = match val.and_then(|b| b.get("status")).and_then(JsonVal::as_str) {
        Some("proposed") => "proposed",
        Some("verified") if !needs_verification || verifier_is_human => "verified",
        _ => {
            if needs_verification && !verifier_is_human {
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
        via,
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
                    tags: json_str_vec(item.get("tags")),
                    computed_tags: json_str_vec(item.get("computedTags")),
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

    let mut drafts = Vec::new();
    if let Some(arr) = val.get("drafts").and_then(JsonVal::as_arr) {
        for d in arr {
            let line = d
                .get("line")
                .and_then(JsonVal::as_i64)
                .map(|n| n.max(0) as usize)
                .unwrap_or(0);
            let end_line = d
                .get("endLine")
                .and_then(JsonVal::as_i64)
                .map(|n| n.max(0) as usize)
                .unwrap_or(line);
            let text = d
                .get("text")
                .and_then(JsonVal::as_str)
                .unwrap_or("")
                .to_string();
            let mut inline_refs = json_str_vec(d.get("inlineRefs"));
            if inline_refs.is_empty() && text.contains("[[") {
                inline_refs = extract_inline_refs(&text);
            }
            drafts.push(DraftDef {
                line,
                end_line,
                owner_ref: json_opt_nonempty(d.get("ownerRef")),
                hint: json_opt_nonempty(d.get("hint")),
                text,
                inline_refs,
                tags: json_str_vec(d.get("tags")),
                computed_tags: json_str_vec(d.get("computedTags")),
                blame: blame_from_json(d.get("blame"), &default_by),
                source_file: json_opt_nonempty(d.get("sourceFile")),
            });
        }
    }

    ParsedDocument {
        header,
        artifacts,
        chains,
        rules,
        drafts,
        diagnostics: Vec::new(),
    }
}
