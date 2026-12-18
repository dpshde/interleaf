use crate::json::{parse_json, push_json_escaped, push_json_usize, JsonVal};
use crate::refs::{
    expand_ref_to_verses, human_ref_label, lookup_book, parse_ref, ref_in_scope, ParsedRef, BOOKS,
};
use crate::v11n_eng::eng_max_verse;
use std::collections::{HashMap, HashSet};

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
}

impl IntelliSenseResult {
    pub fn empty() -> Self {
        Self {
            context: "none",
            label: String::new(),
            items: Vec::new(),
        }
    }

    pub fn to_json(&self) -> String {
        let mut out = String::with_capacity(self.items.len() * 128 + 64);
        out.push_str("{\"context\":");
        push_json_escaped(&mut out, self.context);
        out.push_str(",\"label\":");
        push_json_escaped(&mut out, &self.label);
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
    "quote",
    "strongs",
    "entity",
    "book",
    "by",
    "actor",
    "verified",
    "trusted",
    "status",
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
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("by ") {
            if let Some(actor) = rest.split_whitespace().next() {
                if (actor.starts_with("human:")
                    || actor.starts_with("ai:")
                    || actor.starts_with("source:"))
                    && !out.iter().any(|a| a == actor)
                {
                    out.push(actor.to_string());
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
}

fn scan_block_context(before_line: &str) -> BlockContext {
    let mut ctx = BlockContext::default();
    for line in before_line.lines() {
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

/// Common lowercase English words that collide with Bible book aliases (e.g. `is` -> ISA,
/// `am` -> AMO, `mark` -> MRK, `job` -> JOB). In prose contexts we skip these unless the
/// word is capitalized (`Is 53`, `Mark 1`) or explicitly includes a verse separator (`is 53:5`).
const AMBIGUOUS_PROSE_BOOK_WORDS: &[&str] = &[
    "is", "am", "re", "le", "nu", "ru", "so", "no", "to", "in", "on", "of", "or",
    "as", "at", "by", "do", "go", "he", "me", "my", "up", "us", "we", "be", "an",
    "it", "mark", "job", "acts", "song", "kings", "judges", "numbers", "wisdom",
    "bar", "man", "bel", "sus",
];

/// Detects a trailing grab-bcv Scripture reference (with a chapter number) at the end of prose
/// text before the cursor (e.g. `Echoes Mat 6:33`, `See 1 Cor 13:4-7`, `- Compare Haggai 1`).
/// Returns `(byte_start_offset, ParsedRef)`. Skips text already inside `@`, `[[...`, `->`, `<->`,
/// or ambiguous lowercase English stopwords without `:` / `.`.
fn detect_trailing_grab_bcv(text: &str) -> Option<(usize, ParsedRef)> {
    let bytes = text.as_bytes();
    if bytes.is_empty() || !bytes[bytes.len() - 1].is_ascii_digit() {
        return None;
    }
    if let Some(wl) = text.rfind("[[") {
        if !text[wl + 2..].contains("]]") {
            return None;
        }
    }

    let mut starts: Vec<usize> = Vec::new();
    for i in 0..bytes.len() {
        if !text.is_char_boundary(i) {
            continue;
        }
        if !bytes[i].is_ascii_alphanumeric() {
            continue;
        }
        let is_start = i == 0
            || matches!(
                bytes[i - 1],
                b' ' | b'\t' | b'"' | b'\'' | b'(' | b',' | b';' | b'/'
            );
        if is_start {
            starts.push(i);
        }
    }

    let from = starts.len().saturating_sub(6);
    for &start in &starts[from..] {
        let prefix = &text[..start];
        if prefix.ends_with('@') || prefix.ends_with("[[") {
            continue;
        }
        let prefix_trim = prefix.trim_end();
        if prefix_trim.ends_with("->") || prefix_trim.ends_with("<->") {
            continue;
        }

        let cand = &text[start..];
        if cand.contains('[')
            || cand.contains(']')
            || cand.contains('@')
            || cand.contains('"')
            || cand.contains("->")
        {
            continue;
        }
        if !cand.bytes().any(|b| b.is_ascii_alphabetic()) {
            continue;
        }

        let Some(parsed) = parse_ref(cand) else {
            continue;
        };
        if parsed.chapter.is_none() {
            continue;
        }

        // Guard against lowercase English stopwords/nouns like "This is 1" or "I am 2"
        let first_word_end = cand
            .find(|c: char| !c.is_ascii_alphabetic())
            .unwrap_or(cand.len());
        let first_word = &cand[..first_word_end];
        if !first_word.is_empty()
            && first_word.bytes().all(|b| b.is_ascii_lowercase())
            && AMBIGUOUS_PROSE_BOOK_WORDS.contains(&first_word)
            && !cand.contains(':')
            && !cand.contains('.')
        {
            continue;
        }

        return Some((start, parsed));
    }
    None
}

/// Splits a leading grab-bcv Scripture reference (with chapter number) followed by free text,
/// a highlight style, `read`, a rel word, or `->`/`<->`.
/// Examples:
///   `"Haggai 1 God calls them to rebuild"` -> `Some((HAG.1, "God calls them to rebuild"))`
///   `"Rom 8:1 - No condemnation"` -> `Some((ROM.8.1, "No condemnation"))`
///   `"Rom 8:1 -> Gal 5:16"` -> `Some((ROM.8.1, "-> Gal 5:16"))`
fn split_leading_grab_bcv(trimmed: &str, prose_guard: bool) -> Option<(ParsedRef, &str)> {
    let bytes = trimmed.as_bytes();
    if bytes.is_empty() {
        return None;
    }

    // Collect candidate split points (end indices of 1..=6 leading tokens)
    let mut ends: Vec<usize> = Vec::new();
    let mut i = 0;
    while i < bytes.len() && ends.len() < 7 {
        while i < bytes.len() && !bytes[i].is_ascii_whitespace() {
            // Also allow `:` followed by space (e.g. `Rom 8:1: text`)
            if bytes[i] == b':' && i + 1 < bytes.len() && bytes[i + 1].is_ascii_whitespace() {
                break;
            }
            i += 1;
        }
        if i > 0 && i < bytes.len() {
            ends.push(i);
        }
        if i < bytes.len() && bytes[i] == b':' {
            i += 1;
        }
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
    }

    // Try longest prefix first so `1 Cor 13:4-7` wins over `1 Cor 13`
    for &end in ends.iter().rev() {
        let head = trimmed[..end].trim_end_matches(|c: char| matches!(c, ':' | ',' | ';' | '—' | '–'));
        if head.is_empty() || !head.bytes().any(|b| b.is_ascii_alphabetic()) {
            continue;
        }
        if !head.as_bytes().last().is_some_and(|b| b.is_ascii_digit()) {
            continue;
        }
        let raw_rest = trimmed[end..].trim_start();
        if raw_rest.is_empty() {
            continue;
        }
        // Do not split `Rom 8` from `:1`
        if raw_rest.starts_with(':')
            && raw_rest.as_bytes().get(1).is_some_and(|b| b.is_ascii_digit())
        {
            continue;
        }
        let Some(parsed) = parse_ref(head) else {
            continue;
        };
        if parsed.chapter.is_none() {
            continue;
        }
        if prose_guard {
            let fw_end = head
                .find(|c: char| !c.is_ascii_alphabetic())
                .unwrap_or(head.len());
            let fw = &head[..fw_end];
            if !fw.is_empty()
                && fw.bytes().all(|b| b.is_ascii_lowercase())
                && AMBIGUOUS_PROSE_BOOK_WORDS.contains(&fw)
                && !head.contains(':')
                && !head.contains('.')
            {
                continue;
            }
        }
        // Preserve `->` / `<->` arrows verbatim; strip single prose separators (`:`, `-`, `—`, `–`)
        let clean_rest = if raw_rest.starts_with("->") || raw_rest.starts_with("<->") {
            raw_rest
        } else {
            let stripped = raw_rest
                .strip_prefix(':')
                .or_else(|| raw_rest.strip_prefix('—'))
                .or_else(|| raw_rest.strip_prefix('–'))
                .or_else(|| {
                    raw_rest
                        .strip_prefix('-')
                        .filter(|after| after.starts_with(' ') || after.starts_with('\t'))
                })
                .unwrap_or(raw_rest);
            stripped.trim_start()
        };
        if clean_rest.is_empty() {
            continue;
        }
        return Some((parsed, clean_rest));
    }
    None
}

/// Splits trailing `#tag` tokens from free text so generated `note: #tag` is canonical `.leaf`.
fn split_trailing_tags(text: &str) -> (String, String) {
    let mut parts: Vec<&str> = text.split_whitespace().collect();
    let mut tags: Vec<&str> = Vec::new();
    while let Some(&last) = parts.last() {
        if last.len() >= 2
            && last.starts_with('#')
            && last[1..]
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
        {
            tags.push(parts.pop().unwrap());
        } else {
            break;
        }
    }
    tags.reverse();
    let body = if parts.is_empty() {
        text.trim().to_string()
    } else {
        parts.join(" ")
    };
    let tag_suffix = if tags.is_empty() {
        String::new()
    } else {
        format!(" {}", tags.join(" "))
    };
    (body, tag_suffix)
}

/// Formats a prose note body, swapping a trailing grab-bcv ref (e.g. `Echoes Mat 6:33`) to `[[REF]]`.
fn format_prose_with_inline_ref(text: &str) -> (String, Option<ParsedRef>) {
    if let Some((start_byte, parsed)) = detect_trailing_grab_bcv(text) {
        let mut out = String::with_capacity(text.len() + 8);
        out.push_str(&text[..start_byte]);
        out.push_str("[[");
        out.push_str(&parsed.canonical);
        out.push_str("]]");
        return (out, Some(parsed));
    }
    (text.to_string(), None)
}

/// Builds an expandable Scripture quote IntelliSense item (`“<verse text>” ([[REF]]) `)
/// when the reference resolves to 1..=6 verses whose text is present in `provider.verse_texts`.
fn build_passage_quote_item(
    canonical: &str,
    replace_start_u16: usize,
    replace_end_u16: usize,
    provider: &IntelliSenseProvider,
    in_double_quote: bool,
) -> Option<IntelliSenseItem> {
    let verses = expand_ref_to_verses(canonical);
    if verses.is_empty() || verses.len() > 6 {
        return None;
    }
    let mut parts: Vec<&str> = Vec::with_capacity(verses.len());
    for v in &verses {
        if let Some(txt) = provider.verse_texts.get(v) {
            let t = txt.trim();
            if !t.is_empty() {
                parts.push(t);
            }
        }
    }
    // Require full verse coverage for ranges (or at least verse 1 if single verse)
    if parts.len() != verses.len() {
        return None;
    }
    let raw_quote = parts.join(" ");
    let clean_quote = if in_double_quote {
        raw_quote.replace('"', "'")
    } else {
        raw_quote
    };
    let human = human_ref_label(canonical);
    let tr = if provider.active_translation.is_empty() {
        "BSB"
    } else {
        provider.active_translation.as_str()
    };
    let insert = format!("“{}” ([[{}]]) ", clean_quote, canonical);
    let detail = format!("{} — \"{}\"", tr, truncate_text(&clean_quote, 44));
    Some(
        IntelliSenseItem::new(
            format!("Quote {}", human),
            insert,
            detail,
            "quote",
            replace_start_u16,
            replace_end_u16,
        )
        .with_chain(false),
    )
}

fn grab_bcv_wikilink_result(
    parsed: &ParsedRef,
    replace_start_u16: usize,
    cursor_u16: usize,
    provider: &IntelliSenseProvider,
    in_double_quote: bool,
) -> IntelliSenseResult {
    let human = human_ref_label(&parsed.canonical);
    let label = format!("[[{}]]", parsed.canonical);
    let insert = format!("[[{}]] ", parsed.canonical);
    let mut items = vec![IntelliSenseItem::new(
        label,
        insert,
        format!("{} — swap to [[REF]] link", human),
        "ref",
        replace_start_u16,
        cursor_u16,
    )
    .with_chain(false)];
    if let Some(quote_item) =
        build_passage_quote_item(&parsed.canonical, replace_start_u16, cursor_u16, provider, in_double_quote)
    {
        items.push(quote_item);
    }
    IntelliSenseResult {
        context: "grab_bcv_link",
        label: format!("Inline link · {}", human),
        items,
    }
}

/// Appends an expandable `Quote <Ref>` item to wikilink (`[[...`) results when the typed ref
/// resolves to 1..=6 verses with available verse text, replacing from `[[` through any `]]`.
fn maybe_insert_wikilink_quote(
    items: &mut Vec<IntelliSenseItem>,
    after_wl: &str,
    wl_start_u16: usize,
    cursor_u16: usize,
    line_suffix: &str,
    provider: &IntelliSenseProvider,
    in_double_quote: bool,
) {
    let Some(parsed) = parse_ref(after_wl.trim()) else {
        return;
    };
    if parsed.verse_start.is_none() {
        return;
    }
    let rep_end = if line_suffix.starts_with("]] ") {
        cursor_u16 + 3
    } else if line_suffix.starts_with("]]") {
        cursor_u16 + 2
    } else {
        cursor_u16
    };
    if let Some(quote_item) =
        build_passage_quote_item(&parsed.canonical, wl_start_u16, rep_end, provider, in_double_quote)
    {
        let insert_at = if items.is_empty() { 0 } else { 1 };
        items.insert(insert_at, quote_item);
        items.truncate(8);
    }
}

fn grab_bcv_anchor_result(
    parsed: &ParsedRef,
    line_start_u16: usize,
    cursor_u16: usize,
    provider: &IntelliSenseProvider,
) -> IntelliSenseResult {
    let human = human_ref_label(&parsed.canonical);
    let mut items: Vec<IntelliSenseItem> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();

    seen.insert(parsed.canonical.clone());
    items.push(
        IntelliSenseItem::new(
            format!("@{}", parsed.canonical),
            format!("@{}\n  ", parsed.canonical),
            format!("{} — swap to @REF block", human),
            "sigil",
            line_start_u16,
            cursor_u16,
        )
        .with_chain(true),
    );

    if parsed.verse_start.is_none() {
        items.push(
            IntelliSenseItem::new(
                format!("@{}.", parsed.canonical),
                format!("@{}.", parsed.canonical),
                format!("Pin a verse in {}", human),
                "ref",
                line_start_u16,
                cursor_u16,
            )
            .with_chain(true),
        );

        let chap_dot = format!("{}.", parsed.canonical);
        for sec in &provider.sections {
            if sec.ref_str.starts_with(&chap_dot) && seen.insert(sec.ref_str.clone()) {
                items.push(
                    IntelliSenseItem::new(
                        format!("@{}", sec.ref_str),
                        format!("@{}\n  ", sec.ref_str),
                        format!("{} · {}", sec.title, human_ref_label(&sec.ref_str)),
                        "ref",
                        line_start_u16,
                        cursor_u16,
                    )
                    .with_chain(true),
                );
                if items.len() >= 6 {
                    break;
                }
            }
        }
        if let Some(key_v) = provider.key_verses.get(&parsed.canonical) {
            if seen.insert(key_v.clone()) && items.len() < 7 {
                let detail = match provider.verse_texts.get(key_v) {
                    Some(txt) => format!("Key verse · \"{}\"", truncate_text(txt, 38)),
                    None => format!("Key verse · {}", human_ref_label(key_v)),
                };
                items.push(
                    IntelliSenseItem::new(
                        format!("@{}", key_v),
                        format!("@{}\n  ", key_v),
                        detail,
                        "ref",
                        line_start_u16,
                        cursor_u16,
                    )
                    .with_chain(true),
                );
            }
        }
        let first_v = format!("{}.1", parsed.canonical);
        if seen.insert(first_v.clone()) && items.len() < 8 {
            let detail = match provider.verse_texts.get(&first_v) {
                Some(txt) => format!("\"{}\"", truncate_text(txt, 48)),
                None => format!("{} 1", human),
            };
            items.push(
                IntelliSenseItem::new(
                    format!("@{}", first_v),
                    format!("@{}\n  ", first_v),
                    detail,
                    "ref",
                    line_start_u16,
                    cursor_u16,
                )
                .with_chain(true),
            );
        }
    }

    IntelliSenseResult {
        context: "grab_bcv_anchor",
        label: format!("Passage anchor · {}", human),
        items,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum RefMode {
    Anchor,
    Xref,
    Chain,
    Scope,
    Wikilink,
}

fn matches_ref_filter(canonical: &str, q: &str) -> bool {
    if q.is_empty() {
        return true;
    }
    let low = q.trim().to_ascii_lowercase();
    if canonical.to_ascii_lowercase().starts_with(&low) {
        return true;
    }
    let label = human_ref_label(canonical).to_ascii_lowercase();
    if label.starts_with(&low) || label.contains(&low) {
        return true;
    }
    let code = canonical.split('.').next().unwrap_or("");
    if let Some(book) = lookup_book(code) {
        if book.aliases.iter().any(|a| a.starts_with(&low)) {
            return true;
        }
    }
    false
}

/// Splits `<book_prefix><sep><rest>` supporting aliases like `1 Cor`, `Song of Solomon`, `Rom`, `ROM`.
fn split_progressive_ref(trimmed: &str) -> Option<(&str, &str)> {
    // Find first digit that starts the chapter number (not leading 1/2/3 book ordinal)
    let bytes = trimmed.as_bytes();
    let mut i = 0;
    if i < bytes.len() && matches!(bytes[i], b'1' | b'2' | b'3') {
        let mut j = i + 1;
        while j < bytes.len() && bytes[j] == b' ' {
            j += 1;
        }
        if j < bytes.len() && bytes[j].is_ascii_alphabetic() {
            i = j;
        }
    }
    while i < bytes.len() && (bytes[i].is_ascii_alphabetic() || bytes[i] == b' ') {
        // Stop at space if followed by a digit (chapter) or dot
        if bytes[i] == b' ' {
            let mut k = i + 1;
            while k < bytes.len() && bytes[k] == b' ' {
                k += 1;
            }
            if k < bytes.len() && (bytes[k].is_ascii_digit() || bytes[k] == b'.') {
                return Some((trimmed[..i].trim(), trimmed[k..].trim_start_matches('.')));
            }
        }
        i += 1;
    }
    if i < bytes.len() && bytes[i] == b'.' {
        return Some((trimmed[..i].trim(), &trimmed[i + 1..]));
    }
    None
}

fn push_ref_item(
    items: &mut Vec<IntelliSenseItem>,
    seen: &mut HashSet<String>,
    mode: RefMode,
    replace_start: usize,
    cursor: usize,
    suffix: &str,
    line_suffix: &str,
    canonical: String,
    detail: String,
    chain_override: Option<bool>,
) {
    if !seen.insert(canonical.clone()) {
        return;
    }
    let (insert_text, rep_end, caret_opt) = if mode == RefMode::Wikilink {
        if line_suffix.starts_with("]] ") {
            let caret = replace_start + canonical.encode_utf16().count() + 3;
            (canonical.clone(), cursor, Some(caret))
        } else if line_suffix.starts_with("]]") {
            (format!("{}]] ", canonical), cursor + 2, None)
        } else {
            (format!("{}]] ", canonical), cursor, None)
        }
    } else {
        (format!("{}{}", canonical, suffix), cursor, None)
    };
    let mut item = IntelliSenseItem::new(
        canonical,
        insert_text,
        detail,
        "ref",
        replace_start,
        rep_end,
    )
    .with_chain(chain_override.unwrap_or(false));
    if let Some(c) = caret_opt {
        item = item.with_caret_offset(c);
    }
    items.push(item);
}

fn suggest_refs(
    raw_query: &str,
    replace_start: usize,
    cursor: usize,
    mode: RefMode,
    current_chapter: Option<&str>,
    provider: &IntelliSenseProvider,
    append_space: bool,
    line_suffix: &str,
) -> Vec<IntelliSenseItem> {
    let suffix = if append_space { " " } else { "" };
    let trimmed = raw_query.trim_start();
    let q = trimmed.to_ascii_lowercase();
    let mut items: Vec<IntelliSenseItem> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();

    macro_rules! add_ref {
        ($canon:expr, $detail:expr, $chain:expr) => {
            push_ref_item(
                &mut items,
                &mut seen,
                mode,
                replace_start,
                cursor,
                suffix,
                line_suffix,
                $canon,
                $detail,
                $chain,
            )
        };
    }

    // 1. Context-first TSK / OT-NT echo cross-references
    if matches!(mode, RefMode::Xref | RefMode::Chain | RefMode::Wikilink) {
        for x in &provider.xrefs {
            if !matches_ref_filter(&x.ref_str, &q) {
                continue;
            }
            let label = human_ref_label(&x.ref_str);
            let first_v = x.ref_str.split('-').next().unwrap_or(&x.ref_str);
            let src_tag = if x.source == "OT/NT echo" {
                "OT/NT echo".to_string()
            } else if x.votes > 0 {
                format!("TSK xref · {}", x.votes)
            } else if !x.source.is_empty() {
                x.source.clone()
            } else {
                "TSK xref".to_string()
            };
            let detail = match provider.verse_texts.get(first_v) {
                Some(txt) => format!("{} ({}) — \"{}\"", label, src_tag, truncate_text(txt, 34)),
                None => format!("{} · {}", label, src_tag),
            };
            add_ref!(x.ref_str.clone(), detail, Some(false));
            if items.len() >= 6 {
                break;
            }
        }
    }

    // 2. Empty `@` anchor inside a chapter -> pericope sections + key verse + current chapter
    if mode == RefMode::Anchor && q.is_empty() {
        if let Some(chap) = current_chapter.filter(|c| !c.is_empty()) {
            let chap_prefix = format!("{}.", chap);
            for sec in &provider.sections {
                if sec.ref_str.starts_with(&chap_prefix) || sec.ref_str == chap {
                    add_ref!(
                        sec.ref_str.clone(),
                        format!("{} · {}", sec.title, human_ref_label(&sec.ref_str)),
                        Some(false)
                    );
                }
            }
            if let Some(key_v) = provider.key_verses.get(chap) {
                let detail = match provider.verse_texts.get(key_v) {
                    Some(txt) => format!("Key verse · \"{}\"", truncate_text(txt, 40)),
                    None => format!("Key verse · {}", human_ref_label(key_v)),
                };
                add_ref!(key_v.clone(), detail, Some(false));
            }
            if !items.is_empty() {
                items.truncate(8);
                return items;
            }
            // Fallback when no pericope provider data is loaded
            add_ref!(chap.to_string(), format!("{} (current chapter)", human_ref_label(chap)), Some(false));
            add_ref!(format!("{}.1", chap), format!("{} 1", human_ref_label(chap)), Some(false));
        }
    }

    // 3. Progressive book / chapter / verse / range completion
    if let Some((book_part, rest)) = split_progressive_ref(trimmed) {
        if let Some(book) = lookup_book(book_part) {
            let rest_clean = rest.trim();
            // 3a. Verse range: `8.1-` or `8:1-1`
            if let Some((before_dash, end_pref)) = rest_clean.split_once('-') {
                let sep_pos = before_dash.find(['.', ':']);
                if let Some(sp) = sep_pos {
                    let ch_str = before_dash[..sp].trim();
                    let sv_str = before_dash[sp + 1..].trim();
                    let end_pref = end_pref.trim();
                    if let (Ok(ch), Ok(start_v)) = (ch_str.parse::<u16>(), sv_str.parse::<u16>()) {
                        if ch >= 1 && ch <= book.chapters {
                            let max_v = eng_max_verse(book.code, ch).unwrap_or(176);
                            if start_v >= 1 && start_v <= max_v {
                                let chap_key = format!("{}.{}", book.code, ch);
                                let start_prefix = format!("{}.{}-", chap_key, start_v);
                                for sec in &provider.sections {
                                    if let Some(end_s) = sec.ref_str.strip_prefix(&start_prefix) {
                                        if end_s.chars().all(|c| c.is_ascii_digit())
                                            && (end_pref.is_empty() || end_s.starts_with(end_pref))
                                        {
                                            add_ref!(
                                                sec.ref_str.clone(),
                                                format!("{} · {}", sec.title, human_ref_label(&sec.ref_str)),
                                                Some(false)
                                            );
                                        }
                                    }
                                }
                                for end_v in (start_v + 1)..=max_v {
                                    if items.len() >= 8 {
                                        break;
                                    }
                                    let es = end_v.to_string();
                                    if !end_pref.is_empty() && !es.starts_with(end_pref) {
                                        continue;
                                    }
                                    let canon = format!("{}.{}-{}", chap_key, start_v, end_v);
                                    let lbl = human_ref_label(&canon);
                                    add_ref!(canon, lbl, Some(false));
                                }
                                if !items.is_empty() {
                                    items.truncate(8);
                                    return items;
                                }
                            }
                        }
                    }
                }
            }

            // 3b. Verse in chapter: `8.`, `8.1`, `8:`, `8:1`
            if let Some(sp) = rest_clean.find(['.', ':']) {
                let ch_str = rest_clean[..sp].trim();
                let v_pref = rest_clean[sp + 1..].trim();
                if v_pref.chars().all(|c| c.is_ascii_digit()) {
                    if let Ok(ch) = ch_str.parse::<u16>() {
                        if ch >= 1 && ch <= book.chapters {
                            let chap_key = format!("{}.{}", book.code, ch);
                            let chap_dot = format!("{}.", chap_key);
                            let max_v = eng_max_verse(book.code, ch).unwrap_or(176);
                            for sec in &provider.sections {
                                if let Some(v_part) = sec.ref_str.strip_prefix(&chap_dot) {
                                    let sec_start = v_part.split('-').next().unwrap_or("");
                                    if v_pref.is_empty() || sec_start.starts_with(v_pref) {
                                        add_ref!(
                                            sec.ref_str.clone(),
                                            format!("{} · {}", sec.title, human_ref_label(&sec.ref_str)),
                                            Some(false)
                                        );
                                    }
                                    if items.len() >= 4 {
                                        break;
                                    }
                                }
                            }
                            for v in 1..=max_v {
                                if items.len() >= 8 {
                                    break;
                                }
                                let vs = v.to_string();
                                if !v_pref.is_empty() && !vs.starts_with(v_pref) {
                                    continue;
                                }
                                let canon = format!("{}.{}", chap_key, v);
                                let detail = match provider.verse_texts.get(&canon) {
                                    Some(txt) => format!("\"{}\"", truncate_text(txt, 48)),
                                    None => format!("{} (of {})", human_ref_label(&canon), max_v),
                                };
                                add_ref!(canon, detail, Some(false));
                            }
                            if !items.is_empty() {
                                items.truncate(8);
                                return items;
                            }
                        }
                    }
                }
            }

            // 3c. Chapter in book: `ROM.`, `ROM.8`, `Rom 8`, `Haggai 1`
            if rest_clean.chars().all(|c| c.is_ascii_digit()) {
                let ch_pref = rest_clean;
                if let Ok(exact_ch) = ch_pref.parse::<u16>() {
                    if exact_ch >= 1 && exact_ch <= book.chapters {
                        let chap_key = format!("{}.{}", book.code, exact_ch);
                        if mode == RefMode::Anchor {
                            let max_v = eng_max_verse(book.code, exact_ch).unwrap_or(0);
                            add_ref!(
                                chap_key.clone(),
                                format!("{} {} ({} vv.) · whole chapter", book.name, exact_ch, max_v),
                                Some(false)
                            );
                        }
                        let chap_dot = format!("{}.", chap_key);
                        for sec in &provider.sections {
                            if sec.ref_str.starts_with(&chap_dot) {
                                add_ref!(
                                    sec.ref_str.clone(),
                                    format!("{} · {}", sec.title, human_ref_label(&sec.ref_str)),
                                    Some(false)
                                );
                                if items.len() >= 4 {
                                    break;
                                }
                            }
                        }
                        if let Some(key_v) = provider.key_verses.get(&chap_key) {
                            let detail = match provider.verse_texts.get(key_v) {
                                Some(txt) => format!("Key verse · \"{}\"", truncate_text(txt, 38)),
                                None => format!("Key verse · {}", human_ref_label(key_v)),
                            };
                            add_ref!(key_v.clone(), detail, Some(false));
                        }
                        let first_canon = format!("{}.1", chap_key);
                        let first_detail = match provider.verse_texts.get(&first_canon) {
                            Some(txt) => format!("\"{}\"", truncate_text(txt, 48)),
                            None => format!("{} {}:1", book.name, exact_ch),
                        };
                        add_ref!(first_canon, first_detail, Some(false));
                    }
                }
                for ch in 1..=book.chapters {
                    if items.len() >= 8 {
                        break;
                    }
                    let cs = ch.to_string();
                    if !ch_pref.is_empty() && !cs.starts_with(ch_pref) {
                        continue;
                    }
                    let chap_key = format!("{}.{}", book.code, ch);
                    let max_v = eng_max_verse(book.code, ch).unwrap_or(0);
                    let canon = if mode == RefMode::Scope {
                        chap_key
                    } else {
                        format!("{}.1", chap_key)
                    };
                    add_ref!(canon, format!("{} ch. {} ({} vv.)", book.name, ch, max_v), Some(false));
                }
                if !items.is_empty() {
                    items.truncate(8);
                    return items;
                }
            }
        }
    }

    // 3d. Loaded chapters matching query
    for chap in &provider.loaded_chapters {
        if items.len() >= 8 {
            break;
        }
        let bk_code = chap.split('.').next().unwrap_or("");
        let ch_num = chap.split('.').nth(1).unwrap_or("");
        let book = lookup_book(bk_code);
        let hit = q.is_empty()
            || chap.to_ascii_lowercase().starts_with(&q)
            || book.is_some_and(|b| {
                b.name.to_ascii_lowercase().starts_with(&q)
                    || b.code.to_ascii_lowercase().starts_with(&q)
                    || b.aliases.iter().any(|a| a.starts_with(&q))
            });
        if !hit {
            continue;
        }
        if !q.is_empty() {
            let chap_dot = format!("{}.", chap);
            if let Some(sec) = provider.sections.iter().find(|s| s.ref_str.starts_with(&chap_dot)) {
                if items.len() < 7 {
                    add_ref!(
                        sec.ref_str.clone(),
                        format!("{} · {}", sec.title, human_ref_label(&sec.ref_str)),
                        Some(false)
                    );
                }
            }
        }
        let canon = if mode == RefMode::Scope {
            chap.clone()
        } else {
            format!("{}.1", chap)
        };
        add_ref!(
            canon,
            format!("{} ch. {}", book.map(|b| b.name).unwrap_or(chap), ch_num),
            Some(false)
        );
    }

    // 3e. All 85 canonical books matching code, name, or grab-bcv alias
    if !q.is_empty() {
        for b in BOOKS {
            if items.len() >= 8 {
                break;
            }
            let hit = b.code.to_ascii_lowercase().starts_with(&q)
                || b.name.to_ascii_lowercase().starts_with(&q)
                || b.aliases.iter().any(|a| a.starts_with(&q));
            if hit && !items.iter().any(|x| x.label.starts_with(&format!("{}.", b.code)) || x.label == b.code) {
                let canon = if mode == RefMode::Scope {
                    b.code.to_string()
                } else {
                    format!("{}.1.1", b.code)
                };
                add_ref!(
                    canon,
                    format!("{} ({} · {} ch.)", b.name, b.testament, b.chapters),
                    Some(false)
                );
            }
        }
    } else if items.is_empty() {
        for &code in POPULAR_BOOKS {
            if let Some(b) = lookup_book(code) {
                let canon = if mode == RefMode::Scope {
                    b.code.to_string()
                } else {
                    format!("{}.", b.code)
                };
                let chain = canon.ends_with('.');
                add_ref!(canon, b.name.to_string(), Some(chain));
            }
            if items.len() >= 8 {
                break;
            }
        }
    }

    items.truncate(8);
    items
}

fn suggest_tags(
    raw_prefix: &str,
    replace_start: usize,
    cursor: usize,
    current_ref: Option<&str>,
    doc_source: &str,
    provider: &IntelliSenseProvider,
    append_space: bool,
) -> Vec<IntelliSenseItem> {
    let clean_prefix = if raw_prefix.starts_with('#') {
        raw_prefix.to_ascii_lowercase()
    } else {
        format!("#{}", raw_prefix.to_ascii_lowercase())
    };
    let bare = &clean_prefix[1..];
    let suffix = if append_space { " " } else { "" };
    let mut seen = HashSet::new();
    let mut prefix_hits = Vec::new();
    let mut contains_hits = Vec::new();

    let mut push_tag = |tag: String, detail: String| {
        let low = tag.to_ascii_lowercase();
        if !seen.insert(low.clone()) {
            return;
        }
        if !bare.is_empty() && !low.contains(bare) {
            return;
        }
        let item = IntelliSenseItem::new(
            tag.clone(),
            format!("{}{}", tag, suffix),
            detail,
            "sigil",
            replace_start,
            cursor,
        )
        .with_chain(false);
        if bare.is_empty() || low.starts_with(&clean_prefix) {
            prefix_hits.push(item);
        } else {
            contains_hits.push(item);
        }
    };

    // 1. User study tags (provider + document)
    for t in &provider.tags {
        let detail = if t.count > 0 {
            format!("used {}× in study", t.count)
        } else {
            "tag in your study".to_string()
        };
        push_tag(t.tag.clone(), detail);
    }
    for t in collect_document_tags(doc_source) {
        push_tag(t, "tag in file".to_string());
    }

    // 2. Passage-specific route.bible topics
    if !provider.topics.is_empty() {
        let ref_lbl = current_ref.map(human_ref_label).unwrap_or_default();
        for t in &provider.topics {
            let detail = if ref_lbl.is_empty() {
                "passage topic".to_string()
            } else {
                format!("topic for {}", ref_lbl)
            };
            push_tag(t.clone(), detail);
        }
    }

    // 3. Curated canonical topics + defaults
    for t in &provider.canonical_topics {
        push_tag(t.clone(), "Bible study topic".to_string());
    }
    for &t in DEFAULT_TAGS {
        push_tag(t.to_string(), "Topic tag".to_string());
    }

    prefix_hits.extend(contains_hits);
    prefix_hits.truncate(8);
    prefix_hits
}

fn suggest_entities(
    raw_val: &str,
    replace_start: usize,
    cursor: usize,
    provider: &IntelliSenseProvider,
    append_space: bool,
) -> Vec<IntelliSenseItem> {
    let q = raw_val.trim_start_matches('"').to_ascii_lowercase();
    let suffix = if append_space { " " } else { "" };
    let mut seen = HashSet::new();
    let mut prefix_hits = Vec::new();
    let mut contains_hits = Vec::new();

    let mut push_entity = |name: &str, detail: String| {
        let low = name.to_ascii_lowercase();
        if !seen.insert(low.clone()) {
            return;
        }
        let match_name = q.is_empty() || low.contains(&q);
        let match_detail = q.len() >= 2 && detail.to_ascii_lowercase().contains(&q);
        if !match_name && !match_detail {
            return;
        }
        let item = IntelliSenseItem::new(
            format!("\"{}\"", name),
            format!("\"{}\"{}", name, suffix),
            detail,
            "quote",
            replace_start,
            cursor,
        )
        .with_chain(false);
        if q.is_empty() || low.starts_with(&q) {
            prefix_hits.push(item);
        } else {
            contains_hits.push(item);
        }
    };

    for e in &provider.entities {
        let detail = if e.description.is_empty() {
            format!("{} · biblical entity", e.kind)
        } else {
            format!("{} · {}", e.kind, e.description)
        };
        push_entity(&e.name, detail);
    }
    for fallback in ["God", "Spirit", "Jesus", "Christ", "David", "Jerusalem", "Paul"] {
        push_entity(fallback, "biblical entity".to_string());
    }

    prefix_hits.extend(contains_hits);
    prefix_hits.truncate(8);
    prefix_hits
}

fn suggest_plans(
    raw_val: &str,
    replace_start: usize,
    cursor: usize,
    doc_source: &str,
    provider: &IntelliSenseProvider,
    append_space: bool,
) -> Vec<IntelliSenseItem> {
    let q = raw_val.trim_start_matches('"').to_ascii_lowercase();
    let suffix = if append_space { " " } else { "" };
    let mut seen = HashSet::new();
    let mut out = Vec::new();

    let mut push_plan = |name: &str, detail: &str| {
        let low = name.to_ascii_lowercase();
        if !seen.insert(low.clone()) {
            return;
        }
        if !q.is_empty() && !low.contains(&q) {
            return;
        }
        out.push(
            IntelliSenseItem::new(
                format!("\"{}\"", name),
                format!("\"{}\"{}", name, suffix),
                detail,
                "quote",
                replace_start,
                cursor,
            )
            .with_chain(false),
        );
    };

    for p in collect_document_plans(doc_source) {
        push_plan(&p, "reading plan in file");
    }
    for p in &provider.plans {
        push_plan(p, "route.bible reading plan");
    }
    push_plan("Church 2026", "reading plan");
    out.truncate(6);
    out
}

fn suggest_strongs(
    raw_q: &str,
    replace_start: usize,
    cursor: usize,
    provider: &IntelliSenseProvider,
    append_space: bool,
    eq_prefix: bool,
) -> Vec<IntelliSenseItem> {
    let q = raw_q.trim().to_ascii_lowercase();
    let suffix = if append_space { " " } else { "" };
    let mut out = Vec::new();
    for s in &provider.strongs {
        let hit = q.is_empty()
            || s.code.to_ascii_lowercase().starts_with(&q)
            || s.translit.to_ascii_lowercase().contains(&q)
            || s.gloss.to_ascii_lowercase().contains(&q)
            || s.lemma.to_ascii_lowercase().contains(&q);
        if !hit {
            continue;
        }
        let gloss_head = primary_english_gloss(&s.gloss);
        let (label, insert_text, detail) = if eq_prefix {
            (
                format!("= {} · {}", s.code, gloss_head),
                format!("= {}{}", s.code, suffix),
                format!("{} ({})", s.translit, s.lemma),
            )
        } else {
            (
                format!("{} · {}", gloss_head, s.code),
                format!("{}{}", s.code, suffix),
                format!("{} ({}) — {}", s.translit, s.lemma, s.gloss),
            )
        };
        out.push(
            IntelliSenseItem::new(label, insert_text, detail, "strongs", replace_start, cursor)
                .with_chain(false),
        );
        if out.len() >= 8 {
            break;
        }
    }
    out
}

fn suggest_styles(
    partial: &str,
    replace_start: usize,
    cursor: usize,
    append_space: bool,
    eq_prefix: bool,
) -> Vec<IntelliSenseItem> {
    let suffix = if append_space { " " } else { "" };
    MARK_STYLES
        .iter()
        .filter(|(s, _)| matches_prefix(s, partial))
        .map(|(s, hint)| {
            let label = if eq_prefix { format!("= {}", s) } else { (*s).to_string() };
            let ins = if eq_prefix {
                format!("= {}{}", s, suffix)
            } else {
                format!("{}{}", s, suffix)
            };
            IntelliSenseItem::new(label, ins, *hint, "style", replace_start, cursor)
                .with_style(*s)
                .with_chain(!eq_prefix && append_space)
        })
        .collect()
}

fn suggest_rels(
    partial: &str,
    replace_start: usize,
    cursor: usize,
    suffix: &str,
    eq_prefix: bool,
) -> Vec<IntelliSenseItem> {
    XREF_RELS
        .iter()
        .filter(|r| matches_prefix(r, partial))
        .map(|r| {
            let label = if eq_prefix { format!("= {}", r) } else { (*r).to_string() };
            let ins = if eq_prefix {
                format!("= {}{}", r, suffix)
            } else {
                format!("{}{}", r, suffix)
            };
            IntelliSenseItem::new(label, ins, "xref relation", "keyword", replace_start, cursor)
                .with_chain(false)
        })
        .collect()
}

fn suggest_actors(
    partial: &str,
    replace_start: usize,
    cursor: usize,
    doc_source: &str,
    active_actor: &str,
    provider: &IntelliSenseProvider,
    suffix: &str,
    verified_mode: bool,
    today: &str,
    include_wildcards: bool,
    eq_prefix: bool,
) -> Vec<IntelliSenseItem> {
    let q = partial.to_ascii_lowercase();
    let mut seen = HashSet::new();
    let mut candidates: Vec<(String, String)> = Vec::new();
    let me = if active_actor.is_empty() {
        "human:reader"
    } else {
        active_actor
    };

    let mut push_cand = |val: String, detail: &str| {
        if seen.insert(val.to_ascii_lowercase()) {
            candidates.push((val, detail.to_string()));
        }
    };

    if verified_mode {
        push_cand(format!("{} {}", me, today), "human verifier");
        push_cand(format!("human:pastor-mark {}", today), "human verifier");
    } else {
        push_cand(me.to_string(), "active author");
        for a in &provider.actors {
            push_cand(a.clone(), "strict-blame actor");
        }
        for a in collect_document_actors(doc_source) {
            push_cand(a, "document author");
        }
        if include_wildcards {
            push_cand("ai:*".to_string(), "wildcard actor match");
            push_cand("source:tsk".to_string(), "strict-blame source");
            push_cand("human:pastor-mark".to_string(), "strict-blame actor");
            push_cand("rule:*".to_string(), "wildcard rule match");
        } else {
            push_cand("human:pastor-mark".to_string(), "strict-blame actor");
            push_cand("source:tsk".to_string(), "Treasury of Scripture Knowledge");
            push_cand("ai:gemini-4-neon".to_string(), "AI model");
            push_cand("ai:claude-sonnet-4".to_string(), "AI model");
        }
    }

    candidates
        .into_iter()
        .filter(|(a, _)| {
            let low = a.to_ascii_lowercase();
            if include_wildcards {
                low.contains(&q)
            } else {
                low.starts_with(&q) || low.contains(&q)
            }
        })
        .take(8)
        .map(|(a, detail)| {
            let label = if eq_prefix { format!("= {}", a) } else { a.clone() };
            let ins = if eq_prefix {
                format!("= {}{}", a, suffix)
            } else {
                format!("{}{}", a, suffix)
            };
            IntelliSenseItem::new(label, ins, detail, "actor", replace_start, cursor)
                .with_chain(false)
        })
        .collect()
}

fn suggest_verse_phrases(
    raw_q: &str,
    replace_start: usize,
    cursor: usize,
    current_ref: Option<&str>,
    provider: &IntelliSenseProvider,
    already_quoted: bool,
) -> Vec<IntelliSenseItem> {
    let verse_ref = current_ref.and_then(|r| {
        let exp = expand_ref_to_verses(r);
        exp.into_iter().next()
    });
    let text = provider
        .verse_text
        .as_deref()
        .or_else(|| verse_ref.as_deref().and_then(|r| provider.verse_texts.get(r).map(String::as_str)));
    let Some(text) = text else {
        return Vec::new();
    };
    let q = raw_q.to_ascii_lowercase();
    let tr = if provider.active_translation.is_empty() {
        "BSB"
    } else {
        provider.active_translation.as_str()
    };
    let ref_lbl = verse_ref
        .as_deref()
        .or(current_ref)
        .map(human_ref_label)
        .unwrap_or_default();
    let mut out = Vec::new();
    for chunk in text.split(|c: char| matches!(c, ',' | ';' | ':' | '.' | '!' | '?' | '—')) {
        let c = chunk.trim();
        let len = c.chars().count();
        if !(6..=72).contains(&len) {
            continue;
        }
        if !q.is_empty() && !c.to_ascii_lowercase().contains(&q) {
            continue;
        }
        let insert_text = if already_quoted {
            format!("{}\"", c)
        } else {
            format!("\"{}\" ", c)
        };
        let detail = if ref_lbl.is_empty() {
            format!("{} phrase", tr)
        } else {
            format!("{} phrase from {}", tr, ref_lbl)
        };
        out.push(
            IntelliSenseItem::new(
                format!("\"{}\"", c),
                insert_text,
                detail,
                "quote",
                replace_start,
                cursor,
            )
            .with_chain(false),
        );
        if out.len() >= 6 {
            break;
        }
    }
    out
}

fn close_wikilink_item(cursor: usize, line_suffix: &str) -> IntelliSenseItem {
    if line_suffix.starts_with("]] ") {
        IntelliSenseItem::new("]]", "", "Close passage link", "operator", cursor, cursor)
            .with_caret_offset(cursor + 3)
            .with_chain(false)
    } else if line_suffix.starts_with("]]") {
        IntelliSenseItem::new("]]", "]] ", "Close passage link", "operator", cursor, cursor + 2)
            .with_chain(false)
    } else {
        IntelliSenseItem::new("]]", "]] ", "Close passage link", "operator", cursor, cursor)
            .with_chain(false)
    }
}

fn suggest_metadata_bracket(
    line_prefix: &str,
    line_suffix: &str,
    br_idx: usize,
    line_start_u16: usize,
    cursor_u16: usize,
    doc_source: &str,
    active_actor: &str,
    today: &str,
    provider: &IntelliSenseProvider,
) -> IntelliSenseResult {
    let inside = &line_prefix[br_idx + 1..];
    let seg_raw = inside.rsplit(',').next().unwrap_or(inside);
    let seg = seg_raw.trim_start();
    let seg_start_byte = br_idx + 1 + inside.len() - seg.len();
    let seg_start_u16 = line_start_u16 + byte_to_utf16(line_prefix, seg_start_byte);
    let seg_ends_space = seg_raw.ends_with(' ') || seg_raw.ends_with('\t');
    let has_close_bracket = line_suffix.contains(']');
    let close_br = if has_close_bracket { "" } else { "]" };

    let close_br_item = || {
        if line_suffix.starts_with("] ") {
            IntelliSenseItem::new("]", "", "Close metadata", "operator", cursor_u16, cursor_u16)
                .with_caret_offset(cursor_u16 + 2)
                .with_chain(false)
        } else if line_suffix.starts_with(']') {
            IntelliSenseItem::new("]", "] ", "Close metadata", "operator", cursor_u16, cursor_u16 + 1)
                .with_chain(false)
        } else {
            IntelliSenseItem::new("]", "] ", "Close metadata", "operator", cursor_u16, cursor_u16)
                .with_chain(false)
        }
    };

    // `by <partial>` / `verified <partial>`
    if let Some(rest) = seg.strip_prefix("by ").or_else(|| seg.strip_prefix("verified ")) {
        let is_verified = seg.starts_with("verified ");
        let rest_trim = rest.trim_start();
        if !rest_trim.contains(' ') {
            let rep_start = cursor_u16 - rest_trim.encode_utf16().count();
            let items = suggest_actors(
                rest_trim,
                rep_start,
                cursor_u16,
                doc_source,
                active_actor,
                provider,
                "",
                is_verified,
                today,
                false,
                false,
            );
            return IntelliSenseResult {
                context: "metadata",
                label: if is_verified {
                    "Metadata [verified]".to_string()
                } else {
                    "Metadata [by]".to_string()
                },
                items,
            };
        }
        return IntelliSenseResult {
            context: "metadata",
            label: "Metadata […]".to_string(),
            items: vec![
                IntelliSenseItem::new(",", ", ", "Another metadata field", "operator", cursor_u16, cursor_u16),
                close_br_item(),
            ],
        };
    }

    // `rel <partial>`
    if let Some(rest) = seg.strip_prefix("rel ") {
        let rest_trim = rest.trim_start();
        if !rest_trim.contains(' ') {
            let rep_start = cursor_u16 - rest_trim.encode_utf16().count();
            return IntelliSenseResult {
                context: "metadata",
                label: "Metadata [rel]".to_string(),
                items: suggest_rels(rest_trim, rep_start, cursor_u16, "", false),
            };
        }
    }

    // `plan "<partial>` or `plan <partial>`
    if let Some(rest) = seg.strip_prefix("plan ") {
        let rest_trim = rest.trim_start();
        let rep_start = cursor_u16 - rest_trim.encode_utf16().count();
        return IntelliSenseResult {
            context: "metadata",
            label: "Metadata [plan]".to_string(),
            items: suggest_plans(rest_trim, rep_start, cursor_u16, doc_source, provider, false),
        };
    }

    // `tr <partial>`
    if let Some(rest) = seg.strip_prefix("tr ") {
        let rest_trim = rest.trim_start();
        if !rest_trim.contains(' ') {
            let rep_start = cursor_u16 - rest_trim.encode_utf16().count();
            let items = TRANSLATION_CODES
                .iter()
                .filter(|(c, _)| matches_prefix(c, rest_trim))
                .map(|(c, hint)| {
                    IntelliSenseItem::new(*c, format!("{}{}", c, close_br), *hint, "value", rep_start, cursor_u16)
                        .with_chain(false)
                })
                .collect();
            return IntelliSenseResult {
                context: "metadata",
                label: "Metadata [tr]".to_string(),
                items,
            };
        }
    }

    // `status <partial>`
    if let Some(rest) = seg.strip_prefix("status ") {
        let rest_trim = rest.trim_start();
        if !rest_trim.contains(' ') {
            let rep_start = cursor_u16 - rest_trim.encode_utf16().count();
            let items = [("verified", "Human-verified"), ("proposed", "AI-proposed")]
                .iter()
                .filter(|(s, _)| matches_prefix(s, rest_trim))
                .map(|(s, hint)| {
                    IntelliSenseItem::new(*s, format!("{}{}", s, close_br), *hint, "value", rep_start, cursor_u16)
                        .with_chain(false)
                })
                .collect();
            return IntelliSenseResult {
                context: "metadata",
                label: "Metadata [status]".to_string(),
                items,
            };
        }
    }

    // `date <partial>`
    if let Some(rest) = seg.strip_prefix("date ") {
        let rest_trim = rest.trim_start();
        if rest_trim.is_empty() || matches_prefix(today, rest_trim) {
            let rep_start = cursor_u16 - rest_trim.encode_utf16().count();
            return IntelliSenseResult {
                context: "metadata",
                label: "Metadata [date]".to_string(),
                items: vec![IntelliSenseItem::new(
                    today,
                    format!("{}{}", today, close_br),
                    "Today's ISO date",
                    "value",
                    rep_start,
                    cursor_u16,
                )
                .with_chain(false)],
            };
        }
    }

    // Key position or completed field tail
    let seg_tokens: Vec<&str> = seg.split_whitespace().collect();
    if seg_tokens.is_empty() || (seg_tokens.len() == 1 && !seg_ends_space) {
        let q = seg.to_ascii_lowercase();
        let date_label = format!("date {}", today);
        let keys: [(&str, String, &str, bool); 8] = [
            ("by", "by ".to_string(), "actor (human:/source:/ai:)", true),
            ("verified", "verified ".to_string(), "human:<id> YYYY-MM-DD", true),
            ("date", format!("date {}{}", today, close_br), "ISO date stamp", false),
            ("tr", "tr ".to_string(), "optional translation code (BSB, ESV, KJV…)", true),
            ("plan", "plan \"".to_string(), "reading plan name", true),
            ("rel", "rel ".to_string(), "quotes | alludes | fulfills | parallel | contrasts", true),
            ("status", "status ".to_string(), "verified | proposed", true),
            ("confidence", format!("confidence 0.9{}", close_br), "AI confidence score", false),
        ];
        let mut items: Vec<IntelliSenseItem> = keys
            .into_iter()
            .filter(|(k, _, _, _)| k.starts_with(&q))
            .map(|(k, ins, detail, chain)| {
                let lbl = if k == "date" { date_label.as_str() } else { k };
                IntelliSenseItem::new(lbl, ins, detail, "meta", seg_start_u16, cursor_u16)
                    .with_chain(chain)
            })
            .collect();
        if !inside.trim().is_empty() && q.is_empty() {
            items.push(close_br_item());
        }
        return IntelliSenseResult {
            context: "metadata",
            label: "Metadata […]".to_string(),
            items,
        };
    }

    IntelliSenseResult {
        context: "metadata",
        label: "Metadata […]".to_string(),
        items: vec![
            IntelliSenseItem::new(",", ", ", "Add metadata field", "operator", cursor_u16, cursor_u16),
            close_br_item(),
        ],
    }
}

/// Checks for Strong's completion at end of `before`:
/// `strongs = <q>`, `strongs != <q>`, `strongs in (..., <q>`, `strongs not in (..., <q>`
fn match_strongs_suffix(before: &str) -> Option<&str> {
    let low = before.to_ascii_lowercase();
    let idx = low.rfind("strongs")?;
    if idx > 0 && before.as_bytes()[idx - 1].is_ascii_alphanumeric() {
        return None;
    }
    let after = &before[idx + 7..];
    let trim = after.trim_start();
    if let Some(rest) = trim.strip_prefix("!=").or_else(|| trim.strip_prefix('=')) {
        let val = rest.trim_start();
        if !val.chars().any(|c| c.is_whitespace() || c == ',' || c == ')') {
            return Some(val);
        }
        return None;
    }
    let trim_low = trim.to_ascii_lowercase();
    let after_in = if let Some(r) = trim_low.strip_prefix("not") {
        let r = r.trim_start();
        r.strip_prefix("in").map(|x| &trim[trim.len() - x.len()..])
    } else {
        trim_low.strip_prefix("in").map(|x| &trim[trim.len() - x.len()..])
    }?;
    let after_in_trim = after_in.trim_start();
    let inside_paren = after_in_trim.strip_prefix('(')?;
    if inside_paren.contains(')') {
        return None;
    }
    let seg = inside_paren.rsplit(',').next().unwrap_or(inside_paren);
    let val = seg.trim_start();
    if !val.chars().any(|c| c.is_whitespace() || c == ')') {
        return Some(val);
    }
    None
}

fn match_entity_suffix(before: &str) -> Option<&str> {
    let low = before.to_ascii_lowercase();
    let idx = low.rfind("entity")?;
    if idx > 0 && before.as_bytes()[idx - 1].is_ascii_alphanumeric() {
        return None;
    }
    let after = &before[idx + 6..];
    let trim = after.trim_start();
    let rest = trim.strip_prefix("!=").or_else(|| trim.strip_prefix('='))?;
    let val = rest.trim_start();
    if val.len() >= 2 && val.starts_with('"') && val[1..].contains('"') {
        return None;
    }
    if !val.chars().any(|c| c.is_whitespace() || c == ',' || c == ')') {
        return Some(val);
    }
    None
}

fn is_word_boundary_before(s: &str, idx: usize) -> bool {
    idx == 0 || !s.as_bytes()[idx - 1].is_ascii_alphanumeric()
}

fn starts_with_top_level_directive(text: &str) -> bool {
    let t = text.trim_start();
    t.starts_with("rule ")
        || t.starts_with("chain ")
        || t.starts_with("title ")
        || t.starts_with("by ")
        || t.starts_with("v11n ")
        || t.starts_with("date ")
}

/// Auto-indents accepted script completions when the current line sits at column 0
/// (`current_indent == 0`) but belongs indented inside an active block (`@REF`, `rule`,
/// `chain`, or an open multi-line `note:` body). Already-indented lines and top-level
/// directives (`@REF`, `rule`, `chain`, headers) are left untouched.
fn auto_indent_script_result(
    mut res: IntelliSenseResult,
    source: &str,
    line_start_byte: usize,
    line_start_u16: usize,
    current_indent: usize,
    first_tok: &str,
    trimmed: &str,
    blk: &BlockContext,
) -> IntelliSenseResult {
    if current_indent > 0 || res.items.is_empty() {
        return res;
    }

    let needed_indent: Option<&'static str> = if blk.open_note_indent.is_some()
        && (trimmed.starts_with("- ") || trimmed.starts_with("[["))
    {
        Some("    ")
    } else if matches!(first_tok, "mark" | "note" | "note:" | "xref" | "read")
        || (blk.in_rule_block && matches!(first_tok, "where" | "tag"))
        || (blk.in_chain_block
            && !first_tok.is_empty()
            && !first_tok.starts_with('@')
            && !matches!(first_tok, "rule" | "chain" | "title" | "by" | "v11n" | "date"))
    {
        Some("  ")
    } else {
        None
    };

    let Some(indent) = needed_indent else {
        return res;
    };
    let indent_u16 = indent.len();

    for item in &mut res.items {
        if item.replace_start < line_start_u16 {
            continue;
        }
        if item.replace_start == line_start_u16 {
            if item.insert_text.starts_with(' ')
                || item.insert_text.starts_with('\t')
                || item.insert_text.starts_with('\n')
                || item.insert_text.starts_with('@')
                || starts_with_top_level_directive(&item.insert_text)
            {
                continue;
            }
            item.insert_text = format!("{}{}", indent, item.insert_text);
            item.caret_offset = item.caret_offset.saturating_add(indent_u16);
        } else {
            let (rep_start_byte, _) = utf16_to_byte(source, item.replace_start);
            if rep_start_byte < line_start_byte || rep_start_byte > source.len() {
                continue;
            }
            let before_rep = &source[line_start_byte..rep_start_byte];
            item.insert_text = format!("{}{}{}", indent, before_rep, item.insert_text);
            item.replace_start = line_start_u16;
            item.caret_offset = item.caret_offset.saturating_add(indent_u16);
        }
    }
    res
}

fn complete_script_mode(req: &IntelliSenseRequest) -> IntelliSenseResult {
    let source = &req.text;
    let (cursor_byte, _) = utf16_to_byte(source, req.cursor_utf16);
    let line_start_byte = source[..cursor_byte].rfind('\n').map(|i| i + 1).unwrap_or(0);
    let line_start_u16 = byte_to_utf16(source, line_start_byte);
    let line_prefix = &source[line_start_byte..cursor_byte];
    let before_line = &source[..line_start_byte];
    let blk = scan_block_context(before_line);
    let current_indent = line_prefix.len() - line_prefix.trim_start().len();
    let trimmed = line_prefix.trim_start();
    let first_tok = trimmed.split_whitespace().next().unwrap_or("");

    let res = complete_script_mode_inner(req);
    auto_indent_script_result(
        res,
        source,
        line_start_byte,
        line_start_u16,
        current_indent,
        first_tok,
        trimmed,
        &blk,
    )
}

fn complete_script_mode_inner(req: &IntelliSenseRequest) -> IntelliSenseResult {
    let source = &req.text;
    let doc_for_collect = req.source.as_deref().unwrap_or(source.as_str());
    let today = if req.today_iso.is_empty() {
        "2026-12-18"
    } else {
        req.today_iso.as_str()
    };
    let (cursor_byte, cursor_u16) = utf16_to_byte(source, req.cursor_utf16);
    let line_start_byte = source[..cursor_byte].rfind('\n').map(|i| i + 1).unwrap_or(0);
    let line_end_byte = source[cursor_byte..]
        .find('\n')
        .map(|o| cursor_byte + o)
        .unwrap_or(source.len());
    let line_start_u16 = byte_to_utf16(source, line_start_byte);
    let full_line = &source[line_start_byte..line_end_byte];
    let line_prefix = &source[line_start_byte..cursor_byte];
    let line_suffix = &source[cursor_byte..line_end_byte];
    let before_line = &source[..line_start_byte];

    let blk = scan_block_context(before_line);
    let (partial_word, word_start_u16, word_end_u16) =
        partial_word_bounds(line_prefix, line_start_u16, cursor_u16);
    let current_indent = line_prefix.len() - line_prefix.trim_start().len();
    let is_indented = current_indent > 0;
    let ends_with_space = line_prefix.ends_with(' ') || line_prefix.ends_with('\t');
    let trimmed = line_prefix.trim_start();
    let tokens: Vec<&str> = trimmed.split_whitespace().collect();

    // 1. Inside `//` comment
    if trimmed.starts_with("//") {
        if !req.manual {
            return IntelliSenseResult::empty();
        }
        let at_tok = req
            .current_chapter
            .as_deref()
            .filter(|c| !c.is_empty())
            .map(|c| format!("@{}", c))
            .unwrap_or_else(|| "@".to_string());
        return IntelliSenseResult {
            context: "comment",
            label: "Comment".to_string(),
            items: vec![
                IntelliSenseItem::new(
                    format!("↵ {}", at_tok),
                    format!("\n{}\n  ", at_tok),
                    "Start new passage block",
                    "sigil",
                    cursor_u16,
                    cursor_u16,
                ),
                IntelliSenseItem::new(
                    "↵ rule",
                    "\nrule \"\" ",
                    "Start new smart rule",
                    "keyword",
                    cursor_u16,
                    cursor_u16,
                )
                .with_caret_back(2)
                .with_chain(false),
            ],
        };
    }

    // 2. Inside multi-line `note:` prose body (including col-0 `- ` / `[[` continuations that auto-indent)
    if let Some(ni) = blk.open_note_indent {
        if current_indent > ni || (current_indent == 0 && (trimmed.starts_with("- ") || trimmed.starts_with("[["))) {
            if let Some(wl_pos) = line_prefix.rfind("[[") {
                let after_wl = &line_prefix[wl_pos + 2..];
                if !after_wl.contains("]]") {
                    let wl_start_u16 = line_start_u16 + byte_to_utf16(line_prefix, wl_pos);
                    let rep_start = line_start_u16 + byte_to_utf16(line_prefix, wl_pos + 2);
                    let mut items = suggest_refs(
                        after_wl,
                        rep_start,
                        cursor_u16,
                        RefMode::Wikilink,
                        req.current_chapter.as_deref(),
                        &req.provider,
                        false,
                        line_suffix,
                    );
                    maybe_insert_wikilink_quote(
                        &mut items,
                        after_wl,
                        wl_start_u16,
                        cursor_u16,
                        line_suffix,
                        &req.provider,
                        false,
                    );
                    if req.manual && items.len() < 8 {
                        items.push(close_wikilink_item(cursor_u16, line_suffix));
                    }
                    return IntelliSenseResult {
                        context: "wikilink",
                        label: "Inline link [[…]]".to_string(),
                        items,
                    };
                }
            }
            if let Some((start_byte, parsed)) = detect_trailing_grab_bcv(line_prefix) {
                let rep_start = line_start_u16 + byte_to_utf16(line_prefix, start_byte);
                return grab_bcv_wikilink_result(&parsed, rep_start, cursor_u16, &req.provider, false);
            }
            if !req.manual {
                return IntelliSenseResult::empty();
            }
            return IntelliSenseResult {
                context: "note_body",
                label: "Note body".to_string(),
                items: vec![IntelliSenseItem::new(
                    "[[…]]",
                    "[[]] ",
                    "Link passage inside note",
                    "sigil",
                    cursor_u16,
                    cursor_u16,
                )
                .with_caret_back(3)
                .with_chain(true)],
            };
        }
    }

    let (in_quote, open_bracket) = scan_delimiters(line_prefix);

    // 3. Inside `"..."` quoted string
    if in_quote {
        // 3a. Inline `[[...` passage wikilink inside quotes
        if let Some(wl_pos) = line_prefix.rfind("[[") {
            let after_wl = &line_prefix[wl_pos + 2..];
            if !after_wl.contains("]]") {
                let wl_start_u16 = line_start_u16 + byte_to_utf16(line_prefix, wl_pos);
                let rep_start = line_start_u16 + byte_to_utf16(line_prefix, wl_pos + 2);
                let mut items = suggest_refs(
                    after_wl,
                    rep_start,
                    cursor_u16,
                    RefMode::Wikilink,
                    req.current_chapter.as_deref(),
                    &req.provider,
                    false,
                    line_suffix,
                );
                maybe_insert_wikilink_quote(
                    &mut items,
                    after_wl,
                    wl_start_u16,
                    cursor_u16,
                    line_suffix,
                    &req.provider,
                    true,
                );
                if req.manual && items.len() < 8 {
                    items.push(close_wikilink_item(cursor_u16, line_suffix));
                }
                return IntelliSenseResult {
                    context: "wikilink",
                    label: "Inline link [[…]]".to_string(),
                    items,
                };
            }
        }

        // 3b. Inside `[plan "...` inside bracket!
        if let Some(br_idx) = open_bracket {
            let inside = &line_prefix[br_idx + 1..];
            let seg = inside.rsplit(',').next().unwrap_or(inside).trim_start();
            if let Some(rest) = seg.strip_prefix("plan ") {
                let rest_trim = rest.trim_start();
                let rep_start = cursor_u16 - rest_trim.encode_utf16().count();
                return IntelliSenseResult {
                    context: "metadata",
                    label: "Metadata [plan]".to_string(),
                    items: suggest_plans(rest_trim, rep_start, cursor_u16, doc_for_collect, &req.provider, false),
                };
            }
        }

        // 3c. Inside `entity = "...` in a rule `where` line
        if let Some(ent_q) = match_entity_suffix(line_prefix) {
            let rep_start = cursor_u16 - ent_q.encode_utf16().count();
            return IntelliSenseResult {
                context: "entity",
                label: "Biblical entity".to_string(),
                items: suggest_entities(ent_q, rep_start, cursor_u16, &req.provider, false),
            };
        }

        // 3d. Inside `mark <style> "<phrase>` -> suggest real verse phrases!
        if tokens.first() == Some(&"mark") && tokens.len() >= 2 {
            if let Some(q_pos) = line_prefix.rfind('"') {
                let after_q = &line_prefix[q_pos + 1..];
                let rep_start = line_start_u16 + byte_to_utf16(line_prefix, q_pos + 1);
                let phrases = suggest_verse_phrases(
                    after_q,
                    rep_start,
                    cursor_u16,
                    blk.active_anchor.as_deref(),
                    &req.provider,
                    true,
                );
                if !phrases.is_empty() {
                    return IntelliSenseResult {
                        context: "mark_quote",
                        label: "Verse phrase".to_string(),
                        items: phrases,
                    };
                }
            }
        }

        // 3e. Grab-bcv Scripture ref inside a `note "..."` string -> inline swap to `[[REF]]` or expandable quote
        if tokens.first() == Some(&"note") {
            if let Some(q_pos) = line_prefix.rfind('"') {
                let after_q = &line_prefix[q_pos + 1..];
                if let Some((rel_start, parsed)) = detect_trailing_grab_bcv(after_q) {
                    let rep_start =
                        line_start_u16 + byte_to_utf16(line_prefix, q_pos + 1 + rel_start);
                    return grab_bcv_wikilink_result(&parsed, rep_start, cursor_u16, &req.provider, true);
                }
            }
        }

        if !req.manual {
            return IntelliSenseResult::empty();
        }
        let close_quote = if line_suffix.starts_with("\" ") {
            IntelliSenseItem::new("\"", "", "Close quote", "operator", cursor_u16, cursor_u16)
                .with_caret_offset(cursor_u16 + 2)
                .with_chain(false)
        } else if line_suffix.starts_with('"') {
            IntelliSenseItem::new("\"", "\" ", "Close quote", "operator", cursor_u16, cursor_u16 + 1)
                .with_chain(false)
        } else {
            IntelliSenseItem::new("\"", "\" ", "Close quote", "operator", cursor_u16, cursor_u16)
                .with_chain(false)
        };
        return IntelliSenseResult {
            context: "string",
            label: "Quoted text".to_string(),
            items: vec![
                IntelliSenseItem::new(
                    "[[…]]",
                    "[[]] ",
                    "Link passage inside note",
                    "sigil",
                    cursor_u16,
                    cursor_u16,
                )
                .with_caret_back(3)
                .with_chain(true),
                close_quote,
            ],
        };
    }

    // 4. Inside `[...]` metadata bracket
    if let Some(br_idx) = open_bracket {
        let mut res = suggest_metadata_bracket(
            line_prefix,
            line_suffix,
            br_idx,
            line_start_u16,
            cursor_u16,
            doc_for_collect,
            &req.active_actor,
            today,
            &req.provider,
        );
        if let Some(tchip) = today_chip_for_line(full_line, line_start_u16, today) {
            if !res.items.iter().any(|i| i.label == "today") && res.items.len() < 8 {
                res.items.push(tchip);
            }
        }
        return res;
    }

    // 5. `strongs = <word>` / `strongs in (..., <word>`
    if let Some(raw_q) = match_strongs_suffix(line_prefix) {
        let rep_start = cursor_u16 - raw_q.encode_utf16().count();
        return IntelliSenseResult {
            context: "strongs",
            label: "Strong's lexicon".to_string(),
            items: suggest_strongs(raw_q, rep_start, cursor_u16, &req.provider, false, false),
        };
    }

    // 6. `entity = <word>`
    if let Some(raw_q) = match_entity_suffix(line_prefix) {
        let rep_start = cursor_u16 - raw_q.encode_utf16().count();
        return IntelliSenseResult {
            context: "entity",
            label: "Biblical entity".to_string(),
            items: suggest_entities(raw_q, rep_start, cursor_u16, &req.provider, false),
        };
    }

    // 7. Rule `where ...` clause completions (indented `where ...` or inline `rule "..." where ...`)
    let is_where_line = trimmed.starts_with("where ")
        || (!is_indented && tokens.first() == Some(&"rule") && tokens.contains(&"where"));
    if is_where_line {
        // 7a. Inline rule action after `->`
        if !is_indented && trimmed.contains("->") {
            let after_arrow = trimmed.rsplit("->").next().unwrap_or("").trim_start();
            let after_toks: Vec<&str> = after_arrow.split_whitespace().collect();
            if after_toks.is_empty() || (after_toks.len() == 1 && !ends_with_space) {
                let p = if ends_with_space { "" } else { partial_word };
                let st = if ends_with_space { cursor_u16 } else { word_start_u16 };
                let items = [
                    ("mark", "mark ", "Highlight matching verses"),
                    ("tag", "tag #", "Auto-tag matching artifacts"),
                ]
                .iter()
                .filter(|(k, _, _)| matches_prefix(k, p))
                .map(|(k, ins, hint)| {
                    IntelliSenseItem::new(*k, *ins, *hint, "keyword", st, cursor_u16).with_chain(true)
                })
                .collect();
                return IntelliSenseResult {
                    context: "rule_action",
                    label: "Rule action".to_string(),
                    items,
                };
            }
            if after_toks.first() == Some(&"mark")
                && (after_toks.len() == 1 || (after_toks.len() == 2 && !ends_with_space))
            {
                let p = if ends_with_space { "" } else { partial_word };
                let st = if ends_with_space { cursor_u16 } else { word_start_u16 };
                return IntelliSenseResult {
                    context: "mark_style",
                    label: "Rule highlight style".to_string(),
                    items: suggest_styles(p, st, cursor_u16, true, false),
                };
            }
            if after_toks.first() == Some(&"tag") {
                let p = if ends_with_space { "#" } else { partial_word };
                let st = if ends_with_space { cursor_u16 } else { word_start_u16 };
                return IntelliSenseResult {
                    context: "tag",
                    label: "Rule tag".to_string(),
                    items: suggest_tags(p, st, cursor_u16, None, doc_for_collect, &req.provider, true),
                };
            }
        }

        // 7b. `has no <q>` / `has <q>`
        let low_lp = line_prefix.to_ascii_lowercase();
        if let Some(pos) = low_lp.rfind("has no ") {
            if is_word_boundary_before(&low_lp, pos) {
                let tail = &line_prefix[pos + 7..];
                if tail.chars().all(|c| c.is_ascii_alphabetic()) {
                    let rep_start = cursor_u16 - tail.encode_utf16().count();
                    let items = HAS_VALUES
                        .iter()
                        .filter(|(k, _)| matches_prefix(k, tail))
                        .map(|(k, _)| {
                            IntelliSenseItem::new(
                                *k,
                                format!("{} ", k),
                                format!("passages without {}", k),
                                "keyword",
                                rep_start,
                                cursor_u16,
                            )
                            .with_chain(false)
                        })
                        .collect();
                    return IntelliSenseResult {
                        context: "where_has",
                        label: "Where has no".to_string(),
                        items,
                    };
                }
            }
        }
        if let Some(pos) = low_lp.rfind("has ") {
            if is_word_boundary_before(&low_lp, pos) {
                let tail = &line_prefix[pos + 4..];
                if tail.chars().all(|c| c.is_ascii_alphabetic()) {
                    let rep_start = cursor_u16 - tail.encode_utf16().count();
                    let mut items: Vec<IntelliSenseItem> = HAS_VALUES
                        .iter()
                        .filter(|(k, _)| matches_prefix(k, tail))
                        .map(|(k, d)| {
                            IntelliSenseItem::new(*k, format!("{} ", k), *d, "keyword", rep_start, cursor_u16)
                                .with_chain(false)
                        })
                        .collect();
                    if matches_prefix("no", tail) {
                        items.push(
                            IntelliSenseItem::new(
                                "no",
                                "no ",
                                "negate — e.g. has no read",
                                "keyword",
                                rep_start,
                                cursor_u16,
                            )
                            .with_chain(true),
                        );
                    }
                    return IntelliSenseResult {
                        context: "where_has",
                        label: "Where has".to_string(),
                        items,
                    };
                }
            }
        }

        // 7c. `ref in <scope>`
        if let Some(pos) = low_lp.rfind("ref in ") {
            if is_word_boundary_before(&low_lp, pos) {
                let tail = &line_prefix[pos + 7..];
                if !tail.contains(' ') {
                    let rep_start = cursor_u16 - tail.encode_utf16().count();
                    return IntelliSenseResult {
                        context: "where_scope",
                        label: "Passage scope".to_string(),
                        items: suggest_refs(
                            tail,
                            rep_start,
                            cursor_u16,
                            RefMode::Scope,
                            req.current_chapter.as_deref(),
                            &req.provider,
                            false,
                            line_suffix,
                        ),
                    };
                }
            }
        }

        // 7d. `where` fields after `where `, `and `, `or `, `not `
        let prev_tok = if ends_with_space {
            tokens.last().copied().unwrap_or("")
        } else if tokens.len() >= 2 {
            tokens[tokens.len() - 2]
        } else {
            ""
        };
        if matches!(
            prev_tok.to_ascii_lowercase().as_str(),
            "where" | "and" | "or" | "not"
        ) {
            let p = if ends_with_space { "" } else { partial_word };
            let st = if ends_with_space { cursor_u16 } else { word_start_u16 };
            let fields: [(&str, &str, &str, bool); 9] = [
                ("ref in", "ref in ", "OT | NT | ROM | ISA.52.13-53.12", true),
                ("contains \"\"", "contains \"\"", "Case-insensitive substring or regex match", false),
                ("word =", "word = ", "Whole-word match (e.g. word = \"sin\")", false),
                ("strongs =", "strongs = ", "Strong's code (G5485, H2617…)", true),
                ("entity =", "entity = ", "Biblical person or place (\"David\", \"Paul\")", true),
                ("text ~ \"\"", "text ~ \"\"", "Substring match on active translation", false),
                ("text ~ //i", "text ~ //i", "Regex on active translation", false),
                ("has", "has ", "note | mark | xref | read | tag | quote | ai | no …", true),
                ("tag =", "tag = #", "Match artifact #tag", true),
            ];
            let items: Vec<IntelliSenseItem> = fields
                .iter()
                .filter(|(lbl, _, _, _)| matches_prefix(lbl, p))
                .map(|(lbl, ins, detail, chain)| {
                    IntelliSenseItem::new(*lbl, *ins, *detail, "field", st, cursor_u16).with_chain(*chain)
                })
                .collect();
            if !items.is_empty() {
                return IntelliSenseResult {
                    context: "rule_where",
                    label: "Rule where clause".to_string(),
                    items,
                };
            }
        }
    }

    // 8. `#tag` completion on statement lines (never inside `# comment` lines)
    if !trimmed.starts_with('#') && partial_word.starts_with('#') {
        let items = suggest_tags(
            partial_word,
            word_start_u16,
            cursor_u16,
            blk.active_anchor.as_deref(),
            doc_for_collect,
            &req.provider,
            true,
        );
        let exact_only =
            items.len() == 1 && items[0].label.eq_ignore_ascii_case(partial_word);
        if !items.is_empty() && !exact_only {
            return IntelliSenseResult {
                context: "tag",
                label: "Tag #".to_string(),
                items,
            };
        }
    }

    // 9. Top-level `@` passage anchor completion
    if !is_indented && trimmed.starts_with('@') {
        let after_at = &trimmed[1..];
        let rep_start = line_start_u16 + 1;
        // Progressive refs & pericopes
        let items = suggest_refs(
            after_at,
            rep_start,
            cursor_u16,
            RefMode::Anchor,
            req.current_chapter.as_deref(),
            &req.provider,
            false,
            line_suffix,
        );
        if !items.is_empty() {
            // Avoid hijacking Enter on an already-complete `@BOOK.CH.V-V` range when manual is false and only exact echo matches
            if !req.manual && items.len() == 1 && items[0].insert_text.eq_ignore_ascii_case(after_at.trim()) {
                return IntelliSenseResult::empty();
            }
            return IntelliSenseResult {
                context: "anchor",
                label: "Passage anchor @".to_string(),
                items,
            };
        }
        return IntelliSenseResult::empty();
    }

    // 10. Chain hop completion (`GEN.3.15 -> ...`)
    if blk.in_chain_block && is_indented {
        let after_arrow = if let Some(pos) = line_prefix.rfind("->") {
            &line_prefix[pos + 2..]
        } else {
            trimmed
        };
        let q = after_arrow.trim_start();
        let rep_start = cursor_u16 - q.encode_utf16().count();
        let items = suggest_refs(
            q,
            rep_start,
            cursor_u16,
            RefMode::Chain,
            req.current_chapter.as_deref(),
            &req.provider,
            false,
            line_suffix,
        );
        if !items.is_empty() {
            return IntelliSenseResult {
                context: "chain_hop",
                label: "Chain passage".to_string(),
                items,
            };
        }
    }

    // 11. Cross-reference & inline `[[` wikilink triggers
    if let Some(wl_pos) = line_prefix.rfind("[[") {
        let after_wl = &line_prefix[wl_pos + 2..];
        if !after_wl.contains("]]") {
            let rep_start = line_start_u16 + byte_to_utf16(line_prefix, wl_pos + 2);
            return IntelliSenseResult {
                context: "wikilink",
                label: "Inline link [[…]]".to_string(),
                items: suggest_refs(
                    after_wl,
                    rep_start,
                    cursor_u16,
                    RefMode::Wikilink,
                    req.current_chapter.as_deref(),
                    &req.provider,
                    false,
                    line_suffix,
                ),
            };
        }
    }

    let is_xref_line = tokens.first() == Some(&"xref") || blk.in_chain_block;
    let allow_arrow_target =
        is_indented || is_xref_line || trimmed.starts_with("->") || trimmed.starts_with("<->");
    let arrow_pos = if allow_arrow_target {
        line_prefix
            .rfind("<->")
            .map(|p| p + 3)
            .or_else(|| line_prefix.rfind("->").map(|p| p + 2))
    } else {
        None
    };
    let comma_pos = if is_xref_line {
        line_prefix.rfind(',').map(|p| p + 1)
    } else {
        None
    };
    let xref_split = match (arrow_pos, comma_pos) {
        (Some(a), Some(c)) => Some(a.max(c)),
        (Some(a), None) => Some(a),
        (None, Some(c)) => Some(c),
        (None, None) => None,
    };
    if let Some(sp) = xref_split {
        let after = &line_prefix[sp..];
        if after.starts_with(' ') || after.starts_with('\t') {
            let q = after.trim_start();
            // Only complete if q looks like a ref query (<= 3 space-separated tokens, no brackets)
            if !q.contains('[') && q.split_whitespace().count() <= 3 {
                let rep_start = cursor_u16 - q.encode_utf16().count();
                let items = suggest_refs(
                    q,
                    rep_start,
                    cursor_u16,
                    RefMode::Xref,
                    req.current_chapter.as_deref(),
                    &req.provider,
                    false,
                    line_suffix,
                );
                if !items.is_empty() {
                    return IntelliSenseResult {
                        context: "xref_target",
                        label: "Cross-reference".to_string(),
                        items,
                    };
                }
            }
        }
    }

    // 12. Header `by ` and `v11n ` values
    if !is_indented && tokens.first() == Some(&"by") && (tokens.len() > 1 || ends_with_space) {
        let p = if ends_with_space { "" } else { partial_word };
        let st = if ends_with_space { cursor_u16 } else { word_start_u16 };
        return IntelliSenseResult {
            context: "actor",
            label: "Document author (by)".to_string(),
            items: suggest_actors(
                p,
                st,
                cursor_u16,
                doc_for_collect,
                &req.active_actor,
                &req.provider,
                "",
                false,
                today,
                false,
                false,
            ),
        };
    }
    if !is_indented && tokens.first() == Some(&"v11n") && (tokens.len() > 1 || ends_with_space) {
        let p = if ends_with_space { "" } else { partial_word };
        let st = if ends_with_space { cursor_u16 } else { word_start_u16 };
        let items = V11N_SCHEMES
            .iter()
            .filter(|(code, _)| matches_prefix(code, p))
            .map(|(code, hint)| {
                IntelliSenseItem::new(*code, format!("{}\n", code), *hint, "value", st, cursor_u16)
                    .with_chain(false)
            })
            .collect();
        return IntelliSenseResult {
            context: "v11n",
            label: "Versification".to_string(),
            items,
        };
    }

    // 13. Indented statements inside `@REF` or `rule` block
    let first_tok = tokens.first().copied().unwrap_or("");
    let lead = if ends_with_space || line_prefix.is_empty() { "" } else { " " };

    if (is_indented || matches!(first_tok, "where" | "mark" | "tag"))
        && blk.in_rule_block
        && (tokens.is_empty() || (tokens.len() == 1 && !ends_with_space))
    {
        let q = if ends_with_space { "" } else { partial_word };
        let st = if ends_with_space { cursor_u16 } else { word_start_u16 };
        let items: Vec<IntelliSenseItem> = [
            ("where", "where ", "filter verses, notes, or marks (supports strongs = )", true),
            ("mark gold #", "mark gold #", "highlight matching verses with style + #tag", true),
            ("tag #", "tag #", "auto-tag matching notes or marks without adding a highlight", true),
        ]
        .iter()
        .filter(|(k, _, _, _)| matches_prefix(k, q))
        .map(|(k, ins, d, chain)| {
            IntelliSenseItem::new(*k, *ins, *d, "keyword", st, cursor_u16).with_chain(*chain)
        })
        .collect();
        return IntelliSenseResult {
            context: "rule_body",
            label: "Rule body".to_string(),
            items,
        };
    }

    if is_indented || matches!(first_tok, "mark" | "note" | "note:" | "xref" | "read") {
        // 13a. Statement keyword position
        if tokens.is_empty() || (tokens.len() == 1 && !ends_with_space) {
            if blk.active_anchor.is_some() || is_indented {
                let q = if ends_with_space { "" } else { partial_word };
                let st = if ends_with_space { cursor_u16 } else { word_start_u16 };
                let top_xref_hint = req.provider.xrefs.first().map(|x| {
                    format!("directed cross-reference (e.g. {} · {})", x.ref_str, human_ref_label(&x.ref_str))
                });
                let read_ins = format!("read {} ", today);
                let candidates: [(&str, String, String, bool); 5] = [
                    ("mark", "mark ".to_string(), "mark <style> [\"phrase\"] [#tag]".to_string(), true),
                    (
                        "xref ->",
                        "xref -> ".to_string(),
                        top_xref_hint.unwrap_or_else(|| "directed cross-reference".to_string()),
                        true,
                    ),
                    ("xref <->", "xref <-> ".to_string(), "bidirectional cross-reference".to_string(), true),
                    ("note:", format!("note: [date {}]\n    ", today), "study note (prose or - outline)".to_string(), false),
                    ("read", read_ins, "log date you read this passage".to_string(), false),
                ];
                let items: Vec<IntelliSenseItem> = candidates
                    .into_iter()
                    .filter(|(k, _, _, _)| matches_prefix(k, q))
                    .map(|(k, ins, d, chain)| {
                        IntelliSenseItem::new(k, ins, d, "keyword", st, cursor_u16).with_chain(chain)
                    })
                    .collect();
                if !items.is_empty() {
                    let label = match &blk.active_anchor {
                        Some(a) => format!("Inside @{}", a),
                        None => "Statement".to_string(),
                    };
                    return IntelliSenseResult {
                        context: "statement",
                        label,
                        items,
                    };
                }
            }
        }

        // 13b. `mark ...`
        if first_tok == "mark" {
            if tokens.len() == 1 || (tokens.len() == 2 && !ends_with_space) {
                let p = if ends_with_space { "" } else { partial_word };
                let st = if ends_with_space { cursor_u16 } else { word_start_u16 };
                return IntelliSenseResult {
                    context: "mark_style",
                    label: "Mark style".to_string(),
                    items: suggest_styles(p, st, cursor_u16, true, false),
                };
            }
            // Immediately after `mark <style> ` -> suggest real verse phrases!
            if tokens.len() == 2 && ends_with_space && MARK_STYLES.iter().any(|(s, _)| *s == tokens[1]) {
                let phrases = suggest_verse_phrases(
                    "",
                    cursor_u16,
                    cursor_u16,
                    blk.active_anchor.as_deref(),
                    &req.provider,
                    false,
                );
                if !phrases.is_empty() {
                    return IntelliSenseResult {
                        context: "mark_quote",
                        label: "Verse phrase".to_string(),
                        items: phrases,
                    };
                }
            }
            if req.manual {
                let mut items = Vec::new();
                if let Some(tchip) = today_chip_for_line(full_line, line_start_u16, today) {
                    items.push(tchip);
                }
                if !trimmed.contains('"') {
                    items.push(
                        IntelliSenseItem::new(
                            "\"phrase\"",
                            format!("{}\"\" ", lead),
                            "Anchor to phrase",
                            "quote",
                            cursor_u16,
                            cursor_u16,
                        )
                        .with_caret_back(2)
                        .with_chain(true),
                    );
                }
                items.push(
                    IntelliSenseItem::new("#", format!("{}#", lead), "Add #tag", "sigil", cursor_u16, cursor_u16)
                        .with_chain(true),
                );
                items.push(
                    IntelliSenseItem::new("[…]", format!("{}[", lead), "Metadata bracket", "meta", cursor_u16, cursor_u16)
                        .with_chain(true),
                );
                return IntelliSenseResult {
                    context: "mark_tail",
                    label: "Mark options".to_string(),
                    items,
                };
            }
            return IntelliSenseResult::empty();
        }

        // 13c. `xref ...`
        if first_tok == "xref" {
            if !trimmed.contains("->") && !trimmed.contains("<->") {
                let after_xref = trimmed[4..].trim_start();
                if !after_xref.is_empty() && !after_xref.starts_with('-') && !after_xref.starts_with('<') {
                    if let Some(parsed) = parse_ref(after_xref) {
                        let rep_start = cursor_u16 - after_xref.encode_utf16().count();
                        if parsed.chapter.is_some() {
                            let human = human_ref_label(&parsed.canonical);
                            return IntelliSenseResult {
                                context: "grab_bcv_xref",
                                label: format!("Cross-reference · {}", human),
                                items: vec![
                                    IntelliSenseItem::new(
                                        format!("-> {}", parsed.canonical),
                                        format!("-> {} ", parsed.canonical),
                                        format!("One-way cross-reference to {}", human),
                                        "ref",
                                        rep_start,
                                        cursor_u16,
                                    )
                                    .with_chain(false),
                                    IntelliSenseItem::new(
                                        format!("<-> {}", parsed.canonical),
                                        format!("<-> {} ", parsed.canonical),
                                        format!("Bidirectional cross-reference to {}", human),
                                        "ref",
                                        rep_start,
                                        cursor_u16,
                                    )
                                    .with_chain(false),
                                ],
                            };
                        } else if after_xref.len() >= 3 {
                            if let Some(book) = lookup_book(&parsed.book) {
                                return IntelliSenseResult {
                                    context: "grab_bcv_xref",
                                    label: format!("Cross-reference · {}", book.name),
                                    items: vec![
                                        IntelliSenseItem::new(
                                            format!("-> {}.", book.code),
                                            format!("-> {}.", book.code),
                                            format!("One-way link to {} (pick chapter)", book.name),
                                            "ref",
                                            rep_start,
                                            cursor_u16,
                                        )
                                        .with_chain(true),
                                        IntelliSenseItem::new(
                                            format!("<-> {}.", book.code),
                                            format!("<-> {}.", book.code),
                                            format!("Bidirectional link to {} (pick chapter)", book.name),
                                            "ref",
                                            rep_start,
                                            cursor_u16,
                                        )
                                        .with_chain(true),
                                    ],
                                };
                            }
                        }
                    }
                }
            }
            if tokens.len() == 1 || (tokens.len() == 2 && !ends_with_space) {
                let p = if ends_with_space { "" } else { partial_word };
                let st = if ends_with_space { cursor_u16 } else { word_start_u16 };
                let items = [
                    ("->", "-> ", "One-way cross-reference"),
                    ("<->", "<-> ", "Bidirectional cross-reference"),
                ]
                .iter()
                .filter(|(op, _, _)| matches_prefix(op, p))
                .map(|(op, ins, hint)| {
                    IntelliSenseItem::new(*op, *ins, *hint, "operator", st, cursor_u16).with_chain(true)
                })
                .collect();
                return IntelliSenseResult {
                    context: "xref_dir",
                    label: "Link direction".to_string(),
                    items,
                };
            }
            if req.manual {
                let mut items = Vec::new();
                if let Some(tchip) = today_chip_for_line(full_line, line_start_u16, today) {
                    items.push(tchip);
                }
                items.push(
                    IntelliSenseItem::new(
                        "[rel]",
                        format!("{}[rel ", lead),
                        "Link relationship",
                        "meta",
                        cursor_u16,
                        cursor_u16,
                    )
                    .with_chain(true),
                );
                items.push(
                    IntelliSenseItem::new("#", format!("{}#", lead), "Add #tag", "sigil", cursor_u16, cursor_u16)
                        .with_chain(true),
                );
                items.push(
                    IntelliSenseItem::new("[…]", format!("{}[", lead), "Metadata bracket", "meta", cursor_u16, cursor_u16)
                        .with_chain(true),
                );
                return IntelliSenseResult {
                    context: "xref_tail",
                    label: "Link options".to_string(),
                    items,
                };
            }
            return IntelliSenseResult::empty();
        }

        // 13d. `read ...`
        if first_tok == "read" {
            let after_read = trimmed[4..].trim();
            if !after_read.is_empty() {
                if let Some(parsed) = parse_ref(after_read) {
                    if parsed.chapter.is_some() {
                        let human = human_ref_label(&parsed.canonical);
                        return IntelliSenseResult {
                            context: "grab_bcv_read",
                            label: format!("Read log · {}", human),
                            items: vec![
                                IntelliSenseItem::new(
                                    format!("@{} → read {}", parsed.canonical, today),
                                    format!("@{}\n  read {} ", parsed.canonical, today),
                                    format!("Log {} as read today", human),
                                    "value",
                                    line_start_u16,
                                    cursor_u16,
                                )
                                .with_chain(false),
                                IntelliSenseItem::new(
                                    format!("@{} → read [plan]", parsed.canonical),
                                    format!("@{}\n  read {} [plan \"", parsed.canonical, today),
                                    format!("Log {} with a reading plan", human),
                                    "meta",
                                    line_start_u16,
                                    cursor_u16,
                                )
                                .with_chain(true),
                            ],
                        };
                    }
                }
            }
            if tokens.len() == 1 && ends_with_space {
                return IntelliSenseResult {
                    context: "read_date",
                    label: "Read date".to_string(),
                    items: vec![
                        IntelliSenseItem::new(
                            today,
                            format!("{} ", today),
                            "Log today's date",
                            "value",
                            cursor_u16,
                            cursor_u16,
                        )
                        .with_chain(false),
                        IntelliSenseItem::new(
                            "[plan]",
                            "[plan \"",
                            "Attach reading plan",
                            "meta",
                            cursor_u16,
                            cursor_u16,
                        )
                        .with_chain(true),
                    ],
                };
            }
            if req.manual {
                let mut items = Vec::new();
                if let Some(tchip) = today_chip_for_line(full_line, line_start_u16, today) {
                    items.push(tchip);
                }
                items.push(
                    IntelliSenseItem::new(
                        "[plan]",
                        format!("{}[plan \"", lead),
                        "Attach reading plan",
                        "meta",
                        cursor_u16,
                        cursor_u16,
                    )
                    .with_chain(true),
                );
                items.push(
                    IntelliSenseItem::new("[…]", format!("{}[", lead), "Metadata bracket", "meta", cursor_u16, cursor_u16)
                        .with_chain(true),
                );
                return IntelliSenseResult {
                    context: "read_tail",
                    label: "Read options".to_string(),
                    items,
                };
            }
            return IntelliSenseResult::empty();
        }

        // 13e. `note` / `note:` tail (only on manual trigger)
        if matches!(first_tok, "note" | "note:") && req.manual {
            let mut items = Vec::new();
            if let Some(tchip) = today_chip_for_line(full_line, line_start_u16, today) {
                items.push(tchip);
            }
            items.push(
                IntelliSenseItem::new("#", format!("{}#", lead), "Add #tag", "sigil", cursor_u16, cursor_u16)
                    .with_chain(true),
            );
            items.push(
                IntelliSenseItem::new("[…]", format!("{}[", lead), "Metadata bracket", "meta", cursor_u16, cursor_u16)
                    .with_chain(true),
            );
            return IntelliSenseResult {
                context: "note_tail",
                label: "Note options".to_string(),
                items,
            };
        }

        // 13f. Natural prose & bare ref-to-.leaf swaps inside an active `@REF` block
        if is_indented
            && !blk.in_rule_block
            && !blk.in_chain_block
            && !matches!(first_tok, "mark" | "note" | "note:" | "xref" | "read" | "where" | "tag")
            && !trimmed.is_empty()
            && !trimmed.starts_with('@')
            && !trimmed.starts_with('[')
        {
            if let Some(anchor) = blk.active_anchor.as_deref() {
                let trimmed_start_u16 = line_start_u16 + byte_to_utf16(line_prefix, current_indent);

                // 13f1. Bare highlight style word (`  gold`, `  blue`, `  underline`) -> `mark <style> `
                if tokens.len() == 1 && !ends_with_space {
                    let low = trimmed.to_ascii_lowercase();
                    if let Some(&(style, hint)) = MARK_STYLES.iter().find(|(s, _)| *s == low) {
                        return IntelliSenseResult {
                            context: "prose_mark",
                            label: "Highlight (mark)".to_string(),
                            items: vec![IntelliSenseItem::new(
                                format!("mark {}", style),
                                format!("mark {} ", style),
                                format!("Highlight {} ({})", human_ref_label(anchor), hint),
                                "style",
                                trimmed_start_u16,
                                cursor_u16,
                            )
                            .with_style(style)
                            .with_chain(true)],
                        };
                    }
                }

                // 13f2. Bare grab-bcv ref under `@`: highlight if same/inside `@`, xref if external!
                if !trimmed.contains('"') && !trimmed.contains("->") {
                    if let Some(parsed) = parse_ref(trimmed) {
                        if parsed.chapter.is_some() {
                            let human = human_ref_label(&parsed.canonical);
                            if parsed.canonical == anchor {
                                return IntelliSenseResult {
                                    context: "grab_bcv_under_anchor",
                                    label: format!("Highlight or note · {}", human),
                                    items: vec![
                                        IntelliSenseItem::new(
                                            "mark gold",
                                            "mark gold ",
                                            format!("Highlight {}", human),
                                            "style",
                                            trimmed_start_u16,
                                            cursor_u16,
                                        )
                                        .with_style("gold")
                                        .with_chain(true),
                                        IntelliSenseItem::new(
                                            "mark blue",
                                            "mark blue ",
                                            format!("Highlight {} (blue)", human),
                                            "style",
                                            trimmed_start_u16,
                                            cursor_u16,
                                        )
                                        .with_style("blue")
                                        .with_chain(true),
                                        IntelliSenseItem::new(
                                            "note:",
                                            format!("note: [date {}]\n    ", today),
                                            format!("Note on {}", human),
                                            "quote",
                                            trimmed_start_u16,
                                            cursor_u16,
                                        )
                                        .with_chain(false),
                                    ],
                                };
                            } else if ref_in_scope(&parsed.canonical, anchor) {
                                return IntelliSenseResult {
                                    context: "grab_bcv_under_anchor",
                                    label: format!("Sub-passage · {}", human),
                                    items: vec![
                                        IntelliSenseItem::new(
                                            format!("@{} → mark gold", parsed.canonical),
                                            format!("@{}\n  mark gold ", parsed.canonical),
                                            format!("Highlight {}", human),
                                            "style",
                                            line_start_u16,
                                            cursor_u16,
                                        )
                                        .with_style("gold")
                                        .with_chain(true),
                                        IntelliSenseItem::new(
                                            format!("@{}", parsed.canonical),
                                            format!("@{}\n  ", parsed.canonical),
                                            format!("Start @{} block", parsed.canonical),
                                            "sigil",
                                            line_start_u16,
                                            cursor_u16,
                                        )
                                        .with_chain(true),
                                        IntelliSenseItem::new(
                                            format!("xref -> {}", parsed.canonical),
                                            format!("xref -> {} ", parsed.canonical),
                                            format!("Cross-ref to {}", human),
                                            "ref",
                                            trimmed_start_u16,
                                            cursor_u16,
                                        )
                                        .with_chain(false),
                                    ],
                                };
                            } else {
                                // External passage under `@` -> default to `xref ->`!
                                return IntelliSenseResult {
                                    context: "grab_bcv_xref",
                                    label: format!("Cross-reference · {}", human),
                                    items: vec![
                                        IntelliSenseItem::new(
                                            format!("xref -> {}", parsed.canonical),
                                            format!("xref -> {} ", parsed.canonical),
                                            format!("Cross-ref {} (external passage)", human),
                                            "ref",
                                            trimmed_start_u16,
                                            cursor_u16,
                                        )
                                        .with_chain(false),
                                        IntelliSenseItem::new(
                                            format!("xref <-> {}", parsed.canonical),
                                            format!("xref <-> {} ", parsed.canonical),
                                            format!("Bidirectional cross-ref to {}", human),
                                            "ref",
                                            trimmed_start_u16,
                                            cursor_u16,
                                        )
                                        .with_chain(false),
                                        IntelliSenseItem::new(
                                            format!("@{}", parsed.canonical),
                                            format!("@{}\n  ", parsed.canonical),
                                            format!("Switch to @{} block", parsed.canonical),
                                            "sigil",
                                            line_start_u16,
                                            cursor_u16,
                                        )
                                        .with_chain(true),
                                    ],
                                };
                            }
                        }
                    }
                }

                // 13f3. `<ref> + rel/style/free text` under `@`
                if let Some((parsed, rest)) = split_leading_grab_bcv(trimmed, true) {
                    let human = human_ref_label(&parsed.canonical);
                    let rest_low = rest.trim().to_ascii_lowercase();
                    if XREF_RELS.iter().any(|r| *r == rest_low) {
                        return IntelliSenseResult {
                            context: "grab_bcv_xref",
                            label: format!("Cross-reference · {}", human),
                            items: vec![
                                IntelliSenseItem::new(
                                    format!("xref -> {} [rel {}]", parsed.canonical, rest_low),
                                    format!("xref -> {} [rel {}] ", parsed.canonical, rest_low),
                                    format!("Directed {} link to {}", rest_low, human),
                                    "ref",
                                    trimmed_start_u16,
                                    cursor_u16,
                                )
                                .with_chain(false),
                                IntelliSenseItem::new(
                                    format!("xref <-> {} [rel {}]", parsed.canonical, rest_low),
                                    format!("xref <-> {} [rel {}] ", parsed.canonical, rest_low),
                                    format!("Bidirectional {} link to {}", rest_low, human),
                                    "ref",
                                    trimmed_start_u16,
                                    cursor_u16,
                                )
                                .with_chain(false),
                            ],
                        };
                    }
                    if ref_in_scope(&parsed.canonical, anchor) {
                        if let Some(&(style, _)) = MARK_STYLES.iter().find(|(s, _)| *s == rest_low) {
                            let is_same = parsed.canonical == anchor;
                            let (lbl, ins, rep_start) = if is_same {
                                (
                                    format!("mark {}", style),
                                    format!("mark {} ", style),
                                    trimmed_start_u16,
                                )
                            } else {
                                (
                                    format!("@{} → mark {}", parsed.canonical, style),
                                    format!("@{}\n  mark {} ", parsed.canonical, style),
                                    line_start_u16,
                                )
                            };
                            return IntelliSenseResult {
                                context: "prose_mark",
                                label: format!("Highlight · {}", human),
                                items: vec![IntelliSenseItem::new(
                                    lbl,
                                    ins,
                                    format!("Highlight {}", human),
                                    "style",
                                    rep_start,
                                    cursor_u16,
                                )
                                .with_style(style)
                                .with_chain(true)],
                            };
                        }
                    }
                    let (body, tag_suffix) = split_trailing_tags(rest);
                    let preview = truncate_text(&body, 32);
                    let in_scope = ref_in_scope(&parsed.canonical, anchor);
                    let new_block_note = IntelliSenseItem::new(
                        format!("@{} → note:", parsed.canonical),
                        format!("@{}\n  note:{} [date {}]\n    {}", parsed.canonical, tag_suffix, today, body),
                        format!("Note on {} — \"{}\"", human, preview),
                        "sigil",
                        line_start_u16,
                        cursor_u16,
                    )
                    .with_chain(false);
                    let linked_note = IntelliSenseItem::new(
                        format!("note: [[{}]] …", parsed.canonical),
                        format!("note:{} [date {}]\n    [[{}]] {}", tag_suffix, today, parsed.canonical, body),
                        format!("Note in @{} linking {}", anchor, human),
                        "quote",
                        trimmed_start_u16,
                        cursor_u16,
                    )
                    .with_chain(false);
                    return IntelliSenseResult {
                        context: "grab_bcv_note",
                        label: format!("Note · {}", human),
                        items: if in_scope {
                            vec![new_block_note, linked_note]
                        } else {
                            vec![linked_note, new_block_note]
                        },
                    };
                }

                // 13f4. Leading `- bullet` under `@` (forgetting `note:` above) -> wrap in `note:`
                if let Some(bullet_body) = trimmed.strip_prefix("- ") {
                    let b = bullet_body.trim();
                    if !b.is_empty() {
                        let (linked_b, _) = format_prose_with_inline_ref(b);
                        return IntelliSenseResult {
                            context: "prose_note",
                            label: "Outline note:".to_string(),
                            items: vec![IntelliSenseItem::new(
                                "note: (outline)",
                                format!("note: [date {}]\n    - {}", today, linked_b),
                                "Start multi-line note: with this bullet",
                                "keyword",
                                trimmed_start_u16,
                                cursor_u16,
                            )
                            .with_chain(false)],
                        };
                    }
                }

                // 13f5. Free-text prose under `@` (2+ words, not a keyword) -> wrap as canonical `note:`
                if tokens.len() >= 2 && !trimmed.contains('"') && !trimmed.contains('[') {
                    let (body, tag_suffix) = split_trailing_tags(trimmed);
                    let (linked_body, trailing_ref) = format_prose_with_inline_ref(&body);
                    let preview = truncate_text(&linked_body, 34);
                    let mut items = vec![
                        IntelliSenseItem::new(
                            "note:",
                            format!("note:{} [date {}]\n    {}", tag_suffix, today, linked_body),
                            format!("Wrap as study note — \"{}\"", preview),
                            "quote",
                            trimmed_start_u16,
                            cursor_u16,
                        )
                        .with_chain(false),
                        IntelliSenseItem::new(
                            "note: (outline)",
                            format!("note:{} [date {}]\n    - {}", tag_suffix, today, linked_body),
                            "Wrap as bulleted outline note",
                            "keyword",
                            trimmed_start_u16,
                            cursor_u16,
                        )
                        .with_chain(false),
                    ];
                    if let Some(ref tr) = trailing_ref {
                        if !ref_in_scope(&tr.canonical, anchor) {
                            items.push(
                                IntelliSenseItem::new(
                                    format!("xref -> {}", tr.canonical),
                                    format!("xref -> {} ", tr.canonical),
                                    format!("Cross-ref {} instead", human_ref_label(&tr.canonical)),
                                    "ref",
                                    trimmed_start_u16,
                                    cursor_u16,
                                )
                                .with_chain(false),
                            );
                        }
                    }
                    return IntelliSenseResult {
                        context: "prose_note",
                        label: format!("Note in @{}", anchor),
                        items,
                    };
                }
            }
        }
    }

    // 14. Top-level column-0 `rule` head (`rule "Name" `)
    if !is_indented && tokens.first() == Some(&"rule") && (tokens.len() > 1 || ends_with_space) {
        if req.manual || ends_with_space {
            let mut items = Vec::new();
            if !trimmed.contains('"') {
                items.push(
                    IntelliSenseItem::new("\"name\"", format!("{}\"\" ", lead), "Rule display name", "quote", cursor_u16, cursor_u16)
                        .with_caret_back(2)
                        .with_chain(false),
                );
            }
            items.push(
                IntelliSenseItem::new("where", format!("{}where ", lead), "Filter condition", "keyword", cursor_u16, cursor_u16)
                    .with_chain(true),
            );
            return IntelliSenseResult {
                context: "rule_head",
                label: "Smart rule".to_string(),
                items,
            };
        }
    }

    // 15. Top-level column-0 grab-bcv passage refs & keywords
    if !is_indented {
        if line_prefix.is_empty() && !req.manual {
            return IntelliSenseResult::empty();
        }
        // 15a. Bare grab-bcv ref, `read <ref>`, `<ref> -> <ref>`, `<ref> <style>`, or `<ref> + free text` at column 0
        if !trimmed.is_empty()
            && !trimmed.starts_with('@')
            && !trimmed.contains('[')
            && !trimmed.contains('"')
        {
            // 15a1. Bare `ref` (`Haggai 1`, `Rom 8:1-4`, `1 Cor 13`)
            if !trimmed.contains("->") {
                if let Some(parsed) = parse_ref(trimmed) {
                    if parsed.chapter.is_some() {
                        return grab_bcv_anchor_result(
                            &parsed,
                            line_start_u16,
                            cursor_u16,
                            &req.provider,
                        );
                    }
                }
            }

            // 15a2. `read <ref>` (`read Haggai 1`, `read Rom 8`)
            if trimmed.len() > 5
                && trimmed[..4].eq_ignore_ascii_case("read")
                && trimmed.as_bytes()[4].is_ascii_whitespace()
            {
                let after_read = trimmed[4..].trim();
                if let Some(parsed) = parse_ref(after_read) {
                    if parsed.chapter.is_some() {
                        let human = human_ref_label(&parsed.canonical);
                        return IntelliSenseResult {
                            context: "grab_bcv_read",
                            label: format!("Read log · {}", human),
                            items: vec![
                                IntelliSenseItem::new(
                                    format!("@{} → read {}", parsed.canonical, today),
                                    format!("@{}\n  read {} ", parsed.canonical, today),
                                    format!("Log {} as read today", human),
                                    "value",
                                    line_start_u16,
                                    cursor_u16,
                                )
                                .with_chain(false),
                                IntelliSenseItem::new(
                                    format!("@{} → read [plan]", parsed.canonical),
                                    format!("@{}\n  read {} [plan \"", parsed.canonical, today),
                                    format!("Log {} with a reading plan", human),
                                    "meta",
                                    line_start_u16,
                                    cursor_u16,
                                )
                                .with_chain(true),
                            ],
                        };
                    }
                }
            }

            // 15a3. `<ref> -> <ref2>`, `<ref> <style>`, `<ref> read`, or `<ref> + free text = note`
            if let Some((parsed, rest)) = split_leading_grab_bcv(trimmed, false) {
                let human = human_ref_label(&parsed.canonical);

                // `<ref> -> <ref2>` or `<ref> <-> <ref2>`
                if let Some((dir, other_dir, rhs)) = rest
                    .strip_prefix("<->")
                    .map(|r| ("<->", "->", r.trim()))
                    .or_else(|| rest.strip_prefix("->").map(|r| ("->", "<->", r.trim())))
                {
                    if let Some(rhs_parsed) = parse_ref(rhs) {
                        if rhs_parsed.chapter.is_some() {
                            let rhs_human = human_ref_label(&rhs_parsed.canonical);
                            return IntelliSenseResult {
                                context: "grab_bcv_xref",
                                label: format!("Cross-reference · {} {} {}", human, dir, rhs_human),
                                items: vec![
                                    IntelliSenseItem::new(
                                        format!("@{} → xref {} {}", parsed.canonical, dir, rhs_parsed.canonical),
                                        format!("@{}\n  xref {} {} ", parsed.canonical, dir, rhs_parsed.canonical),
                                        format!("Link {} {} {}", human, dir, rhs_human),
                                        "ref",
                                        line_start_u16,
                                        cursor_u16,
                                    )
                                    .with_chain(false),
                                    IntelliSenseItem::new(
                                        format!("@{} → xref {} {}", parsed.canonical, other_dir, rhs_parsed.canonical),
                                        format!("@{}\n  xref {} {} ", parsed.canonical, other_dir, rhs_parsed.canonical),
                                        format!("Link {} {} {}", human, other_dir, rhs_human),
                                        "ref",
                                        line_start_u16,
                                        cursor_u16,
                                    )
                                    .with_chain(false),
                                ],
                            };
                        }
                    }
                }

                let rest_low = rest.trim().to_ascii_lowercase();
                // `<ref> read`
                if rest_low == "read" {
                    return IntelliSenseResult {
                        context: "grab_bcv_read",
                        label: format!("Read log · {}", human),
                        items: vec![IntelliSenseItem::new(
                            format!("@{} → read {}", parsed.canonical, today),
                            format!("@{}\n  read {} ", parsed.canonical, today),
                            format!("Log {} as read today", human),
                            "value",
                            line_start_u16,
                            cursor_u16,
                        )
                        .with_chain(false)],
                    };
                }

                // `<ref> <style>` (e.g. `Rom 8:1 gold`)
                if let Some(&(style, hint)) = MARK_STYLES.iter().find(|(s, _)| *s == rest_low) {
                    return IntelliSenseResult {
                        context: "grab_bcv_mark",
                        label: format!("Highlight · {}", human),
                        items: vec![IntelliSenseItem::new(
                            format!("@{} → mark {}", parsed.canonical, style),
                            format!("@{}\n  mark {} ", parsed.canonical, style),
                            format!("Highlight {} ({})", human, hint),
                            "style",
                            line_start_u16,
                            cursor_u16,
                        )
                        .with_style(style)
                        .with_chain(true)],
                    };
                }

                // `<ref> + free text = note` (e.g. `Haggai 1 God calls them to rebuild #obedience`)
                if !rest.starts_with("->") && !rest.starts_with("<->") {
                    let (body, tag_suffix) = split_trailing_tags(rest);
                    let (linked_body, _) = format_prose_with_inline_ref(&body);
                    let preview = truncate_text(&linked_body, 34);
                    return IntelliSenseResult {
                        context: "grab_bcv_note",
                        label: format!("Note · {}", human),
                        items: vec![
                            IntelliSenseItem::new(
                                format!("@{} → note:", parsed.canonical),
                                format!("@{}\n  note:{} [date {}]\n    {}", parsed.canonical, tag_suffix, today, linked_body),
                                format!("Note on {} — \"{}\"", human, preview),
                                "quote",
                                line_start_u16,
                                cursor_u16,
                            )
                            .with_chain(false),
                            IntelliSenseItem::new(
                                format!("@{} → note: (outline)", parsed.canonical),
                                format!("@{}\n  note:{} [date {}]\n    - {}", parsed.canonical, tag_suffix, today, linked_body),
                                format!("Bulleted outline note on {}", human),
                                "keyword",
                                line_start_u16,
                                cursor_u16,
                            )
                            .with_chain(false),
                        ],
                    };
                }
            }
        }
        // 15a4. Leading `- bullet` at column 0 under an `@REF` block (forgetting indent + `note:`)
        if blk.active_anchor.is_some() && blk.open_note_indent.is_none() {
            if let Some(bullet_body) = trimmed.strip_prefix("- ") {
                let b = bullet_body.trim();
                if !b.is_empty() {
                    let (linked_b, _) = format_prose_with_inline_ref(b);
                    return IntelliSenseResult {
                        context: "prose_note",
                        label: "Outline note:".to_string(),
                        items: vec![IntelliSenseItem::new(
                            "note: (outline)",
                            format!("  note: [date {}]\n    - {}", today, linked_b),
                            "Start indented multi-line note: with this bullet",
                            "keyword",
                            line_start_u16,
                            cursor_u16,
                        )
                        .with_chain(false)],
                    };
                }
            }
        }
        if !line_prefix.is_empty()
            && !line_prefix
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '@' || c == ' ' || c == '.' || c == ':')
        {
            return IntelliSenseResult::empty();
        }
        let q = partial_word;
        let mut items: Vec<IntelliSenseItem> = Vec::new();
        let me = if req.active_actor.is_empty() {
            "human:reader"
        } else {
            req.active_actor.as_str()
        };
        let single_word_alpha = !trimmed.contains(' ')
            && !trimmed.contains('.')
            && trimmed.chars().all(|c| c.is_ascii_alphabetic() || c == '@' || c == ':');

        // Inside an `@REF` block at column 0, surface auto-indented statements on blank manual trigger or prefix!
        if blk.active_anchor.is_some() && (line_prefix.is_empty() || single_word_alpha) {
            let block_cands: [(&str, String, &str, bool); 5] = [
                ("mark", "  mark ".to_string(), "Highlight in block", true),
                ("note:", format!("  note: [date {}]\n    ", today), "Add study note in block", false),
                ("xref ->", "  xref -> ".to_string(), "Cross-reference in block", true),
                ("xref <->", "  xref <-> ".to_string(), "Bidirectional cross-reference in block", true),
                ("read", format!("  read {} ", today), "Log reading date", false),
            ];
            for (lbl, ins, detail, chain) in block_cands {
                if q.is_empty() && lbl == "xref <->"{
                    continue;
                }
                if matches_prefix(lbl, q) {
                    items.push(
                        IntelliSenseItem::new(lbl, ins, detail, "keyword", line_start_u16, cursor_u16)
                            .with_chain(chain),
                    );
                }
            }
            if !q.is_empty() && tokens.len() == 1 && !ends_with_space {
                let low = trimmed.to_ascii_lowercase();
                if let Some(&(style, hint)) = MARK_STYLES.iter().find(|(s, _)| *s == low) {
                    let anchor_lbl = blk
                        .active_anchor
                        .as_deref()
                        .map(human_ref_label)
                        .unwrap_or_default();
                    items.push(
                        IntelliSenseItem::new(
                            format!("mark {}", style),
                            format!("  mark {} ", style),
                            format!("Highlight {} ({})", anchor_lbl, hint),
                            "style",
                            line_start_u16,
                            cursor_u16,
                        )
                        .with_style(style)
                        .with_chain(true),
                    );
                }
            }
        }

        // Inside a `rule` block at column 0, surface auto-indented rule-body keywords on blank manual trigger or prefix!
        if blk.in_rule_block && (line_prefix.is_empty() || single_word_alpha) {
            let rule_cands: [(&str, &str, &str, bool); 3] = [
                ("where", "  where ", "filter verses, notes, or marks (supports strongs = )", true),
                ("mark gold #", "  mark gold #", "highlight matching verses with style + #tag", true),
                ("tag #", "  tag #", "auto-tag matching notes or marks without adding a highlight", true),
            ];
            for (lbl, ins, detail, chain) in rule_cands {
                if matches_prefix(lbl, q) {
                    items.push(
                        IntelliSenseItem::new(lbl, ins, detail, "keyword", line_start_u16, cursor_u16)
                            .with_chain(chain),
                    );
                }
            }
        }

        let default_anchor = match (req.scope.as_deref(), req.current_chapter.as_deref().filter(|c| !c.is_empty())) {
            (Some("chapter"), Some(ch)) => (format!("@{}", ch), format!("@{}\n  ", ch), format!("New block in {}", human_ref_label(ch)), true),
            (Some("book"), Some(ch)) => {
                let bk = ch.split('.').next().unwrap_or(ch);
                (format!("@{}.", bk), format!("@{}.", bk), format!("New block in {}", bk), true)
            }
            (_, Some(ch)) => (format!("@{}.1", ch), format!("@{}.1\n  ", ch), "anchor a verse, pericope, or range".to_string(), true),
            _ => ("@ROM.8.1".to_string(), "@ROM.8.1\n  ".to_string(), "anchor a verse, pericope, or range".to_string(), true),
        };

        let mut top_cands: Vec<(String, String, &'static str, String, bool)> = vec![
            (default_anchor.0, default_anchor.1, "sigil", default_anchor.2, default_anchor.3),
            ("chain \"\"".to_string(), "chain \"\"".to_string(), "keyword", "ordered cross-reference chain".to_string(), false),
            ("rule \"\"".to_string(), "rule \"\"".to_string(), "keyword", "declarative highlight or auto-tag rule".to_string(), false),
        ];
        if !blk.seen_body || !q.is_empty() {
            top_cands.push(("title \"\"".to_string(), "title \"\"".to_string(), "keyword", "document study title".to_string(), false));
            top_cands.push((format!("by {}", me), format!("by {}", me), "keyword", "strict-blame document actor".to_string(), false));
            top_cands.push(("v11n eng".to_string(), "v11n eng".to_string(), "keyword", "canonical versification (eng — all 85 books)".to_string(), false));
        }

        if single_word_alpha || line_prefix.is_empty() {
            for (lbl, ins, kind, detail, chain) in top_cands {
                if matches_prefix(&lbl, q) {
                    items.push(
                        IntelliSenseItem::new(lbl, ins, detail, kind, word_start_u16, word_end_u16)
                            .with_chain(chain),
                    );
                }
            }
        }

        // 15b. Bare book name or prefix at column 0 (e.g. `Haggai`, `Hagg`, `1 Cor`, `Romans`)
        let trimmed_low = trimmed.to_ascii_lowercase();
        let is_top_kw = matches!(
            trimmed_low.as_str(),
            "rule" | "chain" | "title" | "by" | "v11n" | "date"
        );
        if trimmed.len() >= 3 && !is_top_kw && !trimmed.starts_with('@') {
            let mut matched_books: Vec<&'static crate::refs::BookMeta> = Vec::new();
            if let Some(parsed) = parse_ref(trimmed) {
                if let Some(b) = lookup_book(&parsed.book) {
                    matched_books.push(b);
                }
            } else if trimmed.len() >= 4 || trimmed.contains(' ') {
                for b in BOOKS {
                    if b.name.to_ascii_lowercase().starts_with(&trimmed_low)
                        || b.aliases.iter().any(|a| a.starts_with(&trimmed_low))
                    {
                        matched_books.push(b);
                        if matched_books.len() >= 4 {
                            break;
                        }
                    }
                }
            }

            let had_kw_items = !items.is_empty();
            for b in &matched_books {
                if items.len() >= 8 {
                    break;
                }
                items.push(
                    IntelliSenseItem::new(
                        format!("@{}.", b.code),
                        format!("@{}.", b.code),
                        format!("{} ({} ch.) — swap to @REF", b.name, b.chapters),
                        "sigil",
                        line_start_u16,
                        cursor_u16,
                    )
                    .with_chain(true),
                );
                if matched_books.len() == 1 && !had_kw_items && items.len() < 8 {
                    items.push(
                        IntelliSenseItem::new(
                            format!("@{}.1", b.code),
                            format!("@{}.1\n  ", b.code),
                            format!("{} 1 — start @REF block", b.name),
                            "ref",
                            line_start_u16,
                            cursor_u16,
                        )
                        .with_chain(true),
                    );
                }
            }
            if !had_kw_items && !items.is_empty() {
                let lbl = if matched_books.len() == 1 {
                    format!("Passage anchor · {}", matched_books[0].name)
                } else {
                    "Passage anchor @".to_string()
                };
                return IntelliSenseResult {
                    context: "grab_bcv_anchor",
                    label: lbl,
                    items,
                };
            }
        }

        items.truncate(8);
        let label = if q.is_empty() {
            match &blk.active_anchor {
                Some(a) => format!("@{} · or new block", a),
                None if !blk.seen_body => "Header & blocks".to_string(),
                None => "Top level".to_string(),
            }
        } else {
            "Keywords".to_string()
        };
        return IntelliSenseResult {
            context: "top_level",
            label,
            items,
        };
    }

    IntelliSenseResult::empty()
}

fn complete_inline_mode(req: &IntelliSenseRequest) -> IntelliSenseResult {
    let input = &req.text;
    let doc_source = req.source.as_deref().unwrap_or("");
    let verse_ref = req
        .verse_ref
        .as_deref()
        .filter(|s| !s.is_empty())
        .or(req.current_chapter.as_deref())
        .unwrap_or("ROM.8.1");
    let today = if req.today_iso.is_empty() {
        "2026-12-18"
    } else {
        req.today_iso.as_str()
    };
    let (cursor_byte, cursor_u16) = utf16_to_byte(input, req.cursor_utf16);
    let before = &input[..cursor_byte];
    let suffix = &input[cursor_byte..];

    // 1. Slash command palette (`/` at start of input, or manual Ctrl+Space on empty input)
    let is_slash = before.starts_with('/') && before[1..].chars().all(|c| c.is_ascii_alphabetic());
    if is_slash || (req.manual && before.trim().is_empty()) {
        let q = if is_slash {
            before[1..].to_ascii_lowercase()
        } else {
            String::new()
        };
        let rep_start = 0;

        let sample_phrase = req.provider.verse_text.as_deref().and_then(|txt| {
            txt.split(|c: char| matches!(c, ',' | ';' | ':' | '.' | '!' | '?' | '—'))
                .map(str::trim)
                .find(|c| {
                    let n = c.chars().count();
                    (6..=36).contains(&n)
                })
        });
        let xref_preview = if !req.provider.xrefs.is_empty() {
            let top: Vec<&str> = req.provider.xrefs.iter().take(2).map(|x| x.ref_str.as_str()).collect();
            format!("Link cross-ref (e.g. {})", top.join(", "))
        } else {
            "Link a cross-reference with passage autocomplete".to_string()
        };
        let tag_preview = if !req.provider.topics.is_empty() {
            let top: Vec<&str> = req.provider.topics.iter().take(3).map(String::as_str).collect();
            format!("Add #tag ({})", top.join(", "))
        } else if !req.provider.tags.is_empty() {
            let top: Vec<&str> = req.provider.tags.iter().take(3).map(|t| t.tag.as_str()).collect();
            format!("Add #tag ({})", top.join(", "))
        } else {
            "Add a #tag to this note".to_string()
        };
        let mut all_chains: Vec<String> = req.provider.chains.clone();
        for c in collect_document_chains(doc_source) {
            if !all_chains.iter().any(|x| x == &c) {
                all_chains.push(c);
            }
        }
        let chain_detail = if let Some(first) = all_chains.first() {
            format!("Append to chain ({})", first)
        } else {
            "Add passage to a cross-reference chain".to_string()
        };

        let items: Vec<IntelliSenseItem> = vec![
            IntelliSenseItem::new(
                "/mark",
                "mark ",
                sample_phrase
                    .map(|p| format!("Highlight passage or phrase (e.g. \"{}\")", p))
                    .unwrap_or_else(|| "Highlight passage or phrase (choose color)".to_string()),
                "style",
                rep_start,
                cursor_u16,
            )
            .with_style("gold")
            .with_chain(true),
            IntelliSenseItem::new("/xref", "-> ", xref_preview, "ref", rep_start, cursor_u16)
                .with_chain(true),
            IntelliSenseItem::new("/tag", "#", tag_preview, "sigil", rep_start, cursor_u16)
                .with_chain(true),
            IntelliSenseItem::new(
                "/link",
                "[[]] ",
                "Insert inline [[REF]] passage link",
                "sigil",
                rep_start,
                cursor_u16,
            )
            .with_caret_back(3)
            .with_chain(true),
            IntelliSenseItem::new("/chain", "chain ", chain_detail, "keyword", rep_start, cursor_u16)
                .with_chain(true),
            IntelliSenseItem::new(
                "/read",
                format!("read {} ", today),
                format!("Log {} as read (add [plan \"…\"])", today),
                "value",
                rep_start,
                cursor_u16,
            )
            .with_chain(false),
            IntelliSenseItem::new(
                "/blame",
                "[by ",
                "Attribute note/mark to another author or source",
                "actor",
                rep_start,
                cursor_u16,
            )
            .with_chain(true),
            IntelliSenseItem::new(
                "/date",
                format!("[date {}]", today),
                format!("Stamp [date {}]", today),
                "meta",
                rep_start,
                cursor_u16,
            )
            .with_chain(false),
        ]
        .into_iter()
        .filter(|item| item.label[1..].starts_with(&q))
        .collect();

        return IntelliSenseResult {
            context: "slash",
            label: "Commands /".to_string(),
            items,
        };
    }

    // 2. `#tag` anywhere in the inline note
    let (partial_word, word_start_u16, _) = partial_word_bounds(before, 0, cursor_u16);
    if partial_word.starts_with('#') {
        let items = suggest_tags(
            partial_word,
            word_start_u16,
            cursor_u16,
            Some(verse_ref),
            doc_source,
            &req.provider,
            true,
        );
        let exact_only =
            items.len() == 1 && items[0].label.eq_ignore_ascii_case(partial_word);
        if !items.is_empty() && !exact_only {
            return IntelliSenseResult {
                context: "tag",
                label: "Tag #".to_string(),
                items,
            };
        }
    }

    // 3. Inline `[[...` passage wikilink anywhere inside a note!
    if let Some(wl_pos) = before.rfind("[[") {
        let after_wl = &before[wl_pos + 2..];
        if !after_wl.contains("]]") {
            let wl_start_u16 = byte_to_utf16(before, wl_pos);
            let rep_start = byte_to_utf16(before, wl_pos + 2);
            let mut items = suggest_refs(
                after_wl,
                rep_start,
                cursor_u16,
                RefMode::Wikilink,
                req.current_chapter.as_deref(),
                &req.provider,
                false,
                suffix,
            );
            maybe_insert_wikilink_quote(
                &mut items,
                after_wl,
                wl_start_u16,
                cursor_u16,
                suffix,
                &req.provider,
                false,
            );
            return IntelliSenseResult {
                context: "wikilink",
                label: "Inline link [[…]]".to_string(),
                items,
            };
        }
    }

    // 4. `chain ...` autocomplete using existing chains in the document
    let before_low = before.to_ascii_lowercase();
    if let Some(after_chain) = before_low.strip_prefix("chain ") {
        let q = after_chain.trim_start_matches('"').to_string();
        let rep_start = 6;
        let mut all_chains: Vec<String> = req.provider.chains.clone();
        for c in collect_document_chains(doc_source) {
            if !all_chains.iter().any(|x| x == &c) {
                all_chains.push(c);
            }
        }
        let items: Vec<IntelliSenseItem> = all_chains
            .into_iter()
            .filter(|name| q.is_empty() || name.to_ascii_lowercase().contains(&q))
            .take(6)
            .map(|name| {
                IntelliSenseItem::new(
                    format!("\"{}\"", name),
                    format!("\"{}\"", name),
                    format!("append {} to chain", human_ref_label(verse_ref)),
                    "keyword",
                    rep_start,
                    cursor_u16,
                )
                .with_chain(false)
            })
            .collect();
        if !items.is_empty() {
            return IntelliSenseResult {
                context: "chain_name",
                label: "Study chain".to_string(),
                items,
            };
        }
    }

    // 5. Explicit `.leaf` syntax triggers inside notes composer -> delegate directly to canonical Script engine!
    let first_word = before.trim_start().split_whitespace().next().unwrap_or("").to_ascii_lowercase();
    let has_explicit_trigger = matches!(first_word.as_str(), "mark" | "xref" | "note" | "read")
        || before.contains("->")
        || before.contains("<->")
        || before.contains('[');

    // 5a. Grab-bcv Scripture ref or bare highlight color in inline Notes composer
    if !has_explicit_trigger {
        let before_trim = before.trim();
        let before_low_trim = before_trim.to_ascii_lowercase();
        if !before_trim.contains(' ') {
            if let Some(&(style, hint)) = MARK_STYLES.iter().find(|(s, _)| *s == before_low_trim) {
                let rep_start = byte_to_utf16(before, before.len() - before.trim_start().len());
                return IntelliSenseResult {
                    context: "prose_mark",
                    label: "Highlight (mark)".to_string(),
                    items: vec![IntelliSenseItem::new(
                        format!("mark {}", style),
                        format!("mark {} ", style),
                        format!("Highlight {} ({})", human_ref_label(verse_ref), hint),
                        "style",
                        rep_start,
                        cursor_u16,
                    )
                    .with_style(style)
                    .with_chain(true)],
                };
            }
        }
        if let Some((start_byte, parsed)) = detect_trailing_grab_bcv(before) {
            let leading_ws = before.len() - before.trim_start().len();
            let rep_start = byte_to_utf16(before, start_byte);
            if start_byte == leading_ws {
                // Entire input is a bare Scripture ref (e.g. `Haggai 1`, `Rom 8:28`)
                let human = human_ref_label(&parsed.canonical);
                let quote_opt = build_passage_quote_item(
                    &parsed.canonical,
                    rep_start,
                    cursor_u16,
                    &req.provider,
                    false,
                );
                if parsed.canonical == verse_ref || ref_in_scope(&parsed.canonical, verse_ref) {
                    let mut items = vec![
                        IntelliSenseItem::new(
                            "mark gold",
                            "mark gold ",
                            format!("Highlight {}", human),
                            "style",
                            rep_start,
                            cursor_u16,
                        )
                        .with_style("gold")
                        .with_chain(true),
                        IntelliSenseItem::new(
                            "mark blue",
                            "mark blue ",
                            format!("Highlight {} (blue)", human),
                            "style",
                            rep_start,
                            cursor_u16,
                        )
                        .with_style("blue")
                        .with_chain(true),
                    ];
                    if let Some(q) = quote_opt {
                        items.push(q);
                    }
                    items.push(
                        IntelliSenseItem::new(
                            format!("[[{}]]", parsed.canonical),
                            format!("[[{}]] ", parsed.canonical),
                            format!("Inline link to {}", human),
                            "sigil",
                            rep_start,
                            cursor_u16,
                        )
                        .with_chain(false),
                    );
                    return IntelliSenseResult {
                        context: "grab_bcv_inline",
                        label: format!("Highlight · {}", human),
                        items,
                    };
                }
                let mut items = vec![
                    IntelliSenseItem::new(
                        format!("-> {}", parsed.canonical),
                        format!("-> {} ", parsed.canonical),
                        format!("Cross-reference to {}", human),
                        "ref",
                        rep_start,
                        cursor_u16,
                    )
                    .with_chain(false),
                    IntelliSenseItem::new(
                        format!("[[{}]]", parsed.canonical),
                        format!("[[{}]] ", parsed.canonical),
                        format!("Inline link to {} in note", human),
                        "sigil",
                        rep_start,
                        cursor_u16,
                    )
                    .with_chain(false),
                ];
                if let Some(q) = quote_opt {
                    items.push(q);
                }
                items.push(
                    IntelliSenseItem::new(
                        format!("<-> {}", parsed.canonical),
                        format!("<-> {} ", parsed.canonical),
                        format!("Bidirectional cross-ref to {}", human),
                        "ref",
                        rep_start,
                        cursor_u16,
                    )
                    .with_chain(false),
                );
                return IntelliSenseResult {
                    context: "grab_bcv_inline",
                    label: format!("Passage ref · {}", human),
                    items,
                };
            }
            // Trailing ref inside prose sentence (e.g. `Echoes Mat 6:33`)
            return grab_bcv_wikilink_result(&parsed, rep_start, cursor_u16, &req.provider, false);
        }
    }

    if !has_explicit_trigger && !req.manual {
        return IntelliSenseResult::empty();
    }

    // Synthesize `@<verseRef>\n  <input>` so ALL .leaf grammar rules (`mark`, `xref`, `read`, `[...]`) run ONCE!
    let synthetic = format!("@{}\n  {}", verse_ref, input);
    let offset_u16 = verse_ref.encode_utf16().count() + 4; // `@` + verseRef + `\n  `
    let parsed_chap = parse_ref(verse_ref)
        .and_then(|p| p.chapter.map(|ch| format!("{}.{}", p.book, ch)))
        .or_else(|| req.current_chapter.clone());

    let mut sub_req = req.clone();
    sub_req.mode = IntelliSenseMode::Script;
    sub_req.text = synthetic;
    sub_req.cursor_utf16 = offset_u16 + cursor_u16;
    sub_req.current_chapter = parsed_chap;
    if sub_req.source.is_none() {
        sub_req.source = req.source.clone();
    }

    let mut res = complete_script_mode(&sub_req);
    for item in &mut res.items {
        item.replace_start = item.replace_start.saturating_sub(offset_u16);
        item.replace_end = item.replace_end.saturating_sub(offset_u16);
        item.caret_offset = item.caret_offset.saturating_sub(offset_u16);
    }

    // If user manually invoked Ctrl+Space inside plain note text and script returned empty, offer inline helpers!
    if res.items.is_empty() && req.manual {
        let lead = if before.is_empty() || before.ends_with(' ') { "" } else { " " };
        return IntelliSenseResult {
            context: "note_inline",
            label: "Inline note".to_string(),
            items: vec![
                IntelliSenseItem::new("#", format!("{}#", lead), "Add #tag", "sigil", cursor_u16, cursor_u16)
                    .with_chain(true),
                IntelliSenseItem::new(
                    "[[…]]",
                    format!("{}[[]] ", lead),
                    "Link passage inside note",
                    "sigil",
                    cursor_u16,
                    cursor_u16,
                )
                .with_caret_back(3)
                .with_chain(true),
                IntelliSenseItem::new(
                    "[…]",
                    format!("{}[", lead),
                    "Add metadata ([by], [date], [tr])",
                    "meta",
                    cursor_u16,
                    cursor_u16,
                )
                .with_chain(true),
                IntelliSenseItem::new(
                    "today",
                    format!("{}[date {}]", lead, today),
                    format!("Stamp [date {}]", today),
                    "value",
                    cursor_u16,
                    cursor_u16,
                )
                .with_chain(false),
            ],
        };
    }

    res
}

fn target_fields_for(target: &str) -> &'static [(&'static str, &'static str, &'static str)] {
    match target {
        "verses" => &[
            ("ref in", "ref in ", "limit to OT, NT, DC, book, chapter, or pericope"),
            ("contains \"\"", "contains \"\"", "case-insensitive substring or regex match"),
            ("word =", "word = ", "whole-word or wildcard match (e.g. word = faith*)"),
            ("strongs =", "strongs = ", "filter by Strong's code (G5485, H2617…)"),
            ("entity =", "entity = ", "filter by biblical person or place"),
            ("text ~ \"\"", "text ~ \"\"", "match verse text in active translation"),
            ("has", "has ", "filter by study state (note | mark | xref | read | no …)"),
            ("testament =", "testament = ", "OT | NT | DC"),
            ("section =", "section = ", "Torah | Wisdom | Prophets | Gospels | Epistles"),
        ],
        "chapters" => &[
            ("ref in", "ref in ", "limit to OT, NT, DC, or a specific book"),
            ("has", "has ", "filter chapters (read | note | mark | xref | no …)"),
            ("testament =", "testament = ", "OT | NT | DC"),
            ("section =", "section = ", "Torah | Wisdom | Prophets | Gospels | Epistles"),
        ],
        "xrefs" => &[
            ("ref in", "ref in ", "cross-references touching a scope"),
            ("NT -> OT", "NT -> OT ", "New Testament links pointing to Old Testament"),
            ("rel =", "rel = ", "quotes | alludes | fulfills | parallel | contrasts"),
            ("by =", "by = ", "filter by author (human:*, source:tsk, ai:*)"),
            ("verified =", "verified = ", "filter verification state (none | human:*)"),
            ("trusted =", "trusted = ", "true | false"),
            ("bidirectional =", "bidirectional = ", "true | false"),
            ("tag =", "tag = #", "filter by #tag"),
        ],
        "marks" => &[
            ("ref in", "ref in ", "limit to book, chapter, or testament"),
            ("style =", "style = ", "gold | blue | green | pink | purple | orange | underline"),
            ("tag =", "tag = #", "filter by #tag"),
            ("by =", "by = ", "filter by author"),
            ("quote ~ \"\"", "quote ~ \"\"", "match highlighted phrase"),
            ("tr =", "tr = ", "filter by translation tag (BSB, KJV, ESV…)"),
            ("date >=", "date >= ", "filter by ISO date"),
            ("has", "has ", "quote | tag | date | tr | no …"),
        ],
        "notes" => &[
            ("ref in", "ref in ", "limit to book, chapter, or testament"),
            ("tag =", "tag = #", "filter by #tag"),
            ("text ~ \"\"", "text ~ \"\"", "search note body text"),
            ("links in", "links in ", "notes referencing a passage via [[REF]]"),
            ("by =", "by = ", "filter by author"),
            ("date >=", "date >= ", "filter by ISO date"),
            ("has", "has ", "tag | date | no …"),
        ],
        "reads" => &[
            ("ref in", "ref in ", "limit to book, chapter, or testament"),
            ("date >=", "date >= ", "filter by reading date (e.g. 2026-01-01)"),
            ("plan =", "plan = ", "filter by reading plan name (or none)"),
            ("tr =", "tr = ", "filter by translation"),
            ("by =", "by = ", "filter by author"),
        ],
        "chains" => &[
            ("ref in", "ref in ", "chains passing through a scope"),
            ("rel =", "rel = ", "quotes | alludes | fulfills | parallel | contrasts"),
            ("by =", "by = ", "filter by author"),
            ("tag =", "tag = #", "filter by #tag"),
        ],
        _ => &[
            ("ref in", "ref in ", "limit to book, chapter, or testament"),
            ("kind =", "kind = ", "mark | xref | note | read"),
            ("tag =", "tag = #", "filter by #tag"),
            ("by =", "by = ", "filter by strict-blame author"),
            ("verified =", "verified = ", "none | human:*"),
            ("trusted =", "trusted = ", "true | false"),
            ("text ~ \"\"", "text ~ \"\"", "search text or note content"),
            ("date >=", "date >= ", "filter by ISO date"),
            ("has", "has ", "note | mark | xref | read | tag | no …"),
        ],
    }
}

fn suggest_scope_list(
    raw_val: &str,
    replace_start: usize,
    cursor: usize,
    provider: &IntelliSenseProvider,
    include_wildcard: bool,
) -> Vec<IntelliSenseItem> {
    let q = raw_val.trim_start_matches('"').to_ascii_lowercase();
    if raw_val.contains('.') || raw_val.contains(':') || raw_val.chars().any(|c| c.is_ascii_digit()) {
        let prog = suggest_refs(raw_val, replace_start, cursor, RefMode::Scope, None, provider, true, "");
        if !prog.is_empty() {
            return prog;
        }
    }
    let mut scopes: Vec<(String, String)> = Vec::new();
    scopes.push(("OT".to_string(), "Old Testament".to_string()));
    scopes.push(("NT".to_string(), "New Testament".to_string()));
    if include_wildcard {
        scopes.push(("*".to_string(), "any passage (wildcard)".to_string()));
    }
    for &(lbl, det) in &NAMED_SCOPES[2..] {
        scopes.push((lbl.to_string(), det.to_string()));
    }
    for ch in provider.loaded_chapters.iter().take(12) {
        let bk_code = ch.split('.').next().unwrap_or("");
        let ch_num = ch.split('.').nth(1).unwrap_or("");
        let name = lookup_book(bk_code).map(|b| b.name).unwrap_or(ch.as_str());
        scopes.push((ch.clone(), format!("{} ch. {}", name, ch_num)));
    }
    for b in BOOKS {
        scopes.push((b.code.to_string(), format!("{} ({})", b.name, b.testament)));
    }

    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for (lbl, det) in scopes {
        if !seen.insert(lbl.clone()) {
            continue;
        }
        if !q.is_empty()
            && !lbl.to_ascii_lowercase().starts_with(&q)
            && !det.to_ascii_lowercase().contains(&q)
        {
            continue;
        }
        out.push(
            IntelliSenseItem::new(lbl.clone(), format!("{} ", lbl), det, "ref", replace_start, cursor)
                .with_chain(false),
        );
        if out.len() >= 8 {
            break;
        }
    }
    out
}

fn find_last_clause_prefix(before: &str) -> Option<&str> {
    let low = before.to_ascii_lowercase();
    let mut best: Option<usize> = None;
    for kw in ["where ", "and ", "or ", "not "] {
        if let Some(pos) = low.rfind(kw) {
            if is_word_boundary_before(&low, pos) {
                let end = pos + kw.len();
                best = Some(best.map_or(end, |b| b.max(end)));
            }
        }
    }
    if let Some(pos) = before.rfind('(') {
        let end = pos + 1;
        best = Some(best.map_or(end, |b| b.max(end)));
    }
    best.map(|idx| &before[idx..])
}

fn complete_query_mode(req: &IntelliSenseRequest) -> IntelliSenseResult {
    let query = &req.text;
    let doc_source = req.source.as_deref().unwrap_or("");
    let today = if req.today_iso.is_empty() {
        "2026-12-18"
    } else {
        req.today_iso.as_str()
    };
    let (cursor_byte, cursor_u16) = utf16_to_byte(query, req.cursor_utf16);
    let before = &query[..cursor_byte];
    let before_low = before.to_ascii_lowercase();

    // 0. Bare `#tag` prefix at start of omnibox
    if before.starts_with('#')
        && before[1..]
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
    {
        let hits = suggest_tags(before, 0, cursor_u16, None, doc_source, &req.provider, false);
        if hits.len() == 1 && hits[0].label.eq_ignore_ascii_case(before) {
            return IntelliSenseResult::empty();
        }
        return IntelliSenseResult {
            context: "query_tag",
            label: "Tag #".to_string(),
            items: hits,
        };
    }

    // 0b. Bare `@` anchor sigil at start of omnibox
    if let Some(raw_ref) = before.strip_prefix('@') {
        if raw_ref.trim().is_empty() {
            let items: Vec<IntelliSenseItem> = req
                .provider
                .loaded_chapters
                .iter()
                .take(6)
                .map(|ch| {
                    IntelliSenseItem::new(
                        format!("@{}", ch),
                        format!("@{}", ch),
                        human_ref_label(ch),
                        "ref",
                        0,
                        cursor_u16,
                    )
                    .with_chain(false)
                })
                .collect();
            return IntelliSenseResult {
                context: "query_anchor",
                label: "Passage @".to_string(),
                items,
            };
        }
        let mut hits = suggest_refs(raw_ref, 1, cursor_u16, RefMode::Anchor, None, &req.provider, false, "");
        for h in &mut hits {
            h.label = format!("@{}", h.label);
        }
        return IntelliSenseResult {
            context: "query_anchor",
            label: "Passage @".to_string(),
            items: hits,
        };
    }

    // 1. Target position (`v`, `xr`, `re`, `ma`, or manual empty)
    if (before.is_empty() && req.manual)
        || (!before.is_empty() && before.chars().all(|c| c.is_ascii_alphabetic()))
    {
        let q = before_low.as_str();
        let targets = [
            ("verses where", "verses where ", "search Scripture text, Strong's & has"),
            ("chapters where", "chapters where ", "filter all 1,189 chapters (e.g. has no read)"),
            ("marks where", "marks where ", "filter static + computed rule highlights"),
            ("xrefs where", "xrefs where ", "filter cross-references (NT -> OT, --, rel)"),
            ("notes where", "notes where ", "filter margin notes & outlines"),
            ("reads where", "reads where ", "filter completed reading dates & plans"),
            ("artifacts where", "artifacts where ", "filter all marks, xrefs, notes & reads"),
            ("chains", "chains", "list named cross-reference chains"),
        ];
        let items: Vec<IntelliSenseItem> = targets
            .iter()
            .filter(|(lbl, _, _)| {
                lbl.starts_with(q) && (q.is_empty() || lbl.split(' ').next() != Some(q))
            })
            .map(|(lbl, ins, det)| {
                IntelliSenseItem::new(*lbl, *ins, *det, "keyword", 0, cursor_u16)
                    .with_chain(ins.ends_with(' '))
            })
            .collect();
        return IntelliSenseResult {
            context: "query_target",
            label: "Query target".to_string(),
            items,
        };
    }

    // Must start with a valid QL target
    let first_word = before.split_whitespace().next().unwrap_or("");
    let target = first_word.to_ascii_lowercase();
    if !matches!(
        target.as_str(),
        "artifacts" | "marks" | "xrefs" | "notes" | "reads" | "verses" | "chapters" | "chains"
    ) {
        return IntelliSenseResult::empty();
    }
    let after_target = &before[first_word.len()..];
    if after_target.is_empty() {
        return IntelliSenseResult::empty();
    }

    // 2. `<target> in <ref>` -> grab-bcv lift to `where ref in <CANON>`
    let after_trim = after_target.trim_start();
    if let Some(in_rest) = after_trim
        .strip_prefix("in ")
        .or_else(|| after_trim.strip_prefix("IN "))
    {
        if !in_rest.chars().any(|c| matches!(c, '(' | ')' | '"' | '=' | '<' | '>' | '!' | '~')) {
            if let Some(parsed) = parse_ref(in_rest.trim()) {
                return IntelliSenseResult {
                    context: "query_scope",
                    label: "Passage scope".to_string(),
                    items: vec![IntelliSenseItem::new(
                        format!("where ref in {}", parsed.canonical),
                        format!(" where ref in {} ", parsed.canonical),
                        format!("{} · grab-bcv", human_ref_label(&parsed.canonical)),
                        "ref",
                        first_word.encode_utf16().count(),
                        cursor_u16,
                    )
                    .with_chain(false)],
                };
            }
        }
    }

    // 2b. Immediately after `<target> <partial>`
    if after_trim.chars().all(|c| c.is_ascii_alphabetic()) {
        let q = after_trim.to_ascii_lowercase();
        let rep_start = cursor_u16 - after_trim.encode_utf16().count();
        let items: Vec<IntelliSenseItem> = [
            ("where", "where ", "filter results with declarative conditions"),
            ("group by", "group by ", "group results by book, by, rel, plan, or date"),
            ("order by", "order by ", "sort results by ref, date, by, or book"),
            ("limit", "limit ", "cap the number of returned results"),
        ]
        .iter()
        .filter(|(lbl, _, _)| lbl.starts_with(&q))
        .map(|(lbl, ins, det)| {
            IntelliSenseItem::new(*lbl, *ins, *det, "keyword", rep_start, cursor_u16).with_chain(true)
        })
        .collect();
        return IntelliSenseResult {
            context: "query_clause",
            label: "Query clause".to_string(),
            items,
        };
    }

    // 3. Clause tails: `group `, `group by `, `order `, `order by `, `limit `
    if let Some(pos) = before_low.rfind("group by ") {
        if is_word_boundary_before(&before_low, pos) {
            let tail = &before[pos + 9..];
            if tail.chars().all(|c| c.is_ascii_alphabetic()) {
                let rep_start = cursor_u16 - tail.encode_utf16().count();
                let items = [
                    ("book", "group by Bible book"),
                    ("chapter", "group by chapter (ROM.8)"),
                    ("by", "group by strict-blame author"),
                    ("style", "group by highlight style"),
                    ("rel", "group by xref relation"),
                    ("plan", "group by reading plan"),
                    ("date", "group by read date"),
                    ("tag", "group by first #tag"),
                    ("file", "group by source .leaf file / layer"),
                ]
                .iter()
                .filter(|(g, _)| matches_prefix(g, tail))
                .map(|(g, det)| {
                    IntelliSenseItem::new(*g, format!("{} ", g), *det, "keyword", rep_start, cursor_u16)
                        .with_chain(false)
                })
                .collect();
                return IntelliSenseResult {
                    context: "query_group",
                    label: "Group by".to_string(),
                    items,
                };
            }
        }
    }
    if before_low.ends_with("group ") {
        return IntelliSenseResult {
            context: "query_group",
            label: "Group by".to_string(),
            items: vec![IntelliSenseItem::new(
                "by",
                "by ",
                "group results by book, by, rel, tag, or date",
                "keyword",
                cursor_u16,
                cursor_u16,
            )
            .with_chain(true)],
        };
    }
    if let Some(pos) = before_low.rfind("order by ") {
        if is_word_boundary_before(&before_low, pos) {
            let tail = &before[pos + 9..];
            if tail.chars().all(|c| c.is_ascii_alphabetic()) {
                let rep_start = cursor_u16 - tail.encode_utf16().count();
                let items = [
                    ("ref", "ref ", "canonical Bible order"),
                    ("date desc", "date desc ", "most recent first"),
                    ("date", "date ", "oldest first"),
                    ("by", "by ", "sort by author"),
                    ("book", "book ", "sort by book"),
                    ("kind", "kind ", "sort by artifact kind"),
                ]
                .iter()
                .filter(|(o, _, _)| matches_prefix(o, tail))
                .map(|(o, ins, det)| {
                    IntelliSenseItem::new(*o, *ins, *det, "keyword", rep_start, cursor_u16)
                        .with_chain(false)
                })
                .collect();
                return IntelliSenseResult {
                    context: "query_order",
                    label: "Order by".to_string(),
                    items,
                };
            }
        }
    }
    if before_low.ends_with("order ") {
        return IntelliSenseResult {
            context: "query_order",
            label: "Order by".to_string(),
            items: vec![IntelliSenseItem::new(
                "by",
                "by ",
                "sort results by ref, date, by, or book",
                "keyword",
                cursor_u16,
                cursor_u16,
            )
            .with_chain(true)],
        };
    }
    if let Some(pos) = before_low.rfind("limit ") {
        if is_word_boundary_before(&before_low, pos) {
            let tail = &before[pos + 6..];
            if tail.chars().all(|c| c.is_ascii_digit()) {
                let rep_start = cursor_u16 - tail.encode_utf16().count();
                let items = ["10", "25", "50", "100"]
                    .iter()
                    .filter(|n| n.starts_with(tail))
                    .map(|n| {
                        IntelliSenseItem::new(
                            *n,
                            *n,
                            format!("show at most {} results", n),
                            "value",
                            rep_start,
                            cursor_u16,
                        )
                        .with_chain(false)
                    })
                    .collect();
                return IntelliSenseResult {
                    context: "query_limit",
                    label: "Limit".to_string(),
                    items,
                };
            }
        }
    }

    // 4a. `strongs in (..., <partial>`
    if let Some(raw_val) = match_strongs_suffix(before) {
        let in_list = before_low
            .rfind("strongs")
            .map(|i| before[i..].contains('('))
            .unwrap_or(false);
        let rep_start = cursor_u16 - raw_val.encode_utf16().count();
        return IntelliSenseResult {
            context: "strongs",
            label: "Strong's lexicon".to_string(),
            items: suggest_strongs(raw_val, rep_start, cursor_u16, &req.provider, !in_list, false),
        };
    }

    // 4a2. `has (note, <partial>`, `has no (read, <partial>`, `has in (note, <partial>`
    if let Some(pos) = before_low.rfind("has ") {
        if is_word_boundary_before(&before_low, pos) {
            let after_has = before[pos + 4..].trim_start();
            let after_mod = after_has
                .strip_prefix("no")
                .or_else(|| after_has.strip_prefix("not in"))
                .or_else(|| after_has.strip_prefix("in"))
                .map(str::trim_start)
                .unwrap_or(after_has);
            if let Some(inside_p) = after_mod.strip_prefix('(') {
                if !inside_p.contains(')') {
                    let seg = inside_p.rsplit(',').next().unwrap_or(inside_p).trim_start();
                    if seg.chars().all(|c| c.is_ascii_alphabetic()) {
                        let rep_start = cursor_u16 - seg.encode_utf16().count();
                        let items = HAS_VALUES
                            .iter()
                            .filter(|(k, _)| matches_prefix(k, seg))
                            .map(|(k, d)| {
                                IntelliSenseItem::new(*k, *k, *d, "keyword", rep_start, cursor_u16)
                                    .with_chain(false)
                            })
                            .collect();
                        return IntelliSenseResult {
                            context: "query_has",
                            label: "Has list".to_string(),
                            items,
                        };
                    }
                }
            }
        }
    }

    // 4a3. Arrow RHS completion: `NT -> <partial>`, `ROM.8 <-> <partial>`, `ROM.8 -- <partial>`
    let arrow_end = before
        .rfind("<->")
        .map(|p| p + 3)
        .or_else(|| before.rfind("->").map(|p| p + 2))
        .or_else(|| before.rfind("--").map(|p| p + 2));
    if let Some(ae) = arrow_end {
        let after = before[ae..].trim_start();
        if !after.chars().any(|c| c.is_whitespace() || c == '(' || c == ')')
            && !(after.len() >= 2 && after.starts_with('"') && after[1..].contains('"'))
        {
            let rep_start = cursor_u16 - after.encode_utf16().count();
            return IntelliSenseResult {
                context: "query_arrow",
                label: "Target scope".to_string(),
                items: suggest_scope_list(after, rep_start, cursor_u16, &req.provider, true),
            };
        }
    }

    // 4b. Clause-scoped checks (`ref in ...`, `<field> <op> <val>`, `has`, arrow LHS, etc.)
    if let Some(clause_raw) = find_last_clause_prefix(before) {
        let clause = clause_raw.trim_start();
        let clause_low = clause.to_ascii_lowercase();
        let clause_has_trailing_space = clause_raw.ends_with(' ');

        // 4b1. grab-bcv ref shorthand: `(ref|from|to|links) [in|not in|=|!=|~] <rawVal>`
        let mut ref_field_rest: Option<(&str, &str)> = None;
        for f in ["ref", "from", "to", "links"] {
            if let Some(rest) = clause_low.strip_prefix(f) {
                if rest.starts_with(' ') {
                    ref_field_rest = Some((f, &clause[f.len()..]));
                    break;
                }
            }
        }
        if let Some((_f, after_f)) = ref_field_rest {
            let after_f_trim = after_f.trim_start();
            let after_f_low = after_f_trim.to_ascii_lowercase();
            let (raw_op, raw_val) = if let Some(r) = after_f_low.strip_prefix("not in") {
                if r.starts_with(' ') {
                    (Some("not in"), &after_f_trim[6..].trim_start())
                } else {
                    (None, &after_f_trim)
                }
            } else if let Some(r) = after_f_low.strip_prefix("in") {
                if r.starts_with(' ') {
                    (Some("in"), &after_f_trim[2..].trim_start())
                } else {
                    (None, &after_f_trim)
                }
            } else if let Some(r) = after_f_trim.strip_prefix("!=") {
                (Some("!="), &r.trim_start())
            } else if let Some(r) = after_f_trim.strip_prefix('=') {
                (Some("="), &r.trim_start())
            } else if let Some(r) = after_f_trim.strip_prefix('~') {
                (Some("~"), &r.trim_start())
            } else {
                (None, &after_f_trim)
            };

            let trimmed_val = raw_val.trim();
            let trimmed_low = trimmed_val.to_ascii_lowercase();
            if raw_op.is_none()
                && !clause_has_trailing_space
                && !trimmed_low.is_empty()
                && ("in".starts_with(&trimmed_low) || "not in".starts_with(&trimmed_low))
            {
                let rep_start = cursor_u16 - raw_val.encode_utf16().count();
                let ops = [
                    ("in", "in ", "inside book, chapter, testament, or pericope"),
                    ("not in", "not in ", "outside book, chapter, or testament"),
                ]
                .iter()
                .filter(|(lbl, _, _)| lbl.starts_with(&trimmed_low))
                .map(|(lbl, ins, det)| {
                    IntelliSenseItem::new(*lbl, *ins, *det, "operator", rep_start, cursor_u16)
                        .with_chain(true)
                })
                .collect::<Vec<_>>();
                if !ops.is_empty() {
                    return IntelliSenseResult {
                        context: "query_op",
                        label: "Operator".to_string(),
                        items: ops,
                    };
                }
            }

            if !trimmed_val.is_empty()
                && !matches!(trimmed_low.as_str(), "in" | "not" | "not in")
                && !trimmed_val.chars().any(|c| matches!(c, '(' | ')' | '"'))
            {
                let named = NAMED_SCOPES
                    .iter()
                    .find(|(k, _)| k.eq_ignore_ascii_case(trimmed_val));
                let parsed = if named.is_none() {
                    parse_ref(trimmed_val)
                } else {
                    None
                };
                let canonical = named
                    .map(|(k, _)| (*k).to_string())
                    .or_else(|| parsed.as_ref().map(|p| p.canonical.clone()));
                if let Some(canon) = canonical {
                    let already_canon =
                        raw_op.is_some() && raw_op != Some("~") && trimmed_val == canon;
                    if !(already_canon && clause_has_trailing_space) {
                        let rep_start = cursor_u16 - raw_val.encode_utf16().count();
                        let is_exact_verse = parsed
                            .as_ref()
                            .is_some_and(|p| p.verse_start.is_some() && p.verse_end == p.verse_start);
                        let fix_op = raw_op == Some("~") || (raw_op == Some("=") && !is_exact_verse);
                        let need_in = raw_op.is_none() || fix_op;
                        let full_start = if fix_op {
                            rep_start.saturating_sub(raw_op.unwrap_or("").len() + 1)
                        } else {
                            rep_start
                        };
                        let full_label = if need_in {
                            format!("in {}", canon)
                        } else {
                            canon.clone()
                        };
                        let full_insert = format!("{} ", full_label);
                        let detail = if let Some((_, d)) = named {
                            (*d).to_string()
                        } else if let Some(ref p) = parsed {
                            if p.chapter.is_none() {
                                lookup_book(&p.book)
                                    .map(|b| format!("{} ({})", b.name, b.testament))
                                    .unwrap_or_else(|| human_ref_label(&canon))
                            } else {
                                format!("{} · grab-bcv", human_ref_label(&canon))
                            }
                        } else {
                            human_ref_label(&canon)
                        };
                        let mut items = vec![IntelliSenseItem::new(
                            full_label,
                            full_insert,
                            detail,
                            "ref",
                            full_start,
                            cursor_u16,
                        )
                        .with_chain(false)];
                        if let Some(ref p) = parsed {
                            if p.chapter.is_none() && !need_in {
                                let bk_dot = format!("{}.", p.book);
                                let bk_name = lookup_book(&p.book).map(|b| b.name).unwrap_or(&p.book);
                                for ch in &req.provider.loaded_chapters {
                                    if ch.starts_with(&bk_dot) {
                                        let ch_num = ch.split('.').nth(1).unwrap_or("");
                                        items.push(
                                            IntelliSenseItem::new(
                                                ch.clone(),
                                                format!("{} ", ch),
                                                format!("{} ch. {}", bk_name, ch_num),
                                                "ref",
                                                rep_start,
                                                cursor_u16,
                                            )
                                            .with_chain(false),
                                        );
                                    }
                                    if items.len() >= 6 {
                                        break;
                                    }
                                }
                            }
                        }
                        return IntelliSenseResult {
                            context: "query_scope",
                            label: "Passage scope".to_string(),
                            items,
                        };
                    }
                }
            }
        }

        // 4b2. Value position: `<field> (=|!=|~|in) <partial-val>`
        if let Some((field, op, raw_val)) = parse_field_op_val_tail(clause) {
            let rep_start = cursor_u16 - raw_val.encode_utf16().count();
            let q = raw_val.trim_start_matches('"').to_ascii_lowercase();
            let res_items: Vec<IntelliSenseItem> = match field.as_str() {
                "strongs" => suggest_strongs(&q, rep_start, cursor_u16, &req.provider, true, false),
                "ref" | "from" | "to" | "links" => {
                    suggest_scope_list(raw_val, rep_start, cursor_u16, &req.provider, false)
                }
                _ if op == "in" => {
                    suggest_scope_list(raw_val, rep_start, cursor_u16, &req.provider, false)
                }
                "has" => HAS_VALUES
                    .iter()
                    .filter(|(k, _)| matches_prefix(k, &q))
                    .map(|(k, d)| {
                        IntelliSenseItem::new(*k, format!("{} ", k), *d, "keyword", rep_start, cursor_u16)
                            .with_chain(false)
                    })
                    .collect(),
                "by" | "actor" => suggest_actors(
                    &q,
                    rep_start,
                    cursor_u16,
                    doc_source,
                    &req.active_actor,
                    &req.provider,
                    " ",
                    false,
                    today,
                    true,
                    false,
                ),
                "verified" => {
                    let me = if req.active_actor.is_empty() {
                        "human:reader"
                    } else {
                        req.active_actor.as_str()
                    };
                    [
                        ("none".to_string(), "unverified items".to_string()),
                        (me.to_string(), format!("verified by {}", me)),
                        ("human:*".to_string(), "verified by any human".to_string()),
                    ]
                    .into_iter()
                    .filter(|(k, _)| k.to_ascii_lowercase().contains(&q))
                    .map(|(k, d)| {
                        IntelliSenseItem::new(k.clone(), format!("{} ", k), d, "actor", rep_start, cursor_u16)
                            .with_chain(false)
                    })
                    .collect()
                }
                "trusted" | "bidirectional" => ["true", "false"]
                    .iter()
                    .filter(|v| v.starts_with(&q))
                    .map(|v| {
                        let d = if field == "trusted" {
                            if *v == "true" {
                                "human, source, or verified AI"
                            } else {
                                "unverified AI proposals"
                            }
                        } else if *v == "true" {
                            "bidirectional <-> link"
                        } else {
                            "one-way -> link"
                        };
                        IntelliSenseItem::new(*v, format!("{} ", v), d, "value", rep_start, cursor_u16)
                            .with_chain(false)
                    })
                    .collect(),
                "style" => suggest_styles(&q, rep_start, cursor_u16, true, false),
                "rel" => suggest_rels(&q, rep_start, cursor_u16, " ", false),
                "tag" => suggest_tags(raw_val, rep_start, cursor_u16, None, doc_source, &req.provider, true),
                "plan" => suggest_plans(raw_val, rep_start, cursor_u16, doc_source, &req.provider, true),
                "tr" => TRANSLATION_CODES
                    .iter()
                    .filter(|(c, _)| matches_prefix(c, &q))
                    .map(|(c, d)| {
                        IntelliSenseItem::new(*c, format!("{} ", c), *d, "value", rep_start, cursor_u16)
                            .with_chain(false)
                    })
                    .collect(),
                "date" => {
                    let mut dates: Vec<String> = vec!["2026-*".to_string(), "2025-*".to_string(), today.to_string()];
                    for d in &req.provider.dates {
                        if !dates.contains(d) {
                            dates.push(d.clone());
                        }
                    }
                    dates
                        .into_iter()
                        .filter(|d| d.to_ascii_lowercase().starts_with(&q))
                        .take(7)
                        .map(|d| {
                            let det = if d.ends_with('*') { "year wildcard" } else { "ISO date" };
                            IntelliSenseItem::new(d.clone(), format!("{} ", d), det, "value", rep_start, cursor_u16)
                                .with_chain(false)
                        })
                        .collect()
                }
                "entity" => suggest_entities(raw_val, rep_start, cursor_u16, &req.provider, true),
                "kind" => ["mark", "xref", "note", "read"]
                    .iter()
                    .filter(|k| k.starts_with(&q))
                    .map(|k| {
                        IntelliSenseItem::new(*k, format!("{} ", k), "artifact kind", "keyword", rep_start, cursor_u16)
                            .with_chain(false)
                    })
                    .collect(),
                "testament" => [("OT", "Old Testament"), ("NT", "New Testament"), ("DC", "Deuterocanon")]
                    .iter()
                    .filter(|(t, _)| matches_prefix(t, &q))
                    .map(|(t, d)| {
                        IntelliSenseItem::new(*t, format!("{} ", t), *d, "ref", rep_start, cursor_u16)
                            .with_chain(false)
                    })
                    .collect(),
                "section" => CANON_SECTIONS
                    .iter()
                    .filter(|s| matches_prefix(s, &q))
                    .map(|s| {
                        let ins = if s.contains(' ') {
                            format!("\"{}\" ", s)
                        } else {
                            format!("{} ", s)
                        };
                        IntelliSenseItem::new(*s, ins, "canon section", "ref", rep_start, cursor_u16)
                            .with_chain(false)
                    })
                    .collect(),
                _ => Vec::new(),
            };
            if !res_items.is_empty() {
                return IntelliSenseResult {
                    context: "query_value",
                    label: format!("Value ({})", field),
                    items: res_items,
                };
            }
        }

        // 4c. Canonical `has no <partial>` and `has <partial>`
        if let Some(after_has_no) = clause_low.strip_prefix("has no ") {
            if after_has_no.chars().all(|c| c.is_ascii_alphabetic()) {
                let rep_start = cursor_u16 - after_has_no.encode_utf16().count();
                let items = HAS_NEGATED_VALUES
                    .iter()
                    .filter(|(k, _)| matches_prefix(k, after_has_no))
                    .map(|(k, d)| {
                        IntelliSenseItem::new(*k, format!("{} ", k), *d, "keyword", rep_start, cursor_u16)
                            .with_chain(false)
                    })
                    .collect();
                return IntelliSenseResult {
                    context: "query_has",
                    label: "Has no".to_string(),
                    items,
                };
            }
        }
        if let Some(after_has) = clause_low.strip_prefix("has ") {
            if after_has.chars().all(|c| c.is_ascii_alphabetic()) {
                let rep_start = cursor_u16 - after_has.encode_utf16().count();
                let mut items: Vec<IntelliSenseItem> = HAS_VALUES
                    .iter()
                    .filter(|(k, _)| matches_prefix(k, after_has))
                    .map(|(k, d)| {
                        IntelliSenseItem::new(*k, format!("{} ", k), *d, "keyword", rep_start, cursor_u16)
                            .with_chain(false)
                    })
                    .collect();
                if matches_prefix("no", after_has) {
                    items.push(
                        IntelliSenseItem::new("no", "no ", "negate — e.g. has no read", "keyword", rep_start, cursor_u16)
                            .with_chain(true),
                    );
                }
                return IntelliSenseResult {
                    context: "query_has",
                    label: "Has".to_string(),
                    items,
                };
            }
        }

        // 4d. Arrow operator position after a passage scope (`xrefs where ROM.8 `, `xrefs where NT `)
        let clause_toks: Vec<&str> = clause.split_whitespace().collect();
        if clause_toks.len() == 1 && clause_has_trailing_space {
            let tok = clause_toks[0];
            let is_known_field = ALL_QUERY_FIELDS
                .iter()
                .any(|f| f.eq_ignore_ascii_case(tok));
            if !is_known_field
                && (tok == "*"
                    || NAMED_SCOPES.iter().any(|(s, _)| s.eq_ignore_ascii_case(tok))
                    || CANON_SECTIONS.iter().any(|s| s.eq_ignore_ascii_case(tok))
                    || parse_ref(tok).is_some())
            {
                return IntelliSenseResult {
                    context: "query_arrow_op",
                    label: "Link direction".to_string(),
                    items: vec![
                        IntelliSenseItem::new("->", "-> ", "directed link to target (includes <->)", "operator", cursor_u16, cursor_u16)
                            .with_chain(true),
                        IntelliSenseItem::new("<->", "<-> ", "strictly bidirectional link", "operator", cursor_u16, cursor_u16)
                            .with_chain(true),
                        IntelliSenseItem::new("--", "-- ", "any link in either direction", "operator", cursor_u16, cursor_u16)
                            .with_chain(true),
                    ],
                };
            }

            // 5. Operator position immediately after `<known-field> `
            if is_known_field {
                let f = tok.to_ascii_lowercase();
                let ops: Vec<(&str, &str, &str, bool)> = if matches!(f.as_str(), "ref" | "from" | "to" | "links") {
                    vec![
                        ("in", "in ", "inside book, chapter, testament, or pericope", true),
                        ("!=", "!= ", "outside scope", true),
                    ]
                } else if f.starts_with("text") || f == "quote" {
                    vec![
                        ("~ \"\"", "~ \"\"", "case-insensitive substring match", false),
                        ("~ //i", "~ //i", "regex match", false),
                    ]
                } else {
                    vec![
                        ("=", "= ", "equals (supports * wildcard)", true),
                        ("!=", "!= ", "does not equal", true),
                    ]
                };
                return IntelliSenseResult {
                    context: "query_op",
                    label: "Operator".to_string(),
                    items: ops
                        .into_iter()
                        .map(|(lbl, ins, d, ch)| {
                            IntelliSenseItem::new(lbl, ins, d, "operator", cursor_u16, cursor_u16)
                                .with_chain(ch)
                        })
                        .collect(),
                };
            }
        }

        // 5b. Inline `#tag` shorthand in `where` (`artifacts where #...` -> `tag = #...`)
        if clause.starts_with('#')
            && clause[1..]
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
        {
            let rep_start = cursor_u16 - clause.encode_utf16().count();
            let items = suggest_tags(clause, rep_start, cursor_u16, None, doc_source, &req.provider, true)
                .into_iter()
                .map(|mut it| {
                    it.label = format!("tag = {}", it.label);
                    it.insert_text = format!("tag = {}", it.insert_text);
                    it.caret_offset = smart_caret_after_insert(it.replace_start, &it.insert_text);
                    it
                })
                .collect();
            return IntelliSenseResult {
                context: "query_tag",
                label: "Tag filter".to_string(),
                items,
            };
        }

        // 5c. Omitted-operator shorthands (`strongs grace`, `style gold`, `by ai`, `tag pneuma`, `text grace`)
        if clause_toks.len() == 2 && !clause_has_trailing_space {
            let f = clause_toks[0].to_ascii_lowercase();
            let raw_val = clause_toks[1];
            if !raw_val.chars().any(|c| matches!(c, '=' | '!' | '~' | '<' | '>' | '(' | ')')) {
                let rep_start = cursor_u16 - raw_val.encode_utf16().count();
                let hits: Vec<IntelliSenseItem> = match f.as_str() {
                    "strongs" => suggest_strongs(raw_val, rep_start, cursor_u16, &req.provider, true, true),
                    "style" => suggest_styles(raw_val, rep_start, cursor_u16, true, true),
                    "rel" => suggest_rels(raw_val, rep_start, cursor_u16, " ", true),
                    "by" => suggest_actors(raw_val, rep_start, cursor_u16, doc_source, &req.active_actor, &req.provider, " ", false, today, true, true),
                    "tag" => suggest_tags(raw_val, rep_start, cursor_u16, None, doc_source, &req.provider, true)
                        .into_iter()
                        .map(|mut it| {
                            it.label = format!("= {}", it.label);
                            it.insert_text = format!("= {}", it.insert_text);
                            it.caret_offset = smart_caret_after_insert(it.replace_start, &it.insert_text);
                            it
                        })
                        .collect(),
                    _ if f.starts_with("text") => vec![IntelliSenseItem::new(
                        format!("~ \"{}\"", raw_val),
                        format!("~ \"{}\" ", raw_val),
                        "case-insensitive text match",
                        "quote",
                        rep_start,
                        cursor_u16,
                    )
                    .with_chain(false)],
                    _ => Vec::new(),
                };
                if !hits.is_empty() {
                    return IntelliSenseResult {
                        context: "query_shorthand",
                        label: format!("Filter ({})", f),
                        items: hits,
                    };
                }
            }
        }

        // 6. Field position right after `where `, `and `, `or `, `not `, `(`
        if clause.chars().all(|c| c.is_ascii_alphabetic()) {
            let rep_start = cursor_u16 - clause.encode_utf16().count();
            let pool = target_fields_for(&target);
            let items: Vec<IntelliSenseItem> = pool
                .iter()
                .filter(|(lbl, _, _)| matches_prefix(lbl, clause))
                .take(8)
                .map(|(lbl, ins, det)| {
                    IntelliSenseItem::new(*lbl, *ins, *det, "field", rep_start, cursor_u16)
                        .with_chain(ins.ends_with(' ') || ins.ends_with('#'))
                })
                .collect();
            if !items.is_empty() {
                return IntelliSenseResult {
                    context: "query_field",
                    label: format!("Filter {}", target),
                    items,
                };
            }
        }
    }

    // 7. Combinators after a completed clause + space (`verses where ref in ROM `)
    if before_low.contains(" where ") && !before_low.contains(" limit ") {
        let last_word = if before.ends_with(' ') {
            ""
        } else {
            before.rsplit(' ').next().unwrap_or("")
        };
        if last_word.chars().all(|c| c.is_ascii_alphabetic()) {
            let rep_start = cursor_u16 - last_word.encode_utf16().count();
            let has_group = before_low.contains(" group by");
            let has_order = before_low.contains(" order by");
            let mut cands: Vec<(&str, &str, &str)> = Vec::new();
            if !has_group && !has_order {
                cands.push(("and", "and ", "combine another condition"));
                cands.push(("or", "or ", "match either condition"));
            }
            if !has_group {
                cands.push(("group by", "group by ", "group results by book, by, rel, plan, or date"));
            }
            if !has_order {
                cands.push(("order by", "order by ", "sort results by ref, date, by, or book"));
            }
            cands.push(("limit", "limit ", "cap the number of returned results"));
            let items: Vec<IntelliSenseItem> = cands
                .into_iter()
                .filter(|(lbl, _, _)| matches_prefix(lbl, last_word))
                .map(|(lbl, ins, det)| {
                    IntelliSenseItem::new(lbl, ins, det, "keyword", rep_start, cursor_u16)
                        .with_chain(true)
                })
                .collect();
            if !items.is_empty() {
                return IntelliSenseResult {
                    context: "query_combinator",
                    label: "Combinator".to_string(),
                    items,
                };
            }
        }
    }

    IntelliSenseResult::empty()
}

fn parse_field_op_val_tail(clause: &str) -> Option<(String, String, &str)> {
    // Parse `<field> (=|!=|~|in) <rawVal>` where rawVal has no whitespace or parens
    let trimmed = clause.trim_start();
    let mut f_end = 0;
    let bytes = trimmed.as_bytes();
    while f_end < bytes.len()
        && (bytes[f_end].is_ascii_alphabetic()
            || bytes[f_end] == b'['
            || bytes[f_end] == b']')
    {
        f_end += 1;
    }
    if f_end == 0 {
        return None;
    }
    let field = trimmed[..f_end].to_ascii_lowercase();
    let rest = trimmed[f_end..].trim_start();
    let (op, after_op) = if let Some(r) = rest.strip_prefix("!=") {
        ("!=", r)
    } else if let Some(r) = rest.strip_prefix('=') {
        ("=", r)
    } else if let Some(r) = rest.strip_prefix('~') {
        ("~", r)
    } else if rest.len() >= 2
        && rest[..2].eq_ignore_ascii_case("in")
        && (rest.len() == 2 || rest.as_bytes()[2].is_ascii_whitespace())
    {
        ("in", &rest[2..])
    } else {
        return None;
    };
    let val = after_op.trim_start();
    // If operator was `in` with no space yet (`ref in`), don't treat as value position
    if op == "in" && after_op.is_empty() {
        return None;
    }
    if val.chars().any(|c| c.is_whitespace() || c == '(' || c == ')') {
        return None;
    }
    if val.len() >= 2 && val.starts_with('"') && val[1..].contains('"') {
        return None;
    }
    Some((field, op.to_string(), val))
}

pub fn complete_leaf(req: &IntelliSenseRequest) -> IntelliSenseResult {
    match req.mode {
        IntelliSenseMode::Script => complete_script_mode(req),
        IntelliSenseMode::Inline => complete_inline_mode(req),
        IntelliSenseMode::Query => complete_query_mode(req),
    }
}

fn parse_provider_json(v: &JsonVal) -> IntelliSenseProvider {
    let mut p = IntelliSenseProvider::default();
    if let Some(tr) = v.get("activeTranslation").and_then(JsonVal::as_str) {
        p.active_translation = tr.to_string();
    }
    if let Some(vt) = v.get("verseText").and_then(JsonVal::as_str) {
        p.verse_text = Some(vt.to_string());
    }
    if let Some(JsonVal::Obj(entries)) = v.get("verseTexts") {
        for (k, val) in entries {
            if let Some(s) = val.as_str() {
                p.verse_texts.insert(k.clone(), s.to_string());
            }
        }
    }
    if let Some(arr) = v.get("loadedChapters").and_then(JsonVal::as_arr) {
        p.loaded_chapters = arr
            .iter()
            .filter_map(|x| x.as_str().map(str::to_string))
            .collect();
    }
    if let Some(arr) = v.get("sections").and_then(JsonVal::as_arr) {
        p.sections = arr
            .iter()
            .filter_map(|x| {
                let r = x.get("ref").and_then(JsonVal::as_str)?;
                let t = x.get("title").and_then(JsonVal::as_str).unwrap_or("");
                Some(ProviderSection {
                    ref_str: r.to_string(),
                    title: t.to_string(),
                })
            })
            .collect();
    }
    if let Some(JsonVal::Obj(entries)) = v.get("keyVerses") {
        for (k, val) in entries {
            if let Some(s) = val.as_str() {
                p.key_verses.insert(k.clone(), s.to_string());
            }
        }
    }
    if let Some(arr) = v.get("xrefs").and_then(JsonVal::as_arr) {
        p.xrefs = arr
            .iter()
            .filter_map(|x| {
                let r = x.get("ref").and_then(JsonVal::as_str)?;
                let votes = x.get("votes").and_then(JsonVal::as_i64).unwrap_or(0);
                let source = x
                    .get("source")
                    .and_then(JsonVal::as_str)
                    .unwrap_or("")
                    .to_string();
                Some(ProviderXref {
                    ref_str: r.to_string(),
                    votes,
                    source,
                })
            })
            .collect();
    }
    if let Some(arr) = v.get("topics").and_then(JsonVal::as_arr) {
        p.topics = arr.iter().filter_map(|x| x.as_str().map(str::to_string)).collect();
    }
    if let Some(arr) = v.get("canonicalTopics").and_then(JsonVal::as_arr) {
        p.canonical_topics = arr.iter().filter_map(|x| x.as_str().map(str::to_string)).collect();
    }
    if let Some(arr) = v.get("strongs").and_then(JsonVal::as_arr) {
        p.strongs = arr
            .iter()
            .filter_map(|x| {
                let code = x.get("code").and_then(JsonVal::as_str)?;
                Some(ProviderStrongs {
                    code: code.to_string(),
                    lemma: x.get("lemma").and_then(JsonVal::as_str).unwrap_or("").to_string(),
                    translit: x.get("translit").and_then(JsonVal::as_str).unwrap_or("").to_string(),
                    gloss: x.get("gloss").and_then(JsonVal::as_str).unwrap_or("").to_string(),
                })
            })
            .collect();
    }
    if let Some(arr) = v.get("entities").and_then(JsonVal::as_arr) {
        p.entities = arr
            .iter()
            .filter_map(|x| {
                let name = x.get("name").and_then(JsonVal::as_str)?;
                Some(ProviderEntity {
                    name: name.to_string(),
                    kind: x.get("kind").and_then(JsonVal::as_str).unwrap_or("entity").to_string(),
                    description: x
                        .get("description")
                        .and_then(JsonVal::as_str)
                        .unwrap_or("")
                        .to_string(),
                })
            })
            .collect();
    }
    if let Some(arr) = v.get("plans").and_then(JsonVal::as_arr) {
        p.plans = arr.iter().filter_map(|x| x.as_str().map(str::to_string)).collect();
    }
    if let Some(arr) = v.get("tags").and_then(JsonVal::as_arr) {
        p.tags = arr
            .iter()
            .filter_map(|x| {
                if let Some(s) = x.as_str() {
                    return Some(ProviderTag {
                        tag: s.to_string(),
                        count: 0,
                    });
                }
                let tag = x.get("tag").and_then(JsonVal::as_str)?;
                let count = x.get("count").and_then(JsonVal::as_i64).unwrap_or(0).max(0) as usize;
                Some(ProviderTag {
                    tag: tag.to_string(),
                    count,
                })
            })
            .collect();
    }
    if let Some(arr) = v.get("actors").and_then(JsonVal::as_arr) {
        p.actors = arr.iter().filter_map(|x| x.as_str().map(str::to_string)).collect();
    }
    if let Some(arr) = v.get("chains").and_then(JsonVal::as_arr) {
        p.chains = arr.iter().filter_map(|x| x.as_str().map(str::to_string)).collect();
    }
    if let Some(arr) = v.get("dates").and_then(JsonVal::as_arr) {
        p.dates = arr.iter().filter_map(|x| x.as_str().map(str::to_string)).collect();
    }
    p
}

pub fn complete_leaf_json(input_json: &str) -> String {
    let Ok(val) = parse_json(input_json) else {
        return IntelliSenseResult::empty().to_json();
    };
    let mode = val
        .get("mode")
        .and_then(JsonVal::as_str)
        .map(IntelliSenseMode::parse)
        .unwrap_or(IntelliSenseMode::Script);
    let text = val
        .get("text")
        .or_else(|| val.get("source"))
        .and_then(JsonVal::as_str)
        .unwrap_or("")
        .to_string();
    let cursor_utf16 = val
        .get("cursor")
        .and_then(JsonVal::as_f64)
        .map(|n| if n < 0.0 { 0 } else { n as usize })
        .unwrap_or_else(|| text.encode_utf16().count());
    let manual = val.get("manual").and_then(JsonVal::as_bool).unwrap_or(false);
    let scope = val.get("scope").and_then(JsonVal::as_str).map(str::to_string);
    let verse_ref = val.get("verseRef").and_then(JsonVal::as_str).map(str::to_string);
    let current_chapter = val
        .get("currentChapter")
        .and_then(JsonVal::as_str)
        .map(str::to_string);
    let today_iso = val
        .get("todayIso")
        .and_then(JsonVal::as_str)
        .filter(|s| !s.is_empty())
        .unwrap_or("2026-12-18")
        .to_string();
    let active_actor = val
        .get("activeActor")
        .and_then(JsonVal::as_str)
        .filter(|s| !s.is_empty())
        .unwrap_or("human:reader")
        .to_string();
    let source = val.get("source").and_then(JsonVal::as_str).map(str::to_string);
    let provider = val
        .get("provider")
        .map(parse_provider_json)
        .unwrap_or_default();

    let req = IntelliSenseRequest {
        mode,
        text,
        cursor_utf16,
        manual,
        scope,
        verse_ref,
        current_chapter,
        today_iso,
        active_actor,
        source,
        provider,
    };
    complete_leaf(&req).to_json()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn script_mode_covers_full_leaf_grammar_and_prose_silence() {
        // Blank line is silent on auto-trigger, populated on Ctrl+Space (manual)
        let blank_auto = complete_leaf(&IntelliSenseRequest {
            mode: IntelliSenseMode::Script,
            text: String::new(),
            cursor_utf16: 0,
            manual: false,
            current_chapter: Some("ROM.8".into()),
            ..Default::default()
        });
        assert!(blank_auto.items.is_empty());

        let blank_manual = complete_leaf(&IntelliSenseRequest {
            mode: IntelliSenseMode::Script,
            text: String::new(),
            cursor_utf16: 0,
            manual: true,
            current_chapter: Some("ROM.8".into()),
            ..Default::default()
        });
        assert!(blank_manual.items.iter().any(|i| i.label.starts_with("@ROM.8")));
        assert!(blank_manual.items.iter().any(|i| i.label.starts_with("rule")));
        assert!(blank_manual.items.iter().any(|i| i.label.starts_with("title")));

        // Multi-line `note:` prose stays quiet on commas & the word `in`, triggers on `[[`
        let prose = "@DEU.26.7-9\n  note: #route-bible [date 2026-09-01]\n    - God understands our sufferings, in ";
        let prose_res = complete_leaf(&IntelliSenseRequest {
            mode: IntelliSenseMode::Script,
            text: prose.into(),
            cursor_utf16: prose.encode_utf16().count(),
            manual: false,
            ..Default::default()
        });
        assert!(prose_res.items.is_empty(), "prose should never auto-trigger");

        let prose_wl = "@DEU.26.7-9\n  note:\n    - See [[ROM";
        let wl_res = complete_leaf(&IntelliSenseRequest {
            mode: IntelliSenseMode::Script,
            text: prose_wl.into(),
            cursor_utf16: prose_wl.encode_utf16().count(),
            manual: false,
            ..Default::default()
        });
        assert_eq!(wl_res.context, "wikilink");
        assert!(wl_res.items.iter().any(|i| i.label.starts_with("ROM")));

        // `mark ` -> styles with style_name + chain=true
        let s_mark = "@ROM.8.1\n  mark ";
        let mark_res = complete_leaf(&IntelliSenseRequest {
            mode: IntelliSenseMode::Script,
            text: s_mark.into(),
            cursor_utf16: s_mark.encode_utf16().count(),
            ..Default::default()
        });
        assert_eq!(mark_res.context, "mark_style");
        assert_eq!(mark_res.items[0].label, "gold");
        assert_eq!(mark_res.items[0].style_name.as_deref(), Some("gold"));
        assert!(mark_res.items[0].chain);

        // Progressive grab-bcv `@Rom 8:1` normalizes to ROM.8.1
        let s_prog = "by human:dylan\n@Rom 8:1";
        let prog_res = complete_leaf(&IntelliSenseRequest {
            mode: IntelliSenseMode::Script,
            text: s_prog.into(),
            cursor_utf16: s_prog.encode_utf16().count(),
            ..Default::default()
        });
        assert!(prog_res.items.iter().any(|i| i.insert_text == "ROM.8.1"));
    }

    #[test]
    fn inline_slash_mode_covers_commands_chaining_and_prose_silence() {
        // `/` slash palette lists full commands with real today date
        let slash = complete_leaf(&IntelliSenseRequest {
            mode: IntelliSenseMode::Inline,
            text: "/".into(),
            cursor_utf16: 1,
            verse_ref: Some("ROM.8.1".into()),
            today_iso: "2026-12-18".into(),
            ..Default::default()
        });
        assert_eq!(slash.context, "slash");
        assert!(slash.items.iter().any(|i| i.label == "/mark" && i.insert_text == "mark " && i.chain));
        assert!(slash.items.iter().any(|i| i.label == "/xref" && i.insert_text == "-> " && i.chain));
        assert!(slash.items.iter().any(|i| i.label == "/link" && i.insert_text == "[[]] " && i.chain));
        assert!(slash.items.iter().any(|i| i.label == "/read" && i.insert_text == "read 2026-12-18 "));

        // Chaining: after accepting `/mark` -> `mark ` -> highlight styles with zero offset drift!
        let mark_chain = complete_leaf(&IntelliSenseRequest {
            mode: IntelliSenseMode::Inline,
            text: "mark ".into(),
            cursor_utf16: 5,
            verse_ref: Some("ROM.8.1".into()),
            ..Default::default()
        });
        assert_eq!(mark_chain.context, "mark_style");
        assert_eq!(mark_chain.items[0].replace_start, 5);
        assert_eq!(mark_chain.items[0].replace_end, 5);
        assert_eq!(mark_chain.items[0].insert_text, "gold ");

        // Plain prose in inline notes composer stays silent
        let plain = complete_leaf(&IntelliSenseRequest {
            mode: IntelliSenseMode::Inline,
            text: "God understands our sufferings, in different ways".into(),
            cursor_utf16: 49,
            verse_ref: Some("DEU.26.7".into()),
            ..Default::default()
        });
        assert!(plain.items.is_empty());

        // `[[` inside inline note triggers wikilink completion
        let inline_wl = complete_leaf(&IntelliSenseRequest {
            mode: IntelliSenseMode::Inline,
            text: "See [[PSA.51".into(),
            cursor_utf16: 12,
            verse_ref: Some("ROM.8.1".into()),
            ..Default::default()
        });
        assert_eq!(inline_wl.context, "wikilink");
        assert!(inline_wl.items.iter().any(|i| i.label.starts_with("PSA.51")));
    }

    #[test]
    fn query_mode_covers_has_arrows_and_active_actor() {
        let has_res = complete_leaf(&IntelliSenseRequest {
            mode: IntelliSenseMode::Query,
            text: "verses where has ".into(),
            cursor_utf16: 17,
            ..Default::default()
        });
        assert_eq!(has_res.items[0].label, "note");
        assert!(has_res.items.iter().any(|i| i.label == "no"));
        assert!(!has_res.items.iter().any(|i| i.label == "="));

        let has_no_res = complete_leaf(&IntelliSenseRequest {
            mode: IntelliSenseMode::Query,
            text: "chapters where has no ".into(),
            cursor_utf16: 22,
            ..Default::default()
        });
        assert_eq!(has_no_res.items[0].label, "read");

        let arrow_op = complete_leaf(&IntelliSenseRequest {
            mode: IntelliSenseMode::Query,
            text: "xrefs where ROM.8 ".into(),
            cursor_utf16: 18,
            ..Default::default()
        });
        assert!(arrow_op.items.iter().any(|i| i.label == "->"));
        assert!(arrow_op.items.iter().any(|i| i.label == "<->"));
        assert!(arrow_op.items.iter().any(|i| i.label == "--"));

        let actor_res = complete_leaf(&IntelliSenseRequest {
            mode: IntelliSenseMode::Query,
            text: "notes where by = ".into(),
            cursor_utf16: 17,
            active_actor: "human:sarah".into(),
            ..Default::default()
        });
        assert_eq!(actor_res.items[0].label, "human:sarah");
    }

    #[test]
    fn grab_bcv_recommends_and_swaps_inline_across_script_and_notes() {
        // 1. Bare `Haggai 1` at column 0 in Raw `.leaf` -> `@HAG.1` inline swap + `@HAG.1.` verse picker
        let hag = complete_leaf(&IntelliSenseRequest {
            mode: IntelliSenseMode::Script,
            text: "Haggai 1".into(),
            cursor_utf16: 8,
            ..Default::default()
        });
        assert_eq!(hag.context, "grab_bcv_anchor");
        assert_eq!(hag.items[0].label, "@HAG.1");
        assert_eq!(hag.items[0].insert_text, "@HAG.1\n  ");
        assert_eq!(hag.items[0].replace_start, 0);
        assert_eq!(hag.items[0].replace_end, 8);
        assert!(hag.items[0].chain);
        assert!(hag.items.iter().any(|i| i.label == "@HAG.1." && i.insert_text == "@HAG.1." && i.chain));

        // 2. Bare `Rom 8:1-4` at column 0 -> `@ROM.8.1-4`
        let rom_range = complete_leaf(&IntelliSenseRequest {
            mode: IntelliSenseMode::Script,
            text: "by human:dylan\nRom 8:1-4".into(),
            cursor_utf16: 24,
            ..Default::default()
        });
        assert_eq!(rom_range.context, "grab_bcv_anchor");
        assert_eq!(rom_range.items[0].label, "@ROM.8.1-4");
        assert_eq!(rom_range.items[0].insert_text, "@ROM.8.1-4\n  ");
        assert_eq!(rom_range.items[0].replace_start, 15);
        assert_eq!(rom_range.items[0].replace_end, 24);

        // 3. Bare book name `Haggai` at col 0 -> `@HAG.` + `@HAG.1`, while `ru` stays `rule ""` (NOT Ruth!)
        let bare_bk = complete_leaf(&IntelliSenseRequest {
            mode: IntelliSenseMode::Script,
            text: "Haggai".into(),
            cursor_utf16: 6,
            ..Default::default()
        });
        assert_eq!(bare_bk.context, "grab_bcv_anchor");
        assert_eq!(bare_bk.items[0].label, "@HAG.");
        assert_eq!(bare_bk.items[0].insert_text, "@HAG.");

        let ru = complete_leaf(&IntelliSenseRequest {
            mode: IntelliSenseMode::Script,
            text: "ru".into(),
            cursor_utf16: 2,
            ..Default::default()
        });
        assert_eq!(ru.context, "top_level");
        assert_eq!(ru.items[0].label, "rule \"\"");
        assert!(!ru.items.iter().any(|i| i.label.contains("RUT")));

        // 4. `@Haggai 1` (with `@`) also surfaces chapter-level `HAG.1`
        let at_hag = complete_leaf(&IntelliSenseRequest {
            mode: IntelliSenseMode::Script,
            text: "@Haggai 1".into(),
            cursor_utf16: 9,
            ..Default::default()
        });
        assert_eq!(at_hag.context, "anchor");
        assert_eq!(at_hag.items[0].insert_text, "HAG.1");

        // 5. Indented `xref Haggai 1` without arrow -> `-> HAG.1 ` and `<-> HAG.1 `
        let xref_bare = complete_leaf(&IntelliSenseRequest {
            mode: IntelliSenseMode::Script,
            text: "@ROM.8.1\n  xref Haggai 1".into(),
            cursor_utf16: 24,
            ..Default::default()
        });
        assert_eq!(xref_bare.context, "grab_bcv_xref");
        assert_eq!(xref_bare.items[0].label, "-> HAG.1");
        assert_eq!(xref_bare.items[0].insert_text, "-> HAG.1 ");
        assert_eq!(xref_bare.items[0].replace_start, 16);
        assert_eq!(xref_bare.items[1].label, "<-> HAG.1");

        // 6. Prose inline note `"Echoes Mat 6:33"` and multi-line `note:` `- See Haggai 1:4` -> `[[REF]] `
        let note_q = "@HAG.1\n  note \"Echoes Mat 6:33";
        let note_q_res = complete_leaf(&IntelliSenseRequest {
            mode: IntelliSenseMode::Script,
            text: note_q.into(),
            cursor_utf16: note_q.encode_utf16().count(),
            ..Default::default()
        });
        assert_eq!(note_q_res.context, "grab_bcv_link");
        assert_eq!(note_q_res.items[0].label, "[[MAT.6.33]]");
        assert_eq!(note_q_res.items[0].insert_text, "[[MAT.6.33]] ");
        assert_eq!(note_q_res.items[0].replace_start, note_q.find("Mat").unwrap());

        let note_ml = "@HAG.1\n  note:\n    - See 1 Cor 13:4-7";
        let note_ml_res = complete_leaf(&IntelliSenseRequest {
            mode: IntelliSenseMode::Script,
            text: note_ml.into(),
            cursor_utf16: note_ml.encode_utf16().count(),
            ..Default::default()
        });
        assert_eq!(note_ml_res.context, "grab_bcv_link");
        assert_eq!(note_ml_res.items[0].label, "[[1CO.13.4-7]]");
        assert_eq!(note_ml_res.items[0].replace_start, note_ml.find("1 Cor").unwrap());

        // 7. Prose stopword guard: `This is 1`, `I am 2`, `Good job 2` must NOT false-trigger!
        for safe_prose in [
            "@HAG.1\n  note:\n    - This is 1",
            "@HAG.1\n  note:\n    - I am 2",
            "@HAG.1\n  note:\n    - Good job 2",
            "@HAG.1\n  note \"mark 1",
        ] {
            let res = complete_leaf(&IntelliSenseRequest {
                mode: IntelliSenseMode::Script,
                text: safe_prose.into(),
                cursor_utf16: safe_prose.encode_utf16().count(),
                ..Default::default()
            });
            assert!(res.items.is_empty(), "expected prose silence for `{}`", safe_prose);
        }

        // Capitalized `Is 53` or verse-separated `is 53:5` DO trigger
        let isa_cap = "@HAG.1\n  note:\n    - See Is 53";
        let isa_cap_res = complete_leaf(&IntelliSenseRequest {
            mode: IntelliSenseMode::Script,
            text: isa_cap.into(),
            cursor_utf16: isa_cap.encode_utf16().count(),
            ..Default::default()
        });
        assert_eq!(isa_cap_res.items[0].label, "[[ISA.53]]");

        let isa_v = "@HAG.1\n  note:\n    - see is 53:5";
        let isa_v_res = complete_leaf(&IntelliSenseRequest {
            mode: IntelliSenseMode::Script,
            text: isa_v.into(),
            cursor_utf16: isa_v.encode_utf16().count(),
            ..Default::default()
        });
        assert_eq!(isa_v_res.items[0].label, "[[ISA.53.5]]");

        // 8. Notes `/` inline composer: bare `Haggai 1` offers `-> HAG.1` & `[[HAG.1]]`; prose `Echoes Mat 6:33` swaps to `[[MAT.6.33]]`
        let inl_bare = complete_leaf(&IntelliSenseRequest {
            mode: IntelliSenseMode::Inline,
            text: "Haggai 1".into(),
            cursor_utf16: 8,
            verse_ref: Some("ROM.8.1".into()),
            ..Default::default()
        });
        assert_eq!(inl_bare.context, "grab_bcv_inline");
        assert_eq!(inl_bare.items[0].label, "-> HAG.1");
        assert_eq!(inl_bare.items[0].replace_start, 0);
        assert_eq!(inl_bare.items[1].label, "[[HAG.1]]");

        let inl_prose = complete_leaf(&IntelliSenseRequest {
            mode: IntelliSenseMode::Inline,
            text: "Echoes Mat 6:33".into(),
            cursor_utf16: 15,
            verse_ref: Some("HAG.1.1".into()),
            ..Default::default()
        });
        assert_eq!(inl_prose.context, "grab_bcv_link");
        assert_eq!(inl_prose.items[0].label, "[[MAT.6.33]]");
        assert_eq!(inl_prose.items[0].replace_start, 7);
    }

    #[test]
    fn prose_to_leaf_intellisense_gets_syntax_out_of_the_way() {
        // 1. `ref + free text = note` at col 0 (preserving trailing #tags and auto-linking trailing refs)
        let ref_note = "Haggai 1 God calls them to rebuild #obedience";
        let rn = complete_leaf(&IntelliSenseRequest {
            mode: IntelliSenseMode::Script,
            text: ref_note.into(),
            cursor_utf16: ref_note.encode_utf16().count(),
            ..Default::default()
        });
        assert_eq!(rn.context, "grab_bcv_note");
        assert_eq!(rn.items[0].insert_text, "@HAG.1\n  note: #obedience [date 2026-12-18]\n    God calls them to rebuild");
        assert_eq!(rn.items[1].insert_text, "@HAG.1\n  note: #obedience [date 2026-12-18]\n    - God calls them to rebuild");

        // 2. `ref` under `@`: external -> xref, same -> highlight, narrower sub-ref -> `@sub\n  mark gold`
        let ext = "@HAG.1\n  Mat 6:33";
        let ext_res = complete_leaf(&IntelliSenseRequest {
            mode: IntelliSenseMode::Script,
            text: ext.into(),
            cursor_utf16: ext.encode_utf16().count(),
            ..Default::default()
        });
        assert_eq!(ext_res.context, "grab_bcv_xref");
        assert_eq!(ext_res.items[0].insert_text, "xref -> MAT.6.33 ");
        assert_eq!(ext_res.items[0].replace_start, 9);

        let same = "@ROM.8.1\n  Rom 8:1";
        let same_res = complete_leaf(&IntelliSenseRequest {
            mode: IntelliSenseMode::Script,
            text: same.into(),
            cursor_utf16: same.encode_utf16().count(),
            ..Default::default()
        });
        assert_eq!(same_res.context, "grab_bcv_under_anchor");
        assert_eq!(same_res.items[0].insert_text, "mark gold ");
        assert_eq!(same_res.items[0].style_name.as_deref(), Some("gold"));
        assert!(same_res.items[0].chain);

        let sub = "@HAG.1\n  Haggai 1:4";
        let sub_res = complete_leaf(&IntelliSenseRequest {
            mode: IntelliSenseMode::Script,
            text: sub.into(),
            cursor_utf16: sub.encode_utf16().count(),
            ..Default::default()
        });
        assert_eq!(sub_res.context, "grab_bcv_under_anchor");
        assert_eq!(sub_res.items[0].insert_text, "@HAG.1.4\n  mark gold ");
        assert_eq!(sub_res.items[0].replace_start, 7);

        // 3. External ref + relation word under `@` -> `xref -> REF [rel ...]`
        let rel = "@HAG.1\n  Isa 53:5 fulfills";
        let rel_res = complete_leaf(&IntelliSenseRequest {
            mode: IntelliSenseMode::Script,
            text: rel.into(),
            cursor_utf16: rel.encode_utf16().count(),
            ..Default::default()
        });
        assert_eq!(rel_res.items[0].insert_text, "xref -> ISA.53.5 [rel fulfills] ");

        // 4. Bare style under `@` and `<ref> <style>` at col 0 -> `mark <style> `
        let bare_style = "@HAG.1\n  gold";
        let bs_res = complete_leaf(&IntelliSenseRequest {
            mode: IntelliSenseMode::Script,
            text: bare_style.into(),
            cursor_utf16: bare_style.encode_utf16().count(),
            ..Default::default()
        });
        assert_eq!(bs_res.items[0].insert_text, "mark gold ");
        assert!(bs_res.items[0].chain);

        let ref_style = "Rom 8:1 blue";
        let rs_res = complete_leaf(&IntelliSenseRequest {
            mode: IntelliSenseMode::Script,
            text: ref_style.into(),
            cursor_utf16: ref_style.encode_utf16().count(),
            ..Default::default()
        });
        assert_eq!(rs_res.items[0].insert_text, "@ROM.8.1\n  mark blue ");
        assert_eq!(rs_res.items[0].style_name.as_deref(), Some("blue"));

        // 5. `read <ref>`, `<ref> read`, and `<ref> -> <ref2>` at col 0
        let read_ref = "read Haggai 1";
        let rr_res = complete_leaf(&IntelliSenseRequest {
            mode: IntelliSenseMode::Script,
            text: read_ref.into(),
            cursor_utf16: read_ref.encode_utf16().count(),
            today_iso: "2026-12-18".into(),
            ..Default::default()
        });
        assert_eq!(rr_res.items[0].insert_text, "@HAG.1\n  read 2026-12-18 ");

        let ref_arrow = "Rom 8:1 -> Gal 5:16";
        let ra_res = complete_leaf(&IntelliSenseRequest {
            mode: IntelliSenseMode::Script,
            text: ref_arrow.into(),
            cursor_utf16: ref_arrow.encode_utf16().count(),
            ..Default::default()
        });
        assert_eq!(ra_res.items[0].insert_text, "@ROM.8.1\n  xref -> GAL.5.16 ");

        // 6. Bare `- bullet` and plain free text under `@` -> `note:` / `note "..."`
        let bullet = "@HAG.1\n  - Consider your ways";
        let bul_res = complete_leaf(&IntelliSenseRequest {
            mode: IntelliSenseMode::Script,
            text: bullet.into(),
            cursor_utf16: bullet.encode_utf16().count(),
            ..Default::default()
        });
        assert_eq!(bul_res.items[0].insert_text, "note: [date 2026-12-18]\n    - Consider your ways");

        let prose_under = "@HAG.1\n  Echoes Mat 6:33";
        let pu_res = complete_leaf(&IntelliSenseRequest {
            mode: IntelliSenseMode::Script,
            text: prose_under.into(),
            cursor_utf16: prose_under.encode_utf16().count(),
            ..Default::default()
        });
        assert_eq!(pu_res.items[0].insert_text, "note: [date 2026-12-18]\n    Echoes [[MAT.6.33]]");
        assert!(pu_res.items.iter().any(|i| i.insert_text == "xref -> MAT.6.33 "));

        // 7. Inline Notes composer: bare `gold` -> `mark gold `; same ref `Rom 8:1` -> `mark gold `
        let inl_gold = complete_leaf(&IntelliSenseRequest {
            mode: IntelliSenseMode::Inline,
            text: "gold".into(),
            cursor_utf16: 4,
            verse_ref: Some("ROM.8.1".into()),
            ..Default::default()
        });
        assert_eq!(inl_gold.items[0].insert_text, "mark gold ");

        let inl_same = complete_leaf(&IntelliSenseRequest {
            mode: IntelliSenseMode::Inline,
            text: "Rom 8:1".into(),
            cursor_utf16: 7,
            verse_ref: Some("ROM.8.1".into()),
            ..Default::default()
        });
        assert_eq!(inl_same.items[0].insert_text, "mark gold ");
    }

    #[test]
    fn note_refs_expand_to_inline_scripture_quotes() {
        let mut provider = IntelliSenseProvider {
            active_translation: "BSB".into(),
            ..Default::default()
        };
        provider.verse_texts.insert(
            "MAT.6.33".into(),
            "But seek first the kingdom of God and His righteousness, and all these things will be added unto you.".into(),
        );
        provider.verse_texts.insert(
            "ROM.8.1".into(),
            "Therefore, there is now no condemnation for those who are in Christ Jesus.".into(),
        );
        provider.verse_texts.insert(
            "ROM.8.2".into(),
            "For in Christ Jesus the law of the Spirit of life set you free.".into(),
        );

        // 1. Notes `/` inline prose: `Echoes Mat 6:33` -> `[[MAT.6.33]]` + `Quote Matthew 6:33`
        let inl = complete_leaf(&IntelliSenseRequest {
            mode: IntelliSenseMode::Inline,
            text: "Echoes Mat 6:33".into(),
            cursor_utf16: 15,
            verse_ref: Some("HAG.1.1".into()),
            provider: provider.clone(),
            ..Default::default()
        });
        assert_eq!(inl.items[0].label, "[[MAT.6.33]]");
        assert_eq!(inl.items[1].label, "Quote Matthew 6:33");
        assert_eq!(inl.items[1].kind, "quote");
        assert_eq!(inl.items[1].replace_start, 7);
        assert!(inl.items[1].insert_text.starts_with("“But seek first the kingdom of God"));
        assert!(inl.items[1].insert_text.ends_with("([[MAT.6.33]]) "));

        // 2. Multi-verse range in Raw `note:` body: `- Compare Rom 8:1-2` -> expands BOTH verses!
        let ml = "@HAG.1\n  note:\n    - Compare Rom 8:1-2";
        let ml_res = complete_leaf(&IntelliSenseRequest {
            mode: IntelliSenseMode::Script,
            text: ml.into(),
            cursor_utf16: ml.encode_utf16().count(),
            provider: provider.clone(),
            ..Default::default()
        });
        let q = ml_res.items.iter().find(|i| i.kind == "quote").expect("expected Quote item");
        assert_eq!(q.label, "Quote Romans 8:1–2");
        assert!(q.insert_text.contains("no condemnation") && q.insert_text.contains("law of the Spirit"));
        assert!(q.insert_text.ends_with("([[ROM.8.1-2]]) "));

        // 3. Explicit `[[Mat 6:33` wikilink in Notes `/` also offers Quote replacing `[[`!
        let wl = "See [[Mat 6:33";
        let wl_res = complete_leaf(&IntelliSenseRequest {
            mode: IntelliSenseMode::Inline,
            text: wl.into(),
            cursor_utf16: wl.encode_utf16().count(),
            verse_ref: Some("HAG.1.1".into()),
            provider: provider.clone(),
            ..Default::default()
        });
        let wl_q = wl_res.items.iter().find(|i| i.kind == "quote").expect("expected wikilink Quote item");
        assert_eq!(wl_q.replace_start, 4); // replaces starting at `[[`
        assert!(wl_q.insert_text.starts_with("“But seek first"));

        // 4. Raw `note "..."` sanitizes any ASCII `"` inside quoted verse text
        let mut p_ascii = provider.clone();
        p_ascii.verse_texts.insert("HAG.1.4".into(), "He said, \"Is it a time for you?\"".into());
        let dq = "@HAG.1\n  note \"See Haggai 1:4";
        let dq_res = complete_leaf(&IntelliSenseRequest {
            mode: IntelliSenseMode::Script,
            text: dq.into(),
            cursor_utf16: dq.encode_utf16().count(),
            provider: p_ascii,
            ..Default::default()
        });
        let dq_q = dq_res.items.iter().find(|i| i.kind == "quote").expect("expected quote inside note \"...\"");
        assert!(!dq_q.insert_text.contains('"'), "must never emit raw ASCII quote inside note \"...\"");
    }

    #[test]
    fn accepting_intellisense_auto_indents_block_statements_when_needed() {
        fn apply(text: &str, item: &IntelliSenseItem) -> (String, usize) {
            let (s_byte, _) = utf16_to_byte(text, item.replace_start);
            let (e_byte, _) = utf16_to_byte(text, item.replace_end);
            let mut out = String::new();
            out.push_str(&text[..s_byte]);
            out.push_str(&item.insert_text);
            out.push_str(&text[e_byte..]);
            (out, item.caret_offset)
        }

        // 1. Column-0 prefixes inside `@REF` auto-indent with two spaces
        for (line, expected, expect_prefix_label) in [
            ("ma", "@ROM.8.1\n  mark ", "mark"),
            ("mark", "@ROM.8.1\n  mark ", "mark"),
            ("no", "@ROM.8.1\n  note: [date 2026-12-18]\n    ", "note:"),
            ("note", "@ROM.8.1\n  note: [date 2026-12-18]\n    ", "note:"),
            ("xr", "@ROM.8.1\n  xref -> ", "xref ->"),
            ("xref", "@ROM.8.1\n  xref -> ", "xref ->"),
            ("re", "@ROM.8.1\n  read 2026-12-18 ", "read"),
            ("read", "@ROM.8.1\n  read 2026-12-18 ", "read"),
            ("gold", "@ROM.8.1\n  mark gold ", "mark gold"),
            ("- Consider your ways", "@ROM.8.1\n  note: [date 2026-12-18]\n    - Consider your ways", "note: (outline)"),
        ] {
            let src = format!("@ROM.8.1\n{}", line);
            let res = complete_leaf(&IntelliSenseRequest {
                mode: IntelliSenseMode::Script,
                text: src.clone(),
                cursor_utf16: src.encode_utf16().count(),
                today_iso: "2026-12-18".into(),
                ..Default::default()
            });
            let item = res
                .items
                .iter()
                .find(|i| i.label == expect_prefix_label)
                .unwrap_or_else(|| panic!("expected `{}` for `{}` (got {:?})", expect_prefix_label, line, res.items));
            let (after, caret) = apply(&src, item);
            assert_eq!(after, expected, "auto-indent mismatch for `{}`", line);
            assert_eq!(caret, after.encode_utf16().count(), "caret mismatch for `{}`", line);
        }

        // 2. Column-0 mid-statement completions inside `@REF` auto-indent the whole line
        let mark_style_src = "@ROM.8.1\nmark g";
        let ms_res = complete_leaf(&IntelliSenseRequest {
            mode: IntelliSenseMode::Script,
            text: mark_style_src.into(),
            cursor_utf16: mark_style_src.encode_utf16().count(),
            ..Default::default()
        });
        let (ms_after, ms_caret) = apply(mark_style_src, &ms_res.items[0]);
        assert_eq!(ms_after, "@ROM.8.1\n  mark gold ");
        assert_eq!(ms_caret, ms_after.encode_utf16().count());

        let xref_src = "@ROM.8.1\nxref -> ROM.5.1";
        let xr_res = complete_leaf(&IntelliSenseRequest {
            mode: IntelliSenseMode::Script,
            text: xref_src.into(),
            cursor_utf16: xref_src.encode_utf16().count(),
            ..Default::default()
        });
        let rom_item = xr_res.items.iter().find(|i| i.label == "ROM.5.1").expect("ROM.5.1");
        let (xr_after, xr_caret) = apply(xref_src, rom_item);
        assert_eq!(xr_after, "@ROM.8.1\n  xref -> ROM.5.1");
        assert_eq!(xr_caret, xr_after.encode_utf16().count());

        // Caret-back items (e.g. `"phrase"` inside `mark gold `) keep caret inside quotes after +2 shift
        let quote_src = "@ROM.8.1\nmark gold ";
        let q_res = complete_leaf(&IntelliSenseRequest {
            mode: IntelliSenseMode::Script,
            text: quote_src.into(),
            cursor_utf16: quote_src.encode_utf16().count(),
            manual: true,
            ..Default::default()
        });
        let q_item = q_res.items.iter().find(|i| i.label == "\"phrase\"").expect("phrase item");
        let (q_after, q_caret) = apply(quote_src, q_item);
        assert_eq!(q_after, "@ROM.8.1\n  mark gold \"\" ");
        assert_eq!(&q_after[..q_caret], "@ROM.8.1\n  mark gold \"");

        // 3. Column-0 inside `rule` and `chain` blocks auto-indents body lines, while inline `rule` stays col 0
        let rule_wh = "rule \"Spirit\"\nwh";
        let rwh_res = complete_leaf(&IntelliSenseRequest {
            mode: IntelliSenseMode::Script,
            text: rule_wh.into(),
            cursor_utf16: rule_wh.encode_utf16().count(),
            ..Default::default()
        });
        let (rwh_after, _) = apply(rule_wh, &rwh_res.items[0]);
        assert_eq!(rwh_after, "rule \"Spirit\"\n  where ");

        let rule_where_ref = "rule \"Spirit\"\nwhere ref in ROM.8";
        let rwr_res = complete_leaf(&IntelliSenseRequest {
            mode: IntelliSenseMode::Script,
            text: rule_where_ref.into(),
            cursor_utf16: rule_where_ref.encode_utf16().count(),
            ..Default::default()
        });
        let (rwr_after, _) = apply(rule_where_ref, &rwr_res.items[0]);
        assert!(rwr_after.starts_with("rule \"Spirit\"\n  where ref in ROM.8"));

        let inline_rule = "rule \"Spirit\" where ref in ROM.8";
        let ir_res = complete_leaf(&IntelliSenseRequest {
            mode: IntelliSenseMode::Script,
            text: inline_rule.into(),
            cursor_utf16: inline_rule.encode_utf16().count(),
            ..Default::default()
        });
        let (ir_after, _) = apply(inline_rule, &ir_res.items[0]);
        assert!(ir_after.starts_with("rule \"Spirit\" where ref in ROM.8"), "inline rule must stay at col 0");

        let chain_hop = "chain \"Seed\"\nGEN.3.15 -> ISA.53.5";
        let ch_res = complete_leaf(&IntelliSenseRequest {
            mode: IntelliSenseMode::Script,
            text: chain_hop.into(),
            cursor_utf16: chain_hop.encode_utf16().count(),
            ..Default::default()
        });
        let isa_item = ch_res.items.iter().find(|i| i.label == "ISA.53.5").expect("ISA.53.5");
        let (ch_after, _) = apply(chain_hop, isa_item);
        assert_eq!(ch_after, "chain \"Seed\"\n  GEN.3.15 -> ISA.53.5");

        // 4. Open `note:` body continuation at col 0 auto-indents to 4 spaces
        let note_cont = "@ROM.8.1\n  note:\n- See [[ROM.5.1";
        let nc_res = complete_leaf(&IntelliSenseRequest {
            mode: IntelliSenseMode::Script,
            text: note_cont.into(),
            cursor_utf16: note_cont.encode_utf16().count(),
            ..Default::default()
        });
        let nc_item = nc_res.items.iter().find(|i| i.label == "ROM.5.1").expect("ROM.5.1");
        let (nc_after, nc_caret) = apply(note_cont, nc_item);
        assert_eq!(nc_after, "@ROM.8.1\n  note:\n    - See [[ROM.5.1]] ");
        assert_eq!(nc_caret, nc_after.encode_utf16().count());

        // 5. Already-indented lines never double-indent, and col-0 top-level `rule` / `read Haggai 1` stay at col 0
        let indented_mark = "@ROM.8.1\n  mark g";
        let im_res = complete_leaf(&IntelliSenseRequest {
            mode: IntelliSenseMode::Script,
            text: indented_mark.into(),
            cursor_utf16: indented_mark.encode_utf16().count(),
            ..Default::default()
        });
        let (im_after, _) = apply(indented_mark, &im_res.items[0]);
        assert_eq!(im_after, "@ROM.8.1\n  mark gold ");

        let col0_rule = "@ROM.8.1\nru";
        let cr_res = complete_leaf(&IntelliSenseRequest {
            mode: IntelliSenseMode::Script,
            text: col0_rule.into(),
            cursor_utf16: col0_rule.encode_utf16().count(),
            ..Default::default()
        });
        let (cr_after, _) = apply(col0_rule, &cr_res.items[0]);
        assert_eq!(cr_after, "@ROM.8.1\nrule \"\"");

        let col0_read_ref = "@ROM.8.1\nread Haggai 1";
        let rr_res = complete_leaf(&IntelliSenseRequest {
            mode: IntelliSenseMode::Script,
            text: col0_read_ref.into(),
            cursor_utf16: col0_read_ref.encode_utf16().count(),
            today_iso: "2026-12-18".into(),
            ..Default::default()
        });
        let (rr_after, _) = apply(col0_read_ref, &rr_res.items[0]);
        assert_eq!(rr_after, "@ROM.8.1\n@HAG.1\n  read 2026-12-18 ");
    }
}
