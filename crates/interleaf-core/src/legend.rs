use crate::json::{parse_json, push_json_escaped, push_json_usize, JsonVal};
use crate::refs::{lookup_book, BOOKS};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScriptLegendItem {
    pub token: String,
    pub insert: String,
    pub kind: &'static str,
    pub hint: String,
    pub replace_start_utf16: usize,
    pub replace_end_utf16: usize,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScriptLegend {
    pub context: &'static str,
    pub label: String,
    pub items: Vec<ScriptLegendItem>,
}

impl ScriptLegend {
    pub fn to_json(&self) -> String {
        let mut out = String::with_capacity(self.items.len() * 96 + 64);
        out.push_str("{\"context\":");
        push_json_escaped(&mut out, self.context);
        out.push_str(",\"label\":");
        push_json_escaped(&mut out, &self.label);
        out.push_str(",\"items\":[");
        for (i, item) in self.items.iter().enumerate() {
            if i > 0 {
                out.push(',');
            }
            out.push_str("{\"token\":");
            push_json_escaped(&mut out, &item.token);
            out.push_str(",\"insert\":");
            push_json_escaped(&mut out, &item.insert);
            out.push_str(",\"kind\":");
            push_json_escaped(&mut out, item.kind);
            out.push_str(",\"hint\":");
            push_json_escaped(&mut out, &item.hint);
            out.push_str(",\"replaceStart\":");
            push_json_usize(&mut out, item.replace_start_utf16);
            out.push_str(",\"replaceEnd\":");
            push_json_usize(&mut out, item.replace_end_utf16);
            out.push('}');
        }
        out.push_str("]}");
        out
    }
}

const MARK_STYLES: &[(&str, &str)] = &[
    ("gold", "Gold highlight"),
    ("blue", "Blue highlight"),
    ("green", "Green highlight"),
    ("pink", "Pink highlight"),
    ("purple", "Purple highlight"),
    ("orange", "Orange highlight"),
    ("underline", "Underline highlight"),
];

const META_KEYS: &[(&str, &str, &str)] = &[
    ("date", "date ", "ISO date (YYYY-MM-DD)"),
    ("plan", "plan \"\"", "Reading plan name"),
    ("rel", "rel \"\"", "Cross-reference relation"),
    ("tr", "tr BSB", "Anchored translation"),
    ("by", "by human:", "Author override"),
    ("status", "status ", "Verification status"),
    ("verified", "verified human:", "Human verification"),
    ("confidence", "confidence 0.9", "AI confidence score"),
];

const WHERE_TOKENS: &[(&str, &str, &str, &str)] = &[
    ("strongs =", "strongs = ", "field", "Match Strong's lemma"),
    ("text ~", "text ~ \"\"", "field", "Match verse text"),
    ("tag =", "tag = #", "field", "Match artifact tag"),
    ("ref in", "ref in ", "field", "Limit to passage scope"),
    ("by =", "by = ", "field", "Filter by author"),
    ("verified =", "verified = ", "field", "Filter verification state"),
    ("and", "and ", "operator", "Combine conditions"),
    ("or", "or ", "operator", "Alternate condition"),
    ("not", "not ", "operator", "Negate condition"),
    ("->", "-> ", "operator", "Rule action"),
];

const POPULAR_BOOKS: &[&str] = &["GEN", "PSA", "ISA", "MAT", "JHN", "ROM", "EPH", "HEB", "REV"];
const DEFAULT_TAGS: &[&str] = &["#overview", "#grace", "#covenant", "#gospel", "#spirit", "#promise"];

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
                if (actor.starts_with("human:") || actor.starts_with("ai:"))
                    && !out.iter().any(|a| a == actor)
                {
                    out.push(actor.to_string());
                }
            }
        }
    }
    out
}

fn find_active_anchor(before_line: &str) -> (Option<String>, bool) {
    let mut active_anchor: Option<String> = None;
    let mut seen_body = false;
    for line in before_line.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with("//") {
            continue;
        }
        if let Some(rest) = trimmed.strip_prefix('@') {
            seen_body = true;
            if let Some(tok) = rest.split_whitespace().next() {
                if !tok.is_empty() {
                    active_anchor = Some(tok.to_string());
                }
            }
        } else if !line.starts_with(' ') && !line.starts_with('\t') {
            if trimmed.starts_with("rule ") || trimmed.starts_with("chain ") {
                seen_body = true;
                active_anchor = None;
            }
        }
    }
    (active_anchor, seen_body)
}

/// Scans `line_prefix` outside quotes to detect:
/// - whether cursor is inside an unclosed `"..."` quote
/// - byte offset of the last unclosed `[` (if inside a metadata bracket)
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

fn partial_word_bounds(line_prefix: &str, line_start_utf16: usize, cursor_utf16: usize) -> (&str, usize, usize) {
    let trimmed_end = line_prefix.len();
    let mut start = trimmed_end;
    let bytes = line_prefix.as_bytes();
    while start > 0 {
        let b = bytes[start - 1];
        if b.is_ascii_whitespace() || b == b'[' || b == b',' || b == b']' {
            break;
        }
        start -= 1;
    }
    let word = &line_prefix[start..];
    let start_u16 = line_start_utf16 + byte_to_utf16(line_prefix, start);
    (word, start_u16, cursor_utf16)
}

fn matches_prefix(candidate: &str, partial: &str) -> bool {
    if partial.is_empty() {
        return true;
    }
    let c = candidate.to_ascii_lowercase();
    let p = partial.to_ascii_lowercase();
    c.starts_with(&p)
}

fn book_ref_items(
    prefix_chars: &str,
    with_at: bool,
    replace_start: usize,
    replace_end: usize,
    current_chapter: Option<&str>,
) -> Vec<ScriptLegendItem> {
    let mut items = Vec::new();
    let clean = prefix_chars.trim_start_matches('@').to_ascii_uppercase();
    let sigil = if with_at { "@" } else { "" };

    if clean.is_empty() {
        if let Some(ch) = current_chapter.filter(|c| !c.is_empty()) {
            items.push(ScriptLegendItem {
                token: format!("{}{}", sigil, ch),
                insert: format!("{}{}", sigil, ch),
                kind: "sigil",
                hint: "Current chapter".to_string(),
                replace_start_utf16: replace_start,
                replace_end_utf16: replace_end,
            });
        }
        for &code in POPULAR_BOOKS {
            if let Some(book) = lookup_book(code) {
                items.push(ScriptLegendItem {
                    token: format!("{}{}.", sigil, book.code),
                    insert: format!("{}{}.", sigil, book.code),
                    kind: "sigil",
                    hint: book.name.to_string(),
                    replace_start_utf16: replace_start,
                    replace_end_utf16: replace_end,
                });
            }
            if items.len() >= 8 {
                break;
            }
        }
        return items;
    }

    // If the user already typed a book + dot (e.g. @ROM. or @ROM.8), suggest ref syntax delimiters
    if let Some((book_part, rest)) = clean.split_once('.') {
        if let Some(book) = lookup_book(book_part) {
            if rest.is_empty() {
                for ch in [1usize, 3, 5, 8].into_iter().filter(|&c| c <= book.chapters as usize) {
                    items.push(ScriptLegendItem {
                        token: format!("{}.{}", book.code, ch),
                        insert: format!("{}{}.{}", sigil, book.code, ch),
                        kind: "sigil",
                        hint: format!("{} {}", book.name, ch),
                        replace_start_utf16: replace_start,
                        replace_end_utf16: replace_end,
                    });
                }
            } else if !rest.contains('.') {
                // Chapter typed (@ROM.8): suggest verse `.1` or range `-` or next line
                items.push(ScriptLegendItem {
                    token: ".1".to_string(),
                    insert: ".1".to_string(),
                    kind: "operator",
                    hint: "Pin to verse".to_string(),
                    replace_start_utf16: replace_end,
                    replace_end_utf16: replace_end,
                });
                items.push(ScriptLegendItem {
                    token: "-".to_string(),
                    insert: "-".to_string(),
                    kind: "operator",
                    hint: "Chapter range".to_string(),
                    replace_start_utf16: replace_end,
                    replace_end_utf16: replace_end,
                });
                if with_at {
                    items.push(ScriptLegendItem {
                        token: "↳ mark".to_string(),
                        insert: "\n  mark ".to_string(),
                        kind: "keyword",
                        hint: "Start mark in block".to_string(),
                        replace_start_utf16: replace_end,
                        replace_end_utf16: replace_end,
                    });
                    items.push(ScriptLegendItem {
                        token: "↳ note".to_string(),
                        insert: "\n  note \"\"".to_string(),
                        kind: "keyword",
                        hint: "Start note in block".to_string(),
                        replace_start_utf16: replace_end,
                        replace_end_utf16: replace_end,
                    });
                }
            } else {
                // Verse typed (@ROM.8.1): suggest verse range `-` or block statements
                if !rest.contains('-') {
                    items.push(ScriptLegendItem {
                        token: "-".to_string(),
                        insert: "-".to_string(),
                        kind: "operator",
                        hint: "Verse range".to_string(),
                        replace_start_utf16: replace_end,
                        replace_end_utf16: replace_end,
                    });
                }
                if with_at {
                    items.push(ScriptLegendItem {
                        token: "↳ mark".to_string(),
                        insert: "\n  mark ".to_string(),
                        kind: "keyword",
                        hint: "Highlight passage".to_string(),
                        replace_start_utf16: replace_end,
                        replace_end_utf16: replace_end,
                    });
                    items.push(ScriptLegendItem {
                        token: "↳ note".to_string(),
                        insert: "\n  note \"\"".to_string(),
                        kind: "keyword",
                        hint: "Add study note".to_string(),
                        replace_start_utf16: replace_end,
                        replace_end_utf16: replace_end,
                    });
                    items.push(ScriptLegendItem {
                        token: "↳ xref".to_string(),
                        insert: "\n  xref -> ".to_string(),
                        kind: "keyword",
                        hint: "Link passage".to_string(),
                        replace_start_utf16: replace_end,
                        replace_end_utf16: replace_end,
                    });
                }
            }
            return items;
        }
    }

    for book in BOOKS {
        if book.code.starts_with(&clean)
            || book.name.to_ascii_uppercase().starts_with(&clean)
        {
            items.push(ScriptLegendItem {
                token: format!("{}{}.", sigil, book.code),
                insert: format!("{}{}.", sigil, book.code),
                kind: "sigil",
                hint: book.name.to_string(),
                replace_start_utf16: replace_start,
                replace_end_utf16: replace_end,
            });
            if items.len() >= 8 {
                break;
            }
        }
    }
    items
}

fn tag_items(
    source: &str,
    partial: &str,
    replace_start: usize,
    replace_end: usize,
) -> Vec<ScriptLegendItem> {
    let mut candidates = collect_document_tags(source);
    for &t in DEFAULT_TAGS {
        if !candidates.iter().any(|c| c.eq_ignore_ascii_case(t)) {
            candidates.push(t.to_string());
        }
    }
    let clean = partial.to_ascii_lowercase();
    let mut out = Vec::new();
    for tag in candidates {
        if clean == "#" || tag.to_ascii_lowercase().starts_with(&clean) {
            out.push(ScriptLegendItem {
                token: tag.clone(),
                insert: format!("{} ", tag),
                kind: "sigil",
                hint: "Topic tag".to_string(),
                replace_start_utf16: replace_start,
                replace_end_utf16: replace_end,
            });
            if out.len() >= 8 {
                break;
            }
        }
    }
    out
}

fn actor_items(
    source: &str,
    partial: &str,
    replace_start: usize,
    replace_end: usize,
) -> Vec<ScriptLegendItem> {
    let mut items = Vec::new();
    let doc_actors = collect_document_actors(source);
    for actor in &doc_actors {
        if matches_prefix(actor, partial) {
            items.push(ScriptLegendItem {
                token: actor.clone(),
                insert: format!("{} ", actor),
                kind: "value",
                hint: "Document author".to_string(),
                replace_start_utf16: replace_start,
                replace_end_utf16: replace_end,
            });
        }
    }
    for (tok, ins, hint) in [
        ("human:", "human:", "Human author prefix"),
        ("ai:", "ai:", "AI model prefix"),
    ] {
        if matches_prefix(tok, partial) {
            items.push(ScriptLegendItem {
                token: tok.to_string(),
                insert: ins.to_string(),
                kind: "keyword",
                hint: hint.to_string(),
                replace_start_utf16: replace_start,
                replace_end_utf16: replace_end,
            });
        }
    }
    items
}

fn style_items(partial: &str, replace_start: usize, replace_end: usize) -> Vec<ScriptLegendItem> {
    MARK_STYLES
        .iter()
        .filter(|(s, _)| matches_prefix(s, partial))
        .map(|(s, hint)| ScriptLegendItem {
            token: (*s).to_string(),
            insert: format!("{} ", s),
            kind: "style",
            hint: (*hint).to_string(),
            replace_start_utf16: replace_start,
            replace_end_utf16: replace_end,
        })
        .collect()
}

/// Builds a 1-tap `today` chip that stamps today's ISO date onto the current statement/read/header
/// line regardless of where the cursor sits on that line.
fn today_chip_for_line(
    full_line: &str,
    line_start_utf16: usize,
    today: &str,
) -> Option<ScriptLegendItem> {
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

    // Header `date ...` line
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
            return Some(ScriptLegendItem {
                token: "today".to_string(),
                insert: if need_space { format!(" {}", today) } else { today.to_string() },
                kind: "value",
                hint: format!("Set date to {}", today),
                replace_start_utf16: ins_pos,
                replace_end_utf16: ins_pos,
            });
        }
        let val_start_byte = full_line[after_kw..]
            .find(|c: char| !c.is_whitespace())
            .map(|o| after_kw + o)
            .unwrap_or(trimmed_end);
        let start_u16 = line_start_utf16 + byte_to_utf16(full_line, val_start_byte);
        return Some(ScriptLegendItem {
            token: "today".to_string(),
            insert: today.to_string(),
            kind: "value",
            hint: format!("Update date to {}", today),
            replace_start_utf16: start_u16,
            replace_end_utf16: end_u16,
        });
    }

    // `read` line — appends today's ISO date before any trailing `[plan ...]` bracket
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
        return Some(ScriptLegendItem {
            token: "today".to_string(),
            insert,
            kind: "value",
            hint: format!("Add {} to read log", today),
            replace_start_utf16: insert_u16,
            replace_end_utf16: insert_u16,
        });
    }

    // Statement / rule / chain lines — stamp `[date YYYY-MM-DD]` cleanly
    if !matches!(first_tok, "mark" | "note" | "note:" | "xref" | "chain" | "rule") {
        return None;
    }

    // Don't offer `today` if the line is still just the bare keyword (`mark`, `xref`, etc.)
    if trimmed == first_tok && first_tok != "note:" {
        return None;
    }

    // Scan full line outside quotes for balanced quotes & trailing metadata bracket
    let (in_quote, last_open, last_close) = scan_full_line_brackets(line_trimmed);
    if in_quote {
        return None;
    }

    // Check if the line already has a `date` key inside a metadata bracket
    if let Some(open_idx) = last_open {
        let meta_end = last_close.unwrap_or(trimmed_end);
        let inside = &line_trimmed[open_idx + 1..meta_end];
        let has_date = inside.split(',').any(|seg| {
            let k = seg.trim().split_whitespace().next().unwrap_or("");
            k == "date"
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
            return Some(ScriptLegendItem {
                token: "today".to_string(),
                insert,
                kind: "value",
                hint: format!("Add [date {}] to line", today),
                replace_start_utf16: close_u16,
                replace_end_utf16: close_u16 + 1,
            });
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
            return Some(ScriptLegendItem {
                token: "today".to_string(),
                insert,
                kind: "value",
                hint: format!("Add date {} and close bracket", today),
                replace_start_utf16: end_u16,
                replace_end_utf16: end_u16,
            });
        }
    }

    let end_u16 = line_start_utf16 + byte_to_utf16(full_line, trimmed_end);
    Some(ScriptLegendItem {
        token: "today".to_string(),
        insert: format!(" [date {}]", today),
        kind: "value",
        hint: format!("Add [date {}] to line", today),
        replace_start_utf16: end_u16,
        replace_end_utf16: end_u16,
    })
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

pub fn suggest_script_keywords(
    source: &str,
    cursor_utf16: usize,
    current_chapter: Option<&str>,
    today_iso: Option<&str>,
) -> ScriptLegend {
    suggest_script_keywords_scoped(source, cursor_utf16, current_chapter, today_iso, None)
}

pub fn suggest_script_keywords_scoped(
    source: &str,
    cursor_utf16: usize,
    current_chapter: Option<&str>,
    today_iso: Option<&str>,
    scope: Option<&str>,
) -> ScriptLegend {
    let today = today_iso.filter(|s| !s.is_empty()).unwrap_or("2026-01-01");
    let (cursor_byte, clamped_u16) = utf16_to_byte(source, cursor_utf16);
    let line_start_byte = source[..cursor_byte].rfind('\n').map(|i| i + 1).unwrap_or(0);
    let line_end_byte = source[cursor_byte..]
        .find('\n')
        .map(|off| cursor_byte + off)
        .unwrap_or(source.len());
    let line_start_utf16 = byte_to_utf16(source, line_start_byte);
    let full_line = &source[line_start_byte..line_end_byte];
    let line_prefix = &source[line_start_byte..cursor_byte];
    let (partial_word, _, _) = partial_word_bounds(line_prefix, line_start_utf16, clamped_u16);

    let mut legend = suggest_script_keywords_inner(
        source,
        cursor_byte,
        clamped_u16,
        line_start_byte,
        line_start_utf16,
        current_chapter,
        today,
        scope,
    );

    // Attach 1-tap `today` chip on any statement/read/date line that doesn't have today's date yet
    let is_typing_narrow_token = !partial_word.is_empty()
        && matches!(legend.context, "mark_style" | "anchor" | "tag" | "actor" | "v11n");
    if !is_typing_narrow_token {
        if let Some(today_chip) = today_chip_for_line(full_line, line_start_utf16, today) {
            if !legend.items.iter().any(|i| i.token == "today") {
                // Remove redundant raw date value chip if present so `today` is the single clean date button
                legend.items.retain(|i| i.token != today);
                if partial_word.is_empty() {
                    legend.items.insert(0, today_chip);
                } else {
                    legend.items.push(today_chip);
                }
            }
        }
    }

    legend
}

fn suggest_script_keywords_inner(
    source: &str,
    cursor_byte: usize,
    clamped_u16: usize,
    line_start_byte: usize,
    line_start_utf16: usize,
    current_chapter: Option<&str>,
    today: &str,
    scope: Option<&str>,
) -> ScriptLegend {
    let line_prefix = &source[line_start_byte..cursor_byte];
    let before_line = &source[..line_start_byte];

    let scoped_at = match (scope, current_chapter.filter(|c| !c.is_empty())) {
        (Some("chapter"), Some(ch)) => (format!("@{}", ch), format!("@{}", ch), format!("New block in {}", ch)),
        (Some("book"), Some(ch)) => {
            let bk = ch.split('.').next().unwrap_or(ch);
            (format!("@{}.", bk), format!("@{}.", bk), format!("New block in {}", bk))
        }
        _ => ("@".to_string(), "@".to_string(), "Passage block".to_string()),
    };

    let (active_anchor, seen_body) = find_active_anchor(before_line);
    let (partial_word, word_start_u16, word_end_u16) =
        partial_word_bounds(line_prefix, line_start_utf16, clamped_u16);

    // 1. Inside a // comment
    if line_prefix.trim_start().starts_with("//") {
        return ScriptLegend {
            context: "comment",
            label: "Comment".to_string(),
            items: vec![
                ScriptLegendItem {
                    token: format!("↵ {}", scoped_at.0),
                    insert: format!("\n{}", scoped_at.1),
                    kind: "sigil",
                    hint: scoped_at.2,
                    replace_start_utf16: clamped_u16,
                    replace_end_utf16: clamped_u16,
                },
                ScriptLegendItem {
                    token: "↵ rule".to_string(),
                    insert: "\nrule ".to_string(),
                    kind: "keyword",
                    hint: "New smart rule".to_string(),
                    replace_start_utf16: clamped_u16,
                    replace_end_utf16: clamped_u16,
                },
            ],
        };
    }

    let (in_quote, open_bracket) = scan_delimiters(line_prefix);

    // 2. Inside a quoted string ("...")
    if in_quote {
        if let Some(wl_pos) = line_prefix.rfind("[[") {
            let after_wl = &line_prefix[wl_pos + 2..];
            if !after_wl.contains("]]") {
                let rep_start = line_start_utf16 + byte_to_utf16(line_prefix, wl_pos + 2);
                let mut items = book_ref_items(after_wl, false, rep_start, clamped_u16, current_chapter);
                items.push(ScriptLegendItem {
                    token: "]]".to_string(),
                    insert: "]]".to_string(),
                    kind: "operator",
                    hint: "Close passage link".to_string(),
                    replace_start_utf16: clamped_u16,
                    replace_end_utf16: clamped_u16,
                });
                return ScriptLegend {
                    context: "wikilink",
                    label: "Inline link [[…]]".to_string(),
                    items,
                };
            }
        }
        return ScriptLegend {
            context: "string",
            label: "Quoted text".to_string(),
            items: vec![
                ScriptLegendItem {
                    token: "[[…]]".to_string(),
                    insert: "[[]]".to_string(),
                    kind: "sigil",
                    hint: "Link passage inside note".to_string(),
                    replace_start_utf16: clamped_u16,
                    replace_end_utf16: clamped_u16,
                },
                ScriptLegendItem {
                    token: "\"".to_string(),
                    insert: "\" ".to_string(),
                    kind: "operator",
                    hint: "Close quote".to_string(),
                    replace_start_utf16: clamped_u16,
                    replace_end_utf16: clamped_u16,
                },
            ],
        };
    }

    // 3. Inside metadata brackets ([...])
    if let Some(br_idx) = open_bracket {
        let inside = &line_prefix[br_idx + 1..];
        let seg_raw = inside.rsplit(',').next().unwrap_or(inside);
        let seg = seg_raw.trim_start();
        let seg_ends_space = seg_raw.ends_with(' ') || seg_raw.ends_with('\t');
        let seg_tokens: Vec<&str> = seg.split_whitespace().collect();

        if seg_tokens.is_empty() || (seg_tokens.len() == 1 && !seg_ends_space) {
            let mut items: Vec<ScriptLegendItem> = META_KEYS
                .iter()
                .filter(|(k, _, _)| matches_prefix(k, partial_word))
                .map(|(k, ins, hint)| {
                    let insert = if *k == "date" {
                        format!("date {}", today)
                    } else {
                        (*ins).to_string()
                    };
                    ScriptLegendItem {
                        token: (*k).to_string(),
                        insert,
                        kind: "meta",
                        hint: (*hint).to_string(),
                        replace_start_utf16: word_start_u16,
                        replace_end_utf16: word_end_u16,
                    }
                })
                .collect();
            if !inside.trim().is_empty() && partial_word.is_empty() {
                items.push(ScriptLegendItem {
                    token: "]".to_string(),
                    insert: "]".to_string(),
                    kind: "operator",
                    hint: "Close metadata".to_string(),
                    replace_start_utf16: clamped_u16,
                    replace_end_utf16: clamped_u16,
                });
            }
            return ScriptLegend {
                context: "metadata",
                label: "Metadata […]".to_string(),
                items,
            };
        }

        let key = seg_tokens[0];
        let val_partial = if seg_ends_space { "" } else { partial_word };
        let val_start = if seg_ends_space { clamped_u16 } else { word_start_u16 };
        let items = match key {
            "by" | "verified" => {
                if seg_tokens.len() == 1 || (seg_tokens.len() == 2 && !seg_ends_space) {
                    actor_items(source, val_partial, val_start, clamped_u16)
                } else if key == "verified" && seg_tokens.len() == 2 && seg_ends_space {
                    vec![ScriptLegendItem {
                        token: today.to_string(),
                        insert: today.to_string(),
                        kind: "value",
                        hint: "Verification date".to_string(),
                        replace_start_utf16: clamped_u16,
                        replace_end_utf16: clamped_u16,
                    }]
                } else {
                    vec![
                        ScriptLegendItem {
                            token: ",".to_string(),
                            insert: ", ".to_string(),
                            kind: "operator",
                            hint: "Another field".to_string(),
                            replace_start_utf16: clamped_u16,
                            replace_end_utf16: clamped_u16,
                        },
                        ScriptLegendItem {
                            token: "]".to_string(),
                            insert: "]".to_string(),
                            kind: "operator",
                            hint: "Close metadata".to_string(),
                            replace_start_utf16: clamped_u16,
                            replace_end_utf16: clamped_u16,
                        },
                    ]
                }
            }
            "status" => ["verified", "proposed"]
                .iter()
                .filter(|s| matches_prefix(s, val_partial))
                .map(|s| ScriptLegendItem {
                    token: (*s).to_string(),
                    insert: (*s).to_string(),
                    kind: "value",
                    hint: "Artifact status".to_string(),
                    replace_start_utf16: val_start,
                    replace_end_utf16: clamped_u16,
                })
                .collect(),
            "rel" => ["\"fulfills\"", "\"quotes\"", "\"echoes\"", "\"contrasts\"", "\"explains\""]
                .iter()
                .filter(|s| matches_prefix(s, val_partial))
                .map(|s| ScriptLegendItem {
                    token: (*s).to_string(),
                    insert: (*s).to_string(),
                    kind: "value",
                    hint: "Cross-ref relation".to_string(),
                    replace_start_utf16: val_start,
                    replace_end_utf16: clamped_u16,
                })
                .collect(),
            "tr" => ["BSB", "KJV", "ESV", "NIV"]
                .iter()
                .filter(|s| matches_prefix(s, val_partial))
                .map(|s| ScriptLegendItem {
                    token: (*s).to_string(),
                    insert: (*s).to_string(),
                    kind: "value",
                    hint: "Translation code".to_string(),
                    replace_start_utf16: val_start,
                    replace_end_utf16: clamped_u16,
                })
                .collect(),
            "date" if seg_tokens.len() == 1 => vec![ScriptLegendItem {
                token: today.to_string(),
                insert: today.to_string(),
                kind: "value",
                hint: "Today's date".to_string(),
                replace_start_utf16: clamped_u16,
                replace_end_utf16: clamped_u16,
            }],
            _ => vec![
                ScriptLegendItem {
                    token: ",".to_string(),
                    insert: ", ".to_string(),
                    kind: "operator",
                    hint: "Add metadata field".to_string(),
                    replace_start_utf16: clamped_u16,
                    replace_end_utf16: clamped_u16,
                },
                ScriptLegendItem {
                    token: "]".to_string(),
                    insert: "]".to_string(),
                    kind: "operator",
                    hint: "Close metadata".to_string(),
                    replace_start_utf16: clamped_u16,
                    replace_end_utf16: clamped_u16,
                },
            ],
        };
        return ScriptLegend {
            context: "metadata",
            label: format!("Metadata [{}]", key),
            items,
        };
    }

    // 4. Character-triggered sigils anywhere outside quotes/brackets: `#` (tag) and `@` (anchor)
    if partial_word.starts_with('#') {
        return ScriptLegend {
            context: "tag",
            label: "Tag #".to_string(),
            items: tag_items(source, partial_word, word_start_u16, word_end_u16),
        };
    }
    if partial_word.starts_with('@') {
        return ScriptLegend {
            context: "anchor",
            label: "Passage anchor @".to_string(),
            items: book_ref_items(partial_word, true, word_start_u16, word_end_u16, current_chapter),
        };
    }

    let trimmed = line_prefix.trim_start();
    let is_indented = line_prefix.starts_with(' ') || line_prefix.starts_with('\t');
    let ends_with_space = line_prefix.ends_with(' ') || line_prefix.ends_with('\t');
    let tokens: Vec<&str> = trimmed.split_whitespace().collect();

    // 5. Inline `by ` or `v11n ` keyword value position
    if !tokens.is_empty() {
        let last_complete = if ends_with_space {
            tokens.last().copied()
        } else if tokens.len() >= 2 {
            tokens.get(tokens.len() - 2).copied()
        } else {
            None
        };
        if last_complete == Some("by") {
            let p = if ends_with_space { "" } else { partial_word };
            let st = if ends_with_space { clamped_u16 } else { word_start_u16 };
            return ScriptLegend {
                context: "actor",
                label: "Author (by)".to_string(),
                items: actor_items(source, p, st, clamped_u16),
            };
        }
        if last_complete == Some("v11n") && tokens[0] == "v11n" {
            let p = if ends_with_space { "" } else { partial_word };
            let st = if ends_with_space { clamped_u16 } else { word_start_u16 };
            let items = [("eng", "English Protestant"), ("org", "Original Hebrew/Greek")]
                .iter()
                .filter(|(k, _)| matches_prefix(k, p))
                .map(|(k, hint)| ScriptLegendItem {
                    token: (*k).to_string(),
                    insert: format!("{} ", k),
                    kind: "value",
                    hint: (*hint).to_string(),
                    replace_start_utf16: st,
                    replace_end_utf16: clamped_u16,
                })
                .collect();
            return ScriptLegend {
                context: "v11n",
                label: "Versification".to_string(),
                items,
            };
        }
    }

    // 6. Top-level `rule` line
    if !is_indented && tokens.first() == Some(&"rule") && (tokens.len() > 1 || ends_with_space) {
        if let Some(arrow_pos) = trimmed.rfind("->") {
            let after_arrow = trimmed[arrow_pos + 2..].trim_start();
            let after_tokens: Vec<&str> = after_arrow.split_whitespace().collect();
            if after_tokens.is_empty() || (after_tokens.len() == 1 && !ends_with_space) {
                let p = if ends_with_space { "" } else { partial_word };
                let st = if ends_with_space { clamped_u16 } else { word_start_u16 };
                let items = [
                    ("mark", "mark ", "Highlight matching verses"),
                    ("tag", "tag #", "Auto-tag matching artifacts"),
                ]
                .iter()
                .filter(|(k, _, _)| matches_prefix(k, p))
                .map(|(k, ins, hint)| ScriptLegendItem {
                    token: (*k).to_string(),
                    insert: (*ins).to_string(),
                    kind: "keyword",
                    hint: (*hint).to_string(),
                    replace_start_utf16: st,
                    replace_end_utf16: clamped_u16,
                })
                .collect();
                return ScriptLegend {
                    context: "rule_action",
                    label: "Rule action".to_string(),
                    items,
                };
            }
            if after_tokens.first() == Some(&"mark")
                && (after_tokens.len() == 1 || (after_tokens.len() == 2 && !ends_with_space))
            {
                let p = if ends_with_space { "" } else { partial_word };
                let st = if ends_with_space { clamped_u16 } else { word_start_u16 };
                return ScriptLegend {
                    context: "mark_style",
                    label: "Rule highlight style".to_string(),
                    items: style_items(p, st, clamped_u16),
                };
            }
            if after_tokens.first() == Some(&"tag") {
                let p = if ends_with_space { "#" } else { partial_word };
                let st = if ends_with_space { clamped_u16 } else { word_start_u16 };
                return ScriptLegend {
                    context: "tag",
                    label: "Rule tag".to_string(),
                    items: tag_items(source, p, st, clamped_u16),
                };
            }
        }

        if tokens.contains(&"where") {
            let p = if ends_with_space { "" } else { partial_word };
            let st = if ends_with_space { clamped_u16 } else { word_start_u16 };
            let items = WHERE_TOKENS
                .iter()
                .filter(|(tok, _, _, _)| matches_prefix(tok, p))
                .map(|(tok, ins, kind, hint)| ScriptLegendItem {
                    token: (*tok).to_string(),
                    insert: (*ins).to_string(),
                    kind,
                    hint: (*hint).to_string(),
                    replace_start_utf16: st,
                    replace_end_utf16: clamped_u16,
                })
                .collect();
            return ScriptLegend {
                context: "rule_where",
                label: "Rule where clause".to_string(),
                items,
            };
        }

        let has_name = trimmed.contains('"');
        let mut items = Vec::new();
        if !has_name {
            items.push(ScriptLegendItem {
                token: "\"name\"".to_string(),
                insert: "\"\"".to_string(),
                kind: "value",
                hint: "Rule display name".to_string(),
                replace_start_utf16: clamped_u16,
                replace_end_utf16: clamped_u16,
            });
        }
        items.push(ScriptLegendItem {
            token: "where".to_string(),
            insert: "where ".to_string(),
            kind: "keyword",
            hint: "Filter condition".to_string(),
            replace_start_utf16: if ends_with_space { clamped_u16 } else { word_start_u16 },
            replace_end_utf16: clamped_u16,
        });
        items.push(ScriptLegendItem {
            token: "->".to_string(),
            insert: "-> mark ".to_string(),
            kind: "operator",
            hint: "Rule action".to_string(),
            replace_start_utf16: clamped_u16,
            replace_end_utf16: clamped_u16,
        });
        return ScriptLegend {
            context: "rule_head",
            label: "Smart rule".to_string(),
            items,
        };
    }

    // 7. Top-level `chain` line
    if !is_indented && tokens.first() == Some(&"chain") && (tokens.len() > 1 || ends_with_space) {
        let mut items = Vec::new();
        if !trimmed.contains('"') {
            items.push(ScriptLegendItem {
                token: "\"name\"".to_string(),
                insert: "\"\" ".to_string(),
                kind: "value",
                hint: "Chain title".to_string(),
                replace_start_utf16: clamped_u16,
                replace_end_utf16: clamped_u16,
            });
        }
        items.push(ScriptLegendItem {
            token: "->".to_string(),
            insert: "-> ".to_string(),
            kind: "operator",
            hint: "Next passage hop".to_string(),
            replace_start_utf16: clamped_u16,
            replace_end_utf16: clamped_u16,
        });
        items.push(ScriptLegendItem {
            token: "#".to_string(),
            insert: "#".to_string(),
            kind: "sigil",
            hint: "Add tag".to_string(),
            replace_start_utf16: clamped_u16,
            replace_end_utf16: clamped_u16,
        });
        items.push(ScriptLegendItem {
            token: "[…]".to_string(),
            insert: "[".to_string(),
            kind: "meta",
            hint: "Add metadata".to_string(),
            replace_start_utf16: clamped_u16,
            replace_end_utf16: clamped_u16,
        });
        return ScriptLegend {
            context: "chain_body",
            label: "Verse chain".to_string(),
            items,
        };
    }

    // 8. Indented statement inside an `@REF` block (or statement keyword already typed)
    let first_tok = tokens.first().copied().unwrap_or("");
    let is_statement_kw = matches!(first_tok, "mark" | "note" | "note:" | "xref" | "read");
    if is_indented || is_statement_kw {
        // Statement keyword position
        if tokens.is_empty() || (tokens.len() == 1 && !ends_with_space) {
            let label = match &active_anchor {
                Some(a) => format!("Inside @{}", a),
                None => "Statement".to_string(),
            };
            let read_insert = format!("read {}", today);
            let candidates: [(&str, &str, &str); 5] = [
                ("mark", "mark ", "Highlight verse or phrase"),
                ("note", "note \"\"", "Inline study note"),
                ("note:", "note:\n    ", "Multi-line study note"),
                ("xref", "xref -> ", "Link another passage"),
                ("read", read_insert.as_str(), "Log reading date"),
            ];
            let items = candidates
                .iter()
                .filter(|(k, _, _)| matches_prefix(k, partial_word))
                .map(|(k, ins, hint)| ScriptLegendItem {
                    token: (*k).to_string(),
                    insert: (*ins).to_string(),
                    kind: "keyword",
                    hint: (*hint).to_string(),
                    replace_start_utf16: word_start_u16,
                    replace_end_utf16: word_end_u16,
                })
                .collect();
            return ScriptLegend {
                context: "statement",
                label,
                items,
            };
        }

        match first_tok {
            "mark" => {
                if tokens.len() == 1 || (tokens.len() == 2 && !ends_with_space) {
                    let p = if ends_with_space { "" } else { partial_word };
                    let st = if ends_with_space { clamped_u16 } else { word_start_u16 };
                    return ScriptLegend {
                        context: "mark_style",
                        label: "Mark style".to_string(),
                        items: style_items(p, st, clamped_u16),
                    };
                }
                let mut items = Vec::new();
                if !trimmed.contains('"') {
                    items.push(ScriptLegendItem {
                        token: "\"phrase\"".to_string(),
                        insert: "\"\"".to_string(),
                        kind: "value",
                        hint: "Anchor to phrase".to_string(),
                        replace_start_utf16: clamped_u16,
                        replace_end_utf16: clamped_u16,
                    });
                }
                items.extend([
                    ScriptLegendItem {
                        token: "#".to_string(),
                        insert: "#".to_string(),
                        kind: "sigil",
                        hint: "Add tag".to_string(),
                        replace_start_utf16: clamped_u16,
                        replace_end_utf16: clamped_u16,
                    },
                    ScriptLegendItem {
                        token: "[…]".to_string(),
                        insert: "[".to_string(),
                        kind: "meta",
                        hint: "Metadata bracket".to_string(),
                        replace_start_utf16: clamped_u16,
                        replace_end_utf16: clamped_u16,
                    },
                    ScriptLegendItem {
                        token: "by".to_string(),
                        insert: "by ".to_string(),
                        kind: "keyword",
                        hint: "Override author".to_string(),
                        replace_start_utf16: clamped_u16,
                        replace_end_utf16: clamped_u16,
                    },
                ]);
                return ScriptLegend {
                    context: "mark_tail",
                    label: "Mark options".to_string(),
                    items,
                };
            }
            "xref" => {
                if tokens.len() == 1 || (tokens.len() == 2 && !ends_with_space) {
                    let p = if ends_with_space { "" } else { partial_word };
                    let st = if ends_with_space { clamped_u16 } else { word_start_u16 };
                    let items = [
                        ("->", "-> ", "One-way cross-reference"),
                        ("<->", "<-> ", "Bidirectional link"),
                    ]
                    .iter()
                    .filter(|(op, _, _)| matches_prefix(op, p))
                    .map(|(op, ins, hint)| ScriptLegendItem {
                        token: (*op).to_string(),
                        insert: (*ins).to_string(),
                        kind: "operator",
                        hint: (*hint).to_string(),
                        replace_start_utf16: st,
                        replace_end_utf16: clamped_u16,
                    })
                    .collect();
                    return ScriptLegend {
                        context: "xref_dir",
                        label: "Link direction".to_string(),
                        items,
                    };
                }
                if tokens.len() == 2 || (tokens.len() == 3 && !ends_with_space) {
                    let p = if ends_with_space { "" } else { partial_word };
                    let st = if ends_with_space { clamped_u16 } else { word_start_u16 };
                    return ScriptLegend {
                        context: "xref_target",
                        label: "Target passage".to_string(),
                        items: book_ref_items(p, false, st, clamped_u16, current_chapter),
                    };
                }
                return ScriptLegend {
                    context: "xref_tail",
                    label: "Link options".to_string(),
                    items: vec![
                        ScriptLegendItem {
                            token: "[rel]".to_string(),
                            insert: "[rel \"\"]".to_string(),
                            kind: "meta",
                            hint: "Link relationship".to_string(),
                            replace_start_utf16: clamped_u16,
                            replace_end_utf16: clamped_u16,
                        },
                        ScriptLegendItem {
                            token: "#".to_string(),
                            insert: "#".to_string(),
                            kind: "sigil",
                            hint: "Add tag".to_string(),
                            replace_start_utf16: clamped_u16,
                            replace_end_utf16: clamped_u16,
                        },
                        ScriptLegendItem {
                            token: "[…]".to_string(),
                            insert: "[".to_string(),
                            kind: "meta",
                            hint: "Metadata bracket".to_string(),
                            replace_start_utf16: clamped_u16,
                            replace_end_utf16: clamped_u16,
                        },
                        ScriptLegendItem {
                            token: "by".to_string(),
                            insert: "by ".to_string(),
                            kind: "keyword",
                            hint: "Override author".to_string(),
                            replace_start_utf16: clamped_u16,
                            replace_end_utf16: clamped_u16,
                        },
                    ],
                };
            }
            "note" | "note:" => {
                let mut items = Vec::new();
                if first_tok == "note" && !trimmed.contains('"') {
                    items.push(ScriptLegendItem {
                        token: "\"text\"".to_string(),
                        insert: "\"\"".to_string(),
                        kind: "value",
                        hint: "Inline note text".to_string(),
                        replace_start_utf16: clamped_u16,
                        replace_end_utf16: clamped_u16,
                    });
                }
                items.extend([
                    ScriptLegendItem {
                        token: "#".to_string(),
                        insert: "#".to_string(),
                        kind: "sigil",
                        hint: "Add tag".to_string(),
                        replace_start_utf16: clamped_u16,
                        replace_end_utf16: clamped_u16,
                    },
                    ScriptLegendItem {
                        token: "[…]".to_string(),
                        insert: "[".to_string(),
                        kind: "meta",
                        hint: "Metadata bracket".to_string(),
                        replace_start_utf16: clamped_u16,
                        replace_end_utf16: clamped_u16,
                    },
                    ScriptLegendItem {
                        token: "by".to_string(),
                        insert: "by ".to_string(),
                        kind: "keyword",
                        hint: "Override author".to_string(),
                        replace_start_utf16: clamped_u16,
                        replace_end_utf16: clamped_u16,
                    },
                ]);
                return ScriptLegend {
                    context: "note_tail",
                    label: "Note options".to_string(),
                    items,
                };
            }
            "read" => {
                let mut items = Vec::new();
                if tokens.len() == 1 {
                    items.push(ScriptLegendItem {
                        token: today.to_string(),
                        insert: format!("{} ", today),
                        kind: "value",
                        hint: "Log today's date".to_string(),
                        replace_start_utf16: clamped_u16,
                        replace_end_utf16: clamped_u16,
                    });
                } else {
                    items.push(ScriptLegendItem {
                        token: ",".to_string(),
                        insert: format!(", {}", today),
                        kind: "operator",
                        hint: "Add another read date".to_string(),
                        replace_start_utf16: clamped_u16,
                        replace_end_utf16: clamped_u16,
                    });
                }
                items.extend([
                    ScriptLegendItem {
                        token: "[plan]".to_string(),
                        insert: "[plan \"\"]".to_string(),
                        kind: "meta",
                        hint: "Attach reading plan".to_string(),
                        replace_start_utf16: clamped_u16,
                        replace_end_utf16: clamped_u16,
                    },
                    ScriptLegendItem {
                        token: "by".to_string(),
                        insert: "by ".to_string(),
                        kind: "keyword",
                        hint: "Override author".to_string(),
                        replace_start_utf16: clamped_u16,
                        replace_end_utf16: clamped_u16,
                    },
                ]);
                return ScriptLegend {
                    context: "read_tail",
                    label: "Read log".to_string(),
                    items,
                };
            }
            _ => {}
        }
    }

    // 9. Top-level line (column 0)
    let mut items = Vec::new();
    let p = partial_word;

    // When cursor is on a blank line directly inside an `@REF` block, also surface indented statement starters first
    if p.is_empty() && active_anchor.is_some() {
        items.extend([
            ScriptLegendItem {
                token: "mark".to_string(),
                insert: "  mark ".to_string(),
                kind: "keyword",
                hint: "Highlight in block".to_string(),
                replace_start_utf16: clamped_u16,
                replace_end_utf16: clamped_u16,
            },
            ScriptLegendItem {
                token: "note".to_string(),
                insert: "  note \"\"".to_string(),
                kind: "keyword",
                hint: "Note in block".to_string(),
                replace_start_utf16: clamped_u16,
                replace_end_utf16: clamped_u16,
            },
            ScriptLegendItem {
                token: "xref".to_string(),
                insert: "  xref -> ".to_string(),
                kind: "keyword",
                hint: "Link in block".to_string(),
                replace_start_utf16: clamped_u16,
                replace_end_utf16: clamped_u16,
            },
            ScriptLegendItem {
                token: "read".to_string(),
                insert: format!("  read {}", today),
                kind: "keyword",
                hint: "Read log in block".to_string(),
                replace_start_utf16: clamped_u16,
                replace_end_utf16: clamped_u16,
            },
        ]);
    }

    let top_candidates: Vec<(String, String, &'static str, String)> = {
        let mut v = vec![
            (scoped_at.0, scoped_at.1, "sigil", scoped_at.2),
            ("rule".to_string(), "rule ".to_string(), "keyword", "Smart highlight/tag rule".to_string()),
            ("chain".to_string(), "chain ".to_string(), "keyword", "Passage study chain".to_string()),
        ];
        if !seen_body {
            v.push(("title".to_string(), "title \"\"".to_string(), "keyword", "Study title".to_string()));
            v.push(("by".to_string(), "by human:".to_string(), "keyword", "Default author".to_string()));
            v.push(("v11n".to_string(), "v11n eng".to_string(), "keyword", "Versification".to_string()));
        }
        v
    };

    for (tok, ins, kind, hint) in top_candidates {
        if matches_prefix(&tok, p) {
            items.push(ScriptLegendItem {
                token: tok,
                insert: ins,
                kind,
                hint,
                replace_start_utf16: word_start_u16,
                replace_end_utf16: word_end_u16,
            });
        }
    }

    let label = if p.is_empty() {
        match &active_anchor {
            Some(a) => format!("@{} · or new block", a),
            None if !seen_body => "Header & blocks".to_string(),
            None => "Top level".to_string(),
        }
    } else {
        "Keywords".to_string()
    };

    ScriptLegend {
        context: "top_level",
        label,
        items,
    }
}

pub fn suggest_script_keywords_json(input_json: &str) -> String {
    let Ok(val) = parse_json(input_json) else {
        return suggest_script_keywords("", 0, None, None).to_json();
    };
    let source = val.get("source").and_then(JsonVal::as_str).unwrap_or("");
    let cursor = val
        .get("cursor")
        .and_then(JsonVal::as_f64)
        .map(|n| if n < 0.0 { 0 } else { n as usize })
        .unwrap_or(0);
    let current_chapter = val.get("currentChapter").and_then(JsonVal::as_str);
    let today_iso = val.get("todayIso").and_then(JsonVal::as_str);
    let scope = val.get("scope").and_then(JsonVal::as_str);
    suggest_script_keywords_scoped(source, cursor, current_chapter, today_iso, scope).to_json()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn legend_adapts_by_character_and_context() {
        let src = "by human:dylan\n\n@ROM.8.1\n  ";
        let leg = suggest_script_keywords(src, src.encode_utf16().count(), Some("ROM.8"), Some("2026-12-17"));
        assert_eq!(leg.context, "statement");
        assert!(leg.items.iter().any(|i| i.token == "mark"));
        assert!(leg.items.iter().any(|i| i.token == "note"));
        assert!(leg.items.iter().any(|i| i.token == "xref"));
        assert!(leg.items.iter().any(|i| i.token == "read"));

        // After `mark ` -> highlight styles
        let s_mark = "by human:dylan\n@ROM.8.1\n  mark ";
        let l_mark = suggest_script_keywords(s_mark, s_mark.encode_utf16().count(), None, None);
        assert_eq!(l_mark.context, "mark_style");
        assert_eq!(l_mark.items.first().map(|i| i.token.as_str()), Some("gold"));

        // Partial `mark g` filters styles to gold + green
        let s_mark_g = "by human:dylan\n@ROM.8.1\n  mark g";
        let l_mark_g = suggest_script_keywords(s_mark_g, s_mark_g.encode_utf16().count(), None, None);
        assert_eq!(l_mark_g.context, "mark_style");
        let toks: Vec<&str> = l_mark_g.items.iter().map(|i| i.token.as_str()).collect();
        assert_eq!(toks, vec!["gold", "green"]);

        // After `@R` -> matching books
        let s_at = "by human:dylan\n@R";
        let l_at = suggest_script_keywords(s_at, s_at.encode_utf16().count(), Some("ROM.8"), None);
        assert_eq!(l_at.context, "anchor");
        assert!(l_at.items.iter().any(|i| i.token == "@ROM."));
        assert!(l_at.items.iter().any(|i| i.token == "@REV."));

        // After `xref ` -> -> and <->
        let s_xref = "by human:dylan\n@ROM.8.1\n  xref ";
        let l_xref = suggest_script_keywords(s_xref, s_xref.encode_utf16().count(), None, None);
        assert_eq!(l_xref.context, "xref_dir");
        assert_eq!(l_xref.items.len(), 2);

        // Inside metadata `[` -> date, plan, rel, ...
        let s_meta = "by human:dylan\n@ROM.8.1\n  mark gold [";
        let l_meta = suggest_script_keywords(s_meta, s_meta.encode_utf16().count(), None, Some("2026-12-17"));
        assert_eq!(l_meta.context, "metadata");
        assert!(l_meta.items.iter().any(|i| i.token == "date" && i.insert == "date 2026-12-17"));

        // Tag character `#` includes document tags + defaults
        let s_tag = "by human:dylan\n@ROM.8.1\n  mark gold #adoption\n  note \"hi\" #ad";
        let l_tag = suggest_script_keywords(s_tag, s_tag.encode_utf16().count(), None, None);
        assert_eq!(l_tag.context, "tag");
        assert_eq!(l_tag.items.first().map(|i| i.token.as_str()), Some("#adoption"));

        // Rule `where ` -> query fields & operators
        let s_rule = "by human:dylan\nrule \"Spirit\" where ";
        let l_rule = suggest_script_keywords(s_rule, s_rule.encode_utf16().count(), None, None);
        assert_eq!(l_rule.context, "rule_where");
        assert!(l_rule.items.iter().any(|i| i.token == "strongs ="));
        assert!(l_rule.items.iter().any(|i| i.token == "->"));

        // UTF-16 offset accuracy with multi-byte em-dash before cursor
        let s_utf16 = "by human:dylan\n@ROM.8.1\n  note \"a — b\" #g";
        let cur_u16 = s_utf16.encode_utf16().count();
        let l_utf16 = suggest_script_keywords(s_utf16, cur_u16, None, None);
        assert_eq!(l_utf16.context, "tag");
        assert_eq!(l_utf16.items[0].replace_end_utf16, cur_u16);
        assert_eq!(l_utf16.items[0].replace_start_utf16, cur_u16 - 2);

        // 1-tap `today` chip works on plain statement lines, mid-line cursor, existing brackets, and `read` lines
        let s_plain = "by human:dylan\n@ROM.8.1\n  mark gold \"grace\"";
        let l_plain = suggest_script_keywords(s_plain, s_plain.encode_utf16().count(), None, Some("2026-12-18"));
        let today_plain = l_plain.items.iter().find(|i| i.token == "today").expect("today chip on mark");
        assert_eq!(today_plain.insert, " [date 2026-12-18]");

        // Even with cursor mid-line, `today` appends cleanly at the end of the line
        let mid_u16 = "by human:dylan\n@ROM.8.1\n  mark ".encode_utf16().count();
        let l_mid = suggest_script_keywords(s_plain, mid_u16, None, Some("2026-12-18"));
        let today_mid = l_mid.items.iter().find(|i| i.token == "today").expect("today chip mid-line");
        assert_eq!(today_mid.replace_start_utf16, s_plain.encode_utf16().count());
        assert_eq!(today_mid.insert, " [date 2026-12-18]");

        // Existing bracket: inserts `, date YYYY-MM-DD]` cleanly inside the bracket
        let s_br = "by human:dylan\n@ROM.8.1\n  xref -> ISA.53.5 [rel fulfills]";
        let l_br = suggest_script_keywords(s_br, s_br.encode_utf16().count(), None, Some("2026-12-18"));
        let today_br = l_br.items.iter().find(|i| i.token == "today").expect("today chip with bracket");
        assert_eq!(today_br.insert, ", date 2026-12-18]");
        assert_eq!(today_br.replace_start_utf16, s_br.encode_utf16().count() - 1);
        assert_eq!(today_br.replace_end_utf16, s_br.encode_utf16().count());

        // Already dated line: hides `today` chip
        let s_dated = "by human:dylan\n@ROM.8.1\n  mark gold [date 2026-12-18]";
        let l_dated = suggest_script_keywords(s_dated, s_dated.encode_utf16().count(), None, Some("2026-12-18"));
        assert!(!l_dated.items.iter().any(|i| i.token == "today"));

        // `read` line with existing date + [plan ...]: inserts `, 2026-12-18` before `[plan ...]`
        let s_read = "by human:dylan\n@ROM.8\n  read 2026-12-15 [plan \"Church\"]";
        let l_read = suggest_script_keywords(s_read, s_read.encode_utf16().count(), None, Some("2026-12-18"));
        let today_read = l_read.items.iter().find(|i| i.token == "today").expect("today chip on read");
        assert_eq!(today_read.insert, ", 2026-12-18");

        // Chapter-scoped `@` shortcut fills the full chapter (`@ROM.8`) directly
        let l_chap = suggest_script_keywords_scoped("", 0, Some("ROM.8"), Some("2026-12-18"), Some("chapter"));
        let at_chap = l_chap.items.iter().find(|i| i.kind == "sigil").expect("chapter @ shortcut");
        assert_eq!(at_chap.token, "@ROM.8");
        assert_eq!(at_chap.insert, "@ROM.8");
    }
}
