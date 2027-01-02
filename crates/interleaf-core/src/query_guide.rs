//! Single-source query coach, casual clause normalizer, natural-language shorthand lifter,
//! and zero-match trap detector shared identically across Web, iOS, CLI, TUI, and MCP.

use crate::json::{parse_json, push_json_escaped, JsonVal};
use crate::parser::format_actor;
use crate::query::{
    lift_query, parse_top_level_query, ParsedTopLevelQuery, QUERY_TARGETS, VALID_GROUP_BY,
    VALID_ORDER_BY,
};
use crate::refs::{human_ref_label, is_valid_section_name, parse_ref};
use crate::where_syntax::{
    is_text_field, is_word_field, parse_where_ast, CompareOp, RhsValue, WhereAst, HAS_VALUES,
    KIND_VALUES, KNOWN_SCALAR_FIELDS, REL_VALUES, STYLE_VALUES,
};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StrongsHint {
    pub code: String,
    pub translit: String,
    pub gloss: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct QuerySuggestionChip {
    pub label: String,
    pub query: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct QueryClauseCorrection {
    pub field: String,
    pub raw_val: String,
    pub corrected_clause: String,
    pub label: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NormalizedQuery {
    pub query: String,
    pub summary: String,
    pub corrections: Vec<QueryClauseCorrection>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LiftedShorthand {
    pub label: String,
    pub query: String,
}

#[derive(Debug, Clone, Default)]
pub struct QueryGuideRequest {
    pub query: String,
    pub error: Option<String>,
    pub active_actor: String,
    pub tags: Vec<String>,
    pub strongs: Vec<StrongsHint>,
}

#[derive(Debug, Clone)]
pub struct QueryGuideResult {
    pub tone: &'static str,
    pub message: String,
    pub chips: Vec<QuerySuggestionChip>,
    pub show_filter_tip: bool,
    pub normalized: Option<NormalizedQuery>,
    pub lifted: Option<LiftedShorthand>,
}

const FIELD_SYNONYMS: &[(&str, &str)] = &[
    ("author", "by"),
    ("who", "by"),
    ("user", "by"),
    ("source", "by"),
    ("owner", "by"),
    ("mediator", "via"),
    ("tool", "via"),
    ("color", "style"),
    ("colour", "style"),
    ("highlight", "style"),
    ("tags", "tag"),
    ("label", "tag"),
    ("topic", "tag"),
    ("passage", "ref"),
    ("verse", "ref"),
    ("verses", "ref"),
    ("chapter", "ref"),
    ("scripture", "ref"),
    ("words", "word"),
    ("body", "text"),
    ("content", "text"),
    ("phrase", "text"),
    ("quote", "text"),
    ("note", "text"),
    ("notes", "text"),
    ("relation", "rel"),
    ("relationship", "rel"),
    ("translation", "tr"),
    ("version", "tr"),
    ("strong", "strongs"),
    ("greek", "strongs"),
    ("hebrew", "strongs"),
    ("lemma", "strongs"),
    ("type", "kind"),
    ("person", "entity"),
    ("people", "entity"),
    ("name", "entity"),
    ("when", "date"),
    ("day", "date"),
    ("year", "date"),
    ("reading", "plan"),
    ("layer", "file"),
];

const HAS_SYNONYMS: &[(&str, &str)] = &[
    ("notes", "note"),
    ("comment", "note"),
    ("comments", "note"),
    ("questions", "question"),
    ("q", "question"),
    ("ask", "question"),
    ("marks", "mark"),
    ("highlights", "mark"),
    ("highlighted", "mark"),
    ("xrefs", "xref"),
    ("links", "xref"),
    ("link", "xref"),
    ("crossref", "xref"),
    ("reads", "read"),
    ("history", "read"),
    ("chains", "chain"),
    ("backlinks", "backlink"),
    ("proposed", "unverified"),
    ("tags", "tag"),
    ("tagged", "tag"),
    ("quotes", "quote"),
    ("quoted", "quote"),
    ("plans", "plan"),
    ("dates", "date"),
    ("dated", "date"),
    ("translation", "tr"),
];

const STYLE_ALIASES: &[(&str, &str)] = &[
    ("gold", "gold"),
    ("yellow", "gold"),
    ("amber", "gold"),
    ("cream", "gold"),
    ("sun", "gold"),
    ("blue", "blue"),
    ("cyan", "blue"),
    ("teal", "blue"),
    ("navy", "blue"),
    ("sky", "blue"),
    ("indigo", "blue"),
    ("aqua", "blue"),
    ("green", "green"),
    ("lime", "green"),
    ("mint", "green"),
    ("emerald", "green"),
    ("olive", "green"),
    ("sage", "green"),
    ("pink", "pink"),
    ("red", "pink"),
    ("rose", "pink"),
    ("crimson", "pink"),
    ("magenta", "pink"),
    ("coral", "pink"),
    ("ruby", "pink"),
    ("berry", "pink"),
    ("purple", "purple"),
    ("violet", "purple"),
    ("lavender", "purple"),
    ("plum", "purple"),
    ("lilac", "purple"),
    ("grape", "purple"),
    ("orange", "orange"),
    ("peach", "orange"),
    ("tangerine", "orange"),
    ("apricot", "orange"),
    ("ochre", "orange"),
    ("rust", "orange"),
    ("brown", "orange"),
    ("underline", "underline"),
    ("u", "underline"),
    ("ul", "underline"),
    ("line", "underline"),
    ("under", "underline"),
    ("none", "none"),
    ("plain", "none"),
    ("unstyled", "none"),
    ("styleless", "none"),
    ("bookmark", "none"),
];

const NAMED_SCOPES: &[(&str, &str)] = &[
    ("ot", "OT"),
    ("old testament", "OT"),
    ("nt", "NT"),
    ("new testament", "NT"),
    ("dc", "DC"),
    ("deuterocanon", "Deuterocanon"),
    ("apocrypha", "Deuterocanon"),
    ("torah", "Torah"),
    ("pentateuch", "Pentateuch"),
    ("law", "Torah"),
    ("history", "History"),
    ("wisdom", "Wisdom"),
    ("poetry", "Poetry"),
    ("prophets", "Prophets"),
    ("major prophets", "\"Major Prophets\""),
    ("minor prophets", "\"Minor Prophets\""),
    ("gospels", "Gospels"),
    ("acts", "Acts"),
    ("epistles", "Epistles"),
    ("pauline epistles", "\"Pauline Epistles\""),
    ("general epistles", "\"General Epistles\""),
    ("apocalyptic", "Apocalyptic"),
];

fn lookup_pair<'a>(table: &'a [(&str, &str)], key: &str) -> Option<&'a str> {
    let low = key.to_ascii_lowercase();
    table.iter().find(|(k, _)| *k == low).map(|(_, v)| *v)
}

fn edit_distance(a: &str, b: &str) -> usize {
    let av: Vec<char> = a.chars().collect();
    let bv: Vec<char> = b.chars().collect();
    let (m, n) = (av.len(), bv.len());
    if m.abs_diff(n) > 3 {
        return m.max(n);
    }
    let mut prev: Vec<usize> = (0..=n).collect();
    let mut curr = vec![0usize; n + 1];
    for i in 1..=m {
        curr[0] = i;
        for j in 1..=n {
            let cost = usize::from(av[i - 1] != bv[j - 1]);
            curr[j] = (prev[j] + 1).min(curr[j - 1] + 1).min(prev[j - 1] + cost);
        }
        std::mem::swap(&mut prev, &mut curr);
    }
    prev[n]
}

fn closest_match<'a>(input: &str, candidates: &[&'a str], max_dist: usize) -> Option<&'a str> {
    let low = input.to_ascii_lowercase();
    if low.is_empty() {
        return None;
    }
    let mut best: Option<&'a str> = None;
    let mut best_dist = max_dist + 1;
    for &cand in candidates {
        let c_low = cand.to_ascii_lowercase();
        if c_low == low {
            return Some(cand);
        }
        let d = edit_distance(&low, &c_low);
        if d < best_dist {
            best_dist = d;
            best = Some(cand);
        }
    }
    if best_dist <= max_dist { best } else { None }
}

fn effective_actor(active_actor: &str) -> String {
    let trimmed = active_actor.trim();
    if trimmed.is_empty() {
        "human:reader".to_string()
    } else {
        format_actor(trimmed).into_owned()
    }
}

fn resolve_actor_shorthand(raw: &str, active_actor: &str) -> Option<String> {
    let low = raw.trim().to_ascii_lowercase();
    if low.is_empty() {
        return None;
    }
    match low.as_str() {
        "me" | "mine" | "self" => Some(effective_actor(active_actor)),
        "human" | "humans" => Some("human:*".to_string()),
        "ai" | "bot" | "llm" | "gpt" | "claude" | "gemini" => Some("ai:*".to_string()),
        "tsk" | "source" => Some("source:tsk".to_string()),
        "rule" | "rules" => Some("rule:*".to_string()),
        "tool" | "tools" => Some("tool:*".to_string()),
        "convert" => Some("tool:convert".to_string()),
        "capture" => Some("tool:capture".to_string()),
        _ if low.contains(':') => Some(raw.trim().to_string()),
        _ => None,
    }
}

fn resolve_scope_canonical(raw: &str) -> Option<(String, String)> {
    let trimmed = raw.trim().trim_matches('"');
    if trimmed.is_empty() {
        return None;
    }
    if let Some(named) = lookup_pair(NAMED_SCOPES, trimmed) {
        return Some((named.to_string(), named.trim_matches('"').to_string()));
    }
    if is_valid_section_name(trimmed) {
        let formatted = if trimmed.contains(' ') {
            format!("\"{trimmed}\"")
        } else {
            trimmed.to_string()
        };
        return Some((formatted, trimmed.to_string()));
    }
    if let Some(p) = parse_ref(trimmed) {
        let label = human_ref_label(&p.canonical);
        return Some((p.canonical, label));
    }
    None
}

fn replace_word_ci(haystack: &str, target: &str, replacement: &str) -> String {
    if target.is_empty() {
        return haystack.to_string();
    }
    let h_low = haystack.to_ascii_lowercase();
    let t_low = target.to_ascii_lowercase();
    let bytes = h_low.as_bytes();
    let mut start = 0usize;
    while let Some(rel) = h_low[start..].find(&t_low) {
        let pos = start + rel;
        let end = pos + t_low.len();
        let before_ok = pos == 0 || !(bytes[pos - 1].is_ascii_alphanumeric() || bytes[pos - 1] == b'_');
        let after_ok = end == bytes.len() || !(bytes[end].is_ascii_alphanumeric() || bytes[end] == b'_');
        if before_ok && after_ok {
            let mut out = String::with_capacity(haystack.len() + replacement.len());
            out.push_str(&haystack[..pos]);
            out.push_str(replacement);
            out.push_str(&haystack[end..]);
            return out;
        }
        start = pos + 1;
    }
    haystack.to_string()
}

fn replace_field_eq_clause(raw_query: &str, field: &str, new_op_and_rhs: &str) -> Option<String> {
    let low = raw_query.to_ascii_lowercase();
    let f_low = field.to_ascii_lowercase();
    let bytes = raw_query.as_bytes();
    let mut search = 0usize;
    while let Some(rel) = low[search..].find(&f_low) {
        let pos = search + rel;
        let end_f = pos + f_low.len();
        let before_ok = pos == 0 || !(bytes[pos - 1].is_ascii_alphanumeric() || bytes[pos - 1] == b'_');
        let after_ok = end_f == bytes.len()
            || bytes[end_f].is_ascii_whitespace()
            || bytes[end_f] == b'=';
        if before_ok && after_ok {
            let mut i = end_f;
            while i < bytes.len() && bytes[i].is_ascii_whitespace() {
                i += 1;
            }
            if i < bytes.len() && bytes[i] == b'=' && bytes.get(i + 1) != Some(&b'=') {
                i += 1;
                while i < bytes.len() && bytes[i].is_ascii_whitespace() {
                    i += 1;
                }
                let rhs_end = scan_rhs_end(raw_query, i);
                let mut out = String::with_capacity(raw_query.len() + new_op_and_rhs.len());
                out.push_str(&raw_query[..end_f]);
                out.push(' ');
                out.push_str(new_op_and_rhs);
                out.push_str(&raw_query[rhs_end..]);
                return Some(out);
            }
        }
        search = pos + 1;
    }
    None
}

fn scan_rhs_end(s: &str, start: usize) -> usize {
    let bytes = s.as_bytes();
    if start >= bytes.len() {
        return bytes.len();
    }
    if bytes[start] == b'"' {
        let mut i = start + 1;
        while i < bytes.len() {
            if bytes[i] == b'\\' && i + 1 < bytes.len() {
                i += 2;
            } else if bytes[i] == b'"' {
                return i + 1;
            } else {
                i += 1;
            }
        }
        return bytes.len();
    }
    let mut i = start;
    while i < bytes.len() {
        if bytes[i] == b')' {
            return i;
        }
        if bytes[i].is_ascii_whitespace() {
            let rest = s[i..].trim_start();
            let low = rest.to_ascii_lowercase();
            if low.starts_with("and ")
                || low.starts_with("or ")
                || low.starts_with("group by ")
                || low.starts_with("order by ")
                || low.starts_with("limit ")
                || low.starts_with("contains ")
                || low.starts_with("not contains ")
            {
                return i;
            }
        }
        i += 1;
    }
    bytes.len()
}

// ---------- 1. Zero-match silent trap detector ----------

fn find_zero_match_trap<'a>(ast: &'a WhereAst) -> Option<(&'a str, CompareOp, &'a str)> {
    match ast {
        WhereAst::True => None,
        WhereAst::Or(l, r) | WhereAst::And(l, r) => {
            find_zero_match_trap(l).or_else(|| find_zero_match_trap(r))
        }
        WhereAst::Not(_) => None,
        WhereAst::Cmp { field, op, rhs } => {
            if *op != CompareOp::Eq {
                return None;
            }
            let RhsValue::Scalar(v) = rhs else {
                return None;
            };
            let f = field.to_ascii_lowercase();
            if matches!(f.as_str(), "ref" | "from" | "to" | "links") {
                if let Some(p) = parse_ref(v) {
                    if p.verse_start.is_none() {
                        return Some((field.as_str(), *op, v.as_str()));
                    }
                }
            } else if is_text_field(&f) {
                return Some((field.as_str(), *op, v.as_str()));
            } else if is_word_field(&f) && v.split_whitespace().count() >= 2 {
                return Some((field.as_str(), *op, v.as_str()));
            } else if matches!(f.as_str(), "by" | "verified" | "via")
                && !v.contains(':')
                && !v.eq_ignore_ascii_case("none")
                && !v.ends_with('*')
                && !v.is_empty()
            {
                return Some((field.as_str(), *op, v.as_str()));
            }
            None
        }
    }
}

/// Inspects a valid 0-match query for common silent traps (`verses where ref = ROM.8`,
/// `text = "grace"`, `word = "two words"`, bare `by = dylan`) and returns a calm hint
/// plus a runnable canonical query rewrite.
pub(crate) fn detect_zero_match_hint(
    raw_query: &str,
    parsed: &ParsedTopLevelQuery,
    ast: &WhereAst,
) -> (Option<String>, Option<String>) {
    let Some((field, _, val)) = find_zero_match_trap(ast) else {
        return (None, None);
    };
    let f = field.to_ascii_lowercase();
    if matches!(f.as_str(), "ref" | "from" | "to" | "links") {
        let canon = parse_ref(val).map(|p| p.canonical).unwrap_or_else(|| val.to_string());
        let hint = format!(
            "Use '{field} in {canon}' to match passages inside a book or chapter ('=' matches one exact reference)."
        );
        let fixed = replace_field_eq_clause(raw_query, field, &format!("in {canon}"))
            .unwrap_or_else(|| format!("{} where {field} in {canon}", parsed.target));
        return (Some(hint), Some(fixed));
    }
    if is_text_field(&f) {
        let escaped = val.replace('"', "\\\"");
        let hint = format!(
            "Use '{field} contains \"{escaped}\"' to search inside text ('=' matches only an entire verse or note)."
        );
        let fixed = replace_field_eq_clause(raw_query, field, &format!("contains \"{escaped}\""))
            .unwrap_or_else(|| format!("{} where {field} contains \"{escaped}\"", parsed.target));
        return (Some(hint), Some(fixed));
    }
    if is_word_field(&f) {
        let escaped = val.replace('"', "\\\"");
        let text_field = if let Some(bracket) = f.strip_prefix("word") {
            format!("text{bracket}")
        } else {
            "text".to_string()
        };
        let hint = format!(
            "Use '{text_field} contains \"{escaped}\"' for multi-word phrases ('word =' matches single words)."
        );
        let fixed = replace_field_eq_clause(raw_query, field, &format!("contains \"{escaped}\""))
            .map(|q| replace_word_ci(&q, field, &text_field))
            .unwrap_or_else(|| format!("{} where {text_field} contains \"{escaped}\"", parsed.target));
        return (Some(hint), Some(fixed));
    }
    if matches!(f.as_str(), "by" | "verified" | "via") {
        let suggested = if f == "via" {
            format!("tool:{}", val.trim())
        } else {
            format_actor(&format!("human:{}", val.trim())).into_owned()
        };
        let hint = format!(
            "Actors need a prefix like '{suggested}', 'ai:*', or 'source:tsk'."
        );
        let fixed = replace_field_eq_clause(raw_query, field, &format!("= {suggested}"))
            .unwrap_or_else(|| format!("{} where {field} = {suggested}", parsed.target));
        return (Some(hint), Some(fixed));
    }
    (None, None)
}

// ---------- 2. Natural-language shorthand lifter ----------

pub fn lift_shorthand_query(
    raw: &str,
    active_actor: &str,
    strongs: &[StrongsHint],
) -> Option<LiftedShorthand> {
    let s = raw.trim();
    if s.is_empty() {
        return None;
    }
    let first = s.split_whitespace().next().unwrap_or("").to_ascii_lowercase();
    if QUERY_TARGETS.contains(&first.as_str()) {
        return None;
    }
    let lower = s.to_ascii_lowercase();
    let actor = effective_actor(active_actor);

    if lower.contains("unverified")
        || lower.contains("ai draft")
        || lower.contains("ai proposed")
        || lower.contains("ai suggestion")
    {
        return Some(LiftedShorthand {
            label: "Unverified AI suggestions".into(),
            query: "artifacts where by = ai:* and verified = none".into(),
        });
    }
    if lower.contains("my read") || lower.contains("reading log") || lower.contains("read history") {
        return Some(LiftedShorthand {
            label: "Reading history".into(),
            query: "reads order by date desc".into(),
        });
    }
    if let Some(rest) = lower
        .strip_prefix("unread chapters in ")
        .or_else(|| lower.strip_prefix("unread in "))
    {
        let orig_rest = &s[s.len() - rest.len()..];
        if let Some((scope, _)) = resolve_scope_canonical(orig_rest) {
            return Some(LiftedShorthand {
                label: format!("Unread chapters in {scope}"),
                query: format!("chapters where ref in {scope} and has no read"),
            });
        }
    }
    for prefix in [
        "study questions in ",
        "study question in ",
        "my questions in ",
        "my question in ",
        "questions in ",
        "question in ",
    ] {
        if let Some(rest) = lower.strip_prefix(prefix) {
            let orig_rest = &s[s.len() - rest.len()..];
            if let Some((scope, _)) = resolve_scope_canonical(orig_rest) {
                return Some(LiftedShorthand {
                    label: format!("Study questions in {scope}"),
                    query: format!("notes where ref in {scope} and has question"),
                });
            }
        }
    }
    if matches!(lower.as_str(), "my question" | "my questions") {
        return Some(LiftedShorthand {
            label: "My study questions".into(),
            query: format!("notes where by = {actor} and has question"),
        });
    }
    if matches!(lower.as_str(), "questions" | "study questions") {
        return Some(LiftedShorthand {
            label: "Study questions".into(),
            query: "notes where has question".into(),
        });
    }
    if let Some(rest) = lower
        .strip_prefix("backlinks ")
        .or_else(|| lower.strip_prefix("links to "))
    {
        let orig_rest = &s[s.len() - rest.len()..];
        if let Some(p) = parse_ref(orig_rest.trim()) {
            return Some(LiftedShorthand {
                label: format!("Artifacts linking to {}", p.canonical),
                query: format!("artifacts where links in {}", p.canonical),
            });
        }
    }
    if let Some(yr) = lower.strip_prefix("read in ") {
        let yr = yr.trim();
        if yr.len() == 4 && yr.bytes().all(|b| b.is_ascii_digit()) {
            return Some(LiftedShorthand {
                label: format!("Passages read in {yr}"),
                query: format!("reads where date = {yr}-*"),
            });
        }
    }
    if lower == "nt -> ot" || lower == "nt to ot" || lower.contains("nt -> ot") || lower.contains("nt to ot") {
        return Some(LiftedShorthand {
            label: "NT → OT cross-references".into(),
            query: "xrefs where NT -> OT".into(),
        });
    }
    if lower == "ot -> nt" || lower == "ot to nt" || lower.contains("ot -> nt") || lower.contains("ot to nt") {
        return Some(LiftedShorthand {
            label: "OT → NT cross-references".into(),
            query: "xrefs where OT -> NT".into(),
        });
    }
    if lower.contains("my highlight") || lower.contains("my mark") {
        return Some(LiftedShorthand {
            label: "My highlights".into(),
            query: format!("marks where by = {actor}"),
        });
    }
    if lower.contains("my note") {
        return Some(LiftedShorthand {
            label: "My margin notes".into(),
            query: format!("notes where by = {actor}"),
        });
    }

    // `<term> in <scope>` or bare Strong's gloss
    let (term_raw, scope_pair) = if let Some(idx) = lower.rfind(" in ") {
        let left = s[..idx].trim();
        let right = s[idx + 4..].trim();
        if !left.is_empty() && !right.is_empty() {
            if let Some(sc) = resolve_scope_canonical(right) {
                (left, Some(sc))
            } else {
                (s, None)
            }
        } else {
            (s, None)
        }
    } else {
        (s, None)
    };

    let term_low = term_raw.trim().to_ascii_lowercase();
    if term_low.len() >= 2 {
        if let Some(hit) = strongs.first() {
            let primary_gloss = hit
                .gloss
                .split(',')
                .next()
                .map(str::trim)
                .filter(|g| !g.is_empty())
                .unwrap_or(&hit.translit);
            let (label, query) = if let Some((scope_canon, _)) = &scope_pair {
                (
                    format!("{primary_gloss} · {} ({}) in {scope_canon}", hit.code, hit.translit),
                    format!("verses where ref in {scope_canon} and strongs = {}", hit.code),
                )
            } else {
                (
                    format!("{primary_gloss} · {} ({})", hit.code, hit.translit),
                    format!("verses where strongs = {}", hit.code),
                )
            };
            return Some(LiftedShorthand { label, query });
        }

        if let Some((scope_canon, _)) = scope_pair {
            let cleaned = term_raw.trim().replace('"', "");
            if cleaned.len() >= 2 {
                return Some(LiftedShorthand {
                    label: format!("\"{cleaned}\" in {scope_canon}"),
                    query: format!("verses where ref in {scope_canon} and text contains \"{cleaned}\""),
                });
            }
        }
    }

    None
}

// ---------- 3. Casual clause normalizer ----------

fn split_head_and_tail(q: &str) -> (&str, &str, &str) {
    let trimmed = q.trim();
    let low = trimmed.to_ascii_lowercase();
    let first = trimmed.split_whitespace().next().unwrap_or("");
    let first_low = first.to_ascii_lowercase();
    if QUERY_TARGETS.contains(&first_low.as_str()) {
        let after = trimmed[first.len()..].trim_start();
        let after_low = after.to_ascii_lowercase();
        if after_low.starts_with("where ") {
            let body = after[6..].trim_start();
            return (&trimmed[..trimmed.len() - body.len()], body, "");
        }
        return (first, "", after);
    }
    if low.starts_with("where ") {
        let body = trimmed[6..].trim_start();
        return (&trimmed[..trimmed.len() - body.len()], body, "");
    }
    ("", trimmed, "")
}

fn split_trailing_clauses_simple(expr: &str) -> (&str, &str) {
    let bytes = expr.as_bytes();
    let mut depth = 0usize;
    let mut in_q = false;
    let mut in_r = false;
    let mut prev = b' ';
    for (i, &b) in bytes.iter().enumerate() {
        if b == b'"' && !in_r && prev != b'\\' {
            in_q = !in_q;
        } else if b == b'/' && !in_q && prev != b'\\' {
            in_r = !in_r;
        } else if !in_q && !in_r {
            if b == b'(' {
                depth += 1;
            } else if b == b')' {
                depth = depth.saturating_sub(1);
            } else if depth == 0 && i > 0 && bytes[i - 1].is_ascii_whitespace() {
                let tail = expr[i..].to_ascii_lowercase();
                if tail.starts_with("group by ")
                    || tail.starts_with("order by ")
                    || tail.starts_with("limit ")
                {
                    return (expr[..i].trim_end(), &expr[i..]);
                }
            }
        }
        prev = b;
    }
    (expr.trim(), "")
}

fn normalize_single_clause(
    clause: &str,
    active_actor: &str,
    strongs: &[StrongsHint],
) -> Option<QueryClauseCorrection> {
    let trimmed = clause.trim();
    if trimmed.is_empty() {
        return None;
    }
    // 1. Bare `#tag`
    if trimmed.starts_with('#')
        && trimmed.len() >= 2
        && trimmed[1..]
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-'))
    {
        return Some(QueryClauseCorrection {
            field: "tag".into(),
            raw_val: trimmed.into(),
            corrected_clause: format!("tag = {trimmed}"),
            label: trimmed.into(),
        });
    }

    // 2. Casual arrow scopes (`rom 8 -> isa 53`, `-> isa 53`)
    for arrow in ["<->", "->", "--"] {
        if let Some(pos) = trimmed.find(arrow) {
            let lhs_raw = trimmed[..pos].trim();
            let rhs_raw = trimmed[pos + arrow.len()..].trim();
            if rhs_raw.is_empty() {
                return None;
            }
            let norm_side = |s: &str| -> Option<(String, String)> {
                if s == "*" {
                    return Some(("*".into(), "*".into()));
                }
                resolve_scope_canonical(s)
            };
            let lhs_norm = if lhs_raw.is_empty() {
                None
            } else {
                Some(norm_side(lhs_raw)?)
            };
            let rhs_norm = norm_side(rhs_raw)?;
            let corrected = match &lhs_norm {
                Some((l, _)) => format!("{l} {arrow} {}", rhs_norm.0),
                None => format!("{arrow} {}", rhs_norm.0),
            };
            if corrected == trimmed {
                return None;
            }
            let label = match &lhs_norm {
                Some((_, l)) => format!("{l} {arrow} {}", rhs_norm.1),
                None => format!("{arrow} {}", rhs_norm.1),
            };
            return Some(QueryClauseCorrection {
                field: arrow.into(),
                raw_val: trimmed.into(),
                corrected_clause: corrected,
                label,
            });
        }
    }

    // 3. Field [+ optional op] + value
    let mut split_idx = 0usize;
    let bytes = trimmed.as_bytes();
    while split_idx < bytes.len()
        && (bytes[split_idx].is_ascii_alphanumeric()
            || matches!(bytes[split_idx], b'_' | b'[' | b']' | b'-'))
    {
        split_idx += 1;
    }
    if split_idx == 0 {
        return None;
    }
    let raw_field = &trimmed[..split_idx];
    let rest = trimmed[split_idx..].trim_start();
    if rest.is_empty() {
        return None;
    }
    let raw_field_low = raw_field.to_ascii_lowercase();
    let field_low = if let Some(syn) = lookup_pair(FIELD_SYNONYMS, &raw_field_low) {
        syn.to_string()
    } else if KNOWN_SCALAR_FIELDS.contains(&raw_field_low.as_str())
        || is_text_field(&raw_field_low)
        || is_word_field(&raw_field_low)
    {
        raw_field_low.clone()
    } else if let Some(fuzzy) = closest_match(&raw_field_low, KNOWN_SCALAR_FIELDS, 2) {
        fuzzy.to_string()
    } else {
        return None;
    };
    let field_renamed = field_low != raw_field_low;

    let rest_low = rest.to_ascii_lowercase();
    let (raw_op, val_raw): (Option<&str>, &str) = if rest_low.starts_with("not in ") {
        (Some("not in"), rest[7..].trim())
    } else if rest_low.starts_with("not contains ") {
        (Some("not contains"), rest[13..].trim())
    } else if rest_low.starts_with("contains ") {
        (Some("contains"), rest[9..].trim())
    } else if rest_low.starts_with("in ") {
        (Some("in"), rest[3..].trim())
    } else if let Some(r) = rest.strip_prefix("!=") {
        (Some("!="), r.trim())
    } else if let Some(r) = rest.strip_prefix("!~") {
        (Some("!~"), r.trim())
    } else if let Some(r) = rest.strip_prefix("<=") {
        (Some("<="), r.trim())
    } else if let Some(r) = rest.strip_prefix(">=") {
        (Some(">="), r.trim())
    } else if let Some(r) = rest.strip_prefix('=') {
        (Some("="), r.trim())
    } else if let Some(r) = rest.strip_prefix('~') {
        (Some("~"), r.trim())
    } else if let Some(r) = rest.strip_prefix('<') {
        (Some("<"), r.trim())
    } else if let Some(r) = rest.strip_prefix('>') {
        (Some(">"), r.trim())
    } else {
        (None, rest)
    };

    if val_raw.is_empty()
        || matches!(val_raw.to_ascii_lowercase().as_str(), "in" | "not" | "not in")
        || val_raw.starts_with('(')
    {
        return None;
    }

    // Special: `has`
    if field_low == "has" {
        let val_low = val_raw.to_ascii_lowercase();
        let (neg_word, inner_val) = if let Some(r) = val_low.strip_prefix("no ") {
            (Some("no"), r.trim())
        } else if let Some(r) = val_low.strip_prefix("not ") {
            (Some("not"), r.trim())
        } else {
            (None, val_low.as_str())
        };
        let is_neg = raw_op == Some("!=") || neg_word.is_some();
        let invalid_form =
            raw_op == Some("~") || raw_op == Some("=") || raw_op == Some("!=") || neg_word == Some("not");
        let mapped = if HAS_VALUES.contains(&inner_val) {
            Some(inner_val)
        } else {
            lookup_pair(HAS_SYNONYMS, inner_val).or_else(|| closest_match(inner_val, HAS_VALUES, 2))
        }?;
        if mapped == inner_val && !invalid_form {
            return None;
        }
        let corrected = if is_neg {
            format!("has no {mapped}")
        } else {
            format!("has {mapped}")
        };
        if corrected.eq_ignore_ascii_case(trimmed) {
            return None;
        }
        return Some(QueryClauseCorrection {
            field: "has".into(),
            raw_val: val_raw.into(),
            corrected_clause: corrected,
            label: if is_neg { format!("no {mapped}") } else { mapped.into() },
        });
    }

    // If field was renamed (synonym/typo) and op + val are already present, apply rename first
    if field_renamed {
        if let Some(op) = raw_op {
            let fixed_op = if matches!(field_low.as_str(), "ref" | "from" | "to" | "links")
                && matches!(op, "~" | "contains")
            {
                "in"
            } else if is_text_field(&field_low) && op == "=" {
                "contains"
            } else {
                op
            };
            let corrected = format!("{field_low} {fixed_op} {val_raw}");
            return Some(QueryClauseCorrection {
                field: field_low,
                raw_val: raw_field.into(),
                corrected_clause: corrected,
                label: format!("use {raw_field} → field"),
            });
        }
    }

    let val_low = val_raw.to_ascii_lowercase();
    let (next_op, next_val, label): (String, String, String) = match field_low.as_str() {
        "ref" | "from" | "to" | "links" => {
            let (canon, lbl) = resolve_scope_canonical(val_raw)?;
            let is_exact_verse = parse_ref(val_raw)
                .is_some_and(|p| p.verse_start.is_some() && p.verse_end == p.verse_start);
            let op = match raw_op {
                None | Some("~") | Some("contains") => "in",
                Some("=") if !is_exact_verse => "in",
                Some(o) => o,
            };
            (op.into(), canon, lbl)
        }
        "strongs" => {
            let is_code = val_raw.len() >= 2
                && matches!(val_raw.as_bytes()[0], b'G' | b'g' | b'H' | b'h')
                && val_raw[1..].bytes().all(|b| b.is_ascii_digit());
            if is_code {
                if raw_op.is_some() {
                    return None;
                }
                let code = crate::query::normalize_strongs_code(val_raw);
                ("=".into(), code.clone(), code)
            } else if matches!(raw_op, None | Some("=") | Some("!=")) {
                let hit = strongs.first()?;
                let primary = hit.gloss.split(',').next().map(str::trim).unwrap_or(&hit.code);
                (
                    raw_op.unwrap_or("=").into(),
                    hit.code.clone(),
                    format!("{primary} ({})", hit.code),
                )
            } else {
                return None;
            }
        }
        f if is_text_field(f) => {
            if raw_op.is_some() {
                return None;
            }
            let quoted = if val_raw.starts_with('"') || val_raw.starts_with('/') {
                val_raw.to_string()
            } else {
                format!("\"{}\"", val_raw.replace('"', "\\\""))
            };
            ("contains".into(), quoted.clone(), quoted)
        }
        f if is_word_field(f) => {
            if raw_op.is_some() {
                return None;
            }
            ("=".into(), val_raw.into(), val_raw.into())
        }
        "tag" => {
            if raw_op.is_some() && val_raw.starts_with('#') {
                return None;
            }
            if !matches!(raw_op, None | Some("=") | Some("!=")) {
                return None;
            }
            if !val_raw
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '#' | '_' | '-'))
            {
                return None;
            }
            let tagged = if val_raw.starts_with('#') {
                val_raw.to_string()
            } else {
                format!("#{val_raw}")
            };
            (raw_op.unwrap_or("=").into(), tagged.clone(), tagged)
        }
        "by" => {
            if raw_op.is_some() {
                return None;
            }
            let actor = resolve_actor_shorthand(val_raw, active_actor)?;
            ("=".into(), actor.clone(), actor)
        }
        "via" => {
            if raw_op.is_some() {
                return None;
            }
            let via = if val_low == "none" {
                "none".to_string()
            } else {
                resolve_actor_shorthand(val_raw, active_actor)?
            };
            ("=".into(), via.clone(), via)
        }
        "verified" => {
            if raw_op.is_some() {
                return None;
            }
            let ver = if val_low == "none" {
                "none".to_string()
            } else {
                resolve_actor_shorthand(val_raw, active_actor)?
            };
            ("=".into(), ver.clone(), ver)
        }
        "style" => {
            let mapped = lookup_pair(STYLE_ALIASES, &val_low)
                .or_else(|| closest_match(&val_low, STYLE_VALUES, 2))?;
            if raw_op.is_some() && mapped == val_low {
                return None;
            }
            (raw_op.unwrap_or("=").into(), mapped.into(), mapped.into())
        }
        "rel" => {
            if raw_op.is_some() {
                return None;
            }
            if !REL_VALUES.contains(&val_low.as_str()) {
                return None;
            }
            ("=".into(), val_low.clone(), val_low)
        }
        "trusted" | "bidirectional" => {
            if raw_op.is_some() || !matches!(val_low.as_str(), "true" | "false") {
                return None;
            }
            ("=".into(), val_low.clone(), val_low)
        }
        "kind" => {
            if raw_op.is_some() || !KIND_VALUES.contains(&val_low.as_str()) {
                return None;
            }
            ("=".into(), val_low.clone(), val_low)
        }
        "testament" => {
            if raw_op.is_some() || !matches!(val_low.as_str(), "ot" | "nt" | "dc") {
                return None;
            }
            let up = val_low.to_ascii_uppercase();
            ("=".into(), up.clone(), up)
        }
        "section" => {
            if raw_op.is_some() {
                return None;
            }
            let (sec, lbl) = resolve_scope_canonical(val_raw)?;
            if matches!(sec.as_str(), "OT" | "NT" | "DC") {
                return None;
            }
            ("=".into(), sec, lbl)
        }
        "date" => {
            if matches!(raw_op, Some("~") | Some("contains")) {
                let clean = val_raw.trim_matches('"');
                if clean.len() >= 4 && clean[..4].bytes().all(|b| b.is_ascii_digit()) {
                    let wild = if clean.ends_with('*') {
                        clean.to_string()
                    } else {
                        format!("{clean}-*")
                    };
                    ("=".into(), wild.clone(), wild)
                } else {
                    return None;
                }
            } else {
                return None;
            }
        }
        "plan" => {
            if raw_op.is_some() {
                return None;
            }
            let quoted = if val_raw.starts_with('"') {
                val_raw.to_string()
            } else {
                format!("\"{val_raw}\"")
            };
            ("=".into(), quoted.clone(), quoted)
        }
        _ => return None,
    };

    let field_out = if is_text_field(&field_low) || is_word_field(&field_low) {
        raw_field
    } else {
        field_low.as_str()
    };
    let corrected = format!("{field_out} {next_op} {next_val}");
    if corrected == trimmed {
        return None;
    }
    Some(QueryClauseCorrection {
        field: field_out.into(),
        raw_val: val_raw.into(),
        corrected_clause: corrected,
        label,
    })
}

pub fn normalize_query_clauses(
    raw_query: &str,
    active_actor: &str,
    strongs: &[StrongsHint],
) -> Option<NormalizedQuery> {
    let trimmed = raw_query.trim();
    if trimmed.is_empty() {
        return None;
    }

    let mut corrections: Vec<QueryClauseCorrection> = Vec::new();
    let mut working = trimmed.to_string();

    // 1. `<target> in <scope>` without `where` (`notes in rom 8`, `verses in ot`)
    let first = working.split_whitespace().next().unwrap_or("");
    let first_low = first.to_ascii_lowercase();
    if QUERY_TARGETS.contains(&first_low.as_str()) {
        let after_t = working[first.len()..].trim_start();
        let after_low = after_t.to_ascii_lowercase();
        if let Some(rest_in) = after_low.strip_prefix("in ") {
            let orig_rest = &after_t[after_t.len() - rest_in.len()..];
            let (scope_part, tail_part) = split_trailing_clauses_simple(orig_rest);
            // Also split before `and ` / `or `
            let (scope_cand, rest_bool) = split_before_bool_op(scope_part);
            if let Some((canon, lbl)) = resolve_scope_canonical(scope_cand) {
                let corrected_clause = format!("ref in {canon}");
                corrections.push(QueryClauseCorrection {
                    field: "ref".into(),
                    raw_val: scope_cand.into(),
                    corrected_clause: corrected_clause.clone(),
                    label: lbl,
                });
                let mut rebuilt = format!("{first_low} where {corrected_clause}");
                if !rest_bool.is_empty() {
                    rebuilt.push(' ');
                    rebuilt.push_str(rest_bool);
                }
                if !tail_part.is_empty() {
                    rebuilt.push(' ');
                    rebuilt.push_str(tail_part);
                }
                working = rebuilt;
            }
        }
    }

    // 2. Normalize each top-level `and` / `or` clause inside `where` body
    let (prefix, where_full, no_where_rest) = split_head_and_tail(&working);
    if !no_where_rest.is_empty() {
        // `<target> <something without where>` handled by `guide_query`
        return if corrections.is_empty() {
            None
        } else {
            let summary = format!(
                "Parsed '{}' → {}",
                corrections[0].raw_val, corrections[0].corrected_clause
            );
            Some(NormalizedQuery {
                query: working,
                summary,
                corrections,
            })
        };
    }

    let (where_body, trailing) = split_trailing_clauses_simple(where_full);
    let segments = split_bool_segments(where_body);
    let mut rebuilt_body = String::new();
    for (joiner, seg) in segments {
        if !joiner.is_empty() {
            rebuilt_body.push(' ');
            rebuilt_body.push_str(joiner);
            rebuilt_body.push(' ');
        }
        if let Some(corr) = normalize_single_clause(seg, active_actor, strongs) {
            rebuilt_body.push_str(&corr.corrected_clause);
            corrections.push(corr);
        } else {
            rebuilt_body.push_str(seg);
        }
    }

    if corrections.is_empty() {
        return None;
    }

    let mut out = String::new();
    out.push_str(prefix);
    out.push_str(&rebuilt_body);
    if !trailing.is_empty() {
        out.push(' ');
        out.push_str(trailing);
    }
    let out = out.trim().to_string();
    if out == trimmed {
        return None;
    }
    let summary = if corrections.len() == 1 {
        format!(
            "Parsed '{}' → {}",
            corrections[0].raw_val, corrections[0].corrected_clause
        )
    } else {
        format!("Normalized {} filters into canonical syntax", corrections.len())
    };
    Some(NormalizedQuery {
        query: out,
        summary,
        corrections,
    })
}

fn split_before_bool_op(s: &str) -> (&str, &str) {
    let low = s.to_ascii_lowercase();
    for kw in [" and ", " or "] {
        if let Some(pos) = low.find(kw) {
            return (s[..pos].trim(), s[pos..].trim());
        }
    }
    (s.trim(), "")
}

fn split_bool_segments(expr: &str) -> Vec<(&str, &str)> {
    let mut out = Vec::new();
    let bytes = expr.as_bytes();
    let mut depth = 0usize;
    let mut in_q = false;
    let mut in_r = false;
    let mut start = 0usize;
    let mut pending_joiner = "";
    let mut i = 0usize;
    let mut prev = b' ';
    while i < bytes.len() {
        let b = bytes[i];
        if b == b'"' && !in_r && prev != b'\\' {
            in_q = !in_q;
        } else if b == b'/' && !in_q && prev != b'\\' {
            in_r = !in_r;
        } else if !in_q && !in_r {
            if b == b'(' {
                depth += 1;
            } else if b == b')' {
                depth = depth.saturating_sub(1);
            } else if depth == 0 && i > 0 && bytes[i - 1].is_ascii_whitespace() {
                let tail = &expr[i..];
                let kw = if tail.len() >= 4
                    && tail[..3].eq_ignore_ascii_case("and")
                    && tail.as_bytes()[3].is_ascii_whitespace()
                {
                    Some(("and", 3))
                } else if tail.len() >= 3
                    && tail[..2].eq_ignore_ascii_case("or")
                    && tail.as_bytes()[2].is_ascii_whitespace()
                {
                    Some(("or", 2))
                } else {
                    None
                };
                if let Some((j, len)) = kw {
                    out.push((pending_joiner, expr[start..i].trim()));
                    pending_joiner = j;
                    i += len;
                    while i < bytes.len() && bytes[i].is_ascii_whitespace() {
                        i += 1;
                    }
                    start = i;
                    prev = b' ';
                    continue;
                }
            }
        }
        prev = b;
        i += 1;
    }
    out.push((pending_joiner, expr[start..].trim()));
    out
}

// ---------- 4. Calm interactive query coach ----------

fn starter_chips_for_target(
    target: &str,
    active_actor: &str,
    tags: &[String],
) -> Vec<QuerySuggestionChip> {
    let first_tag = tags.first().map(String::as_str).unwrap_or("#justification");
    let me = effective_actor(active_actor);
    let chip = |l: &str, q: &str| QuerySuggestionChip {
        label: l.to_string(),
        query: q.to_string(),
    };
    match target {
        "notes" => vec![
            chip("in Romans 8", "notes where ref in ROM.8"),
            chip(&format!("tag {first_tag}"), &format!("notes where tag = {first_tag}")),
            chip("contains \"grace\"", "notes where text contains \"grace\""),
            chip("study questions", "notes where has question"),
        ],
        "marks" => vec![
            chip("gold highlights", "marks where style = gold"),
            chip("in Romans 8", "marks where ref in ROM.8"),
            chip(&format!("tag {first_tag}"), &format!("marks where tag = {first_tag}")),
            chip("group by style", "marks group by style"),
        ],
        "xrefs" => vec![
            chip("NT → OT", "xrefs where NT -> OT"),
            chip("fulfills", "xrefs where rel = fulfills"),
            chip("by TSK", "xrefs where by = source:tsk"),
            chip("group by rel", "xrefs group by rel"),
        ],
        "reads" => vec![
            chip("read in 2026", "reads where date = 2026"),
            chip("plan \"Church 2026\"", "reads where plan = \"Church 2026\""),
            chip("in Romans", "reads where ref in ROM"),
        ],
        "chapters" => vec![
            chip("unread in Romans", "chapters where ref in ROM and has no read"),
            chip("read chapters", "chapters where has read"),
        ],
        "artifacts" => vec![
            chip("unverified AI", "artifacts where by = ai:* and verified = none"),
            chip("my notes & marks", &format!("artifacts where by = {me}")),
            chip(&format!("tag {first_tag}"), &format!("artifacts where tag = {first_tag}")),
        ],
        "drafts" => vec![
            chip("all open drafts", "drafts"),
            chip(&format!("tag {first_tag}"), &format!("drafts where tag = {first_tag}")),
            chip("with questions", "drafts where has question"),
        ],
        _ => vec![
            chip("grace (G5485)", "verses where strongs = G5485"),
            chip("Spirit in Rom 8", "verses where ref in ROM.8 and strongs = G4151"),
            chip("with notes", "verses where has note"),
            chip("contains \"condemnation\"", "verses where text contains \"condemnation\""),
        ],
    }
}

fn field_value_chips(
    prefix: &str,
    field: &str,
    active_actor: &str,
    tags: &[String],
    strongs: &[StrongsHint],
) -> Vec<QuerySuggestionChip> {
    let f = field.to_ascii_lowercase();
    let base = prefix.trim_end();
    let mk = |l: String, val: &str| QuerySuggestionChip {
        label: l,
        query: format!("{base} {val}"),
    };
    if f == "strongs" {
        if !strongs.is_empty() {
            return strongs
                .iter()
                .take(4)
                .map(|s| {
                    let g = s.gloss.split(',').next().map(str::trim).unwrap_or(&s.code);
                    mk(format!("{g} ({})", s.code), &s.code)
                })
                .collect();
        }
        return [
            ("grace (G5485)", "G5485"),
            ("Spirit (G4151)", "G4151"),
            ("chesed (H2617)", "H2617"),
            ("faith (G4102)", "G4102"),
        ]
        .iter()
        .map(|(l, v)| mk((*l).into(), v))
        .collect();
    }
    if matches!(f.as_str(), "ref" | "from" | "to" | "links") {
        return ["ROM.8", "ROM", "OT", "NT"]
            .iter()
            .map(|v| mk((*v).into(), v))
            .collect();
    }
    if f == "style" {
        return ["gold", "blue", "green", "pink", "underline"]
            .iter()
            .map(|v| mk((*v).into(), v))
            .collect();
    }
    if f == "rel" {
        return ["quotes", "alludes", "fulfills", "parallel", "contrasts"]
            .iter()
            .map(|v| mk((*v).into(), v))
            .collect();
    }
    if f == "has" {
        return ["note", "question", "mark", "xref", "read", "ai"]
            .iter()
            .map(|v| mk((*v).into(), v))
            .collect();
    }
    if f == "by" {
        let me = effective_actor(active_actor);
        return [me.as_str(), "ai:*", "source:tsk"]
            .iter()
            .map(|v| mk((*v).into(), v))
            .collect();
    }
    if f == "via" {
        return ["tool:convert", "tool:capture", "ai:*", "none"]
            .iter()
            .map(|v| mk((*v).into(), v))
            .collect();
    }
    if f == "verified" {
        let me = effective_actor(active_actor);
        return ["none", me.as_str(), "human:*"]
            .iter()
            .map(|v| mk((*v).into(), v))
            .collect();
    }
    if matches!(f.as_str(), "trusted" | "bidirectional") {
        return ["true", "false"]
            .iter()
            .map(|v| mk((*v).into(), v))
            .collect();
    }
    if f == "tag" {
        let src: Vec<&str> = if !tags.is_empty() {
            tags.iter().take(4).map(String::as_str).collect()
        } else {
            vec!["#justification", "#spirit", "#chesed"]
        };
        return src.into_iter().map(|t| mk(t.into(), t)).collect();
    }
    if is_text_field(&f) {
        return ["\"grace\"", "\"Spirit\"", "\"condemnation\""]
            .iter()
            .map(|v| mk((*v).into(), v))
            .collect();
    }
    if is_word_field(&f) {
        return ["\"sin\"", "faith*", "\"grace\""]
            .iter()
            .map(|v| mk((*v).into(), v))
            .collect();
    }
    if f == "date" {
        return ["2026", "2026-*", "2025"]
            .iter()
            .map(|v| mk((*v).into(), v))
            .collect();
    }
    if f == "testament" {
        return ["OT", "NT", "DC"]
            .iter()
            .map(|v| mk((*v).into(), v))
            .collect();
    }
    if f == "kind" {
        return ["mark", "note", "xref", "read"]
            .iter()
            .map(|v| mk((*v).into(), v))
            .collect();
    }
    Vec::new()
}

fn extract_quoted_segment<'a>(s: &'a str, marker: &str) -> Option<&'a str> {
    let idx = s.find(marker)?;
    let rest = &s[idx + marker.len()..];
    let end = rest.find('\'')?;
    Some(&rest[..end])
}

fn compute_query_error(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return "Empty query".into();
    }
    let first = trimmed.split_whitespace().next().unwrap_or("").to_ascii_lowercase();
    if QUERY_TARGETS.contains(&first.as_str()) {
        match parse_top_level_query(trimmed) {
            Ok(p) => match parse_where_ast(&p.where_expr) {
                Ok(_) => String::new(),
                Err(e) => e,
            },
            Err(e) => e,
        }
    } else if let Some(lifted) = lift_query(trimmed) {
        match parse_top_level_query(&lifted) {
            Ok(p) => match parse_where_ast(&p.where_expr) {
                Ok(_) => String::new(),
                Err(e) => e,
            },
            Err(e) => e,
        }
    } else {
        // If it looks like a targetless where expression, validate as `where` directly so
        // mid-typing `ref in `, `has no `, `strongs = `, `NT -> ` produce exact clause errors
        // instead of `Unknown query target 'ref'`.
        let stripped = trimmed
            .strip_prefix("where ")
            .or_else(|| trimmed.strip_prefix("WHERE "))
            .unwrap_or(trimmed);
        let (where_part, _) = split_trailing_clauses_simple(stripped);
        let first_field = stripped
            .split(|c: char| c.is_whitespace() || matches!(c, '=' | '!' | '~' | '<' | '>'))
            .next()
            .unwrap_or("")
            .to_ascii_lowercase();
        let looks_clause = trimmed.to_ascii_lowercase().starts_with("where ")
            || stripped.contains("->")
            || stripped.contains("--")
            || KNOWN_SCALAR_FIELDS.contains(&first_field.as_str())
            || is_text_field(&first_field)
            || is_word_field(&first_field)
            || first_field == "contains"
            || first_field == "not";
        if looks_clause {
            match parse_where_ast(where_part) {
                Ok(_) => String::new(),
                Err(e) => e,
            }
        } else {
            match parse_top_level_query(trimmed) {
                Ok(_) => String::new(),
                Err(e) => e,
            }
        }
    }
}

pub fn guide_query(req: &QueryGuideRequest) -> QueryGuideResult {
    let raw = req.query.as_str();
    let q = raw.trim();
    let q_low = q.to_ascii_lowercase();
    let lifted = lift_shorthand_query(q, &req.active_actor, &req.strongs);
    let normalized = normalize_query_clauses(q, &req.active_actor, &req.strongs);

    let first_tok = q.split_whitespace().next().unwrap_or("").to_ascii_lowercase();
    let target = if QUERY_TARGETS.contains(&first_tok.as_str()) {
        first_tok.as_str()
    } else {
        "verses"
    };

    // Prefer computing the exact error from Rust when caller passed empty/generic target error on a targetless clause
    let computed_err = compute_query_error(q);
    let err = match req.error.as_deref() {
        Some(e) if !e.is_empty() && !e.starts_with("Unknown query target '") => e.to_string(),
        Some(e) if !e.is_empty() && computed_err.is_empty() => e.to_string(),
        _ if !computed_err.is_empty() => computed_err,
        Some(e) => e.to_string(),
        None => String::new(),
    };

    let finish = |tone: &'static str,
                  message: String,
                  chips: Vec<QuerySuggestionChip>,
                  show_filter_tip: bool|
     -> QueryGuideResult {
        QueryGuideResult {
            tone,
            message,
            chips,
            show_filter_tip,
            normalized: normalized.clone(),
            lifted: lifted.clone(),
        }
    };

    // 1. Mid-typing right after `<target> where` or bare `where`
    if q_low == "where"
        || (QUERY_TARGETS.contains(&first_tok.as_str())
            && q_low[first_tok.len()..].trim() == "where")
    {
        return finish(
            "typing",
            format!("Add a filter to narrow your {target}, or pick one below."),
            starter_chips_for_target(target, &req.active_actor, &req.tags),
            true,
        );
    }

    // 2. Mid-typing right after `and`, `or`, `not`
    let last_tok = q_low.split_whitespace().last().unwrap_or("");
    if matches!(last_tok, "and" | "or" | "not") {
        let me = effective_actor(&req.active_actor);
        let candidates = [
            ("ref in ROM.8", "ref"),
            ("strongs = G4151", "strongs"),
            ("has note", "has"),
            (&format!("by = {me}"), "by"),
            ("trusted = true", "trusted"),
        ];
        let mut chips: Vec<QuerySuggestionChip> = candidates
            .iter()
            .filter(|(lbl, fld)| {
                !q_low.contains(&lbl.to_ascii_lowercase()) && !q_low.contains(&format!("{fld} "))
            })
            .take(3)
            .map(|(lbl, _)| QuerySuggestionChip {
                label: (*lbl).to_string(),
                query: format!("{q} {lbl}"),
            })
            .collect();
        if chips.is_empty() {
            chips.push(QuerySuggestionChip {
                label: "trusted = true".into(),
                query: format!("{q} trusted = true"),
            });
        }
        return finish("typing", "Continue with another filter condition.".into(), chips, false);
    }

    // 2a. Mid-typing right after `has`, `has no`, or an arrow (`->`, `<->`, `--`)
    if err.contains("Expected a value after 'has") && (q_low.ends_with("has") || q_low.ends_with("has no")) {
        if q_low.ends_with("has no") {
            let trailing_space = raw.ends_with(char::is_whitespace);
            if !trailing_space {
                let base_has = q[..q.len() - 2].trim_end();
                return finish(
                    "typing",
                    "Finish 'has note', or add a space for 'has no read', 'has no note', etc.".into(),
                    vec![
                        QuerySuggestionChip { label: "has note".into(), query: format!("{base_has} note") },
                        QuerySuggestionChip { label: "has no read".into(), query: format!("{q} read") },
                        QuerySuggestionChip { label: "has no note".into(), query: format!("{q} note") },
                        QuerySuggestionChip { label: "has no mark".into(), query: format!("{q} mark") },
                    ],
                    false,
                );
            }
            return finish(
                "typing",
                "Pick what the passage should not have — e.g. has no read or has no note.".into(),
                ["read", "note", "question", "mark", "xref"]
                    .iter()
                    .map(|v| QuerySuggestionChip {
                        label: (*v).into(),
                        query: format!("{q} {v}"),
                    })
                    .collect(),
                false,
            );
        }
        let mut chips: Vec<QuerySuggestionChip> = ["note", "question", "mark", "xref", "read"]
            .iter()
            .map(|v| QuerySuggestionChip {
                label: (*v).into(),
                query: format!("{q} {v}"),
            })
            .collect();
        chips.push(QuerySuggestionChip {
            label: "no read".into(),
            query: format!("{q} no read"),
        });
        return finish(
            "typing",
            "Pick what the passage should have — e.g. has note, has question, or has no read.".into(),
            chips,
            false,
        );
    }

    if let Some(arrow) = extract_quoted_segment(&err, "Expected a passage scope after '") {
        if q.ends_with("->") || q.ends_with("<->") || q.ends_with("--") {
            return finish(
                "typing",
                format!("Add a target scope after '{arrow}' — e.g. OT, NT, ISA.53, or * for any passage."),
                ["OT", "NT", "ISA.53", "ROM.8", "*"]
                    .iter()
                    .map(|sc| QuerySuggestionChip {
                        label: (*sc).into(),
                        query: format!("{q} {sc}"),
                    })
                    .collect(),
                false,
            );
        }
    }

    // 2b. Table-driven casual clause normalization (`notes in rom 8`, `has notes`, `style yellow`, `by me`, `strongs nachum`)
    if let Some(ref norm) = normalized {
        let first_corr = &norm.corrections[0];
        return finish(
            "suggestion",
            format!("{} ({}).", norm.summary, first_corr.label),
            vec![QuerySuggestionChip {
                label: norm.query.clone(),
                query: norm.query.clone(),
            }],
            false,
        );
    }

    // 2c. Mid-word typing right after `has ` / `has no `
    if err.contains("Unknown 'has' value") {
        if let Some(bad) = extract_quoted_segment(&err, "Unknown 'has' value '") {
            let bad_low = bad.to_ascii_lowercase();
            let is_has_no = q_low.ends_with(&format!("has no {bad_low}"));
            let is_has = q_low.ends_with(&format!("has {bad_low}"));
            if is_has || is_has_no {
                let base = &q[..q.len() - bad.len()];
                let pool: &[&str] = if is_has_no {
                    &["read", "note", "question", "mark", "xref", "ai", "unverified", "tag", "quote", "plan"]
                } else {
                    HAS_VALUES
                };
                let mut matches: Vec<&str> = pool
                    .iter()
                    .copied()
                    .filter(|v| v.starts_with(&bad_low) && *v != bad_low)
                    .collect();
                if !is_has_no && "no".starts_with(&bad_low) && bad_low != "no" {
                    matches.push("no");
                }
                if !matches.is_empty() {
                    let lead = if is_has_no { "has no" } else { "has" };
                    return finish(
                        "typing",
                        format!("Continue typing after '{lead}'."),
                        matches
                            .into_iter()
                            .take(5)
                            .map(|v| {
                                if v == "no" {
                                    QuerySuggestionChip {
                                        label: "no read".into(),
                                        query: format!("{base}no read"),
                                    }
                                } else {
                                    QuerySuggestionChip {
                                        label: v.into(),
                                        query: format!("{base}{v}"),
                                    }
                                }
                            })
                            .collect(),
                        false,
                    );
                }
            }
            // Synonym or closest match for unknown `has` value
            if let Some(mapped) = lookup_pair(HAS_SYNONYMS, &bad_low)
                .or_else(|| closest_match(&bad_low, HAS_VALUES, 2))
            {
                let fixed = replace_word_ci(q, bad, mapped);
                return finish(
                    "suggestion",
                    format!("Use '{mapped}' instead of '{bad}' with 'has'."),
                    vec![QuerySuggestionChip {
                        label: fixed.clone(),
                        query: fixed,
                    }],
                    false,
                );
            }
        }
    }

    // 3. Mid-typing right after `<field>` (expecting operator)
    if let Some(raw_field) = extract_quoted_segment(&err, ") after '") {
        let f_low = raw_field.to_ascii_lowercase();
        let base_q = trim_trailing_partial_after_field(q, raw_field);
        if !KNOWN_SCALAR_FIELDS.contains(&f_low.as_str())
            && !is_text_field(&f_low)
            && !is_word_field(&f_low)
        {
            if let Some(syn) = lookup_pair(FIELD_SYNONYMS, &f_low) {
                let fixed_prefix = replace_word_ci(&base_q, raw_field, syn);
                let suffix = if syn == "ref" {
                    "in ROM.8"
                } else if syn == "text" {
                    "contains \"grace\""
                } else {
                    "= "
                };
                return finish(
                    "suggestion",
                    format!("Use '{syn}' instead of '{raw_field}'."),
                    vec![QuerySuggestionChip {
                        label: format!("{syn} {suffix}"),
                        query: format!("{fixed_prefix} {suffix}"),
                    }],
                    false,
                );
            }
            if target == "xrefs" {
                if let Some((lhs_canon, _)) = resolve_scope_canonical(raw_field) {
                    let fixed_base = replace_word_ci(&base_q, raw_field, &lhs_canon);
                    let default_rhs = if lhs_canon == "OT" { "NT" } else { "OT" };
                    return finish(
                        "typing",
                        format!("Add '->' (directed, includes <->), '<->' (bidirectional), or '--' (either direction) after '{lhs_canon}'."),
                        vec![
                            QuerySuggestionChip { label: format!("{lhs_canon} -> {default_rhs}"), query: format!("{fixed_base} -> {default_rhs}") },
                            QuerySuggestionChip { label: format!("{lhs_canon} <-> {default_rhs}"), query: format!("{fixed_base} <-> {default_rhs}") },
                            QuerySuggestionChip { label: format!("{lhs_canon} -- *"), query: format!("{fixed_base} -- *") },
                        ],
                        false,
                    );
                }
            }
        }

        let (msg, op_chips) = if matches!(f_low.as_str(), "ref" | "from" | "to" | "links") {
            (
                format!("Add 'in' to match a book or chapter (e.g. {raw_field} in ROM.8), or '=' for one exact verse."),
                vec![
                    QuerySuggestionChip { label: format!("{raw_field} in ROM.8"), query: format!("{base_q} in ROM.8") },
                    QuerySuggestionChip { label: format!("{raw_field} in OT"), query: format!("{base_q} in OT") },
                    QuerySuggestionChip { label: format!("{raw_field} in NT"), query: format!("{base_q} in NT") },
                ],
            )
        } else if is_text_field(&f_low) {
            (
                format!("Use 'contains' to search text — e.g. {raw_field} contains \"grace\"."),
                vec![
                    QuerySuggestionChip { label: format!("{raw_field} contains \"grace\""), query: format!("{base_q} contains \"grace\"") },
                    QuerySuggestionChip { label: format!("{raw_field} contains \"Spirit\""), query: format!("{base_q} contains \"Spirit\"") },
                ],
            )
        } else if is_word_field(&f_low) {
            (
                format!("Use '=' or 'in' for whole-word search — e.g. {raw_field} = \"sin\" or {raw_field} in (faith, works)."),
                vec![
                    QuerySuggestionChip { label: format!("{raw_field} = \"sin\""), query: format!("{base_q} = \"sin\"") },
                    QuerySuggestionChip { label: format!("{raw_field} = faith*"), query: format!("{base_q} = faith*") },
                ],
            )
        } else if f_low == "date" {
            (
                "Use '=' for a year or exact date (e.g. date = 2026), or '>=' / '<=' for ranges.".into(),
                vec![
                    QuerySuggestionChip { label: "date = 2026".into(), query: format!("{base_q} = 2026") },
                    QuerySuggestionChip { label: "date >= 2026-01-01".into(), query: format!("{base_q} >= 2026-01-01") },
                ],
            )
        } else {
            (
                format!("Add an operator like '=' or '!=' after '{raw_field}'."),
                vec![
                    QuerySuggestionChip { label: format!("{raw_field} ="), query: format!("{base_q} = ") },
                    QuerySuggestionChip { label: format!("{raw_field} !="), query: format!("{base_q} != ") },
                ],
            )
        };
        return finish("typing", msg, op_chips, false);
    }

    // 4. Mid-typing right after `<field> <op>` (expecting comparison value — FIXED exact Rust string!)
    if let Some(ctx_str) = extract_quoted_segment(&err, "Expected comparison value after '")
        .or_else(|| extract_quoted_segment(&err, "Expected value after '"))
    {
        let field = ctx_str.split_whitespace().next().unwrap_or("");
        let chips = field_value_chips(q, field, &req.active_actor, &req.tags, &req.strongs);
        let f_low = field.to_ascii_lowercase();
        let msg = if f_low == "strongs" {
            "Type an English word like grace or spirit, or pick a Strong's code below.".into()
        } else if matches!(f_low.as_str(), "ref" | "from" | "to" | "links") {
            "Add a book, chapter, or testament like ROM.8, OT, or NT.".into()
        } else if f_low == "contains" {
            "Add a quoted phrase like \"grace\" or \"Spirit\".".into()
        } else {
            format!("Add a value for '{field}'.")
        };
        let chips = if f_low == "contains" {
            field_value_chips(q, "text", &req.active_actor, &req.tags, &req.strongs)
        } else {
            chips
        };
        return finish("typing", msg, chips, false);
    }

    // 5. Mid-typing `group`, `group by`, `order`, `order by`, `limit`
    if q_low.ends_with(" group") {
        return finish(
            "typing",
            "Add 'by' and choose how to group these results.".into(),
            ["book", "by", "tag", "date"]
                .iter()
                .map(|f| QuerySuggestionChip {
                    label: format!("group by {f}"),
                    query: format!("{q} by {f}"),
                })
                .collect(),
            false,
        );
    }
    if q_low.ends_with(" group by") {
        return finish(
            "typing",
            "Choose how to group these results.".into(),
            ["book", "chapter", "by", "tag", "date"]
                .iter()
                .map(|f| QuerySuggestionChip {
                    label: (*f).into(),
                    query: format!("{q} {f}"),
                })
                .collect(),
            false,
        );
    }
    if q_low.ends_with(" order") {
        return finish(
            "typing",
            "Add 'by' and choose a field to sort by.".into(),
            ["ref", "date desc", "by", "book"]
                .iter()
                .map(|f| QuerySuggestionChip {
                    label: format!("order by {f}"),
                    query: format!("{q} by {f}"),
                })
                .collect(),
            false,
        );
    }
    if q_low.ends_with(" order by") {
        return finish(
            "typing",
            "Choose a field to sort by.".into(),
            ["ref", "date desc", "by", "book"]
                .iter()
                .map(|f| QuerySuggestionChip {
                    label: (*f).into(),
                    query: format!("{q} {f}"),
                })
                .collect(),
            false,
        );
    }
    if q_low.ends_with(" limit") {
        return finish(
            "typing",
            "Add a number of results to show.".into(),
            ["10", "25", "50"]
                .iter()
                .map(|n| QuerySuggestionChip {
                    label: (*n).into(),
                    query: format!("{q} {n}"),
                })
                .collect(),
            false,
        );
    }

    // 6. Unterminated string / regex / paren (FIXED: matches both `Missing closing ')'` and `Expected closing ')'`)
    if err.contains("Unterminated string literal") {
        return finish(
            "typing",
            "Add a closing \" to search that phrase.".into(),
            vec![QuerySuggestionChip {
                label: format!("{q}\""),
                query: format!("{q}\""),
            }],
            false,
        );
    }
    if err.contains("Unterminated regex literal") {
        return finish(
            "typing",
            "Close the pattern with /i to run a case-insensitive search.".into(),
            vec![QuerySuggestionChip {
                label: format!("{q}/i"),
                query: format!("{q}/i"),
            }],
            false,
        );
    }
    if err.contains("Missing closing ')'") || err.contains("Expected closing ')'") {
        return finish(
            "typing",
            "Close the parenthesis with ')' to complete the group.".into(),
            vec![QuerySuggestionChip {
                label: format!("{q})"),
                query: format!("{q})"),
            }],
            false,
        );
    }

    // 7. Casual words right after target without `where` (`notes romans 8`, `notes #spirit`, `notes grace`)
    if let Some(rest_tok) = extract_quoted_segment(&err, "Unexpected tokens '") {
        let rest_trimmed = rest_tok.trim();
        let ref_cand = rest_trimmed
            .strip_prefix("in ")
            .or_else(|| rest_trimmed.strip_prefix("IN "))
            .unwrap_or(rest_trimmed)
            .trim();
        if let Some((canon, lbl)) = resolve_scope_canonical(ref_cand) {
            let fixed = format!("{target} where ref in {canon}");
            return finish(
                "suggestion",
                format!("Add 'where ref in' to filter {target} by {lbl}."),
                vec![QuerySuggestionChip {
                    label: fixed.clone(),
                    query: fixed,
                }],
                false,
            );
        }
        if rest_trimmed.starts_with('#') {
            let fixed = format!("{target} where tag = {rest_trimmed}");
            return finish(
                "suggestion",
                format!("Add 'where tag =' to filter {target} by {rest_trimmed}."),
                vec![QuerySuggestionChip {
                    label: fixed.clone(),
                    query: fixed,
                }],
                false,
            );
        }
        let mut chips = vec![QuerySuggestionChip {
            label: format!("{target} where text contains \"{rest_trimmed}\""),
            query: format!("{target} where text contains \"{rest_trimmed}\""),
        }];
        if target == "verses" {
            for s in req.strongs.iter().take(2) {
                let g = s.gloss.split(',').next().map(str::trim).unwrap_or(&s.code);
                chips.push(QuerySuggestionChip {
                    label: format!("{g} ({})", s.code),
                    query: format!("verses where strongs = {}", s.code),
                });
            }
        }
        return finish(
            "suggestion",
            format!("Add 'where' between '{target}' and your filter."),
            chips,
            true,
        );
    }

    // 8. Unknown field typo or synonym
    if let Some(bad) = extract_quoted_segment(&err, "Unknown query field '") {
        let bad_low = bad.to_ascii_lowercase();
        if let Some(mapped) = lookup_pair(FIELD_SYNONYMS, &bad_low)
            .or_else(|| closest_match(&bad_low, KNOWN_SCALAR_FIELDS, 2))
        {
            let fixed = replace_word_ci(q, bad, mapped);
            return finish(
                "suggestion",
                format!("Try '{mapped}' instead of '{bad}'."),
                vec![QuerySuggestionChip {
                    label: fixed.clone(),
                    query: fixed,
                }],
                false,
            );
        }
    }

    // 9. Unknown group by / order by field
    if let Some(bad) = extract_quoted_segment(&err, "Unknown 'group by' field '") {
        let bad_low = bad.to_ascii_lowercase();
        let mapped = lookup_pair(FIELD_SYNONYMS, &bad_low)
            .filter(|m| VALID_GROUP_BY.contains(m))
            .or_else(|| closest_match(&bad_low, VALID_GROUP_BY, 2));
        let mut chips = Vec::new();
        if let Some(m) = mapped {
            let fixed = replace_word_ci(q, bad, m);
            chips.push(QuerySuggestionChip {
                label: fixed.clone(),
                query: fixed,
            });
        }
        for f in ["book", "by", "tag", "date"] {
            if Some(f) != mapped {
                if let Some(gb_pos) = q_low.rfind("group by ") {
                    let alt = format!("{}group by {f}", &q[..gb_pos]);
                    chips.push(QuerySuggestionChip {
                        label: format!("group by {f}"),
                        query: alt,
                    });
                }
            }
        }
        chips.truncate(4);
        let msg = match mapped {
            Some(m) => format!("Try grouping by '{m}' instead of '{bad}'."),
            None => "Choose a valid grouping field like book, by, tag, or date.".into(),
        };
        return finish("suggestion", msg, chips, false);
    }
    if let Some(bad) = extract_quoted_segment(&err, "Unknown 'order by' field '") {
        let bad_low = bad.to_ascii_lowercase();
        let mapped = lookup_pair(FIELD_SYNONYMS, &bad_low)
            .filter(|m| VALID_ORDER_BY.contains(m))
            .or_else(|| closest_match(&bad_low, VALID_ORDER_BY, 2));
        let mut chips = Vec::new();
        if let Some(m) = mapped {
            let fixed = replace_word_ci(q, bad, m);
            chips.push(QuerySuggestionChip {
                label: fixed.clone(),
                query: fixed,
            });
        } else if let Some(ob_pos) = q_low.rfind("order by ") {
            chips.push(QuerySuggestionChip {
                label: "order by ref".into(),
                query: format!("{}order by ref", &q[..ob_pos]),
            });
        }
        let msg = match mapped {
            Some(m) => format!("Try sorting by '{m}' instead of '{bad}'."),
            None => "Sort by ref, date, by, via, book, kind, or title.".into(),
        };
        return finish("suggestion", msg, chips, false);
    }

    // 10. Operator mismatches (`ref ~`, `date ~`, unknown `style`, range op, `in` list)
    for field in ["ref", "from", "to", "links"] {
        if err.contains(&format!("is not supported on '{field}'")) {
            let fixed = replace_op_after_field(q, field, "in");
            return finish(
                "suggestion",
                format!("Use '{field} in' for books, chapters, and passage ranges."),
                vec![QuerySuggestionChip {
                    label: fixed.clone(),
                    query: fixed,
                }],
                false,
            );
        }
    }
    if err.contains("is not supported on 'date'") {
        let fixed = replace_op_after_field(q, "date", "=");
        return finish(
            "suggestion",
            "Use '=' for a year or wildcard (e.g. date = 2026 or date = 2026-*) or range operators ('>=', '<=').".into(),
            vec![QuerySuggestionChip {
                label: fixed.clone(),
                query: fixed,
            }],
            false,
        );
    }
    if let Some(bad) = extract_quoted_segment(&err, "Unknown 'style' value '") {
        let bad_low = bad.to_ascii_lowercase();
        if let Some(mapped) = lookup_pair(STYLE_ALIASES, &bad_low)
            .or_else(|| closest_match(&bad_low, STYLE_VALUES, 2))
        {
            let fixed = replace_word_ci(q, bad, mapped);
            return finish(
                "suggestion",
                format!("Use '{mapped}' instead of '{bad}' for highlight style."),
                vec![QuerySuggestionChip {
                    label: fixed.clone(),
                    query: fixed,
                }],
                false,
            );
        }
    }
    if let Some(bad_field) = extract_quoted_segment(&err, "got '") {
        if err.starts_with("Range operator '") {
            let fixed = replace_op_after_field(q, bad_field, "=");
            return finish(
                "suggestion",
                format!("Use '=' to match '{bad_field}' (range comparisons work on dates and refs)."),
                vec![QuerySuggestionChip {
                    label: fixed.clone(),
                    query: fixed,
                }],
                false,
            );
        }
    }
    if err.contains("expects a parenthesized list") {
        if let Some(field) = extract_quoted_segment(&err, "on '") {
            let is_not_in = err.contains("'not in'");
            let fixed = replace_op_after_field(q, field, if is_not_in { "!=" } else { "=" });
            return finish(
                "suggestion",
                format!("Use '=' for one value, or parentheses for a list like {field} in (a, b)."),
                vec![QuerySuggestionChip {
                    label: fixed.clone(),
                    query: fixed,
                }],
                false,
            );
        }
    }

    // 11. Unknown target typo (`verse where ...` -> `verses where ...`)
    if let Some(bad) = extract_quoted_segment(&err, "Unknown query target '") {
        if let Some(mapped) = closest_match(bad, QUERY_TARGETS, 2) {
            let fixed = format!("{mapped}{}", &q[bad.len()..]);
            return finish(
                "suggestion",
                format!("Did you mean '{mapped}'?"),
                vec![QuerySuggestionChip {
                    label: fixed.clone(),
                    query: fixed,
                }],
                false,
            );
        }
    }

    // 12. Valid query with silent zero-match trap
    if err.is_empty() {
        let effective = lift_query(q).unwrap_or_else(|| q.to_string());
        if let Ok(parsed) = parse_top_level_query(&effective) {
            if let Ok(ast) = parse_where_ast(&parsed.where_expr) {
                if let (Some(hint), Some(hq)) = detect_zero_match_hint(q, &parsed, &ast) {
                    return finish(
                        "suggestion",
                        hint,
                        vec![QuerySuggestionChip {
                            label: hq.clone(),
                            query: hq,
                        }],
                        false,
                    );
                }
            }
        }
    }

    // Fallback calm guidance + starter chips
    finish(
        "suggestion",
        "Try a filter below, or open Filter to build one step by step.".into(),
        starter_chips_for_target(target, &req.active_actor, &req.tags),
        true,
    )
}

fn trim_trailing_partial_after_field(q: &str, field: &str) -> String {
    let q_low = q.to_ascii_lowercase();
    let f_low = field.to_ascii_lowercase();
    if let Some(pos) = q_low.rfind(&f_low) {
        let after = q[pos + f_low.len()..].trim();
        if after.is_empty() || !after.contains(char::is_whitespace) {
            return q[..pos + f_low.len()].to_string();
        }
    }
    q.to_string()
}

fn replace_op_after_field(q: &str, field: &str, new_op: &str) -> String {
    let low = q.to_ascii_lowercase();
    let f_low = field.to_ascii_lowercase();
    let bytes = q.as_bytes();
    let mut search = 0usize;
    while let Some(rel) = low[search..].find(&f_low) {
        let pos = search + rel;
        let end_f = pos + f_low.len();
        let before_ok = pos == 0 || !(bytes[pos - 1].is_ascii_alphanumeric() || bytes[pos - 1] == b'_');
        if before_ok && end_f < bytes.len() {
            let after = q[end_f..].trim_start();
            let after_low = after.to_ascii_lowercase();
            let op_len = if after_low.starts_with("not contains ") {
                12
            } else if after_low.starts_with("not in ") {
                6
            } else if after_low.starts_with("contains ") {
                8
            } else if after_low.starts_with("in ") {
                2
            } else if after.starts_with("!~") || after.starts_with("<=") || after.starts_with(">=") || after.starts_with("!=") {
                2
            } else if after.starts_with('~') || after.starts_with('<') || after.starts_with('>') || after.starts_with('=') {
                1
            } else {
                0
            };
            if op_len > 0 {
                let tail = after[op_len..].trim_start();
                return format!("{} {new_op} {tail}", &q[..end_f]);
            }
        }
        search = pos + 1;
    }
    q.to_string()
}

// ---------- 5. Zero-dependency JSON transport ----------

impl QueryGuideResult {
    pub fn to_json(&self) -> String {
        let mut out = String::with_capacity(512);
        out.push_str("{\"tone\":");
        push_json_escaped(&mut out, self.tone);
        out.push_str(",\"message\":");
        push_json_escaped(&mut out, &self.message);
        out.push_str(",\"chips\":[");
        for (i, c) in self.chips.iter().enumerate() {
            if i > 0 {
                out.push(',');
            }
            out.push_str("{\"label\":");
            push_json_escaped(&mut out, &c.label);
            out.push_str(",\"query\":");
            push_json_escaped(&mut out, &c.query);
            out.push('}');
        }
        out.push_str("],\"showFilterTip\":");
        out.push_str(if self.show_filter_tip { "true" } else { "false" });
        out.push_str(",\"normalized\":");
        match &self.normalized {
            Some(n) => {
                out.push_str("{\"query\":");
                push_json_escaped(&mut out, &n.query);
                out.push_str(",\"summary\":");
                push_json_escaped(&mut out, &n.summary);
                out.push_str(",\"corrections\":[");
                for (i, c) in n.corrections.iter().enumerate() {
                    if i > 0 {
                        out.push(',');
                    }
                    out.push_str("{\"field\":");
                    push_json_escaped(&mut out, &c.field);
                    out.push_str(",\"rawVal\":");
                    push_json_escaped(&mut out, &c.raw_val);
                    out.push_str(",\"correctedClause\":");
                    push_json_escaped(&mut out, &c.corrected_clause);
                    out.push_str(",\"label\":");
                    push_json_escaped(&mut out, &c.label);
                    out.push('}');
                }
                out.push_str("]}");
            }
            None => out.push_str("null"),
        }
        out.push_str(",\"lifted\":");
        match &self.lifted {
            Some(l) => {
                out.push_str("{\"label\":");
                push_json_escaped(&mut out, &l.label);
                out.push_str(",\"query\":");
                push_json_escaped(&mut out, &l.query);
                out.push('}');
            }
            None => out.push_str("null"),
        }
        out.push('}');
        out
    }
}

pub fn guide_query_json(raw_json: &str) -> String {
    let Ok(val) = parse_json(raw_json) else {
        return guide_query(&QueryGuideRequest {
            query: raw_json.to_string(),
            ..Default::default()
        })
        .to_json();
    };
    let query = val
        .get("query")
        .and_then(JsonVal::as_str)
        .unwrap_or("")
        .to_string();
    let error = val
        .get("error")
        .and_then(JsonVal::as_str)
        .filter(|s| !s.is_empty())
        .map(String::from);
    let active_actor = val
        .get("activeActor")
        .and_then(JsonVal::as_str)
        .unwrap_or("human:reader")
        .to_string();
    let tags: Vec<String> = val
        .get("tags")
        .and_then(JsonVal::as_arr)
        .map(|arr| {
            arr.iter()
                .filter_map(JsonVal::as_str)
                .map(String::from)
                .collect()
        })
        .unwrap_or_default();
    let strongs: Vec<StrongsHint> = val
        .get("strongs")
        .and_then(JsonVal::as_arr)
        .map(|arr| {
            arr.iter()
                .filter_map(|item| {
                    let code = item.get("code").and_then(JsonVal::as_str)?;
                    let translit = item.get("translit").and_then(JsonVal::as_str).unwrap_or("");
                    let gloss = item.get("gloss").and_then(JsonVal::as_str).unwrap_or("");
                    Some(StrongsHint {
                        code: code.to_string(),
                        translit: translit.to_string(),
                        gloss: gloss.to_string(),
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    guide_query(&QueryGuideRequest {
        query,
        error,
        active_actor,
        tags,
        strongs,
    })
    .to_json()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::parser::parse_document;
    use crate::query::{evaluate_query_with_corpus, CorpusVerse};

    #[test]
    fn guides_mid_typing_values_and_unclosed_parens() {
        let g_style = guide_query(&QueryGuideRequest {
            query: "marks where style = ".into(),
            active_actor: "human:dylan".into(),
            ..Default::default()
        });
        assert_eq!(g_style.tone, "typing");
        assert!(g_style.chips.iter().any(|c| c.query == "marks where style = gold"));

        let g_via = guide_query(&QueryGuideRequest {
            query: "notes where via = ".into(),
            active_actor: "human:dylan".into(),
            ..Default::default()
        });
        assert_eq!(g_via.tone, "typing");
        assert!(g_via.chips.iter().any(|c| c.query == "notes where via = tool:convert"));

        let g_paren = guide_query(&QueryGuideRequest {
            query: "verses where (ref in ROM.8".into(),
            ..Default::default()
        });
        assert_eq!(g_paren.tone, "typing");
        assert!(g_paren.chips.iter().any(|c| c.query == "verses where (ref in ROM.8)"));

        // Targetless mid-typing never emits "Unknown query target 'ref'"
        let g_targetless = guide_query(&QueryGuideRequest {
            query: "ref in ".into(),
            ..Default::default()
        });
        assert_eq!(g_targetless.tone, "typing");
        assert!(g_targetless.chips.iter().any(|c| c.query == "ref in ROM.8"));
    }

    #[test]
    fn zero_match_traps_and_partial_dates_and_padded_strongs() {
        let doc = parse_document(
            "by human:dylan\n@ROM.8.1\n  read 2026-06-15\n  note:\n    No condemnation in Christ.\n",
        );
        let corpus = vec![CorpusVerse {
            ref_str: "ROM.8.1".into(),
            text: "Therefore there is now no condemnation.".into(),
            translations: Vec::new(),
            strongs: vec!["G26".into(), "G2631".into()],
            entities: Vec::new(),
        }];

        // Partial ISO date matches natively
        assert_eq!(evaluate_query_with_corpus("reads where date = 2026", &doc, Some(&corpus)).items.len(), 1);
        assert_eq!(evaluate_query_with_corpus("reads where date = 2026-06", &doc, Some(&corpus)).items.len(), 1);
        assert_eq!(evaluate_query_with_corpus("reads where date <= 2026", &doc, Some(&corpus)).items.len(), 1);
        assert_eq!(evaluate_query_with_corpus("reads where date > 2026", &doc, Some(&corpus)).items.len(), 0);

        // Zero-padded Strong's matches G26 natively
        let padded = evaluate_query_with_corpus("verses where strongs = G0026", &doc, Some(&corpus));
        assert!(padded.ok && padded.items.len() == 1);

        // Silent 0-match traps emit calm hint + canonical hint_query
        let eq_scope = evaluate_query_with_corpus("verses where ref = ROM.8", &doc, Some(&corpus));
        assert!(eq_scope.ok && eq_scope.items.is_empty());
        assert_eq!(eq_scope.hint_query.as_deref(), Some("verses where ref in ROM.8"));

        let eq_text = evaluate_query_with_corpus("notes where text = \"condemnation\"", &doc, Some(&corpus));
        assert!(eq_text.ok && eq_text.items.is_empty());
        assert_eq!(eq_text.hint_query.as_deref(), Some("notes where text contains \"condemnation\""));

        let bare_by = evaluate_query_with_corpus("notes where by = dylan", &doc, Some(&corpus));
        assert!(bare_by.ok && bare_by.items.is_empty());
        assert_eq!(bare_by.hint_query.as_deref(), Some("notes where by = human:dylan"));
    }
}
