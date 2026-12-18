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
    pub caret_offset_utf16: usize,
}

impl ScriptLegendItem {
    fn new(
        token: impl Into<String>,
        insert: impl Into<String>,
        kind: &'static str,
        hint: impl Into<String>,
        replace_start_utf16: usize,
        replace_end_utf16: usize,
    ) -> Self {
        let insert = insert.into();
        let caret_offset_utf16 = replace_start_utf16 + insert.encode_utf16().count();
        Self {
            token: token.into(),
            insert,
            kind,
            hint: hint.into(),
            replace_start_utf16,
            replace_end_utf16,
            caret_offset_utf16,
        }
    }

    fn with_caret_back(mut self, back_utf16: usize) -> Self {
        self.caret_offset_utf16 = self.caret_offset_utf16.saturating_sub(back_utf16);
        self
    }

    fn with_caret_offset(mut self, caret_offset_utf16: usize) -> Self {
        self.caret_offset_utf16 = caret_offset_utf16;
        self
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum RefTargetMode {
    Anchor,
    Xref,
    Wikilink,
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
            out.push_str(",\"caretOffset\":");
            push_json_usize(&mut out, item.caret_offset_utf16);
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

const WHERE_TOKENS: &[(&str, &str, &str, &str, usize)] = &[
    ("strongs =", "strongs = ", "field", "Match Strong's lemma", 0),
    ("text ~", "text ~ \"\" ", "field", "Match verse text", 2),
    ("tag =", "tag = #", "field", "Match artifact tag", 0),
    ("ref in", "ref in ", "field", "Limit to passage scope", 0),
    ("by =", "by = ", "field", "Filter by author", 0),
    ("verified =", "verified = ", "field", "Filter verification state", 0),
    ("and", "and ", "operator", "Combine conditions", 0),
    ("or", "or ", "operator", "Alternate condition", 0),
    ("not", "not ", "operator", "Negate condition", 0),
    ("->", "-> ", "operator", "Rule action", 0),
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

fn find_active_anchor(before_line: &str) -> (Option<String>, bool, Option<usize>) {
    let mut active_anchor: Option<String> = None;
    let mut seen_body = false;
    let mut open_note_indent: Option<usize> = None;
    for line in before_line.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let indent = line.len() - line.trim_start().len();
        if let Some(ni) = open_note_indent {
            if indent > ni {
                continue;
            }
            open_note_indent = None;
        }
        if trimmed.starts_with("//") {
            continue;
        }
        if let Some(rest) = trimmed.strip_prefix('@') {
            seen_body = true;
            if let Some(tok) = rest.split_whitespace().next() {
                if !tok.is_empty() {
                    active_anchor = Some(tok.to_string());
                }
            }
        } else if indent == 0 {
            if trimmed.starts_with("rule ") || trimmed.starts_with("chain ") {
                seen_body = true;
                active_anchor = None;
            }
        } else if trimmed == "note:" || trimmed.starts_with("note: ") {
            open_note_indent = Some(indent);
        }
    }
    (active_anchor, seen_body, open_note_indent)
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

fn finish_chapter_ref_item(
    token: String,
    ref_body: &str,
    mode: RefTargetMode,
    hint: String,
    replace_start: usize,
    replace_end: usize,
    line_suffix: &str,
) -> ScriptLegendItem {
    match mode {
        RefTargetMode::Anchor => ScriptLegendItem::new(
            token,
            format!("@{}\n  ", ref_body),
            "sigil",
            hint,
            replace_start,
            replace_end,
        ),
        RefTargetMode::Xref => ScriptLegendItem::new(
            token,
            format!("{} ", ref_body),
            "sigil",
            hint,
            replace_start,
            replace_end,
        ),
        RefTargetMode::Wikilink => {
            if line_suffix.starts_with("]] ") {
                let caret = replace_start + ref_body.encode_utf16().count() + 3;
                ScriptLegendItem::new(token, ref_body, "sigil", hint, replace_start, replace_end)
                    .with_caret_offset(caret)
            } else if line_suffix.starts_with("]]") {
                ScriptLegendItem::new(
                    token,
                    format!("{}]] ", ref_body),
                    "sigil",
                    hint,
                    replace_start,
                    replace_end + 2,
                )
            } else {
                ScriptLegendItem::new(
                    token,
                    format!("{}]] ", ref_body),
                    "sigil",
                    hint,
                    replace_start,
                    replace_end,
                )
            }
        }
    }
}

fn book_ref_items(
    prefix_chars: &str,
    mode: RefTargetMode,
    replace_start: usize,
    replace_end: usize,
    current_chapter: Option<&str>,
    today: &str,
    line_suffix: &str,
) -> Vec<ScriptLegendItem> {
    let mut items = Vec::new();
    let clean = prefix_chars.trim_start_matches('@').to_ascii_uppercase();
    let with_at = mode == RefTargetMode::Anchor;
    let sigil = if with_at { "@" } else { "" };

    if clean.is_empty() {
        if let Some(ch) = current_chapter.filter(|c| !c.is_empty()) {
            items.push(finish_chapter_ref_item(
                format!("{}{}", sigil, ch),
                ch,
                mode,
                "Current chapter".to_string(),
                replace_start,
                replace_end,
                line_suffix,
            ));
            items.push(ScriptLegendItem::new(
                format!("{}{}.", sigil, ch),
                format!("{}{}.", sigil, ch),
                "sigil",
                format!("Pin verse in {}", ch),
                replace_start,
                replace_end,
            ));
        }
        for &code in POPULAR_BOOKS {
            if let Some(book) = lookup_book(code) {
                items.push(ScriptLegendItem::new(
                    format!("{}{}.", sigil, book.code),
                    format!("{}{}.", sigil, book.code),
                    "sigil",
                    book.name,
                    replace_start,
                    replace_end,
                ));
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
                let mut chapters: Vec<usize> = Vec::new();
                if let Some(cur) = current_chapter {
                    if let Some((cur_bk, cur_ch)) = cur.split_once('.') {
                        if cur_bk.eq_ignore_ascii_case(book.code) {
                            if let Ok(num) = cur_ch.parse::<usize>() {
                                if num >= 1 && num <= book.chapters as usize {
                                    chapters.push(num);
                                }
                            }
                        }
                    }
                }
                for ch in [1usize, 3, 5, 8] {
                    if ch <= book.chapters as usize && !chapters.contains(&ch) {
                        chapters.push(ch);
                    }
                }
                for ch in chapters.into_iter().take(4) {
                    let ref_body = format!("{}.{}", book.code, ch);
                    items.push(finish_chapter_ref_item(
                        ref_body.clone(),
                        &ref_body,
                        mode,
                        format!("{} {}", book.name, ch),
                        replace_start,
                        replace_end,
                        line_suffix,
                    ));
                }
            } else if !rest.contains('.') {
                // Chapter typed (@ROM.8): suggest verse `.1`, range `-`, or finished block statements
                items.push(ScriptLegendItem::new(
                    ".1",
                    ".1",
                    "operator",
                    "Pin to verse",
                    replace_end,
                    replace_end,
                ));
                items.push(ScriptLegendItem::new(
                    "-",
                    "-",
                    "operator",
                    "Chapter range",
                    replace_end,
                    replace_end,
                ));
                match mode {
                    RefTargetMode::Anchor => {
                        items.push(ScriptLegendItem::new(
                            "↳ mark",
                            "\n  mark ",
                            "keyword",
                            "Start mark in block",
                            replace_end,
                            replace_end,
                        ));
                        items.push(
                            ScriptLegendItem::new(
                                "↳ note:",
                                format!("\n  note: [date {}]\n    ", today),
                                "keyword",
                                "Start note in block",
                                replace_end,
                                replace_end,
                            ),
                        );
                        items.push(ScriptLegendItem::new(
                            "↳ xref",
                            "\n  xref -> ",
                            "keyword",
                            "Link passage",
                            replace_end,
                            replace_end,
                        ));
                        items.push(ScriptLegendItem::new(
                            "↳ read",
                            format!("\n  read {} ", today),
                            "keyword",
                            "Log reading date",
                            replace_end,
                            replace_end,
                        ));
                    }
                    RefTargetMode::Xref => {
                        items.push(
                            ScriptLegendItem::new(
                                "[rel]",
                                " [rel \"\"]",
                                "meta",
                                "Link relationship",
                                replace_end,
                                replace_end,
                            )
                            .with_caret_back(2),
                        );
                    }
                    RefTargetMode::Wikilink => {}
                }
            } else {
                // Verse typed (@ROM.8.1): suggest verse range `-` or block statements
                if !rest.contains('-') {
                    items.push(ScriptLegendItem::new(
                        "-",
                        "-",
                        "operator",
                        "Verse range",
                        replace_end,
                        replace_end,
                    ));
                }
                match mode {
                    RefTargetMode::Anchor => {
                        items.push(ScriptLegendItem::new(
                            "↳ mark",
                            "\n  mark ",
                            "keyword",
                            "Highlight passage",
                            replace_end,
                            replace_end,
                        ));
                        items.push(
                            ScriptLegendItem::new(
                                "↳ note:",
                                format!("\n  note: [date {}]\n    ", today),
                                "keyword",
                                "Add study note",
                                replace_end,
                                replace_end,
                            ),
                        );
                        items.push(ScriptLegendItem::new(
                            "↳ xref",
                            "\n  xref -> ",
                            "keyword",
                            "Link passage",
                            replace_end,
                            replace_end,
                        ));
                        items.push(ScriptLegendItem::new(
                            "↳ read",
                            format!("\n  read {} ", today),
                            "keyword",
                            "Log reading date",
                            replace_end,
                            replace_end,
                        ));
                    }
                    RefTargetMode::Xref => {
                        items.push(
                            ScriptLegendItem::new(
                                "[rel]",
                                " [rel \"\"]",
                                "meta",
                                "Link relationship",
                                replace_end,
                                replace_end,
                            )
                            .with_caret_back(2),
                        );
                    }
                    RefTargetMode::Wikilink => {}
                }
            }
            return items;
        }
    }

    for book in BOOKS {
        if book.code.starts_with(&clean)
            || book.name.to_ascii_uppercase().starts_with(&clean)
        {
            items.push(ScriptLegendItem::new(
                format!("{}{}.", sigil, book.code),
                format!("{}{}.", sigil, book.code),
                "sigil",
                book.name,
                replace_start,
                replace_end,
            ));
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
            out.push(ScriptLegendItem::new(
                tag.clone(),
                format!("{} ", tag),
                "sigil",
                "Topic tag",
                replace_start,
                replace_end,
            ));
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
    suffix: &str,
) -> Vec<ScriptLegendItem> {
    let mut items = Vec::new();
    let doc_actors = collect_document_actors(source);
    for actor in &doc_actors {
        if matches_prefix(actor, partial) {
            items.push(ScriptLegendItem::new(
                actor.clone(),
                format!("{}{}", actor, suffix),
                "value",
                "Document author",
                replace_start,
                replace_end,
            ));
        }
    }
    for (tok, ins, hint) in [
        ("human:", "human:", "Human author prefix"),
        ("ai:", "ai:", "AI model prefix"),
    ] {
        if matches_prefix(tok, partial) {
            items.push(ScriptLegendItem::new(
                tok,
                ins,
                "keyword",
                hint,
                replace_start,
                replace_end,
            ));
        }
    }
    items
}

fn style_items(partial: &str, replace_start: usize, replace_end: usize) -> Vec<ScriptLegendItem> {
    MARK_STYLES
        .iter()
        .filter(|(s, _)| matches_prefix(s, partial))
        .map(|(s, hint)| {
            ScriptLegendItem::new(*s, format!("{} ", s), "style", *hint, replace_start, replace_end)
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
            return Some(ScriptLegendItem::new(
                "today",
                if need_space { format!(" {}", today) } else { today.to_string() },
                "value",
                format!("Set date to {}", today),
                ins_pos,
                ins_pos,
            ));
        }
        let val_start_byte = full_line[after_kw..]
            .find(|c: char| !c.is_whitespace())
            .map(|o| after_kw + o)
            .unwrap_or(trimmed_end);
        let start_u16 = line_start_utf16 + byte_to_utf16(full_line, val_start_byte);
        return Some(ScriptLegendItem::new(
            "today",
            today,
            "value",
            format!("Update date to {}", today),
            start_u16,
            end_u16,
        ));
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
        return Some(ScriptLegendItem::new(
            "today",
            insert,
            "value",
            format!("Add {} to read log", today),
            insert_u16,
            insert_u16,
        ));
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
            return Some(ScriptLegendItem::new(
                "today",
                insert,
                "value",
                format!("Add [date {}] to line", today),
                close_u16,
                close_u16 + 1,
            ));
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
            return Some(ScriptLegendItem::new(
                "today",
                insert,
                "value",
                format!("Add date {} and close bracket", today),
                end_u16,
                end_u16,
            ));
        }
    }

    let end_u16 = line_start_utf16 + byte_to_utf16(full_line, trimmed_end);
    Some(ScriptLegendItem::new(
        "today",
        format!(" [date {}]", today),
        "value",
        format!("Add [date {}] to line", today),
        end_u16,
        end_u16,
    ))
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
        line_end_byte,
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
    line_end_byte: usize,
    line_start_utf16: usize,
    current_chapter: Option<&str>,
    today: &str,
    scope: Option<&str>,
) -> ScriptLegend {
    let line_prefix = &source[line_start_byte..cursor_byte];
    let line_suffix = &source[cursor_byte..line_end_byte];
    let before_line = &source[..line_start_byte];

    let scoped_at = match (scope, current_chapter.filter(|c| !c.is_empty())) {
        (Some("chapter"), Some(ch)) => (
            format!("@{}", ch),
            format!("@{}\n  ", ch),
            format!("New block in {}", ch),
        ),
        (Some("book"), Some(ch)) => {
            let bk = ch.split('.').next().unwrap_or(ch);
            (format!("@{}.", bk), format!("@{}.", bk), format!("New block in {}", bk))
        }
        _ => ("@".to_string(), "@".to_string(), "Passage block".to_string()),
    };
    let scoped_verse_pin = match (scope, current_chapter.filter(|c| !c.is_empty())) {
        (Some("chapter"), Some(ch)) => Some((
            format!("@{}.", ch),
            format!("@{}.", ch),
            format!("Pin verse in {}", ch),
        )),
        _ => None,
    };

    let (active_anchor, seen_body, open_note_indent) = find_active_anchor(before_line);
    let (partial_word, word_start_u16, word_end_u16) =
        partial_word_bounds(line_prefix, line_start_utf16, clamped_u16);

    // 1. Inside a // comment
    if line_prefix.trim_start().starts_with("//") {
        return ScriptLegend {
            context: "comment",
            label: "Comment".to_string(),
            items: vec![
                ScriptLegendItem::new(
                    format!("↵ {}", scoped_at.0),
                    format!("\n{}", scoped_at.1),
                    "sigil",
                    scoped_at.2,
                    clamped_u16,
                    clamped_u16,
                ),
                ScriptLegendItem::new(
                    "↵ rule",
                    "\nrule \"\" ",
                    "keyword",
                    "New smart rule",
                    clamped_u16,
                    clamped_u16,
                )
                .with_caret_back(2),
            ],
        };
    }

    // 1b. Inside a multi-line `note:` body (indented deeper than the `note:` line)
    let current_indent = line_prefix.len() - line_prefix.trim_start().len();
    if let Some(ni) = open_note_indent {
        if current_indent > ni {
            if let Some(wl_pos) = line_prefix.rfind("[[") {
                let after_wl = &line_prefix[wl_pos + 2..];
                if !after_wl.contains("]]") {
                    let rep_start = line_start_utf16 + byte_to_utf16(line_prefix, wl_pos + 2);
                    let mut items = book_ref_items(
                        after_wl,
                        RefTargetMode::Wikilink,
                        rep_start,
                        clamped_u16,
                        current_chapter,
                        today,
                        line_suffix,
                    );
                    let close_wl = if line_suffix.starts_with("]] ") {
                        ScriptLegendItem::new("]]", "", "operator", "Close passage link", clamped_u16, clamped_u16)
                            .with_caret_offset(clamped_u16 + 3)
                    } else if line_suffix.starts_with("]]") {
                        ScriptLegendItem::new("]]", "]] ", "operator", "Close passage link", clamped_u16, clamped_u16 + 2)
                    } else {
                        ScriptLegendItem::new("]]", "]] ", "operator", "Close passage link", clamped_u16, clamped_u16)
                    };
                    items.push(close_wl);
                    return ScriptLegend {
                        context: "wikilink",
                        label: "Inline link [[…]]".to_string(),
                        items,
                    };
                }
            }
            return ScriptLegend {
                context: "note_body",
                label: "Note body".to_string(),
                items: vec![ScriptLegendItem::new(
                    "[[…]]",
                    "[[]] ",
                    "sigil",
                    "Link passage inside note",
                    clamped_u16,
                    clamped_u16,
                )
                .with_caret_back(3)],
            };
        }
    }

    let (in_quote, open_bracket) = scan_delimiters(line_prefix);

    // 2. Inside a quoted string ("...")
    if in_quote {
        if let Some(wl_pos) = line_prefix.rfind("[[") {
            let after_wl = &line_prefix[wl_pos + 2..];
            if !after_wl.contains("]]") {
                let rep_start = line_start_utf16 + byte_to_utf16(line_prefix, wl_pos + 2);
                let mut items = book_ref_items(
                    after_wl,
                    RefTargetMode::Wikilink,
                    rep_start,
                    clamped_u16,
                    current_chapter,
                    today,
                    line_suffix,
                );
                let close_wl = if line_suffix.starts_with("]] ") {
                    ScriptLegendItem::new("]]", "", "operator", "Close passage link", clamped_u16, clamped_u16)
                        .with_caret_offset(clamped_u16 + 3)
                } else if line_suffix.starts_with("]]") {
                    ScriptLegendItem::new("]]", "]] ", "operator", "Close passage link", clamped_u16, clamped_u16 + 2)
                } else {
                    ScriptLegendItem::new("]]", "]] ", "operator", "Close passage link", clamped_u16, clamped_u16)
                };
                items.push(close_wl);
                return ScriptLegend {
                    context: "wikilink",
                    label: "Inline link [[…]]".to_string(),
                    items,
                };
            }
        }
        let close_quote = if line_suffix.starts_with("\" ") {
            ScriptLegendItem::new("\"", "", "operator", "Close quote", clamped_u16, clamped_u16)
                .with_caret_offset(clamped_u16 + 2)
        } else if line_suffix.starts_with('"') {
            ScriptLegendItem::new("\"", "\" ", "operator", "Close quote", clamped_u16, clamped_u16 + 1)
        } else {
            ScriptLegendItem::new("\"", "\" ", "operator", "Close quote", clamped_u16, clamped_u16)
        };
        return ScriptLegend {
            context: "string",
            label: "Quoted text".to_string(),
            items: vec![
                ScriptLegendItem::new(
                    "[[…]]",
                    "[[]] ",
                    "sigil",
                    "Link passage inside note",
                    clamped_u16,
                    clamped_u16,
                )
                .with_caret_back(3),
                close_quote,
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
        let has_close_bracket = line_suffix.contains(']');
        let close_br = if has_close_bracket { "" } else { "]" };
        let close_br_chip = || {
            if line_suffix.starts_with("] ") {
                ScriptLegendItem::new("]", "", "operator", "Close metadata", clamped_u16, clamped_u16)
                    .with_caret_offset(clamped_u16 + 2)
            } else if line_suffix.starts_with(']') {
                ScriptLegendItem::new("]", "] ", "operator", "Close metadata", clamped_u16, clamped_u16 + 1)
            } else {
                ScriptLegendItem::new("]", "] ", "operator", "Close metadata", clamped_u16, clamped_u16)
            }
        };

        if seg_tokens.is_empty() || (seg_tokens.len() == 1 && !seg_ends_space) {
            let mut items: Vec<ScriptLegendItem> = META_KEYS
                .iter()
                .filter(|(k, _, _)| matches_prefix(k, partial_word))
                .map(|(k, ins, hint)| {
                    let (insert, back) = match *k {
                        "date" => (format!("date {}{}", today, close_br), 0),
                        "plan" => (format!("plan \"\"{}", close_br), 1 + close_br.len()),
                        "rel" => (format!("rel \"\"{}", close_br), 1 + close_br.len()),
                        "tr" => (format!("tr BSB{}", close_br), 0),
                        "confidence" => (format!("confidence 0.9{}", close_br), 0),
                        _ => ((*ins).to_string(), 0),
                    };
                    ScriptLegendItem::new(*k, insert, "meta", *hint, word_start_u16, word_end_u16)
                        .with_caret_back(back)
                })
                .collect();
            if !inside.trim().is_empty() && partial_word.is_empty() {
                items.push(close_br_chip());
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
                    let suffix = if key == "by" { close_br } else { " " };
                    actor_items(source, val_partial, val_start, clamped_u16, suffix)
                } else if key == "verified" && seg_tokens.len() == 2 && seg_ends_space {
                    vec![ScriptLegendItem::new(
                        today,
                        format!("{}{}", today, close_br),
                        "value",
                        "Verification date",
                        clamped_u16,
                        clamped_u16,
                    )]
                } else {
                    vec![
                        ScriptLegendItem::new(
                            ",",
                            ", ",
                            "operator",
                            "Another field",
                            clamped_u16,
                            clamped_u16,
                        ),
                        close_br_chip(),
                    ]
                }
            }
            "status" => ["verified", "proposed"]
                .iter()
                .filter(|s| matches_prefix(s, val_partial))
                .map(|s| {
                    ScriptLegendItem::new(
                        *s,
                        format!("{}{}", s, close_br),
                        "value",
                        "Artifact status",
                        val_start,
                        clamped_u16,
                    )
                })
                .collect(),
            "rel" => ["\"fulfills\"", "\"quotes\"", "\"echoes\"", "\"contrasts\"", "\"explains\""]
                .iter()
                .filter(|s| matches_prefix(s, val_partial))
                .map(|s| {
                    ScriptLegendItem::new(
                        *s,
                        format!("{}{}", s, close_br),
                        "value",
                        "Cross-ref relation",
                        val_start,
                        clamped_u16,
                    )
                })
                .collect(),
            "tr" => ["BSB", "KJV", "ESV", "NIV"]
                .iter()
                .filter(|s| matches_prefix(s, val_partial))
                .map(|s| {
                    ScriptLegendItem::new(
                        *s,
                        format!("{}{}", s, close_br),
                        "value",
                        "Translation code",
                        val_start,
                        clamped_u16,
                    )
                })
                .collect(),
            "date" if seg_tokens.len() == 1 => vec![ScriptLegendItem::new(
                today,
                format!("{}{}", today, close_br),
                "value",
                "Today's date",
                clamped_u16,
                clamped_u16,
            )],
            _ => vec![
                ScriptLegendItem::new(
                    ",",
                    ", ",
                    "operator",
                    "Add metadata field",
                    clamped_u16,
                    clamped_u16,
                ),
                close_br_chip(),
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
            items: book_ref_items(
                partial_word,
                RefTargetMode::Anchor,
                word_start_u16,
                word_end_u16,
                current_chapter,
                today,
                line_suffix,
            ),
        };
    }

    let trimmed = line_prefix.trim_start();
    let is_indented = line_prefix.starts_with(' ') || line_prefix.starts_with('\t');
    let ends_with_space = line_prefix.ends_with(' ') || line_prefix.ends_with('\t');
    let lead = if ends_with_space || line_prefix.is_empty() { "" } else { " " };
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
            let suffix = if !is_indented && tokens[0] == "by" { "\n" } else { " " };
            return ScriptLegend {
                context: "actor",
                label: "Author (by)".to_string(),
                items: actor_items(source, p, st, clamped_u16, suffix),
            };
        }
        if last_complete == Some("v11n") && tokens[0] == "v11n" {
            let p = if ends_with_space { "" } else { partial_word };
            let st = if ends_with_space { clamped_u16 } else { word_start_u16 };
            let items = [("eng", "English Protestant"), ("org", "Original Hebrew/Greek")]
                .iter()
                .filter(|(k, _)| matches_prefix(k, p))
                .map(|(k, hint)| {
                    ScriptLegendItem::new(*k, format!("{}\n", k), "value", *hint, st, clamped_u16)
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
                .map(|(k, ins, hint)| {
                    ScriptLegendItem::new(*k, *ins, "keyword", *hint, st, clamped_u16)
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
                .filter(|(tok, _, _, _, _)| matches_prefix(tok, p))
                .map(|(tok, ins, kind, hint, back)| {
                    ScriptLegendItem::new(*tok, *ins, kind, *hint, st, clamped_u16)
                        .with_caret_back(*back)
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
            items.push(
                ScriptLegendItem::new(
                    "\"name\"",
                    format!("{}\"\" ", lead),
                    "value",
                    "Rule display name",
                    clamped_u16,
                    clamped_u16,
                )
                .with_caret_back(2),
            );
        }
        items.push(ScriptLegendItem::new(
            "where",
            if ends_with_space {
                "where ".to_string()
            } else if matches_prefix("where", partial_word) {
                "where ".to_string()
            } else {
                format!("{}where ", lead)
            },
            "keyword",
            "Filter condition",
            if ends_with_space || !matches_prefix("where", partial_word) {
                clamped_u16
            } else {
                word_start_u16
            },
            clamped_u16,
        ));
        items.push(ScriptLegendItem::new(
            "->",
            format!("{}-> mark ", lead),
            "operator",
            "Rule action",
            clamped_u16,
            clamped_u16,
        ));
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
            items.push(
                ScriptLegendItem::new(
                    "\"name\"",
                    format!("{}\"\" ", lead),
                    "value",
                    "Chain title",
                    clamped_u16,
                    clamped_u16,
                )
                .with_caret_back(2),
            );
        }
        items.push(ScriptLegendItem::new(
            "->",
            format!("{}-> ", lead),
            "operator",
            "Next passage hop",
            clamped_u16,
            clamped_u16,
        ));
        items.push(ScriptLegendItem::new(
            "#",
            format!("{}#", lead),
            "sigil",
            "Add tag",
            clamped_u16,
            clamped_u16,
        ));
        items.push(ScriptLegendItem::new(
            "[…]",
            format!("{}[", lead),
            "meta",
            "Add metadata",
            clamped_u16,
            clamped_u16,
        ));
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
            let read_insert = format!("read {} ", today);
            let note_insert = format!("note: [date {}]\n    ", today);
            let candidates: [(&str, &str, &str, usize); 4] = [
                ("mark", "mark ", "Highlight verse or phrase", 0),
                ("note:", note_insert.as_str(), "Add study note", 0),
                ("xref", "xref -> ", "Link another passage", 0),
                ("read", read_insert.as_str(), "Log reading date", 0),
            ];
            let items = candidates
                .iter()
                .filter(|(k, _, _, _)| matches_prefix(k, partial_word))
                .map(|(k, ins, hint, back)| {
                    ScriptLegendItem::new(*k, *ins, "keyword", *hint, word_start_u16, word_end_u16)
                        .with_caret_back(*back)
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
                    items.push(
                        ScriptLegendItem::new(
                            "\"phrase\"",
                            format!("{}\"\" ", lead),
                            "value",
                            "Anchor to phrase",
                            clamped_u16,
                            clamped_u16,
                        )
                        .with_caret_back(2),
                    );
                }
                items.extend([
                    ScriptLegendItem::new(
                        "#",
                        format!("{}#", lead),
                        "sigil",
                        "Add tag",
                        clamped_u16,
                        clamped_u16,
                    ),
                    ScriptLegendItem::new(
                        "[…]",
                        format!("{}[", lead),
                        "meta",
                        "Metadata bracket",
                        clamped_u16,
                        clamped_u16,
                    ),
                    ScriptLegendItem::new(
                        "by",
                        format!("{}by ", lead),
                        "keyword",
                        "Override author",
                        clamped_u16,
                        clamped_u16,
                    ),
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
                    .map(|(op, ins, hint)| {
                        ScriptLegendItem::new(*op, *ins, "operator", *hint, st, clamped_u16)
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
                        items: book_ref_items(
                            p,
                            RefTargetMode::Xref,
                            st,
                            clamped_u16,
                            current_chapter,
                            today,
                            line_suffix,
                        ),
                    };
                }
                return ScriptLegend {
                    context: "xref_tail",
                    label: "Link options".to_string(),
                    items: vec![
                        ScriptLegendItem::new(
                            "[rel]",
                            format!("{}[rel \"\"]", lead),
                            "meta",
                            "Link relationship",
                            clamped_u16,
                            clamped_u16,
                        )
                        .with_caret_back(2),
                        ScriptLegendItem::new(
                            "#",
                            format!("{}#", lead),
                            "sigil",
                            "Add tag",
                            clamped_u16,
                            clamped_u16,
                        ),
                        ScriptLegendItem::new(
                            "[…]",
                            format!("{}[", lead),
                            "meta",
                            "Metadata bracket",
                            clamped_u16,
                            clamped_u16,
                        ),
                        ScriptLegendItem::new(
                            "by",
                            format!("{}by ", lead),
                            "keyword",
                            "Override author",
                            clamped_u16,
                            clamped_u16,
                        ),
                    ],
                };
            }
            "note" | "note:" => {
                let mut items = Vec::new();
                if first_tok == "note" && !trimmed.contains('"') {
                    items.push(
                        ScriptLegendItem::new(
                            "\"text\"",
                            format!("{}\"\" ", lead),
                            "value",
                            "Inline note text",
                            clamped_u16,
                            clamped_u16,
                        )
                        .with_caret_back(2),
                    );
                }
                items.extend([
                    ScriptLegendItem::new(
                        "#",
                        format!("{}#", lead),
                        "sigil",
                        "Add tag",
                        clamped_u16,
                        clamped_u16,
                    ),
                    ScriptLegendItem::new(
                        "[…]",
                        format!("{}[", lead),
                        "meta",
                        "Metadata bracket",
                        clamped_u16,
                        clamped_u16,
                    ),
                    ScriptLegendItem::new(
                        "by",
                        format!("{}by ", lead),
                        "keyword",
                        "Override author",
                        clamped_u16,
                        clamped_u16,
                    ),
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
                    items.push(ScriptLegendItem::new(
                        today,
                        format!("{}{} ", lead, today),
                        "value",
                        "Log today's date",
                        clamped_u16,
                        clamped_u16,
                    ));
                } else {
                    let comma_start = if ends_with_space && clamped_u16 > line_start_utf16 {
                        clamped_u16 - 1
                    } else {
                        clamped_u16
                    };
                    items.push(ScriptLegendItem::new(
                        ",",
                        format!(", {} ", today),
                        "operator",
                        "Add another read date",
                        comma_start,
                        clamped_u16,
                    ));
                }
                items.extend([
                    ScriptLegendItem::new(
                        "[plan]",
                        format!("{}[plan \"\"]", lead),
                        "meta",
                        "Attach reading plan",
                        clamped_u16,
                        clamped_u16,
                    )
                    .with_caret_back(2),
                    ScriptLegendItem::new(
                        "by",
                        format!("{}by ", lead),
                        "keyword",
                        "Override author",
                        clamped_u16,
                        clamped_u16,
                    ),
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
            ScriptLegendItem::new(
                "mark",
                "  mark ",
                "keyword",
                "Highlight in block",
                clamped_u16,
                clamped_u16,
            ),
            ScriptLegendItem::new(
                "note:",
                format!("  note: [date {}]\n    ", today),
                "keyword",
                "Note in block",
                clamped_u16,
                clamped_u16,
            ),
            ScriptLegendItem::new(
                "xref",
                "  xref -> ",
                "keyword",
                "Link in block",
                clamped_u16,
                clamped_u16,
            ),
            ScriptLegendItem::new(
                "read",
                format!("  read {} ", today),
                "keyword",
                "Read log in block",
                clamped_u16,
                clamped_u16,
            ),
        ]);
    }

    let top_candidates: Vec<(String, String, &'static str, String, usize)> = {
        let mut v = vec![(scoped_at.0, scoped_at.1, "sigil", scoped_at.2, 0)];
        if let Some((pin_tok, pin_ins, pin_hint)) = scoped_verse_pin {
            v.push((pin_tok, pin_ins, "sigil", pin_hint, 0));
        }
        v.push((
            "rule".to_string(),
            "rule \"\" ".to_string(),
            "keyword",
            "Smart highlight/tag rule".to_string(),
            2,
        ));
        v.push((
            "chain".to_string(),
            "chain \"\" ".to_string(),
            "keyword",
            "Passage study chain".to_string(),
            2,
        ));
        if !seen_body {
            v.push((
                "title".to_string(),
                "title \"\"\n".to_string(),
                "keyword",
                "Study title".to_string(),
                2,
            ));
            v.push((
                "by".to_string(),
                "by human:".to_string(),
                "keyword",
                "Default author".to_string(),
                0,
            ));
            v.push((
                "v11n".to_string(),
                "v11n eng\n".to_string(),
                "keyword",
                "Versification".to_string(),
                0,
            ));
        }
        v
    };

    for (tok, ins, kind, hint, back) in top_candidates {
        if matches_prefix(&tok, p) {
            items.push(
                ScriptLegendItem::new(tok, ins, kind, hint, word_start_u16, word_end_u16)
                    .with_caret_back(back),
            );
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
        assert!(leg.items.iter().any(|i| i.token == "note:" && i.insert == "note: [date 2026-12-17]\n    "));
        assert!(!leg.items.iter().any(|i| i.token == "note"), "only single canonical note: chip is offered");
        assert!(leg.items.iter().any(|i| i.token == "xref"));
        assert!(leg.items.iter().any(|i| i.token == "read" && i.insert == "read 2026-12-17 "));

        // After `mark ` -> highlight styles with trailing space
        let s_mark = "by human:dylan\n@ROM.8.1\n  mark ";
        let l_mark = suggest_script_keywords(s_mark, s_mark.encode_utf16().count(), None, None);
        assert_eq!(l_mark.context, "mark_style");
        assert_eq!(l_mark.items.first().map(|i| i.token.as_str()), Some("gold"));
        assert_eq!(l_mark.items.first().map(|i| i.insert.as_str()), Some("gold "));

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

        // After `@ROM.` -> chapter recommendation finishes with newline + 2-space indent
        let s_at_rom = "by human:dylan\n@ROM.";
        let l_at_rom = suggest_script_keywords(s_at_rom, s_at_rom.encode_utf16().count(), Some("ROM.8"), None);
        assert_eq!(l_at_rom.context, "anchor");
        let rom8 = l_at_rom.items.iter().find(|i| i.token == "ROM.8").expect("ROM.8 chapter chip");
        assert_eq!(rom8.insert, "@ROM.8\n  ");
        assert_eq!(rom8.caret_offset_utf16, rom8.replace_start_utf16 + "@ROM.8\n  ".len());

        // After `xref ` -> -> and <->
        let s_xref = "by human:dylan\n@ROM.8.1\n  xref ";
        let l_xref = suggest_script_keywords(s_xref, s_xref.encode_utf16().count(), None, None);
        assert_eq!(l_xref.context, "xref_dir");
        assert_eq!(l_xref.items.len(), 2);

        // After `xref -> ` -> chapter recommendation finishes with trailing space (not newline!)
        let s_xref_t = "by human:dylan\n@ROM.8.1\n  xref -> ";
        let l_xref_t = suggest_script_keywords(s_xref_t, s_xref_t.encode_utf16().count(), Some("ROM.8"), None);
        assert_eq!(l_xref_t.context, "xref_target");
        let xr_rom8 = l_xref_t.items.iter().find(|i| i.token == "ROM.8").expect("xref ROM.8 chip");
        assert_eq!(xr_rom8.insert, "ROM.8 ");

        // Inside metadata `[` -> auto-closes `]` when no `]` follows cursor, places caret inside `""` for `plan`/`rel`
        let s_meta = "by human:dylan\n@ROM.8.1\n  mark gold [";
        let l_meta = suggest_script_keywords(s_meta, s_meta.encode_utf16().count(), None, Some("2026-12-17"));
        assert_eq!(l_meta.context, "metadata");
        assert!(l_meta.items.iter().any(|i| i.token == "date" && i.insert == "date 2026-12-17]"));
        let plan_meta = l_meta.items.iter().find(|i| i.token == "plan").expect("plan meta chip");
        assert_eq!(plan_meta.insert, "plan \"\"]");
        assert_eq!(plan_meta.caret_offset_utf16, plan_meta.replace_start_utf16 + "plan \"".len());

        // Inside metadata `[|]` (already has closing `]`) -> does NOT emit double `]]`
        let s_meta_closed = "by human:dylan\n@ROM.8.1\n  mark gold []";
        let cur_in_br = s_meta_closed.encode_utf16().count() - 1;
        let l_meta_closed = suggest_script_keywords(s_meta_closed, cur_in_br, None, Some("2026-12-17"));
        assert!(l_meta_closed.items.iter().any(|i| i.token == "date" && i.insert == "date 2026-12-17"));

        // Tag character `#` includes document tags + defaults
        let s_tag = "by human:dylan\n@ROM.8.1\n  mark gold #adoption\n  note \"hi\" #ad";
        let l_tag = suggest_script_keywords(s_tag, s_tag.encode_utf16().count(), None, None);
        assert_eq!(l_tag.context, "tag");
        assert_eq!(l_tag.items.first().map(|i| i.token.as_str()), Some("#adoption"));

        // Rule `where ` -> query fields & operators (`text ~` places caret inside quotes with trailing space)
        let s_rule = "by human:dylan\nrule \"Spirit\" where ";
        let l_rule = suggest_script_keywords(s_rule, s_rule.encode_utf16().count(), None, None);
        assert_eq!(l_rule.context, "rule_where");
        assert!(l_rule.items.iter().any(|i| i.token == "strongs ="));
        let text_op = l_rule.items.iter().find(|i| i.token == "text ~").expect("text ~ chip");
        assert_eq!(text_op.insert, "text ~ \"\" ");
        assert_eq!(text_op.caret_offset_utf16, text_op.replace_start_utf16 + "text ~ \"".len());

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
        // Tail chips without trailing space auto-prepend a leading space
        let hash_plain = l_plain.items.iter().find(|i| i.token == "#").expect("# chip on mark");
        assert_eq!(hash_plain.insert, " #");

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

        // Chapter-scoped `@` shortcut fills full chapter + newline + indent (`@ROM.8\n  `), plus `@ROM.8.` verse pin
        let l_chap = suggest_script_keywords_scoped("", 0, Some("ROM.8"), Some("2026-12-18"), Some("chapter"));
        let at_chap = l_chap.items.iter().find(|i| i.token == "@ROM.8").expect("chapter @ shortcut");
        assert_eq!(at_chap.insert, "@ROM.8\n  ");
        assert_eq!(at_chap.caret_offset_utf16, "@ROM.8\n  ".len());
        let at_pin = l_chap.items.iter().find(|i| i.token == "@ROM.8.").expect("chapter verse pin");
        assert_eq!(at_pin.insert, "@ROM.8.");

        // Header directives finish with newline and place caret inside quotes for `title`
        let title_chip = l_chap.items.iter().find(|i| i.token == "title").expect("title chip");
        assert_eq!(title_chip.insert, "title \"\"\n");
        assert_eq!(title_chip.caret_offset_utf16, "title \"".len());
        let v11n_chip = l_chap.items.iter().find(|i| i.token == "v11n").expect("v11n chip");
        assert_eq!(v11n_chip.insert, "v11n eng\n");

        // Inline wikilink inside `[[]] ` finishes cleanly without duplicating `]]`
        let s_wl = "by human:dylan\n@ROM.8.1\n  note \"See [[]] \"";
        let wl_cur = "by human:dylan\n@ROM.8.1\n  note \"See [[".encode_utf16().count();
        let l_wl = suggest_script_keywords(s_wl, wl_cur, Some("ROM.8"), None);
        assert_eq!(l_wl.context, "wikilink");
        let wl_rom8 = l_wl.items.iter().find(|i| i.token == "ROM.8").expect("wikilink ROM.8");
        assert_eq!(wl_rom8.insert, "ROM.8");
        assert_eq!(wl_rom8.caret_offset_utf16, wl_cur + "ROM.8]] ".len());

        // `[rel]` on `xref_tail` places caret inside quotes with `]` already closed
        let s_xtail = "by human:dylan\n@ROM.8.1\n  xref -> ISA.53.5 ";
        let l_xtail = suggest_script_keywords(s_xtail, s_xtail.encode_utf16().count(), None, None);
        let rel_chip = l_xtail.items.iter().find(|i| i.token == "[rel]").expect("[rel] chip");
        assert_eq!(rel_chip.insert, "[rel \"\"]");
        assert_eq!(rel_chip.caret_offset_utf16, s_xtail.encode_utf16().count() + "[rel \"".len());

        // Multi-line `note:` body stays in `note_body` (offers `[[…]]`, never top-level `rule`/`v11n`)
        let s_nb = "@DEU.26.7-9\n  note: #route-bible [date 2026-09-01]\n    - God understands our sufferings, ";
        let l_nb = suggest_script_keywords(s_nb, s_nb.encode_utf16().count(), Some("DEU.26"), None);
        assert_eq!(l_nb.context, "note_body");
        assert_eq!(l_nb.items.len(), 1);
        assert_eq!(l_nb.items[0].token, "[[…]]");

        // Typing `[[` inside a multi-line `note:` body switches to `wikilink` passage suggestions
        let s_nb_wl = "@DEU.26.7-9\n  note:\n    - See [[ROM";
        let l_nb_wl = suggest_script_keywords(s_nb_wl, s_nb_wl.encode_utf16().count(), Some("DEU.26"), None);
        assert_eq!(l_nb_wl.context, "wikilink");
        assert!(l_nb_wl.items.iter().any(|i| i.token == "ROM."));
    }
}
