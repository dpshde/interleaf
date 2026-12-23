mod codec;
mod inline;
mod query;
mod refs;
mod script;
mod suggest;
#[cfg(test)]
mod tests;

pub use codec::{complete_leaf_json, complete_leaf_with_search_json};
use inline::complete_inline_mode;
use query::complete_query_mode;
use script::complete_script_mode;

use crate::json::{push_json_escaped, push_json_usize};
use crate::refs::{
    expand_ref_to_verses, human_ref_label, lookup_book, parse_ref, ref_in_scope, BOOKS,
};
use std::collections::HashMap;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum IntelliSenseMode {
    Script,
    Inline,
    Query,
}

impl IntelliSenseMode {
    pub fn parse(s: &str) -> Self {
        match s.to_ascii_lowercase().as_str() {
            "inline" | "notes" | "slash" => Self::Inline,
            "query" | "ql" | "omni" | "omnibox" => Self::Query,
            _ => Self::Script,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IntelliSenseItem {
    pub label: String,
    pub insert_text: String,
    pub detail: String,
    pub kind: &'static str,
    pub style_name: Option<String>,
    pub replace_start: usize,
    pub replace_end: usize,
    pub caret_offset: usize,
    pub chain: bool,
}

impl IntelliSenseItem {
    fn new(
        label: impl Into<String>,
        insert_text: impl Into<String>,
        detail: impl Into<String>,
        kind: &'static str,
        replace_start: usize,
        replace_end: usize,
    ) -> Self {
        let insert_text = insert_text.into();
        let caret_offset = smart_caret_after_insert(replace_start, &insert_text);
        let chain = default_chain_for_insert(&insert_text);
        Self {
            label: label.into(),
            insert_text,
            detail: detail.into(),
            kind,
            style_name: None,
            replace_start,
            replace_end,
            caret_offset,
            chain,
        }
    }

    fn with_caret_back(mut self, back_utf16: usize) -> Self {
        self.caret_offset = self
            .replace_start
            .saturating_add(self.insert_text.encode_utf16().count())
            .saturating_sub(back_utf16);
        self
    }

    fn with_caret_offset(mut self, caret_offset: usize) -> Self {
        self.caret_offset = caret_offset;
        self
    }

    fn with_chain(mut self, chain: bool) -> Self {
        self.chain = chain;
        self
    }

    fn with_style(mut self, style: impl Into<String>) -> Self {
        self.style_name = Some(style.into());
        self
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IntelliSenseResult {
    pub context: &'static str,
    pub label: String,
    pub items: Vec<IntelliSenseItem>,
    pub search_query: Option<String>,
}

impl IntelliSenseResult {
    pub fn empty() -> Self {
        Self {
            context: "none",
            label: String::new(),
            items: Vec::new(),
            search_query: None,
        }
    }

    pub fn to_json(&self) -> String {
        let mut out = String::with_capacity(self.items.len() * 128 + 64);
        out.push_str("{\"context\":");
        push_json_escaped(&mut out, self.context);
        out.push_str(",\"label\":");
        push_json_escaped(&mut out, &self.label);
        if let Some(ref sq) = self.search_query {
            out.push_str(",\"searchQuery\":");
            push_json_escaped(&mut out, sq);
        }
        out.push_str(",\"items\":[");
        for (i, item) in self.items.iter().enumerate() {
            if i > 0 {
                out.push(',');
            }
            out.push_str("{\"label\":");
            push_json_escaped(&mut out, &item.label);
            out.push_str(",\"insertText\":");
            push_json_escaped(&mut out, &item.insert_text);
            out.push_str(",\"detail\":");
            push_json_escaped(&mut out, &item.detail);
            out.push_str(",\"kind\":");
            push_json_escaped(&mut out, item.kind);
            if let Some(ref st) = item.style_name {
                out.push_str(",\"styleName\":");
                push_json_escaped(&mut out, st);
            }
            out.push_str(",\"replaceStart\":");
            push_json_usize(&mut out, item.replace_start);
            out.push_str(",\"replaceEnd\":");
            push_json_usize(&mut out, item.replace_end);
            out.push_str(",\"caretOffset\":");
            push_json_usize(&mut out, item.caret_offset);
            out.push_str(",\"chain\":");
            out.push_str(if item.chain { "true" } else { "false" });
            out.push('}');
        }
        out.push_str("]}");
        out
    }
}

#[derive(Debug, Clone, Default)]
pub struct ProviderSection {
    pub ref_str: String,
    pub title: String,
}

#[derive(Debug, Clone, Default)]
pub struct ProviderXref {
    pub ref_str: String,
    pub votes: i64,
    pub source: String,
}

#[derive(Debug, Clone, Default)]
pub struct ProviderStrongs {
    pub code: String,
    pub lemma: String,
    pub translit: String,
    pub gloss: String,
}

#[derive(Debug, Clone, Default)]
pub struct ProviderEntity {
    pub name: String,
    pub kind: String,
    pub description: String,
}

#[derive(Debug, Clone, Default)]
pub struct ProviderTag {
    pub tag: String,
    pub count: usize,
}

#[derive(Debug, Clone, Default)]
pub struct ProviderSearchHit {
    pub ref_str: String,
    pub text: String,
}

#[derive(Debug, Clone, Default)]
pub struct IntelliSenseProvider {
    pub active_translation: String,
    pub verse_text: Option<String>,
    pub verse_texts: HashMap<String, String>,
    pub loaded_chapters: Vec<String>,
    pub sections: Vec<ProviderSection>,
    pub key_verses: HashMap<String, String>,
    pub xrefs: Vec<ProviderXref>,
    pub topics: Vec<String>,
    pub canonical_topics: Vec<String>,
    pub strongs: Vec<ProviderStrongs>,
    pub entities: Vec<ProviderEntity>,
    pub plans: Vec<String>,
    pub tags: Vec<ProviderTag>,
    pub actors: Vec<String>,
    pub chains: Vec<String>,
    pub dates: Vec<String>,
    pub search_hits: Vec<ProviderSearchHit>,
}

#[derive(Debug, Clone)]
pub struct IntelliSenseRequest {
    pub mode: IntelliSenseMode,
    pub text: String,
    pub cursor_utf16: usize,
    pub manual: bool,
    pub scope: Option<String>,
    pub verse_ref: Option<String>,
    pub current_chapter: Option<String>,
    pub today_iso: String,
    pub active_actor: String,
    pub source: Option<String>,
    pub provider: IntelliSenseProvider,
}

impl Default for IntelliSenseRequest {
    fn default() -> Self {
        Self {
            mode: IntelliSenseMode::Script,
            text: String::new(),
            cursor_utf16: 0,
            manual: false,
            scope: None,
            verse_ref: None,
            current_chapter: None,
            today_iso: "2026-12-18".to_string(),
            active_actor: "human:reader".to_string(),
            source: None,
            provider: IntelliSenseProvider::default(),
        }
    }
}

const MARK_STYLES: &[(&str, &str)] = &[
    ("gold", "Gold highlight"),
    ("blue", "Blue highlight"),
    ("green", "Green highlight"),
    ("pink", "Pink highlight"),
    ("purple", "Purple highlight"),
    ("orange", "Orange highlight"),
    ("underline", "Underline mark"),
];

const XREF_RELS: &[&str] = &["quotes", "alludes", "fulfills", "parallel", "contrasts"];

const TRANSLATION_CODES: &[(&str, &str)] = &[
    ("BSB", "Berean Standard Bible"),
    ("KJV", "King James Version"),
    ("ESV", "English Standard Version"),
    ("NIV", "New International Version"),
    ("NASB", "New American Standard Bible"),
    ("NLT", "New Living Translation"),
    ("CSB", "Christian Standard Bible"),
];

const V11N_SCHEMES: &[(&str, &str)] = &[
    ("eng", "Canonical Paratext eng (all 85 books)"),
];

const DEFAULT_TAGS: &[&str] = &[
    "#overview",
    "#grace",
    "#covenant",
    "#gospel",
    "#spirit",
    "#promise",
];

const POPULAR_BOOKS: &[&str] = &["GEN", "PSA", "ISA", "MAT", "JHN", "ROM", "EPH", "HEB", "REV"];

const HAS_VALUES: &[(&str, &str)] = &[
    ("note", "passages with a margin note"),
    ("question", "notes or passages with a study question (?)"),
    ("mark", "passages with a highlight"),
    ("xref", "passages with a cross-reference"),
    ("read", "passages you actually read"),
    ("ai", "passages with an AI suggestion"),
    ("unverified", "passages with unverified AI artifacts"),
    ("backlink", "passages linked from another passage"),
    ("chain", "passages in a chain"),
    ("tag", "artifacts or passages carrying a #tag"),
    ("quote", "phrase-quoted highlights"),
    ("plan", "reads belonging to a reading plan"),
    ("date", "artifacts carrying a date"),
    ("tr", "artifacts carrying a [tr <CODE>] tag"),
    ("any", "passages with any study artifact"),
];

const HAS_NEGATED_VALUES: &[(&str, &str)] = &[
    ("read", "passages not yet read"),
    ("note", "passages without a margin note"),
    ("question", "notes or passages without a study question (?)"),
    ("mark", "passages without a highlight"),
    ("xref", "passages without a cross-reference"),
    ("tag", "untagged notes or marks"),
    ("quote", "whole-verse marks without a quoted phrase"),
    ("plan", "reads without a reading plan"),
    ("date", "undated artifacts"),
    ("tr", "artifacts without a translation tag"),
    ("ai", "passages without AI suggestions"),
    ("unverified", "passages without unverified AI artifacts"),
];

const NAMED_SCOPES: &[(&str, &str)] = &[
    ("OT", "Old Testament"),
    ("NT", "New Testament"),
    ("DC", "Deuterocanon (USFM 3.0)"),
    ("Deuterocanon", "Tobit–2 Maccabees & LXX additions"),
    ("Torah", "Genesis–Deuteronomy"),
    ("Wisdom", "Job–Song of Solomon"),
    ("Prophets", "Isaiah–Malachi"),
    ("Gospels", "Matthew–John"),
    ("Epistles", "Romans–Jude"),
];

const CANON_SECTIONS: &[&str] = &[
    "Torah",
    "Pentateuch",
    "History",
    "Wisdom",
    "Poetry",
    "Prophets",
    "Major Prophets",
    "Minor Prophets",
    "Gospels",
    "Acts",
    "Epistles",
    "Pauline Epistles",
    "General Epistles",
    "Apocalyptic",
    "Deuterocanon",
];

const ALL_QUERY_FIELDS: &[&str] = &[
    "ref",
    "testament",
    "section",
    "from",
    "to",
    "links",
    "scope",
    "has",
    "bidirectional",
    "text",
    "text[BSB]",
    "text[KJV]",
    "contains",
    "word",
    "strongs",
    "entity",
    "book",
    "by",
    "actor",
    "via",
    "verified",
    "trusted",
    "style",
    "tag",
    "rel",
    "plan",
    "tr",
    "date",
    "kind",
    "file",
];

fn smart_caret_after_insert(replace_start: usize, insert_text: &str) -> usize {
    let len_u16 = insert_text.encode_utf16().count();
    if insert_text.ends_with("\"\"") {
        return replace_start + len_u16.saturating_sub(1);
    }
    if insert_text.ends_with("//i") {
        return replace_start + len_u16.saturating_sub(2);
    }
    if insert_text.ends_with("[[]]") {
        return replace_start + len_u16.saturating_sub(2);
    }
    replace_start + len_u16
}

fn default_chain_for_insert(ins: &str) -> bool {
    if ins == "@"
        || ins.ends_with('.')
        || ins.ends_with('#')
        || ins.ends_with('[')
        || ins.ends_with("[[")
        || ins.contains("[[]]")
        || ins.ends_with("\n  ")
        || ins.ends_with("human:")
        || ins.ends_with("ai:")
    {
        return true;
    }
    if ins.ends_with(' ')
        && !ins.ends_with("\"\" ")
        && !ins.ends_with("] ")
        && !ins.ends_with("]] ")
    {
        return true;
    }
    if ins.ends_with('"') && !ins.ends_with("\"\"") {
        return true;
    }
    false
}

fn utf16_to_byte(s: &str, cursor_utf16: usize) -> (usize, usize) {
    let mut u16_pos = 0usize;
    for (byte_idx, ch) in s.char_indices() {
        if u16_pos >= cursor_utf16 {
            return (byte_idx, u16_pos);
        }
        u16_pos += ch.len_utf16();
    }
    (s.len(), u16_pos)
}

fn byte_to_utf16(s: &str, byte_idx: usize) -> usize {
    let clamped = byte_idx.min(s.len());
    s[..clamped].encode_utf16().count()
}

fn primary_english_gloss(gloss: &str) -> &str {
    gloss.split(',').next().map(str::trim).filter(|s| !s.is_empty()).unwrap_or(gloss)
}

fn truncate_text(text: &str, max_len: usize) -> String {
    let clean: String = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let chars: Vec<char> = clean.chars().collect();
    if chars.len() <= max_len {
        return clean;
    }
    let cut: String = chars[..max_len.saturating_sub(1)].iter().collect();
    let trimmed = if let Some(sp) = cut.rfind(' ') {
        if sp > max_len / 2 {
            &cut[..sp]
        } else {
            &cut
        }
    } else {
        &cut
    };
    let clean_end = trimmed.trim_end_matches(|c: char| matches!(c, ',' | ';' | ':' | ' '));
    format!("{}…", clean_end)
}

fn matches_prefix(candidate: &str, partial: &str) -> bool {
    if partial.is_empty() {
        return true;
    }
    candidate
        .to_ascii_lowercase()
        .starts_with(&partial.to_ascii_lowercase())
}

fn collect_document_tags(source: &str) -> Vec<String> {
    let mut out = Vec::new();
    let bytes = source.as_bytes();
    let mut i = 0;
    let mut in_quote = false;
    while i < bytes.len() {
        let b = bytes[i];
        if b == b'"' && (i == 0 || bytes[i - 1] != b'\\') {
            in_quote = !in_quote;
            i += 1;
            continue;
        }
        if b == b'#' && !in_quote {
            let start = i;
            i += 1;
            while i < bytes.len()
                && (bytes[i].is_ascii_alphanumeric() || bytes[i] == b'_' || bytes[i] == b'-')
            {
                i += 1;
            }
            if i > start + 1 {
                let tag = &source[start..i];
                if !out.iter().any(|t: &String| t.eq_ignore_ascii_case(tag)) {
                    out.push(tag.to_string());
                }
            }
            continue;
        }
        i += 1;
    }
    out
}

fn collect_document_actors(source: &str) -> Vec<String> {
    let mut out = Vec::new();
    for line in source.lines() {
        let trimmed = crate::parser::strip_comment(line).trim();
        if let Some(rest) = trimmed.strip_prefix("by ") {
            let decoded = crate::parser::decode_actor_wire_full(rest);
            if let Some((kind, _)) = crate::parser::parse_actor(&decoded) {
                if matches!(
                    kind,
                    crate::parser::ActorKind::Human
                        | crate::parser::ActorKind::Ai
                        | crate::parser::ActorKind::Source
                        | crate::parser::ActorKind::Group
                ) {
                    let formatted = crate::parser::format_actor(&decoded).into_owned();
                    if !out.iter().any(|a| a == &formatted) {
                        out.push(formatted);
                    }
                }
            }
        }
    }
    out
}

fn collect_document_chains(source: &str) -> Vec<String> {
    let mut out = Vec::new();
    for line in source.lines() {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("chain ") {
            let rest = rest.trim_start();
            if let Some(after_q) = rest.strip_prefix('"') {
                if let Some(end_q) = after_q.find('"') {
                    let name = after_q[..end_q].trim();
                    if !name.is_empty() && !out.iter().any(|c| c == name) {
                        out.push(name.to_string());
                    }
                }
            }
        }
    }
    out
}

fn collect_document_plans(source: &str) -> Vec<String> {
    let mut out = Vec::new();
    for line in source.lines() {
        let mut rest = line;
        while let Some(pos) = rest.find("plan \"") {
            let after = &rest[pos + 6..];
            if let Some(end_q) = after.find('"') {
                let name = after[..end_q].trim();
                if !name.is_empty() && !out.iter().any(|p| p == name) {
                    out.push(name.to_string());
                }
                rest = &after[end_q + 1..];
            } else {
                break;
            }
        }
    }
    out
}

#[derive(Debug, Clone, Default)]
struct BlockContext {
    active_anchor: Option<String>,
    in_rule_block: bool,
    in_chain_block: bool,
    seen_body: bool,
    open_note_indent: Option<usize>,
    draft_fence: Option<(usize, usize)>,
}

fn scan_block_context(before_line: &str) -> BlockContext {
    let mut ctx = BlockContext::default();
    for line in before_line.lines() {
        if let Some((open_indent, min_colons)) = ctx.draft_fence {
            if crate::parser::is_draft_fence_close_with(line, open_indent, min_colons) {
                ctx.draft_fence = None;
            }
            continue;
        }
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let indent = line.len() - line.trim_start().len();
        if let Some(ni) = ctx.open_note_indent {
            if indent > ni {
                continue;
            }
            ctx.open_note_indent = None;
        }
        if let Some((open_indent, colons, _)) = crate::parser::draft_fence_open(line) {
            ctx.seen_body = true;
            ctx.active_anchor = None;
            ctx.in_rule_block = false;
            ctx.in_chain_block = false;
            ctx.open_note_indent = None;
            ctx.draft_fence = Some((open_indent, colons));
            continue;
        }
        if trimmed.starts_with("//") {
            continue;
        }
        if let Some(rest) = trimmed.strip_prefix('@') {
            ctx.seen_body = true;
            ctx.in_rule_block = false;
            ctx.in_chain_block = false;
            let raw_ref = rest.split(" #").next().unwrap_or(rest).trim();
            ctx.active_anchor = parse_ref(raw_ref)
                .map(|p| p.canonical)
                .or_else(|| rest.split_whitespace().next().filter(|s| !s.is_empty()).map(str::to_string));
        } else if indent == 0 {
            if trimmed.starts_with("rule ") || trimmed == "rule" {
                ctx.seen_body = true;
                ctx.active_anchor = None;
                ctx.in_rule_block = true;
                ctx.in_chain_block = false;
            } else if trimmed.starts_with("chain ") || trimmed == "chain" {
                ctx.seen_body = true;
                ctx.active_anchor = None;
                ctx.in_rule_block = false;
                ctx.in_chain_block = true;
            }
        } else if trimmed == "note:" || trimmed.starts_with("note: ") {
            ctx.open_note_indent = Some(indent);
        }
    }
    ctx
}

fn scan_delimiters(line_prefix: &str) -> (bool, Option<usize>) {
    let bytes = line_prefix.as_bytes();
    let mut in_quote = false;
    let mut open_bracket: Option<usize> = None;
    let mut i = 0;
    while i < bytes.len() {
        let b = bytes[i];
        if in_quote {
            if b == b'\\' {
                i += 2;
                continue;
            }
            if b == b'"' {
                in_quote = false;
            }
        } else {
            match b {
                b'"' => in_quote = true,
                b'[' => open_bracket = Some(i),
                b']' => open_bracket = None,
                _ => {}
            }
        }
        i += 1;
    }
    (in_quote, open_bracket)
}

fn partial_word_bounds(
    line_prefix: &str,
    line_start_utf16: usize,
    cursor_utf16: usize,
) -> (&str, usize, usize) {
    let mut start = line_prefix.len();
    let bytes = line_prefix.as_bytes();
    while start > 0 {
        let b = bytes[start - 1];
        if b.is_ascii_whitespace() || b == b'[' || b == b',' || b == b']' || b == b'(' {
            break;
        }
        start -= 1;
    }
    let word = &line_prefix[start..];
    let start_u16 = line_start_utf16 + byte_to_utf16(line_prefix, start);
    (word, start_u16, cursor_utf16)
}

fn find_first_unquoted_byte(s: &str, needle: u8) -> Option<usize> {
    let bytes = s.as_bytes();
    let mut in_quote = false;
    let mut i = 0;
    while i < bytes.len() {
        let b = bytes[i];
        if in_quote {
            if b == b'\\' {
                i += 2;
                continue;
            }
            if b == b'"' {
                in_quote = false;
            }
        } else if b == b'"' {
            in_quote = true;
        } else if b == needle {
            return Some(i);
        }
        i += 1;
    }
    None
}

fn scan_full_line_brackets(s: &str) -> (bool, Option<usize>, Option<usize>) {
    let bytes = s.as_bytes();
    let mut in_quote = false;
    let mut last_open: Option<usize> = None;
    let mut last_close: Option<usize> = None;
    let mut i = 0;
    while i < bytes.len() {
        let b = bytes[i];
        if in_quote {
            if b == b'\\' {
                i += 2;
                continue;
            }
            if b == b'"' {
                in_quote = false;
            }
        } else {
            match b {
                b'"' => in_quote = true,
                b'[' => {
                    last_open = Some(i);
                    last_close = None;
                }
                b']' if last_open.is_some() => {
                    last_close = Some(i);
                }
                _ => {}
            }
        }
        i += 1;
    }
    (in_quote, last_open, last_close)
}

fn today_chip_for_line(
    full_line: &str,
    line_start_utf16: usize,
    today: &str,
) -> Option<IntelliSenseItem> {
    let trimmed_end = full_line.trim_end().len();
    let line_trimmed = &full_line[..trimmed_end];
    let trimmed = line_trimmed.trim_start();
    if trimmed.is_empty()
        || trimmed.starts_with("//")
        || trimmed.starts_with('@')
        || trimmed.starts_with("title ")
        || trimmed.starts_with("v11n ")
        || trimmed.starts_with("by ")
    {
        return None;
    }

    let first_tok = trimmed.split_whitespace().next().unwrap_or("");

    if first_tok == "date" {
        if trimmed.contains(today) {
            return None;
        }
        let end_u16 = line_start_utf16 + byte_to_utf16(full_line, trimmed_end);
        let date_kw_start = full_line.find("date").unwrap_or(0);
        let after_kw = date_kw_start + 4;
        if trimmed == "date" {
            let need_space = !full_line[after_kw..].starts_with(' ');
            let ins_pos = if need_space {
                end_u16
            } else {
                line_start_utf16 + byte_to_utf16(full_line, after_kw + 1)
            };
            return Some(
                IntelliSenseItem::new(
                    "today",
                    if need_space { format!(" {}", today) } else { today.to_string() },
                    format!("Set date to {}", today),
                    "value",
                    ins_pos,
                    ins_pos,
                )
                .with_chain(false),
            );
        }
        let val_start_byte = full_line[after_kw..]
            .find(|c: char| !c.is_whitespace())
            .map(|o| after_kw + o)
            .unwrap_or(trimmed_end);
        let start_u16 = line_start_utf16 + byte_to_utf16(full_line, val_start_byte);
        return Some(
            IntelliSenseItem::new(
                "today",
                today,
                format!("Update date to {}", today),
                "value",
                start_u16,
                end_u16,
            )
            .with_chain(false),
        );
    }

    if first_tok == "read" {
        if line_trimmed.contains(today) {
            return None;
        }
        let bracket_pos = find_first_unquoted_byte(line_trimmed, b'[');
        let date_zone = match bracket_pos {
            Some(pos) => line_trimmed[..pos].trim_end(),
            None => line_trimmed,
        };
        let insert_u16 = line_start_utf16 + byte_to_utf16(full_line, date_zone.len());
        let after_read = date_zone.trim_start().strip_prefix("read").unwrap_or("").trim();
        let has_existing_date = after_read
            .split(|c: char| c.is_whitespace() || c == ',')
            .any(|t| t.as_bytes().first().is_some_and(|b| b.is_ascii_digit()));
        let insert = if has_existing_date {
            format!(", {}", today)
        } else {
            format!(" {}", today)
        };
        return Some(
            IntelliSenseItem::new(
                "today",
                insert,
                format!("Add {} to read log", today),
                "value",
                insert_u16,
                insert_u16,
            )
            .with_chain(false),
        );
    }

    if !matches!(first_tok, "mark" | "note" | "note:" | "xref" | "chain" | "rule") {
        return None;
    }
    if trimmed == first_tok && first_tok != "note:" {
        return None;
    }

    let (in_quote, last_open, last_close) = scan_full_line_brackets(line_trimmed);
    if in_quote {
        return None;
    }

    if let Some(open_idx) = last_open {
        let meta_end = last_close.unwrap_or(trimmed_end);
        let inside = &line_trimmed[open_idx + 1..meta_end];
        let has_date = inside.split(',').any(|seg| {
            seg.trim().split_whitespace().next().unwrap_or("") == "date"
        });
        if has_date {
            return None;
        }
        if let Some(close_idx) = last_close {
            let close_u16 = line_start_utf16 + byte_to_utf16(full_line, close_idx);
            let insert = if inside.trim().is_empty() {
                format!("date {}]", today)
            } else {
                format!(", date {}]", today)
            };
            return Some(
                IntelliSenseItem::new(
                    "today",
                    insert,
                    format!("Add [date {}] to line", today),
                    "value",
                    close_u16,
                    close_u16 + 1,
                )
                .with_chain(false),
            );
        } else {
            let end_u16 = line_start_utf16 + byte_to_utf16(full_line, trimmed_end);
            let trimmed_in = inside.trim();
            let insert = if trimmed_in.is_empty() {
                format!("date {}]", today)
            } else if trimmed_in.ends_with(',') {
                format!(" date {}]", today)
            } else {
                format!(", date {}]", today)
            };
            return Some(
                IntelliSenseItem::new(
                    "today",
                    insert,
                    format!("Add date {} and close bracket", today),
                    "value",
                    end_u16,
                    end_u16,
                )
                .with_chain(false),
            );
        }
    }

    let end_u16 = line_start_utf16 + byte_to_utf16(full_line, trimmed_end);
    Some(
        IntelliSenseItem::new(
            "today",
            format!(" [date {}]", today),
            format!("Add [date {}] to line", today),
            "value",
            end_u16,
            end_u16,
        )
        .with_chain(false),
    )
}

fn suffix_blocks_auto_complete(text: &str, cursor_utf16: usize) -> bool {
    let (cursor_byte, _) = utf16_to_byte(text, cursor_utf16);
    match text[cursor_byte..].chars().next() {
        None => false,
        Some(c) if c.is_whitespace() || matches!(c, ']' | ')' | '"' | ',' | ';') => false,
        Some(_) => true,
    }
}

pub fn complete_leaf(req: &IntelliSenseRequest) -> IntelliSenseResult {
    if !req.manual && suffix_blocks_auto_complete(&req.text, req.cursor_utf16) {
        return IntelliSenseResult::empty();
    }
    match req.mode {
        IntelliSenseMode::Script => complete_script_mode(req),
        IntelliSenseMode::Inline => complete_inline_mode(req),
        IntelliSenseMode::Query => complete_query_mode(req),
    }
}
